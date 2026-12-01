import type { androidpublisher_v3 } from "@googleapis/androidpublisher";
import type { playdeveloperreporting_v1beta1 } from "@googleapis/playdeveloperreporting";
import {
  ANDROID_PUBLISHER_SCOPE,
  API_TIMEOUT_MS,
  PLAY_REPORTING_SCOPE,
} from "../constants.js";
import {
  loadValidatedServiceAccountCredentials,
  validateServiceAccountKeyFile,
  type ValidatedServiceAccountKey,
} from "./security.js";

export type PublisherClient = androidpublisher_v3.Androidpublisher;
export type ReportingClient = playdeveloperreporting_v1beta1.Playdeveloperreporting;

export interface EditOptions {
  dryRun?: boolean;
  serviceAccountPath?: string;
}

export interface EditOutcome<T> {
  result: T;
  editId: string;
  committed: boolean;
  validated: boolean;
}

interface CachedClientEntry {
  cacheKey: string;
  mtimeMs: number;
  size: number;
  clientEmail: string;
  projectId: string | null;
  authClient?: Promise<InstanceType<typeof import("@googleapis/androidpublisher").auth.JWT>>;
  publisher?: Promise<PublisherClient>;
  reporting?: Promise<ReportingClient>;
}

const MAX_CACHE_ENTRIES = 8;
const clientCache = new Map<string, CachedClientEntry>();

let publisherModPromise: Promise<typeof import("@googleapis/androidpublisher")> | null =
  null;
let reportingModPromise:
  | Promise<typeof import("@googleapis/playdeveloperreporting")>
  | null = null;

function loadPublisherModule(): Promise<typeof import("@googleapis/androidpublisher")> {
  if (!publisherModPromise) {
    publisherModPromise = import("@googleapis/androidpublisher");
  }
  return publisherModPromise;
}

function loadReportingModule(): Promise<
  typeof import("@googleapis/playdeveloperreporting")
> {
  if (!reportingModPromise) {
    reportingModPromise = import("@googleapis/playdeveloperreporting");
  }
  return reportingModPromise;
}

/**
 * Resolves and validates the Google Cloud Service Account JSON key file.
 */
export function resolveAndValidateServiceAccount(
  explicitPath?: string
): ValidatedServiceAccountKey {
  const explicit = explicitPath?.trim();
  if (explicit) {
    return validateServiceAccountKeyFile(explicit, true);
  }

  const envCandidate =
    process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_KEY?.trim() ||
    process.env.GOOGLE_APPLICATION_CREDENTIALS?.trim();

  if (!envCandidate) {
    throw new Error(
      "Missing Google Cloud Service Account credentials. " +
        "Set GOOGLE_PLAY_SERVICE_ACCOUNT_KEY or GOOGLE_APPLICATION_CREDENTIALS, or run the one-click setup installer."
    );
  }

  return validateServiceAccountKeyFile(envCandidate, false);
}

function getOrCreateCacheEntry(explicitPath?: string): CachedClientEntry {
  const keyInfo = resolveAndValidateServiceAccount(explicitPath);
  const existing = clientCache.get(keyInfo.resolvedPath);

  if (
    existing &&
    existing.mtimeMs === keyInfo.mtimeMs &&
    existing.size === keyInfo.size
  ) {
    clientCache.delete(keyInfo.resolvedPath);
    clientCache.set(keyInfo.resolvedPath, existing);
    return existing;
  }

  if (clientCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = clientCache.keys().next().value;
    if (oldestKey) clientCache.delete(oldestKey);
  }

  const fresh: CachedClientEntry = {
    cacheKey: keyInfo.resolvedPath,
    mtimeMs: keyInfo.mtimeMs,
    size: keyInfo.size,
    clientEmail: keyInfo.clientEmail,
    projectId: keyInfo.projectId,
  };
  clientCache.set(keyInfo.resolvedPath, fresh);
  return fresh;
}

function getSharedAuthClient(
  entry: CachedClientEntry,
  authFactory: (typeof import("@googleapis/androidpublisher"))["auth"] | (typeof import("@googleapis/playdeveloperreporting"))["auth"]
) {
  if (!entry.authClient) {
    entry.authClient = Promise.resolve().then(() => {
      const credentials = loadValidatedServiceAccountCredentials(entry.cacheKey);
      return new authFactory.JWT({
        email: credentials.client_email,
        key: credentials.private_key,
        scopes: [ANDROID_PUBLISHER_SCOPE, PLAY_REPORTING_SCOPE],
      });
    }).catch((err) => {
      entry.authClient = undefined;
      throw err;
    });
  }
  return entry.authClient;
}

/**
 * Returns a cached, lazy-loaded Android Publisher API v3 client.
 */
export async function getPublisherClient(
  serviceAccountPath?: string
): Promise<PublisherClient> {
  const entry = getOrCreateCacheEntry(serviceAccountPath);
  if (!entry.publisher) {
    entry.publisher = (async () => {
      const mod = await loadPublisherModule();
      const auth = await getSharedAuthClient(entry, mod.auth);
      return mod.androidpublisher({
        version: "v3",
        auth,
        timeout: API_TIMEOUT_MS,
        retry: true,
        retryConfig: { retry: 2 },
      });
    })().catch((err) => {
      entry.publisher = undefined;
      throw err;
    });
  }
  return entry.publisher;
}

/**
 * Returns a cached, lazy-loaded Play Developer Reporting API v1beta1 client.
 */
export async function getReportingClient(
  serviceAccountPath?: string
): Promise<ReportingClient> {
  const entry = getOrCreateCacheEntry(serviceAccountPath);
  if (!entry.reporting) {
    entry.reporting = (async () => {
      const mod = await loadReportingModule();
      const auth = await getSharedAuthClient(entry, mod.auth);
      return mod.playdeveloperreporting({
        version: "v1beta1",
        auth,
        timeout: API_TIMEOUT_MS,
        retry: true,
        retryConfig: { retry: 2 },
      });
    })().catch((err) => {
      entry.reporting = undefined;
      throw err;
    });
  }
  return entry.reporting;
}

/**
 * Clears cached Google API clients (useful for testing or key rotation).
 */
export function clearClientCache(): void {
  clientCache.clear();
}

/**
 * Executes an operation inside a transactional Play Console Edit session.
 * Automatically commits (or validates & deletes in dry-run mode) and cleans up on errors.
 */
export async function withPlayEdit<T>(
  packageName: string,
  operation: (publisher: PublisherClient, editId: string) => Promise<T>,
  options: EditOptions = {}
): Promise<EditOutcome<T>> {
  const publisher = await getPublisherClient(options.serviceAccountPath);

  const insertRes = await publisher.edits.insert({
    packageName,
    requestBody: {},
  });

  const editId = insertRes.data.id;
  if (!editId) {
    throw new Error("Google Play API did not return an edit ID.");
  }

  try {
    const result = await operation(publisher, editId);

    if (options.dryRun) {
      await publisher.edits.validate({ packageName, editId });
      await publisher.edits.delete({ packageName, editId });
      return { result, editId, committed: false, validated: true };
    }

    await publisher.edits.commit({ packageName, editId });
    return { result, editId, committed: true, validated: true };
  } catch (err) {
    try {
      await publisher.edits.delete({ packageName, editId });
    } catch {
      // Best-effort cleanup of abandoned edit; preserve original error.
    }
    throw err;
  }
}

/**
 * Executes a read-only operation inside a temporary Play Edit and deletes it afterwards.
 */
export async function withReadOnlyEdit<T>(
  packageName: string,
  operation: (publisher: PublisherClient, editId: string) => Promise<T>,
  serviceAccountPath?: string
): Promise<T> {
  const publisher = await getPublisherClient(serviceAccountPath);

  const insertRes = await publisher.edits.insert({
    packageName,
    requestBody: {},
  });
  const editId = insertRes.data.id;
  if (!editId) {
    throw new Error("Google Play API did not return an edit ID.");
  }

  try {
    return await operation(publisher, editId);
  } finally {
    try {
      await publisher.edits.delete({ packageName, editId });
    } catch {
      // Best-effort cleanup.
    }
  }
}
