export const SERVER_NAME = "play-console-mcp-server";
export const SERVER_VERSION = "1.0.0";

export const CHARACTER_LIMIT = 25_000;

export const API_TIMEOUT_MS = 30_000;
export const UPLOAD_TIMEOUT_MS = 120_000;

export const MAX_KEY_FILE_BYTES = 64 * 1024;
export const MAX_PREFLIGHT_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
export const MAX_MAPPING_BYTES = 100 * 1024 * 1024;
export const MAX_ARTIFACT_BYTES = 2 * 1024 * 1024 * 1024;

export const ANDROID_PUBLISHER_SCOPE =
  "https://www.googleapis.com/auth/androidpublisher";

export const PLAY_REPORTING_SCOPE =
  "https://www.googleapis.com/auth/playdeveloperreporting";

export const STANDARD_TRACKS = [
  "internal",
  "alpha",
  "beta",
  "production",
] as const;

export const RELEASE_STATUSES = [
  "draft",
  "inProgress",
  "halted",
  "completed",
] as const;

export const IMAGE_TYPES = [
  "featureGraphic",
  "icon",
  "phoneScreenshots",
  "sevenInchScreenshots",
  "tenInchScreenshots",
  "tvBanner",
  "tvScreenshots",
  "wearScreenshots",
] as const;

// Standard mobile new-app/update baseline, effective 2026-08-31.
// Form-factor exceptions can be audited via required_target_sdk.
export const MIN_RECOMMENDED_TARGET_SDK = 36;
export const RECOMMENDED_COMPILE_SDK = 36;
