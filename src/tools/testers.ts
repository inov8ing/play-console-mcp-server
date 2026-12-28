import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  PackageNameSchema,
  ResponseFormatSchema,
  ServiceAccountPathSchema,
  TrackNameSchema,
} from "../schemas/common.js";
import { formatErrorMessage } from "../services/errors.js";
import { buildErrorResponse, buildToolResponse } from "../services/formatters.js";
import { withPlayEdit, withReadOnlyEdit } from "../services/playClient.js";

const GetTestersSchema = z
  .object({
    package_name: PackageNameSchema,
    track: TrackNameSchema.default("alpha").describe(
      "Closed or open testing track name (e.g., 'alpha', 'beta', or custom closed track)"
    ),
    service_account_path: ServiceAccountPathSchema,
    response_format: ResponseFormatSchema,
  })
  .strict();

const UpdateTestersSchema = z
  .object({
    package_name: PackageNameSchema,
    track: TrackNameSchema.default("alpha").describe(
      "Closed testing track name (e.g., 'alpha' or custom closed track)"
    ),
    google_groups: z
      .array(
        z
          .string()
          .trim()
          .max(254)
          .email("Each tester entry must be a valid Google Group email")
      )
      .max(200)
      .describe("List of Google Group email addresses to grant tester access on this track"),
    mode: z
      .enum(["replace", "add", "remove"])
      .default("add")
      .describe(
        "'add' appends groups to existing testers, 'remove' removes them, 'replace' overwrites the list"
      ),
    dry_run: z.boolean().default(false),
    service_account_path: ServiceAccountPathSchema,
    response_format: ResponseFormatSchema,
  })
  .strict();

export function registerTesterTools(server: McpServer): void {
  server.registerTool(
    "play_get_closed_testers",
    {
      title: "Get Closed Testing Track Testers",
      description:
        "Retrieves Google Groups assigned to a testing track. These are access configuration, not opted-in tester counts, continuous test days, or production-access approval; verify those separately in Play Console.",
      inputSchema: GetTestersSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (params) => {
      try {
        const googleGroups = await withReadOnlyEdit(
          params.package_name,
          async (publisher, editId) => {
            const res = await publisher.edits.testers.get({
              packageName: params.package_name,
              editId,
              track: params.track,
            });
            return res.data.googleGroups ?? [];
          },
          params.service_account_path
        );

        const payload = {
          packageName: params.package_name,
          track: params.track,
          googleGroups,
        };

        const md = [
          `# Closed Testers: \`${params.package_name}\` (\`${params.track}\`)`,
          googleGroups.length
            ? googleGroups.map((g) => `- \`${g}\``).join("\n")
            : "_No Google Groups assigned to this track._",
        ].join("\n\n");

        return buildToolResponse(payload, md, params.response_format);
      } catch (err) {
        return buildErrorResponse(formatErrorMessage(err, params.package_name));
      }
    }
  );

  server.registerTool(
    "play_manage_closed_testers",
    {
      title: "Update Closed Testing Track Testers",
      description:
        "Adds, removes, or replaces Google Group tester lists on a Play Console closed testing track (`edits.testers`). Note: Individual email-list management and the 12-tester/14-day production access form remain Play Console UI actions.",
      inputSchema: UpdateTestersSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (params) => {
      try {
        const outcome = await withPlayEdit(
          params.package_name,
          async (publisher, editId) => {
            const currentRes = await publisher.edits.testers.get({
              packageName: params.package_name,
              editId,
              track: params.track,
            });
            const existing = new Set(
              (currentRes.data.googleGroups ?? []).map((g) => g.toLowerCase())
            );

            let nextGroups: string[];
            if (params.mode === "replace") {
              nextGroups = Array.from(
                new Set(params.google_groups.map((g) => g.toLowerCase()))
              );
            } else if (params.mode === "add") {
              for (const g of params.google_groups) {
                existing.add(g.toLowerCase());
              }
              nextGroups = Array.from(existing);
            } else {
              for (const g of params.google_groups) {
                existing.delete(g.toLowerCase());
              }
              nextGroups = Array.from(existing);
            }

            const updateRes = await publisher.edits.testers.update({
              packageName: params.package_name,
              editId,
              track: params.track,
              requestBody: {
                googleGroups: nextGroups,
              },
            });

            return updateRes.data.googleGroups ?? nextGroups;
          },
          {
            dryRun: params.dry_run,
            serviceAccountPath: params.service_account_path,
          }
        );

        const payload = {
          packageName: params.package_name,
          track: params.track,
          mode: params.mode,
          committed: outcome.committed,
          googleGroups: outcome.result,
        };

        const md = [
          `# Closed Testers Updated ${outcome.committed ? "" : "(Dry Run)"}`,
          `- **App**: \`${params.package_name}\``,
          `- **Track**: \`${params.track}\``,
          `- **Mode**: \`${params.mode}\``,
          `- **Assigned Google Groups (${outcome.result.length})**:`,
          ...outcome.result.map((g) => `  - \`${g}\``),
        ].join("\n");

        return buildToolResponse(payload, md, params.response_format);
      } catch (err) {
        return buildErrorResponse(formatErrorMessage(err, params.package_name));
      }
    }
  );
}
