import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  LanguageTagSchema,
  PackageNameSchema,
  ResponseFormatSchema,
  ReviewIdSchema,
  ServiceAccountPathSchema,
} from "../schemas/common.js";
import { formatErrorMessage } from "../services/errors.js";
import { buildErrorResponse, buildToolResponse } from "../services/formatters.js";
import { getPublisherClient, getReportingClient } from "../services/playClient.js";

const CheckVitalsSchema = z
  .object({
    package_name: PackageNameSchema,
    days_back: z
      .number()
      .int()
      .min(1)
      .max(30)
      .default(7)
      .describe("Number of recent days to query for crash/ANR metrics (default: 7)"),
    service_account_path: ServiceAccountPathSchema,
    response_format: ResponseFormatSchema,
  })
  .strict();

const ListReviewsSchema = z
  .object({
    package_name: PackageNameSchema,
    max_results: z
      .number()
      .int()
      .min(1)
      .max(100)
      .default(20)
      .describe("Maximum number of recent reviews to return (1-100)"),
    page_token: z
      .string()
      .trim()
      .min(1)
      .max(512)
      .optional()
      .describe("Optional pagination token from a previous play_list_reviews call"),
    translation_language: LanguageTagSchema.optional().describe(
      "Optional target language tag for translated review text (e.g., 'en')"
    ),
    service_account_path: ServiceAccountPathSchema,
    response_format: ResponseFormatSchema,
  })
  .strict();

const ReplyReviewSchema = z
  .object({
    package_name: PackageNameSchema,
    review_id: ReviewIdSchema.describe("Review ID returned by play_list_reviews"),
    reply_text: z
      .string()
      .trim()
      .min(1)
      .max(350, "Developer replies on Google Play are limited to 350 characters")
      .describe("Public developer reply text (max 350 chars)"),
    service_account_path: ServiceAccountPathSchema,
    response_format: ResponseFormatSchema,
  })
  .strict();

function toUtcDateParts(date: Date): { year: number; month: number; day: number } {
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
  };
}

export function registerVitalsAndReviewTools(server: McpServer): void {
  server.registerTool(
    "play_check_vitals",
    {
      title: "Check Android Vitals & Anomalies",
      description:
        "Queries the Google Play Developer Reporting API (v1beta1) for active anomalies plus recent crash rate and ANR rate metrics.",
      inputSchema: CheckVitalsSchema,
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
        const parent = `apps/${params.package_name}`;

        const end = new Date();
        end.setUTCDate(end.getUTCDate() - 1);
        const start = new Date(end);
        start.setUTCDate(end.getUTCDate() - params.days_back);

        const timelineSpec = {
          aggregationPeriod: "DAILY",
          startTime: toUtcDateParts(start),
          endTime: toUtcDateParts(end),
        };

        const [anomaliesRes, crashRes, anrRes] = await Promise.all([
          reporting.anomalies.list({ parent }),
          reporting.vitals.crashrate.query({
            name: `${parent}/crashRateMetricSet`,
            requestBody: {
              timelineSpec,
              metrics: ["crashRate", "userPerceivedCrashRate", "distinctUsers"],
              pageSize: 30,
            },
          }),
          reporting.vitals.anrrate.query({
            name: `${parent}/anrRateMetricSet`,
            requestBody: {
              timelineSpec,
              metrics: ["anrRate", "userPerceivedAnrRate", "distinctUsers"],
              pageSize: 30,
            },
          }),
        ]);

        const anomalies = anomaliesRes.data.anomalies ?? [];
        const crashRows = crashRes.data.rows ?? [];
        const anrRows = anrRes.data.rows ?? [];

        const payload = {
          packageName: params.package_name,
          daysBack: params.days_back,
          anomalyCount: anomalies.length,
          anomalies,
          crashRows,
          anrRows,
        };

        const lines = [
          `# Android Vitals: \`${params.package_name}\` (last ${params.days_back} days)`,
          `- **Active Anomalies**: ${anomalies.length}`,
          `- **Crash Metric Days Returned**: ${crashRows.length}`,
          `- **ANR Metric Days Returned**: ${anrRows.length}`,
        ];

        if (anomalies.length) {
          lines.push("", "## Anomalies");
          for (const a of anomalies) {
            lines.push(`- \`${a.name ?? "anomaly"}\` (${a.metricSet ?? "unknown"})`);
          }
        }

        return buildToolResponse(payload, lines.join("\n"), params.response_format);
      } catch (err) {
        return buildErrorResponse(formatErrorMessage(err, params.package_name));
      }
    }
  );

  server.registerTool(
    "play_list_reviews",
    {
      title: "List Google Play User Reviews",
      description:
        "Retrieves recent user reviews (typically last 7 days per Google Play API behavior) with ratings, comments, and existing developer replies.",
      inputSchema: ListReviewsSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (params) => {
      try {
        const publisher = await getPublisherClient(params.service_account_path);
        const res = await publisher.reviews.list({
          packageName: params.package_name,
          maxResults: params.max_results,
          ...(params.page_token ? { token: params.page_token } : {}),
          ...(params.translation_language
            ? { translationLanguage: params.translation_language }
            : {}),
        });

        const reviews = (res.data.reviews ?? []).map((rev) => {
          const userComment = rev.comments?.[0]?.userComment;
          const devComment = rev.comments?.find((c) => c.developerComment)?.developerComment;
          return {
            reviewId: rev.reviewId ?? "",
            authorName: rev.authorName ?? "Anonymous",
            starRating: userComment?.starRating ?? null,
            text: userComment?.text ?? "",
            appVersionName: userComment?.appVersionName ?? null,
            appVersionCode: userComment?.appVersionCode ?? null,
            device: userComment?.device ?? null,
            hasDeveloperReply: Boolean(devComment),
            developerReply: devComment?.text ?? null,
          };
        });

        const nextPageToken = res.data.tokenPagination?.nextPageToken ?? null;
        const payload = {
          packageName: params.package_name,
          count: reviews.length,
          hasMore: Boolean(nextPageToken),
          nextPageToken,
          reviews,
        };

        const lines = [`# Recent Reviews: \`${params.package_name}\` (${reviews.length})`, ""];
        if (!reviews.length) {
          lines.push("_No recent reviews returned by the Play API._");
        } else {
          for (const r of reviews) {
            lines.push(
              `## ${r.starRating ?? "?"}★ — ${r.authorName} (\`${r.reviewId}\`)`
            );
            lines.push(r.text || "_(no text)_");
            if (r.hasDeveloperReply) {
              lines.push(`> **Your reply**: ${r.developerReply}`);
            }
            lines.push("");
          }
        }

        if (nextPageToken) {
          lines.push(`_More reviews available. Pass \`page_token: "${nextPageToken}"\`._`);
        }

        return buildToolResponse(payload, lines.join("\n"), params.response_format);
      } catch (err) {
        return buildErrorResponse(formatErrorMessage(err, params.package_name));
      }
    }
  );

  server.registerTool(
    "play_reply_review",
    {
      title: "Reply to Google Play User Review",
      description:
        "Posts or updates a public developer reply to a user review on Google Play.",
      inputSchema: ReplyReviewSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (params) => {
      try {
        const publisher = await getPublisherClient(params.service_account_path);
        const res = await publisher.reviews.reply({
          packageName: params.package_name,
          reviewId: params.review_id,
          requestBody: {
            replyText: params.reply_text,
          },
        });

        const payload = {
          packageName: params.package_name,
          reviewId: params.review_id,
          result: res.data.result ?? {},
        };

        const md = [
          `# Review Reply Posted`,
          `- **App**: \`${params.package_name}\``,
          `- **Review ID**: \`${params.review_id}\``,
          `- **Reply**: ${params.reply_text}`,
        ].join("\n");

        return buildToolResponse(payload, md, params.response_format);
      } catch (err) {
        return buildErrorResponse(formatErrorMessage(err, params.package_name));
      }
    }
  );
}
