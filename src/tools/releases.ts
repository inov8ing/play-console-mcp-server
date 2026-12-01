import fs from "node:fs";
import type { androidpublisher_v3 } from "@googleapis/androidpublisher";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  MAX_ARTIFACT_BYTES,
  MAX_MAPPING_BYTES,
  RELEASE_STATUSES,
  UPLOAD_TIMEOUT_MS,
} from "../constants.js";
import {
  PackageNameSchema,
  ReleaseNoteSchema,
  ResponseFormatSchema,
  ServiceAccountPathSchema,
  TrackNameSchema,
} from "../schemas/common.js";
import { formatErrorMessage } from "../services/errors.js";
import { buildErrorResponse, buildToolResponse } from "../services/formatters.js";
import { withPlayEdit, withReadOnlyEdit } from "../services/playClient.js";
import { resolveSafeRegularFile } from "../services/security.js";
import { TrackSummary } from "../types.js";

const GetAppStatusSchema = z
  .object({
    package_name: PackageNameSchema,
    track: TrackNameSchema.optional().describe(
      "Optional specific track to inspect; omits to list all tracks"
    ),
    service_account_path: ServiceAccountPathSchema,
    response_format: ResponseFormatSchema,
  })
  .strict();

const ReleaseBuildSchema = z
  .object({
    package_name: PackageNameSchema,
    artifact_path: z
      .string()
      .trim()
      .min(1)
      .max(512)
      .describe("Absolute or relative path to the .aab or .apk file to upload"),
    track: TrackNameSchema.default("internal"),
    status: z
      .enum(RELEASE_STATUSES)
      .default("completed")
      .describe("Release status: 'draft', 'inProgress', 'halted', or 'completed'"),
    release_name: z
      .string()
      .trim()
      .max(100)
      .optional()
      .describe("Optional human-readable release name (e.g., '1.4.2 (42)')"),
    user_fraction: z
      .number()
      .min(0.001)
      .max(1)
      .optional()
      .describe(
        "Staged rollout fraction (0.001 to 1.0). Required when status is 'inProgress'."
      ),
    mapping_file_path: z
      .string()
      .trim()
      .min(1)
      .max(512)
      .optional()
      .describe("Optional path to ProGuard/R8 mapping.txt file for deobfuscation"),
    release_notes: z
      .array(ReleaseNoteSchema)
      .max(50)
      .optional()
      .describe("Optional localized 'What's new' release notes"),
    dry_run: z
      .boolean()
      .default(false)
      .describe(
        "If true, uploads & validates the edit via Google Play API but abandons instead of committing"
      ),
    service_account_path: ServiceAccountPathSchema,
    response_format: ResponseFormatSchema,
  })
  .strict();

const PromoteReleaseSchema = z
  .object({
    package_name: PackageNameSchema,
    from_track: TrackNameSchema.describe("Source track containing the release"),
    to_track: TrackNameSchema.describe("Target track to promote the release to"),
    version_code: z
      .number()
      .int()
      .positive()
      .optional()
      .describe(
        "Specific versionCode to promote. If omitted, promotes the newest release from from_track."
      ),
    status: z
      .enum(RELEASE_STATUSES)
      .default("completed")
      .describe("Target release status on to_track"),
    user_fraction: z
      .number()
      .min(0.001)
      .max(1)
      .optional()
      .describe("Staged rollout fraction when status is 'inProgress'"),
    release_notes: z
      .array(ReleaseNoteSchema)
      .max(50)
      .optional()
      .describe("Optional release notes override; preserves source notes if omitted"),
    dry_run: z.boolean().default(false),
    service_account_path: ServiceAccountPathSchema,
    response_format: ResponseFormatSchema,
  })
  .strict();

export function summarizeTrack(track: androidpublisher_v3.Schema$Track): TrackSummary {
  return {
    track: track.track ?? "unknown",
    releases: (track.releases ?? []).map((r) => ({
      name: r.name ?? null,
      status: r.status ?? null,
      versionCodes: (r.versionCodes ?? []).map(String),
      userFraction: r.userFraction ?? null,
      releaseNotesCount: r.releaseNotes?.length ?? 0,
    })),
  };
}

function formatTrackMarkdown(packageName: string, tracks: TrackSummary[]): string {
  const lines = [`# Play Console Tracks: \`${packageName}\``, ""];
  if (!tracks.length) {
    lines.push("No tracks returned for this app.");
    return lines.join("\n");
  }

  for (const t of tracks) {
    lines.push(`## Track: \`${t.track}\``);
    if (!t.releases.length) {
      lines.push("- _No releases on this track_");
    } else {
      for (const r of t.releases) {
        const codes = r.versionCodes.length ? r.versionCodes.join(", ") : "none";
        const rollout =
          r.userFraction !== null && r.userFraction !== undefined
            ? ` | Rollout: ${(r.userFraction * 100).toFixed(1)}%`
            : "";
        const label = r.name ? ` (${r.name})` : "";
        lines.push(
          `- **${r.status ?? "unknown"}**${label} — versionCodes: \`${codes}\`${rollout}`
        );
      }
    }
    lines.push("");
  }
  return lines.join("\n");
}

export function registerReleaseTools(server: McpServer): void {
  server.registerTool(
    "play_get_app_status",
    {
      title: "Get Google Play App Tracks & Release Status",
      description:
        "Inspect active releases, version codes, statuses, and staged rollout percentages across Google Play tracks (internal, closed/alpha, beta, production).",
      inputSchema: GetAppStatusSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (params) => {
      try {
        const tracks = await withReadOnlyEdit(
          params.package_name,
          async (publisher, editId) => {
            if (params.track) {
              const res = await publisher.edits.tracks.get({
                packageName: params.package_name,
                editId,
                track: params.track,
              });
              return [summarizeTrack(res.data)];
            }
            const res = await publisher.edits.tracks.list({
              packageName: params.package_name,
              editId,
            });
            return (res.data.tracks ?? []).map(summarizeTrack);
          },
          params.service_account_path
        );

        const payload = {
          packageName: params.package_name,
          tracks,
        };
        return buildToolResponse(
          payload,
          formatTrackMarkdown(params.package_name, tracks),
          params.response_format
        );
      } catch (err) {
        return buildErrorResponse(formatErrorMessage(err, params.package_name));
      }
    }
  );

  server.registerTool(
    "play_release_build",
    {
      title: "Upload & Release App Build to Google Play",
      description:
        "Atomically opens a Play Console edit, uploads an .aab (or .apk) and optional ProGuard mapping file, assigns it to a release track, and commits or validates (dry_run).",
      inputSchema: ReleaseBuildSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (params) => {
      try {
        const artifactFile = resolveSafeRegularFile(params.artifact_path, {
          label: "Build artifact",
          allowedExtensions: [".aab", ".apk"],
          maxBytes: MAX_ARTIFACT_BYTES,
        });
        const isBundle = artifactFile.resolvedPath.toLowerCase().endsWith(".aab");

        if (params.status === "inProgress" && params.user_fraction === undefined) {
          return buildErrorResponse(
            "user_fraction (between 0.001 and 1.0) is required when status is 'inProgress'."
          );
        }

        const mappingFile = params.mapping_file_path
          ? resolveSafeRegularFile(params.mapping_file_path, {
              label: "Mapping file",
              allowedExtensions: [".txt", ".map"],
              maxBytes: MAX_MAPPING_BYTES,
            })
          : undefined;

        const outcome = await withPlayEdit(
          params.package_name,
          async (publisher, editId) => {
            let versionCode: number | null | undefined;

            if (isBundle) {
              const uploadRes = await publisher.edits.bundles.upload(
                {
                  packageName: params.package_name,
                  editId,
                  media: {
                    mimeType: "application/octet-stream",
                    body: fs.createReadStream(artifactFile.resolvedPath),
                  },
                },
                { timeout: UPLOAD_TIMEOUT_MS }
              );
              versionCode = uploadRes.data.versionCode;
            } else {
              const uploadRes = await publisher.edits.apks.upload(
                {
                  packageName: params.package_name,
                  editId,
                  media: {
                    mimeType: "application/vnd.android.package-archive",
                    body: fs.createReadStream(artifactFile.resolvedPath),
                  },
                },
                { timeout: UPLOAD_TIMEOUT_MS }
              );
              versionCode = uploadRes.data.versionCode;
            }

            if (!versionCode) {
              throw new Error("Upload succeeded but Google Play returned no versionCode.");
            }

            let mappingUploaded = false;
            if (mappingFile) {
              await publisher.edits.deobfuscationfiles.upload(
                {
                  packageName: params.package_name,
                  editId,
                  apkVersionCode: versionCode,
                  deobfuscationFileType: "proguard",
                  media: {
                    mimeType: "application/octet-stream",
                    body: fs.createReadStream(mappingFile.resolvedPath),
                  },
                },
                { timeout: UPLOAD_TIMEOUT_MS }
              );
              mappingUploaded = true;
            }

            const release: androidpublisher_v3.Schema$TrackRelease = {
              versionCodes: [String(versionCode)],
              status: params.status,
              ...(params.release_name ? { name: params.release_name } : {}),
              ...(params.status === "inProgress" && params.user_fraction !== undefined
                ? { userFraction: params.user_fraction }
                : {}),
              ...(params.release_notes?.length
                ? { releaseNotes: params.release_notes }
                : {}),
            };

            const trackRes = await publisher.edits.tracks.update({
              packageName: params.package_name,
              editId,
              track: params.track,
              requestBody: {
                track: params.track,
                releases: [release],
              },
            });

            return {
              versionCode,
              artifactType: isBundle ? "bundle" : "apk",
              mappingUploaded,
              track: summarizeTrack(trackRes.data),
            };
          },
          {
            dryRun: params.dry_run,
            serviceAccountPath: params.service_account_path,
          }
        );

        const payload = {
          packageName: params.package_name,
          editId: outcome.editId,
          committed: outcome.committed,
          validated: outcome.validated,
          ...outcome.result,
        };

        const modeLabel = outcome.committed ? "Committed Live" : "Validated Only (Dry Run)";
        const md = [
          `# Release ${modeLabel}: \`${params.package_name}\``,
          `- **Track**: \`${params.track}\``,
          `- **Version Code**: \`${outcome.result.versionCode}\` (${outcome.result.artifactType})`,
          `- **Status**: \`${params.status}\``,
          `- **Mapping Uploaded**: ${outcome.result.mappingUploaded ? "Yes" : "No"}`,
          `- **Edit ID**: \`${outcome.editId}\``,
        ].join("\n");

        return buildToolResponse(payload, md, params.response_format);
      } catch (err) {
        return buildErrorResponse(formatErrorMessage(err, params.package_name));
      }
    }
  );

  server.registerTool(
    "play_promote_release",
    {
      title: "Promote or Update Rollout Across Tracks",
      description:
        "Promotes an existing versionCode from one Play track to another (e.g. internal -> closed -> production) or updates an inProgress rollout fraction.",
      inputSchema: PromoteReleaseSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (params) => {
      try {
        if (params.status === "inProgress" && params.user_fraction === undefined) {
          return buildErrorResponse(
            "user_fraction (0.001 - 1.0) is required when status is 'inProgress'."
          );
        }

        const outcome = await withPlayEdit(
          params.package_name,
          async (publisher, editId) => {
            const sourceRes = await publisher.edits.tracks.get({
              packageName: params.package_name,
              editId,
              track: params.from_track,
            });

            const releases = sourceRes.data.releases ?? [];
            if (!releases.length) {
              throw new Error(`Source track '${params.from_track}' has no releases.`);
            }

            const targetRelease = params.version_code
              ? releases.find((r) =>
                  (r.versionCodes ?? []).includes(String(params.version_code))
                )
              : releases[0];

            if (!targetRelease || !targetRelease.versionCodes?.length) {
              throw new Error(
                `Could not find matching release${
                  params.version_code ? ` for versionCode ${params.version_code}` : ""
                } on track '${params.from_track}'.`
              );
            }

            const promotedRelease: androidpublisher_v3.Schema$TrackRelease = {
              versionCodes: targetRelease.versionCodes,
              status: params.status,
              ...(targetRelease.name ? { name: targetRelease.name } : {}),
              ...(params.status === "inProgress" && params.user_fraction !== undefined
                ? { userFraction: params.user_fraction }
                : {}),
              ...(params.release_notes?.length
                ? { releaseNotes: params.release_notes }
                : targetRelease.releaseNotes?.length
                  ? { releaseNotes: targetRelease.releaseNotes }
                  : {}),
            };

            const updateRes = await publisher.edits.tracks.update({
              packageName: params.package_name,
              editId,
              track: params.to_track,
              requestBody: {
                track: params.to_track,
                releases: [promotedRelease],
              },
            });

            return {
              fromTrack: params.from_track,
              toTrack: params.to_track,
              versionCodes: promotedRelease.versionCodes ?? [],
              track: summarizeTrack(updateRes.data),
            };
          },
          {
            dryRun: params.dry_run,
            serviceAccountPath: params.service_account_path,
          }
        );

        const payload = {
          packageName: params.package_name,
          committed: outcome.committed,
          ...outcome.result,
        };

        const md = [
          `# Track Promotion ${outcome.committed ? "Committed" : "(Dry Run)"}`,
          `- **App**: \`${params.package_name}\``,
          `- **From**: \`${params.from_track}\` -> **To**: \`${params.to_track}\``,
          `- **Version Codes**: \`${outcome.result.versionCodes.join(", ")}\``,
          `- **Status**: \`${params.status}\``,
        ].join("\n");

        return buildToolResponse(payload, md, params.response_format);
      } catch (err) {
        return buildErrorResponse(formatErrorMessage(err, params.package_name));
      }
    }
  );
}
