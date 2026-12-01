import fs from "node:fs";
import path from "node:path";
import { MAX_KEY_FILE_BYTES } from "../constants.js";

export interface ValidatedFile {
  resolvedPath: string;
  size: number;
  mtimeMs: number;
}

export interface ValidatedServiceAccountKey extends ValidatedFile {
  clientEmail: string;
  projectId: string | null;
}

export interface ServiceAccountCredentials {
  client_email: string;
  private_key: string;
  project_id?: string;
}

function normalizeForComparison(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

/**
 * Checks whether targetPath resides within parentDir (or equals it).
 */
export function isPathInside(parentDir: string, targetPath: string): boolean {
  const parentNorm = normalizeForComparison(parentDir);
  const targetNorm = normalizeForComparison(targetPath);
  if (parentNorm === targetNorm) return true;
  const withSep = parentNorm.endsWith(path.sep) ? parentNorm : `${parentNorm}${path.sep}`;
  return targetNorm.startsWith(withSep);
}

/**
 * Validates that a path points to a real regular file with allowed extension and size bounds.
 */
export function resolveSafeRegularFile(
  rawPath: string,
  options: {
    label: string;
    allowedExtensions?: string[];
    maxBytes?: number;
    allowedRoots?: string[];
  }
): ValidatedFile {
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.includes("\0")) {
    throw new Error(`Invalid ${options.label} path.`);
  }

  const candidate = path.resolve(trimmed);
  if (!fs.existsSync(candidate)) {
    throw new Error(`${options.label} not found: ${path.basename(candidate)}`);
  }

  const realPath = fs.realpathSync(candidate);
  const stat = fs.statSync(realPath);
  if (!stat.isFile()) {
    throw new Error(`${options.label} must point to a regular file.`);
  }

  if (options.maxBytes !== undefined && stat.size > options.maxBytes) {
    throw new Error(
      `${options.label} exceeds maximum allowed size (${Math.round(options.maxBytes / (1024 * 1024))} MB).`
    );
  }

  if (options.allowedExtensions?.length) {
    const ext = path.extname(realPath).toLowerCase();
    if (!options.allowedExtensions.includes(ext)) {
      throw new Error(
        `Unsupported ${options.label} extension '${ext || "(none)"}'. Allowed: ${options.allowedExtensions.join(", ")}.`
      );
    }
  }

  if (options.allowedRoots?.length) {
    const realRoots = options.allowedRoots
      .filter((r) => fs.existsSync(r))
      .map((r) => fs.realpathSync(r));
    if (!realRoots.some((root) => isPathInside(root, realPath))) {
      throw new Error(
        `${options.label} is outside the allowed directory boundary.`
      );
    }
  }

  return {
    resolvedPath: realPath,
    size: stat.size,
    mtimeMs: stat.mtimeMs,
  };
}

/**
 * Resolves and validates a directory path safely, optionally confined by PLAY_MCP_WORKSPACE_ROOT.
 */
export function resolveSafeDirectory(rawPath: string, label = "Directory"): string {
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.includes("\0")) {
    throw new Error(`Invalid ${label.toLowerCase()} path.`);
  }

  const candidate = path.resolve(trimmed);
  if (!fs.existsSync(candidate)) {
    throw new Error(`${label} not found.`);
  }

  const realPath = fs.realpathSync(candidate);
  const stat = fs.statSync(realPath);
  if (!stat.isDirectory()) {
    throw new Error(`${label} path is not a directory.`);
  }

  const workspaceRoot = process.env.PLAY_MCP_WORKSPACE_ROOT?.trim();
  if (workspaceRoot && fs.existsSync(workspaceRoot)) {
    const realWorkspace = fs.realpathSync(workspaceRoot);
    if (!isPathInside(realWorkspace, realPath)) {
      throw new Error(`${label} must reside inside PLAY_MCP_WORKSPACE_ROOT.`);
    }
  }

  return realPath;
}

/**
 * Returns allowed directories for explicit runtime service_account_path overrides.
 */
export function getAllowedKeyDirectories(): string[] {
  const dirs: string[] = [];

  const envKey =
    process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_KEY?.trim() ||
    process.env.GOOGLE_APPLICATION_CREDENTIALS?.trim();
  if (envKey) {
    dirs.push(path.dirname(path.resolve(envKey)));
  }

  const extra = process.env.PLAY_MCP_ALLOWED_KEY_DIRS?.trim();
  if (extra) {
    for (const part of extra.split(path.delimiter)) {
      const cleaned = part.trim();
      if (cleaned) dirs.push(path.resolve(cleaned));
    }
  }

  return Array.from(new Set(dirs));
}

/**
 * Validates a Google Cloud Service Account JSON key file without leaking private key contents.
 */
export function validateServiceAccountKeyFile(
  candidatePath: string,
  enforceAllowedDirs: boolean
): ValidatedServiceAccountKey {
  const allowedRoots =
    enforceAllowedDirs && process.env.PLAY_MCP_ALLOW_ANY_KEY_PATH !== "1"
      ? getAllowedKeyDirectories()
      : undefined;

  if (
    enforceAllowedDirs &&
    process.env.PLAY_MCP_ALLOW_ANY_KEY_PATH !== "1" &&
    (!allowedRoots || allowedRoots.length === 0)
  ) {
    throw new Error(
      "Runtime service_account_path override is disabled because no baseline key directory is configured. " +
        "Set GOOGLE_PLAY_SERVICE_ACCOUNT_KEY or PLAY_MCP_ALLOWED_KEY_DIRS."
    );
  }

  const file = resolveSafeRegularFile(candidatePath, {
    label: "Service account key file",
    allowedExtensions: [".json"],
    maxBytes: MAX_KEY_FILE_BYTES,
    allowedRoots,
  });

  let parsed: unknown;
  try {
    const raw = fs.readFileSync(file.resolvedPath, "utf8");
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(
      `Service account key file '${path.basename(file.resolvedPath)}' is not valid JSON.`
    );
  }

  if (typeof parsed !== "object" || parsed === null) {
    throw new Error("Service account JSON must be an object.");
  }

  const record = parsed as Record<string, unknown>;
  if (record.type !== "service_account") {
    throw new Error(
      "Invalid credential JSON: expected \"type\": \"service_account\"."
    );
  }
  if (typeof record.client_email !== "string" || !record.client_email.includes("@")) {
    throw new Error("Invalid service account JSON: missing client_email.");
  }
  if (
    typeof record.private_key !== "string" ||
    !record.private_key.includes("BEGIN PRIVATE KEY")
  ) {
    throw new Error("Invalid service account JSON: missing valid PEM private_key.");
  }

  return {
    ...file,
    clientEmail: record.client_email,
    projectId: typeof record.project_id === "string" ? record.project_id : null,
  };
}

/**
 * Reads and validates service account credentials for GoogleAuth without keyFile deprecation warnings.
 */
export function loadValidatedServiceAccountCredentials(
  resolvedPath: string
): ServiceAccountCredentials {
  const raw = fs.readFileSync(resolvedPath, "utf8");
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  if (
    parsed.type !== "service_account" ||
    typeof parsed.client_email !== "string" ||
    typeof parsed.private_key !== "string"
  ) {
    throw new Error("Invalid service account credential payload.");
  }
  return {
    client_email: parsed.client_email,
    private_key: parsed.private_key,
    ...(typeof parsed.project_id === "string"
      ? { project_id: parsed.project_id }
      : {}),
  };
}

/**
 * Redacts tokens, PEM keys, and sensitive query parameters before returning messages to clients/logs.
 */
export function redactSensitiveText(input: string): string {
  return input
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, "[REDACTED_PRIVATE_KEY]")
    .replace(/("private_key"\s*:\s*")[^"]*(")/gi, "$1[REDACTED]$2")
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, "$1[REDACTED]")
    .replace(/\bya29\.[A-Za-z0-9_-]{10,}/g, "[REDACTED_OAUTH_TOKEN]")
    .replace(/([?&](?:access_token|key|token|client_secret)=)[^&\s]+/gi, "$1[REDACTED]");
}
