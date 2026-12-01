import fs from "node:fs";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  IMAGE_TYPES,
  MAX_IMAGE_BYTES,
  UPLOAD_TIMEOUT_MS,
} from "../constants.js";
import {
  LanguageTagSchema,
  PackageNameSchema,
  ResponseFormatSchema,
  ServiceAccountPathSchema,
} from "../schemas/common.js";
import { formatErrorMessage } from "../services/errors.js";
import { buildErrorResponse, buildToolResponse } from "../services/formatters.js";
import { withPlayEdit, withReadOnlyEdit } from "../services/playClient.js";
import { resolveSafeRegularFile } from "../services/security.js";

const GetListingsSchema = z
  .object({
    package_name: PackageNameSchema,
    language: LanguageTagSchema.optional().describe(
      "Optional BCP-47 language tag (e.g., 'en-US'); omits to list all languages"
    ),
    service_account_path: ServiceAccountPathSchema,
    response_format: ResponseFormatSchema,
  })
  .strict();

const UpdateListingSchema = z
  .object({
    package_name: PackageNameSchema,
    language: LanguageTagSchema.describe("BCP-47 language tag to update (e.g., 'en-US')"),
    title: z.string().max(30).optional().describe("App title (max 30 characters)"),
    short_description: z
      .string()
      .max(80)
      .optional()
      .describe("Short description (max 80 characters)"),
    full_description: z
      .string()
      .max(4000)
      .optional()
      .describe("Full store description (max 4000 characters)"),
    video: z
      .string()
      .url()
      .max(512)
      .refine(
        (u) => u.startsWith("https://") || u.startsWith("http://"),
        "Video URL must use http:// or https://"
      )
      .optional()
      .describe("Optional YouTube promo video URL"),
    image_type: z
      .enum(IMAGE_TYPES)
      .optional()
      .describe("Optional image asset slot to upload alongside listing text"),
    image_path: z
      .string()
      .trim()
      .min(1)
      .max(512)
      .optional()
      .describe("Local path to PNG/JPEG image file (required if image_type is provided)"),
    dry_run: z.boolean().default(false),
    service_account_path: ServiceAccountPathSchema,
    response_format: ResponseFormatSchema,
  })
  .strict();

function inferImageMime(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".png") return "image/png";
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  throw new Error(`Unsupported image extension '${ext}'. Google Play accepts .png or .jpg/.jpeg.`);
}

export function registerListingTools(server: McpServer): void {
  server.registerTool(
    "play_get_listings",
    {
      title: "Get Google Play Store Listings",
      description:
        "Fetches localized store listing metadata (title, shortDescription, fullDescription, video) for an app.",
      inputSchema: GetListingsSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (params) => {
      try {
        const listings = await withReadOnlyEdit(
          params.package_name,
          async (publisher, editId) => {
            if (params.language) {
              const res = await publisher.edits.listings.get({
                packageName: params.package_name,
                editId,
                language: params.language,
              });
              return [res.data];
            }
            const res = await publisher.edits.listings.list({
              packageName: params.package_name,
              editId,
            });
            return res.data.listings ?? [];
          },
          params.service_account_path
        );

        const payload = {
          packageName: params.package_name,
          count: listings.length,
          listings,
        };

        const lines = [`# Store Listings: \`${params.package_name}\``, ""];
        for (const l of listings) {
          lines.push(`## ${l.language ?? "unknown"}`);
          lines.push(`- **Title**: ${l.title ?? "(empty)"}`);
          lines.push(`- **Short Description**: ${l.shortDescription ?? "(empty)"}`);
          lines.push(`- **Full Description Length**: ${l.fullDescription?.length ?? 0} chars`);
          if (l.video) lines.push(`- **Video**: ${l.video}`);
          lines.push("");
        }

        return buildToolResponse(payload, lines.join("\n"), params.response_format);
      } catch (err) {
        return buildErrorResponse(formatErrorMessage(err, params.package_name));
      }
    }
  );

  server.registerTool(
    "play_update_listing",
    {
      title: "Update Google Play Store Listing & Assets",
      description:
        "Patches localized store listing text (title, short/full description, promo video) and optionally uploads an image asset inside an atomic edit.",
      inputSchema: UpdateListingSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (params) => {
      try {
        const hasTextUpdate =
          params.title !== undefined ||
          params.short_description !== undefined ||
          params.full_description !== undefined ||
          params.video !== undefined;

        if (!hasTextUpdate && !params.image_type) {
          return buildErrorResponse(
            "Provide at least one listing field (title, short_description, full_description, video) or image_type + image_path."
          );
        }

        let resolvedImage: string | undefined;
        let imageMime: string | undefined;
        if (params.image_type || params.image_path) {
          if (!params.image_type || !params.image_path) {
            return buildErrorResponse(
              "Both image_type and image_path must be provided together."
            );
          }
          const imageFile = resolveSafeRegularFile(params.image_path, {
            label: "Listing image",
            allowedExtensions: [".png", ".jpg", ".jpeg"],
            maxBytes: MAX_IMAGE_BYTES,
          });
          resolvedImage = imageFile.resolvedPath;
          imageMime = inferImageMime(resolvedImage);
        }

        const outcome = await withPlayEdit(
          params.package_name,
          async (publisher, editId) => {
            let listingData = null;
            if (hasTextUpdate) {
              const patchRes = await publisher.edits.listings.patch({
                packageName: params.package_name,
                editId,
                language: params.language,
                requestBody: {
                  language: params.language,
                  ...(params.title !== undefined ? { title: params.title } : {}),
                  ...(params.short_description !== undefined
                    ? { shortDescription: params.short_description }
                    : {}),
                  ...(params.full_description !== undefined
                    ? { fullDescription: params.full_description }
                    : {}),
                  ...(params.video !== undefined ? { video: params.video } : {}),
                },
              });
              listingData = patchRes.data;
            }

            let uploadedImage = null;
            if (params.image_type && resolvedImage && imageMime) {
              const imgRes = await publisher.edits.images.upload(
                {
                  packageName: params.package_name,
                  editId,
                  language: params.language,
                  imageType: params.image_type,
                  media: {
                    mimeType: imageMime,
                    body: fs.createReadStream(resolvedImage),
                  },
                },
                { timeout: UPLOAD_TIMEOUT_MS }
              );
              uploadedImage = imgRes.data.image ?? null;
            }

            return { listing: listingData, uploadedImage };
          },
          {
            dryRun: params.dry_run,
            serviceAccountPath: params.service_account_path,
          }
        );

        const payload = {
          packageName: params.package_name,
          language: params.language,
          committed: outcome.committed,
          ...outcome.result,
        };

        const md = [
          `# Listing Updated ${outcome.committed ? "" : "(Dry Run)"}`,
          `- **App**: \`${params.package_name}\``,
          `- **Language**: \`${params.language}\``,
          `- **Text Updated**: ${hasTextUpdate ? "Yes" : "No"}`,
          `- **Image Uploaded**: ${params.image_type ?? "No"}`,
        ].join("\n");

        return buildToolResponse(payload, md, params.response_format);
      } catch (err) {
        return buildErrorResponse(formatErrorMessage(err, params.package_name));
      }
    }
  );
}
