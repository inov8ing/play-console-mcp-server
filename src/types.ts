export enum ResponseFormat {
  MARKDOWN = "markdown",
  JSON = "json",
}

export interface ToolResponse<T extends Record<string, unknown>> {
  [key: string]: unknown;
  content: Array<{ type: "text"; text: string }>;
  structuredContent?: T;
  isError?: boolean;
}

export interface AccessibleAppSummary {
  packageName: string;
  displayName: string | null;
  resourceName: string;
  tracks?: TrackSummary[];
  trackError?: string;
}

export interface TrackReleaseSummary {
  name?: string | null;
  status?: string | null;
  versionCodes: string[];
  userFraction?: number | null;
  releaseNotesCount: number;
}

export interface TrackSummary {
  track: string;
  releases: TrackReleaseSummary[];
}

export interface PreflightFinding {
  severity: "error" | "warning" | "info";
  rule: string;
  message: string;
  file?: string;
  recommendation: string;
}

export interface PreflightAuditReport extends Record<string, unknown> {
  projectPath: string;
  projectType: "android-gradle" | "flutter" | "unknown";
  packageName?: string;
  versionCode?: number;
  versionName?: string;
  compileSdk?: number;
  targetSdk?: number;
  minSdk?: number;
  requiredTargetSdk: number;
  permissions: string[];
  passed: boolean;
  errorCount: number;
  warningCount: number;
  findings: PreflightFinding[];
}
