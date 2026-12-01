import { z } from "zod";
import { ResponseFormat } from "../types.js";

export const PackageNameSchema = z
  .string()
  .trim()
  .min(3, "Package name must be at least 3 characters")
  .max(150, "Package name must be 150 characters or fewer")
  .regex(
    /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z0-9_]+)+$/,
    "Must be a valid Android applicationId (e.g., com.example.myapp)"
  )
  .describe("Android application package name (e.g., com.example.myapp)");

export const TrackNameSchema = z
  .string()
  .trim()
  .min(1, "Track name is required")
  .max(64, "Track name must be 64 characters or fewer")
  .regex(
    /^[a-zA-Z0-9._-]+$/,
    "Track name may only contain letters, digits, dots, underscores, or hyphens"
  )
  .describe(
    "Release track name: 'internal', 'alpha', 'beta', 'production', or custom closed track"
  );

export const LanguageTagSchema = z
  .string()
  .trim()
  .min(2, "Language tag must be at least 2 characters")
  .max(35, "Language tag must be 35 characters or fewer")
  .regex(
    /^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/,
    "Must be a valid BCP-47 language tag (e.g., 'en-US', 'ur', 'hi-IN')"
  );

export const ReviewIdSchema = z
  .string()
  .trim()
  .min(1, "Review ID is required")
  .max(128, "Review ID must be 128 characters or fewer")
  .regex(
    /^[a-zA-Z0-9._:-]+$/,
    "Review ID contains invalid characters"
  );

export const ServiceAccountPathSchema = z
  .string()
  .trim()
  .min(1)
  .max(512)
  .optional()
  .describe(
    "Optional path to a Service Account JSON key inside allowed key directories. Defaults to GOOGLE_PLAY_SERVICE_ACCOUNT_KEY."
  );

export const ResponseFormatSchema = z
  .enum([ResponseFormat.MARKDOWN, ResponseFormat.JSON])
  .default(ResponseFormat.MARKDOWN)
  .describe("Output format: 'markdown' or 'json'");

export const ReleaseNoteSchema = z
  .object({
    language: LanguageTagSchema.describe("BCP-47 language tag (e.g., 'en-US', 'ur')"),
    text: z
      .string()
      .min(1)
      .max(500, "Release notes must be 500 characters or fewer")
      .describe("Localized release notes text (max 500 chars)"),
  })
  .strict();
