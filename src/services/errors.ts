import { z } from "zod";
import { redactSensitiveText } from "./security.js";

interface GoogleApiErrorShape {
  code?: number | string;
  status?: number;
  message?: string;
  errors?: Array<{ message?: string; reason?: string }>;
  response?: {
    status?: number;
    data?: {
      error?: {
        code?: number;
        message?: string;
        status?: string;
        errors?: Array<{ message?: string; reason?: string }>;
      };
    };
  };
}

function isGoogleApiError(error: unknown): error is GoogleApiErrorShape {
  return typeof error === "object" && error !== null;
}

/**
 * Formats API, validation, and filesystem errors into safe, actionable MCP tool messages.
 */
export function formatErrorMessage(error: unknown, packageName?: string): string {
  if (error instanceof z.ZodError) {
    const details = error.issues
      .map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`)
      .join("; ");
    return redactSensitiveText(`Validation error: ${details}`);
  }

  if (isGoogleApiError(error)) {
    const apiErr = error.response?.data?.error;
    const status = apiErr?.code ?? error.response?.status ?? error.status;
    const errCode = typeof error.code === "string" ? error.code : undefined;
    const rawMessage = redactSensitiveText(
      apiErr?.message ??
        (error instanceof Error ? error.message : error.message) ??
        "Unknown Google API error"
    );

    if (errCode === "ECONNABORTED" || errCode === "ETIMEDOUT") {
      return "Request timed out while contacting Google Play APIs. Retry the operation.";
    }
    if (status === 401) {
      return `Authentication failed (401): ${rawMessage}. Verify your Service Account JSON key is valid and not revoked.`;
    }
    if (status === 403) {
      return (
        `Permission denied (403): ${rawMessage}. ` +
        "Ensure Google Play Android Developer API & Play Developer Reporting API are enabled in Google Cloud, " +
        "and invite your Service Account email in Google Play Console -> Users and permissions."
      );
    }
    if (status === 404) {
      const pkgHint = packageName
        ? ` For '${packageName}', note that Google Play requires creating the app and manually uploading the very first AAB/APK in Play Console UI before the API can access it.`
        : "";
      return `Resource not found (404): ${rawMessage}.${pkgHint}`;
    }
    if (status === 409 || status === 412) {
      return `Edit conflict (${status}): ${rawMessage}. Another edit was committed concurrently; retry the operation.`;
    }
    if (status === 400) {
      return (
        `Bad request (400): ${rawMessage}. ` +
        "Common causes: duplicate versionCode, missing required store listing/content declarations, or closed-testing 12-tester/14-day gate not yet cleared."
      );
    }
    if (status === 429) {
      return `Rate limit exceeded (429): ${rawMessage}. Wait briefly and retry.`;
    }
    if (typeof status === "number") {
      return `Google Play API error (${status}): ${rawMessage}`;
    }
    if (rawMessage) {
      return `Error: ${rawMessage}`;
    }
  }

  if (error instanceof Error) {
    return `Error: ${redactSensitiveText(error.message)}`;
  }
  return `Error: ${redactSensitiveText(String(error))}`;
}
