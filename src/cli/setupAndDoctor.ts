import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SERVER_NAME, SERVER_VERSION } from "../constants.js";
import { redactSensitiveText, validateServiceAccountKeyFile } from "../services/security.js";

export type TargetClient = "antigravity" | "claude" | "cursor" | "all";

interface McpConfigDoc {
  mcpServers?: Record<
    string,
    {
      command?: string;
      args?: string[];
      env?: Record<string, string>;
      url?: string;
      headers?: Record<string, string>;
    }
  >;
  [key: string]: unknown;
}

function getPackageRoot(): string {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(__dirname, "..", "..");
}

function getAntigravityConfigPath(): string {
  return path.join(os.homedir(), ".gemini", "antigravity", "mcp_config.json");
}

function getClaudeDesktopConfigPath(): string {
  if (process.platform === "win32") {
    const appData = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
    return path.join(appData, "Claude", "claude_desktop_config.json");
  }
  if (process.platform === "darwin") {
    return path.join(
      os.homedir(),
      "Library",
      "Application Support",
      "Claude",
      "claude_desktop_config.json"
    );
  }
  return path.join(os.homedir(), ".config", "Claude", "claude_desktop_config.json");
}

function getCursorConfigPath(): string {
  return path.join(os.homedir(), ".cursor", "mcp.json");
}

function readExistingConfiguredKeyPath(): string | undefined {
  const envKey =
    process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_KEY?.trim() ||
    process.env.GOOGLE_APPLICATION_CREDENTIALS?.trim();
  if (envKey) return envKey;

  const antigravityPath = getAntigravityConfigPath();
  if (!fs.existsSync(antigravityPath)) return undefined;

  try {
    const parsed = JSON.parse(fs.readFileSync(antigravityPath, "utf8")) as McpConfigDoc;
    return parsed.mcpServers?.["google-play-console"]?.env?.GOOGLE_PLAY_SERVICE_ACCOUNT_KEY;
  } catch {
    return undefined;
  }
}

export function printHelp(): void {
  const help = [
    `${SERVER_NAME} v${SERVER_VERSION}`,
    "",
    "Google Play Console MCP server (stdio transport).",
    "",
    "Usage:",
    "  play-console-mcp-server                      Start stdio MCP server",
    "  play-console-mcp-server --setup [options]    One-step config setup + live verification",
    "  play-console-mcp-server --doctor [--key P]   Run local & live Play Console diagnostics",
    "  play-console-mcp-server --help               Show this help message",
    "  play-console-mcp-server --version            Show version",
    "",
    "Setup options:",
    "  --key <path>       Path to Google Cloud Service Account JSON key",
    "  --client <target>  antigravity (default) | claude | cursor | all",
    "  --skip-doctor      Skip live Google Play API verification during setup",
    "",
    "Environment variables:",
    "  GOOGLE_PLAY_SERVICE_ACCOUNT_KEY   Path to Service Account JSON key",
    "  GOOGLE_APPLICATION_CREDENTIALS    Fallback path to Service Account JSON key",
    "  PLAY_MCP_ALLOWED_KEY_DIRS         Optional delimiter-separated dirs allowed for runtime key overrides",
    "  PLAY_MCP_WORKSPACE_ROOT           Optional workspace root confining preflight scans",
    "",
    "Tools (12):",
    "  play_list_apps              List accessible apps (and optional active tracks)",
    "  play_get_app_status         Inspect active releases across tracks",
    "  play_release_build          Atomic edit: upload .aab/.apk + mapping + track update",
    "  play_promote_release        Promote build or adjust rollout across tracks",
    "  play_get_closed_testers     Read Google Groups on a closed track",
    "  play_manage_closed_testers  Add/remove/replace Google Groups on a closed track",
    "  play_get_listings           Read localized Play Store listings",
    "  play_update_listing         Patch listing text & upload screenshots/icons",
    "  play_preflight_audit        Offline targetSdk / manifest / permission check",
    "  play_check_vitals           Query Android Vitals crash/ANR rates & anomalies",
    "  play_list_reviews           Fetch recent user reviews",
    "  play_reply_review           Post developer reply to a user review",
  ].join("\n");
  console.log(help);
}

function parseFlagValue(argv: string[], flag: string): string | undefined {
  const eqPrefix = `${flag}=`;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg) continue;
    if (arg === flag) {
      const next = argv[i + 1];
      return next && !next.startsWith("--") ? next : undefined;
    }
    if (arg.startsWith(eqPrefix)) {
      return arg.slice(eqPrefix.length);
    }
  }
  return undefined;
}

function writeMcpConfigEntry(
  configPath: string,
  entryPath: string,
  keyPath: string
): { created: boolean; backupPath?: string } {
  const dir = path.dirname(configPath);
  fs.mkdirSync(dir, { recursive: true });

  let doc: McpConfigDoc = {};
  let created = true;
  let backupPath: string | undefined;

  if (fs.existsSync(configPath)) {
    created = false;
    const raw = fs.readFileSync(configPath, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new Error(`Existing MCP config is not a JSON object: ${configPath}`);
    }
    doc = parsed as McpConfigDoc;
    backupPath = `${configPath}.bak`;
    fs.copyFileSync(configPath, backupPath);
  }

  if (!doc.mcpServers || typeof doc.mcpServers !== "object") {
    doc.mcpServers = {};
  }

  doc.mcpServers["google-play-console"] = {
    command: process.execPath,
    args: [entryPath],
    env: {
      GOOGLE_PLAY_SERVICE_ACCOUNT_KEY: keyPath,
    },
  };

  const tmpPath = `${configPath}.tmp-${process.pid}`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(doc, null, 2)}\n`, "utf8");
  fs.renameSync(tmpPath, configPath);

  return { created, backupPath };
}

export async function runDoctor(explicitKeyPath?: string): Promise<number> {
  const pkgRoot = getPackageRoot();
  const entryPath = path.join(pkgRoot, "dist", "index.js");

  console.log(`${SERVER_NAME} v${SERVER_VERSION} — Diagnostics`);
  console.log(`- Node.js: ${process.version} (${process.execPath})`);
  console.log(`- Entrypoint: ${fs.existsSync(entryPath) ? "OK" : "MISSING"} (${entryPath})`);

  const major = Number.parseInt(process.versions.node.split(".")[0] ?? "0", 10);
  if (major < 20) {
    console.error("FAIL: Node.js 20+ is required.");
    return 1;
  }
  if (!fs.existsSync(entryPath)) {
    console.error("FAIL: dist/index.js not found. Run 'npm run build'.");
    return 1;
  }

  const candidateKey = explicitKeyPath?.trim() || readExistingConfiguredKeyPath();
  if (!candidateKey) {
    console.error(
      "FAIL: No Service Account JSON key found. Pass --key <path> or set GOOGLE_PLAY_SERVICE_ACCOUNT_KEY."
    );
    return 1;
  }

  let validatedKey;
  try {
    validatedKey = validateServiceAccountKeyFile(candidateKey, false);
    console.log(
      `- Service Account Key: OK (${validatedKey.clientEmail}, project=${validatedKey.projectId ?? "unknown"})`
    );
  } catch (err) {
    console.error(`FAIL: Invalid Service Account key: ${redactSensitiveText((err as Error).message)}`);
    return 1;
  }

  process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_KEY = validatedKey.resolvedPath;

  const t0 = performance.now();
  try {
    const { getReportingClient, withReadOnlyEdit } = await import("../services/playClient.js");
    const reporting = await getReportingClient();
    const res = await reporting.apps.search({ pageSize: 50 });
    const elapsedMs = Math.round(performance.now() - t0);
    const apps = res.data.apps ?? [];
    console.log(
      `- Play Reporting API (apps.search): OK in ${elapsedMs} ms (${apps.length} accessible app(s))`
    );
    for (const app of apps) {
      console.log(`  • ${app.displayName ?? "(Unnamed)"} (${app.packageName ?? "unknown"})`);
    }

    const firstPkg = apps[0]?.packageName;
    if (firstPkg) {
      const t1 = performance.now();
      const tracks = await withReadOnlyEdit(firstPkg, async (publisher, editId) => {
        const trackRes = await publisher.edits.tracks.list({
          packageName: firstPkg,
          editId,
        });
        return trackRes.data.tracks ?? [];
      });
      console.log(
        `- Android Publisher API (edits.tracks.list on ${firstPkg}): OK in ${Math.round(
          performance.now() - t1
        )} ms (${tracks.length} track(s))`
      );
    }

    console.log("STATUS: HEALTHY");
    return 0;
  } catch (err) {
    const msg = redactSensitiveText(err instanceof Error ? err.message : String(err));
    console.error(`FAIL: Google Play API check failed: ${msg}`);
    console.error(
      "Hint: Confirm Google Play Android Developer API & Play Developer Reporting API are enabled in Google Cloud, " +
        "and invite the Service Account email in Google Play Console -> Users and permissions."
    );
    return 1;
  }
}

export async function runSetup(argv: string[]): Promise<number> {
  const pkgRoot = getPackageRoot();
  const entryPath = path.join(pkgRoot, "dist", "index.js");
  if (!fs.existsSync(entryPath)) {
    console.error("FAIL: dist/index.js not built yet. Run 'npm run build' first.");
    return 1;
  }

  const keyInput = parseFlagValue(argv, "--key") || readExistingConfiguredKeyPath();
  if (!keyInput) {
    console.error(
      "FAIL: Missing Service Account JSON key path. Pass --key \"C:\\path\\to\\service-account.json\"."
    );
    return 1;
  }

  let validatedKey;
  try {
    validatedKey = validateServiceAccountKeyFile(keyInput, false);
  } catch (err) {
    console.error(`FAIL: ${redactSensitiveText((err as Error).message)}`);
    return 1;
  }

  const clientArg = (parseFlagValue(argv, "--client") ?? "antigravity").toLowerCase();
  const validClients: TargetClient[] = ["antigravity", "claude", "cursor", "all"];
  if (!validClients.includes(clientArg as TargetClient)) {
    console.error(`FAIL: Unsupported --client '${clientArg}'. Use: antigravity | claude | cursor | all`);
    return 1;
  }
  const client = clientArg as TargetClient;

  const targets: Array<{ name: string; filePath: string }> = [];
  if (client === "antigravity" || client === "all") {
    targets.push({ name: "Antigravity", filePath: getAntigravityConfigPath() });
  }
  if (client === "claude" || (client === "all" && fs.existsSync(path.dirname(getClaudeDesktopConfigPath())))) {
    targets.push({ name: "Claude Desktop", filePath: getClaudeDesktopConfigPath() });
  }
  if (client === "cursor" || (client === "all" && fs.existsSync(path.dirname(getCursorConfigPath())))) {
    targets.push({ name: "Cursor", filePath: getCursorConfigPath() });
  }

  for (const target of targets) {
    const res = writeMcpConfigEntry(
      target.filePath,
      entryPath,
      validatedKey.resolvedPath
    );
    console.log(
      `- Configured ${target.name}: ${target.filePath} (${res.created ? "created" : "updated"})`
    );
  }

  if (!argv.includes("--skip-doctor")) {
    const code = await runDoctor(validatedKey.resolvedPath);
    if (code !== 0) return code;
  }

  console.log("\nDone. Reload MCP servers (or restart your IDE/client) to activate the 12 tools.");
  return 0;
}

export async function handleCliArgs(argv: string[]): Promise<number | null> {
  if (argv.includes("--help") || argv.includes("-h")) {
    printHelp();
    return 0;
  }
  if (argv.includes("--version") || argv.includes("-v")) {
    console.log(`${SERVER_NAME} v${SERVER_VERSION}`);
    return 0;
  }
  if (argv.includes("--doctor")) {
    return runDoctor(parseFlagValue(argv, "--key"));
  }
  if (argv.includes("--setup")) {
    return runSetup(argv);
  }
  return null;
}
