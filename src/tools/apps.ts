import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  ResponseFormatSchema,
  ServiceAccountPathSchema,
} from "../schemas/common.js";
import { formatErrorMessage } from "../services/errors.js";
import { buildErrorResponse, buildToolResponse } from "../services/formatters.js";
import { getReportingClient, withReadOnlyEdit } from "../services/playClient.js";
import { AccessibleAppSummary } from "../types.js";
import { summarizeTrack } from "./releases.js";

const ListAppsSchema = z
  .object({
    page_size: z
      .number()
      .int()
      .min(1)
      .max(100)
      .default(50)
      .describe("Maximum number of apps to request per page (1-100, default: 50)"),
    page_token: z
      .string()
      .trim()
      .min(1)
      .max(512)
      .optional()
      .describe("Pagination token returned by a previous play_list_apps call"),
    query: z
      .string()
      .trim()
      .max(100)
      .optional()
      .describe("Optional case-insensitive filter matching packageName or displayName"),
    include_tracks: z
      .boolean()
      .default(false)
      .describe(
        "If true, also fetches active release tracks for each returned app (bounded concurrency)"
      ),
    service_account_path: ServiceAccountPathSchema,
    response_format: ResponseFormatSchema,
  })
  .strict();

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;

  async function runWorker(): Promise<void> {
    while (cursor < items.length) {
      const idx = cursor++;
      const item = items[idx];
      if (item !== undefined) {
        results[idx] = await worker(item);
      }
    }
  }

  const workers = Array.from({ length: Math.min(limit, items.length) }, () =>
    runWorker()
  );
  await Promise.all(workers);
  return results;
}

export function registerAppTools(server: McpServer): void {
  server.registerTool(
    "play_list_apps",
    {
      title: "List Accessible Google Play Apps",
      description:
        "Lists Google Play Console apps accessible to the configured Service Account via Play Developer Reporting (`apps.search`), with optional filtering and active release track summaries.",
      inputSchema: ListAppsSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (params) => {
      try {
        const reporting = await getReportingClient(params.service_account_path);
        const res = await reporting.apps.search({
          pageSize: params.page_size,
          ...(params.page_token ? { pageToken: params.page_token } : {}),
        });

        let apps: AccessibleAppSummary[] = (res.data.apps ?? []).map((app) => ({
          packageName: app.packageName ?? "",
          displayName: app.displayName ?? null,
          resourceName: app.name ?? "",
        }));

        if (params.query) {
          const needle = params.query.toLowerCase();
          apps = apps.filter(
            (app) =>
              app.packageName.toLowerCase().includes(needle) ||
              (app.displayName ?? "").toLowerCase().includes(needle)
          );
        }

        if (params.include_tracks && apps.length > 0) {
          apps = await mapWithConcurrency(apps, 4, async (app) => {
            if (!app.packageName) return app;
            try {
              const tracks = await withReadOnlyEdit(
                app.packageName,
                async (publisher, editId) => {
                  const trackRes = await publisher.edits.tracks.list({
                    packageName: app.packageName,
                    editId,
                  });
                  return (trackRes.data.tracks ?? []).map(summarizeTrack);
                },
                params.service_account_path
              );
              return { ...app, tracks };
            } catch (err) {
              return {
                ...app,
                trackError: formatErrorMessage(err, app.packageName),
              };
            }
          });
        }

        const nextPageToken = res.data.nextPageToken ?? null;
        const payload = {
          count: apps.length,
          hasMore: Boolean(nextPageToken),
          nextPageToken,
          apps,
        };

        const lines = [`# Accessible Google Play Apps (${apps.length})`, ""];
        if (!apps.length) {
          lines.push(
            "_No accessible apps returned. Confirm the Service Account has View app information permission in Play Console -> Users and permissions._"
          );
        } else {
          for (const app of apps) {
            const label = app.displayName ? `**${app.displayName}**` : "**(Unnamed App)**";
            lines.push(`- ${label} (\`${app.packageName}\`)`);
            if (app.tracks?.length) {
              for (const t of app.tracks) {
                if (!t.releases.length) continue;
                const summary = t.releases
                  .map(
                    (r) =>
                      `${r.status ?? "unknown"} v=${r.versionCodes.join(",") || "?"}`
                  )
                  .join("; ");
                lines.push(`  - \`${t.track}\`: ${summary}`);
              }
            } else if (app.trackError) {
              lines.push(`  - _Tracks unavailable_: ${app.trackError}`);
            }
          }
        }

        if (nextPageToken) {
          lines.push("", `_More apps available. Pass \`page_token: "${nextPageToken}"\`._`);
        }

        return buildToolResponse(payload, lines.join("\n"), params.response_format);
      } catch (err) {
        return buildErrorResponse(formatErrorMessage(err));
      }
    }
  );
}
