import fs from "node:fs";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  MAX_PREFLIGHT_FILE_BYTES,
  MIN_RECOMMENDED_TARGET_SDK,
} from "../constants.js";
import { ResponseFormatSchema } from "../schemas/common.js";
import { formatErrorMessage } from "../services/errors.js";
import { buildErrorResponse, buildToolResponse } from "../services/formatters.js";
import { resolveSafeDirectory } from "../services/security.js";
import { PreflightAuditReport, PreflightFinding } from "../types.js";

const PreflightAuditSchema = z
  .object({
    project_path: z
      .string()
      .trim()
      .min(1)
      .max(512)
      .describe("Path to the root of an Android or Flutter project directory"),
    required_target_sdk: z
      .number()
      .int()
      .min(30)
      .max(40)
      .default(MIN_RECOMMENDED_TARGET_SDK)
      .describe(
        `Target SDK threshold for this offline check (default: ${MIN_RECOMMENDED_TARGET_SDK} for standard mobile submissions). Explicitly override for applicable form-factor or other policy contexts.`
      ),
    response_format: ResponseFormatSchema,
  })
  .strict();

const HIGH_RISK_PERMISSIONS: Record<string, string> = {
  "android.permission.MANAGE_EXTERNAL_STORAGE":
    "Requires Google Play All Files Access policy declaration or app rejection.",
  "android.permission.REQUEST_INSTALL_PACKAGES":
    "Restricted permission; Play Console requires explicit policy justification.",
  "android.permission.QUERY_ALL_PACKAGES":
    "High-scrutiny permission; use <queries> intent visibility instead unless strictly required.",
  "android.permission.ACCESS_BACKGROUND_LOCATION":
    "Requires prominent in-app disclosure and Play Console location policy approval.",
  "android.permission.READ_MEDIA_IMAGES":
    "Play Photo and Video Permissions policy restricts broad access; prefer Android Photo Picker unless core functionality requires it.",
  "android.permission.READ_MEDIA_VIDEO":
    "Play Photo and Video Permissions policy restricts broad access; prefer Android Photo Picker unless core functionality requires it.",
  "android.permission.USE_EXACT_ALARM":
    "Restricted to calendar/alarm apps; otherwise prefer SCHEDULE_EXACT_ALARM.",
};

function readBoundedFile(filePath: string): string | null {
  if (!fs.existsSync(filePath)) return null;
  const stat = fs.statSync(filePath);
  if (!stat.isFile()) return null;
  if (stat.size > MAX_PREFLIGHT_FILE_BYTES) {
    throw new Error(
      `Project file '${path.basename(filePath)}' exceeds ${Math.round(MAX_PREFLIGHT_FILE_BYTES / (1024 * 1024))} MB preflight limit.`
    );
  }
  return fs.readFileSync(filePath, "utf8");
}

function extractNumericProp(content: string, patterns: RegExp[]): number | undefined {
  for (const re of patterns) {
    const match = content.match(re);
    if (match?.[1]) {
      const parsed = Number.parseInt(match[1], 10);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return undefined;
}

function extractStringProp(content: string, patterns: RegExp[]): string | undefined {
  for (const re of patterns) {
    const match = content.match(re);
    if (match?.[1]) return match[1].trim();
  }
  return undefined;
}

/**
 * Linear-time (ReDoS-free) scanner for release block inside signingConfigs.
 */
function hasReleaseSigningConfig(gradleContent: string): boolean {
  const idx = gradleContent.search(/signingConfigs\s*\{/i);
  if (idx === -1) return false;
  const openBrace = gradleContent.indexOf("{", idx);
  if (openBrace === -1) return false;

  let depth = 0;
  for (let i = openBrace; i < gradleContent.length; i++) {
    const ch = gradleContent[i];
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) {
        const block = gradleContent.slice(openBrace, i + 1);
        return /\brelease\b/i.test(block);
      }
    }
  }
  return /\brelease\b/i.test(gradleContent.slice(openBrace));
}

/**
 * Linear-time (ReDoS-free) scanner for AndroidManifest components containing <intent-filter> without android:exported.
 */
function hasComponentMissingExported(manifestContent: string): boolean {
  const tags = ["activity", "activity-alias", "service", "receiver"] as const;
  const lower = manifestContent.toLowerCase();

  for (const tag of tags) {
    const openNeedle = `<${tag}`;
    const closeNeedle = `</${tag}>`;
    let pos = 0;

    while (pos < lower.length) {
      const start = lower.indexOf(openNeedle, pos);
      if (start === -1) break;

      const afterTag = lower[start + openNeedle.length];
      if (afterTag !== undefined && !/[\s>]/.test(afterTag)) {
        pos = start + openNeedle.length;
        continue;
      }

      const openTagEnd = lower.indexOf(">", start);
      if (openTagEnd === -1) break;

      // Self-closing tag cannot contain <intent-filter>
      if (lower[openTagEnd - 1] === "/") {
        pos = openTagEnd + 1;
        continue;
      }

      const closeIdx = lower.indexOf(closeNeedle, openTagEnd + 1);
      if (closeIdx === -1) break;

      const openTagRaw = manifestContent.slice(start, openTagEnd + 1);
      const bodyRaw = manifestContent.slice(openTagEnd + 1, closeIdx);

      if (bodyRaw.toLowerCase().includes("<intent-filter") && !/\bandroid:exported\s*=/.test(openTagRaw)) {
        return true;
      }

      pos = closeIdx + closeNeedle.length;
    }
  }

  return false;
}

function auditProject(
  projectPathInput: string,
  requiredTargetSdk: number
): PreflightAuditReport {
  const root = resolveSafeDirectory(projectPathInput, "Project directory");

  const findings: PreflightFinding[] = [];
  const pubspecPath = path.join(root, "pubspec.yaml");
  const isFlutter = fs.existsSync(pubspecPath);

  const gradleCandidates = [
    path.join(root, "android", "app", "build.gradle.kts"),
    path.join(root, "android", "app", "build.gradle"),
    path.join(root, "app", "build.gradle.kts"),
    path.join(root, "app", "build.gradle"),
  ];
  const gradlePath = gradleCandidates.find((p) => fs.existsSync(p));
  const gradleContent = gradlePath ? readBoundedFile(gradlePath) : null;

  const manifestCandidates = [
    path.join(root, "android", "app", "src", "main", "AndroidManifest.xml"),
    path.join(root, "app", "src", "main", "AndroidManifest.xml"),
  ];
  const manifestPath = manifestCandidates.find((p) => fs.existsSync(p));
  const manifestContent = manifestPath ? readBoundedFile(manifestPath) : null;

  const projectType: PreflightAuditReport["projectType"] = isFlutter
    ? "flutter"
    : gradlePath || manifestPath
      ? "android-gradle"
      : "unknown";

  let packageName: string | undefined;
  let versionCode: number | undefined;
  let versionName: string | undefined;
  let compileSdk: number | undefined;
  let targetSdk: number | undefined;
  let minSdk: number | undefined;

  if (gradleContent && gradlePath) {
    packageName = extractStringProp(gradleContent, [
      /applicationId\s*=?\s*["']([^"']+)["']/,
      /namespace\s*=?\s*["']([^"']+)["']/,
    ]);
    compileSdk = extractNumericProp(gradleContent, [
      /compileSdk(?:Version)?\s*=?\s*(\d+)/,
    ]);
    targetSdk = extractNumericProp(gradleContent, [
      /targetSdk(?:Version)?\s*=?\s*(\d+)/,
    ]);
    minSdk = extractNumericProp(gradleContent, [
      /minSdk(?:Version)?\s*=?\s*(\d+)/,
    ]);
    versionCode = extractNumericProp(gradleContent, [
      /versionCode\s*=?\s*(\d+)/,
    ]);
    versionName = extractStringProp(gradleContent, [
      /versionName\s*=?\s*["']([^"']+)["']/,
    ]);

    if (targetSdk === undefined) {
      findings.push({
        severity: "warning",
        rule: "target-sdk-dynamic",
        message: "Could not statically read numeric targetSdk (may come from Flutter/gradle.properties).",
        file: gradlePath,
        recommendation: `Confirm resolved targetSdk >= ${requiredTargetSdk} before building your .aab.`,
      });
    } else if (targetSdk < requiredTargetSdk) {
      findings.push({
        severity: "error",
        rule: "target-sdk-outdated",
        message: `targetSdk is ${targetSdk}, below required API level ${requiredTargetSdk}.`,
        file: gradlePath,
        recommendation: `Raise targetSdk and compileSdk to at least ${requiredTargetSdk} and test runtime behavior changes.`,
      });
    } else {
      findings.push({
        severity: "info",
        rule: "target-sdk-ok",
        message: `targetSdk (${targetSdk}) meets the >= ${requiredTargetSdk} requirement.`,
        file: gradlePath,
        recommendation: "No action needed.",
      });
    }

    if (!hasReleaseSigningConfig(gradleContent)) {
      findings.push({
        severity: "warning",
        rule: "release-signing-check",
        message: "No explicit release signingConfig block detected in build.gradle.",
        file: gradlePath,
        recommendation: "Ensure release builds are signed with your upload keystore before uploading to Play Console.",
      });
    }
  } else {
    findings.push({
      severity: "error",
      rule: "missing-gradle",
      message: "Could not find app/build.gradle(.kts) or android/app/build.gradle(.kts).",
      recommendation: "Pass the Android or Flutter project root directory.",
    });
  }

  if (isFlutter) {
    const pubspec = readBoundedFile(pubspecPath) ?? "";
    const verMatch = pubspec.match(/^version:\s*([^\s+#]+)(?:\+(\d+))?/m);
    if (verMatch) {
      if (!versionName && verMatch[1]) versionName = verMatch[1];
      if (versionCode === undefined && verMatch[2]) {
        versionCode = Number.parseInt(verMatch[2], 10);
      }
    }
  }

  const permissions: string[] = [];
  if (manifestContent && manifestPath) {
    const permMatches = manifestContent.matchAll(
      /<uses-permission[^>]*android:name=["']([^"']+)["']/g
    );
    for (const m of permMatches) {
      const perm = m[1];
      if (!perm) continue;
      permissions.push(perm);
      const riskNote = HIGH_RISK_PERMISSIONS[perm];
      if (riskNote) {
        findings.push({
          severity: "warning",
          rule: "restricted-permission",
          message: `Declared restricted/high-scrutiny permission: ${perm}`,
          file: manifestPath,
          recommendation: riskNote,
        });
      }
    }

    if (/android:debuggable=["']true["']/.test(manifestContent)) {
      findings.push({
        severity: "error",
        rule: "manifest-debuggable",
        message: "AndroidManifest.xml explicitly sets android:debuggable='true'.",
        file: manifestPath,
        recommendation: "Remove android:debuggable='true' before releasing to Google Play.",
      });
    }

    if (/android:usesCleartextTraffic=["']true["']/.test(manifestContent)) {
      findings.push({
        severity: "warning",
        rule: "cleartext-traffic",
        message: "android:usesCleartextTraffic='true' is enabled in AndroidManifest.xml.",
        file: manifestPath,
        recommendation: "Use HTTPS endpoints and restrict cleartext traffic via network_security_config if possible.",
      });
    }

    if (hasComponentMissingExported(manifestContent)) {
      findings.push({
        severity: "error",
        rule: "missing-android-exported",
        message: "Found component with <intent-filter> missing explicit android:exported attribute.",
        file: manifestPath,
        recommendation: "Add android:exported='true' or 'false' on every activity/service/receiver with an intent-filter (required for Android 12+ / API 31+).",
      });
    }
  } else {
    findings.push({
      severity: "warning",
      rule: "missing-manifest",
      message: "AndroidManifest.xml not found at standard main source path.",
      recommendation: "Verify manifest location if using custom sourceSets.",
    });
  }

  const errorCount = findings.filter((f) => f.severity === "error").length;
  const warningCount = findings.filter((f) => f.severity === "warning").length;

  return {
    projectPath: root,
    projectType,
    ...(packageName ? { packageName } : {}),
    ...(versionCode !== undefined ? { versionCode } : {}),
    ...(versionName ? { versionName } : {}),
    ...(compileSdk !== undefined ? { compileSdk } : {}),
    ...(targetSdk !== undefined ? { targetSdk } : {}),
    ...(minSdk !== undefined ? { minSdk } : {}),
    requiredTargetSdk,
    permissions,
    passed: errorCount === 0,
    errorCount,
    warningCount,
    findings,
  };
}

export function registerPreflightTools(server: McpServer): void {
  server.registerTool(
    "play_preflight_audit",
    {
      title: "Run Offline Play Policy & Target API Preflight Audit",
      description:
        "Inspects a local Android or Flutter project (build.gradle, AndroidManifest.xml, pubspec.yaml) for a targetSdk threshold, missing android:exported attributes, debuggable flags, and high-scrutiny Google Play permissions before uploading. This static check does not establish Google Play policy clearance or production access.",
      inputSchema: PreflightAuditSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (params) => {
      try {
        const report = auditProject(
          params.project_path,
          params.required_target_sdk
        );

        const lines = [
          `# Play Preflight Audit: ${report.passed ? "PASSED" : "FAILED"}`,
          `- **Project Type**: \`${report.projectType}\``,
          `- **Package**: \`${report.packageName ?? "unknown"}\``,
          `- **Version**: \`${report.versionName ?? "?"} (${report.versionCode ?? "?"})\``,
          `- **SDKs**: min=${report.minSdk ?? "?"}, target=${report.targetSdk ?? "?"}, compile=${report.compileSdk ?? "?"}`,
          `- **Target threshold**: API ${report.requiredTargetSdk}`,
          `- **Summary**: ${report.errorCount} error(s), ${report.warningCount} warning(s)`,
          "- This offline scan does not establish Play policy clearance or production access.",
          "",
          "## Findings",
        ];

        for (const f of report.findings) {
          lines.push(
            `- **[${f.severity.toUpperCase()}] \`${f.rule}\`**: ${f.message}\n  - _Fix_: ${f.recommendation}`
          );
        }

        return buildToolResponse(report, lines.join("\n"), params.response_format);
      } catch (err) {
        return buildErrorResponse(formatErrorMessage(err));
      }
    }
  );
}
