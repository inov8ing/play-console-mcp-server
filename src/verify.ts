import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import {
  LanguageTagSchema,
  ReviewIdSchema,
  TrackNameSchema,
} from "./schemas/common.js";
import {
  redactSensitiveText,
  validateServiceAccountKeyFile,
} from "./services/security.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverEntry = path.resolve(__dirname, "index.js");

async function runVerification(): Promise<void> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "play-mcp-verify-"));
  try {
    // 1. Security unit checks
    assert.throws(() => TrackNameSchema.parse("../../etc/passwd"));
    assert.throws(() => LanguageTagSchema.parse("en-US/../../foo"));
    assert.throws(() => ReviewIdSchema.parse("abc/def"));

    const redacted = redactSensitiveText(
      "Bearer secret.token.123 ya29.a0AfH6SM_test_token ?access_token=xyz123 -----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----"
    );
    assert.ok(!redacted.includes("secret.token.123"));
    assert.ok(!redacted.includes("ya29.a0AfH6SM_test_token"));
    assert.ok(!redacted.includes("xyz123"));
    assert.ok(!redacted.includes("abc"));

    const badJsonPath = path.join(tmpDir, "not-a-key.json");
    fs.writeFileSync(badJsonPath, JSON.stringify({ type: "oauth2" }), "utf8");
    assert.throws(() => validateServiceAccountKeyFile(badJsonPath, false));

    const allowedDir = path.join(tmpDir, "keys");
    const outsideDir = path.join(tmpDir, "other");
    fs.mkdirSync(allowedDir, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });
    const validSampleKey = {
      type: "service_account",
      client_email: "demo@example.iam.gserviceaccount.com",
      private_key: "-----BEGIN PRIVATE KEY-----\nMIIE\n-----END PRIVATE KEY-----\n",
      project_id: "demo-project",
    };
    const allowedKeyPath = path.join(allowedDir, "allowed.json");
    const outsideKeyPath = path.join(outsideDir, "outside.json");
    fs.writeFileSync(allowedKeyPath, JSON.stringify(validSampleKey), "utf8");
    fs.writeFileSync(outsideKeyPath, JSON.stringify(validSampleKey), "utf8");

    const prevEnvKey = process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_KEY;
    process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_KEY = allowedKeyPath;
    try {
      const okKey = validateServiceAccountKeyFile(allowedKeyPath, true);
      assert.equal(okKey.clientEmail, validSampleKey.client_email);
      assert.throws(() => validateServiceAccountKeyFile(outsideKeyPath, true));
    } finally {
      if (prevEnvKey === undefined) delete process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_KEY;
      else process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_KEY = prevEnvKey;
    }

    // 2. Fixture Android project + large manifest (ReDoS safety check)
    const appDir = path.join(tmpDir, "app");
    const manifestDir = path.join(appDir, "src", "main");
    fs.mkdirSync(manifestDir, { recursive: true });

    fs.writeFileSync(
      path.join(appDir, "build.gradle.kts"),
      `android {\n  compileSdk = 34\n  defaultConfig {\n    applicationId = "com.example.demo"\n    minSdk = 24\n    targetSdk = 34\n    versionCode = 12\n    versionName = "1.2.0"\n  }\n}\n`,
      "utf8"
    );

    const extraActivities = Array.from(
      { length: 250 },
      (_, i) => `    <activity android:name=".Act${i}" android:exported="false" />`
    ).join("\n");

    fs.writeFileSync(
      path.join(manifestDir, "AndroidManifest.xml"),
      `<manifest xmlns:android="http://schemas.android.com/apk/res/android">\n` +
        `  <uses-permission android:name="android.permission.INTERNET" />\n` +
        `  <application>\n` +
        `${extraActivities}\n` +
        `    <activity android:name=".MainActivity">\n` +
        `      <intent-filter>\n` +
        `        <action android:name="android.intent.action.MAIN" />\n` +
        `      </intent-filter>\n` +
        `    </activity>\n` +
        `  </application>\n` +
        `</manifest>\n`,
      "utf8"
    );

    // 3. End-to-end stdio MCP startup, tool listing, and latency benchmark
    const bootStart = performance.now();
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [serverEntry],
      env: {
        ...process.env,
        GOOGLE_PLAY_SERVICE_ACCOUNT_KEY: "",
        GOOGLE_APPLICATION_CREDENTIALS: "",
        PLAY_MCP_WORKSPACE_ROOT: tmpDir,
      },
    });

    const client = new Client({
      name: "play-console-mcp-verifier",
      version: "1.0.0",
    });

    await client.connect(transport);
    const listStart = performance.now();
    const toolsResult = await client.listTools();
    const listElapsedMs = Math.round(performance.now() - listStart);
    const totalBootMs = Math.round(performance.now() - bootStart);

    const names = toolsResult.tools.map((t) => t.name).sort();
    console.log(
      `Registered ${names.length} tools in ${totalBootMs}ms total (tools/list=${listElapsedMs}ms): ${names.join(", ")}`
    );

    const expected = [
      "play_check_vitals",
      "play_get_app_status",
      "play_get_closed_testers",
      "play_get_listings",
      "play_list_apps",
      "play_list_reviews",
      "play_manage_closed_testers",
      "play_preflight_audit",
      "play_promote_release",
      "play_release_build",
      "play_reply_review",
      "play_update_listing",
    ];
    assert.deepEqual(names, expected);

    const auditStart = performance.now();
    const auditResult = await client.callTool({
      name: "play_preflight_audit",
      arguments: {
        project_path: tmpDir,
        required_target_sdk: 35,
        response_format: "json",
      },
    });
    const auditMs = Math.round(performance.now() - auditStart);

    const structured = auditResult.structuredContent as
      | { passed: boolean; errorCount: number; targetSdk: number }
      | undefined;

    assert.ok(structured, "Expected structuredContent from play_preflight_audit");
    assert.equal(structured.passed, false);
    assert.equal(structured.targetSdk, 34);
    assert.equal(structured.errorCount, 2);

    // Preserve the missing-exported regression above, then isolate the SDK gate.
    const gradleFile = path.join(appDir, "build.gradle.kts");
    const originalGradle = fs.readFileSync(gradleFile, "utf8");
    const manifestFile = path.join(manifestDir, "AndroidManifest.xml");
    fs.writeFileSync(manifestFile, fs.readFileSync(manifestFile, "utf8").replace(
      '<activity android:name=".MainActivity">',
      '<activity android:name=".MainActivity" android:exported="true">'
    ), "utf8");

    const sdkCases = [
      { target: 35, threshold: undefined, expectedThreshold: 36, passes: false },
      { target: 36, threshold: undefined, expectedThreshold: 36, passes: true },
      { target: 35, threshold: 35, expectedThreshold: 35, passes: true },
      { target: 34, threshold: 34, expectedThreshold: 34, passes: true },
      { target: 34, threshold: 35, expectedThreshold: 35, passes: false },
    ];
    for (const fixture of sdkCases) {
      fs.writeFileSync(gradleFile, originalGradle
        .replace("targetSdk = 34", `targetSdk = ${fixture.target}`)
        .replace("compileSdk = 34", `compileSdk = ${fixture.target}`), "utf8");
      const result = await client.callTool({
        name: "play_preflight_audit",
        arguments: {
          project_path: tmpDir,
          ...(fixture.threshold === undefined ? {} : { required_target_sdk: fixture.threshold }),
          response_format: "json",
        },
      });
      assert.notEqual(result.isError, true);
      const report = result.structuredContent as {
        passed: boolean; targetSdk: number; requiredTargetSdk: number;
        errorCount: number; findings: Array<{ rule: string; severity: string }>;
      } | undefined;
      assert.ok(report, "Expected structured report for SDK fixture");
      assert.equal(report.targetSdk, fixture.target);
      assert.equal(report.requiredTargetSdk, fixture.expectedThreshold);
      assert.equal(report.passed, fixture.passes);
      assert.equal(report.errorCount, fixture.passes ? 0 : 1);
      assert.ok(report.findings.some(f => f.rule === (fixture.passes ? "target-sdk-ok" : "target-sdk-outdated") && f.severity === (fixture.passes ? "info" : "error")));
    }
    console.log("SDK gate: 5 default/override fixtures passed.");

    // Ensure play_list_apps fails cleanly with actionable message when unconfigured
    const unauthRes = await client.callTool({
      name: "play_list_apps",
      arguments: {},
    });
    assert.equal(unauthRes.isError, true);

    console.log(
      `Verification PASSED: 12 tools, preflight audit=${auditMs}ms, security & schema checks green.`
    );
    await client.close();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runVerification().catch((err) => {
  console.error("Verification FAILED:", err);
  process.exit(1);
});
