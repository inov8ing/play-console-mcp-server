import { CHARACTER_LIMIT } from "../constants.js";
import { ResponseFormat, ToolResponse } from "../types.js";

/**
 * Truncates long output cleanly while warning the caller.
 */
export function truncateOutput(text: string): string {
  if (text.length <= CHARACTER_LIMIT) {
    return text;
  }
  const truncated = text.slice(0, CHARACTER_LIMIT);
  return `${truncated}\n\n[Output truncated at ${CHARACTER_LIMIT} characters. Narrow filters or request specific fields.]`;
}

/**
 * Builds a dual text + structuredContent MCP response.
 */
export function buildToolResponse<T extends Record<string, unknown>>(
  data: T,
  markdownText: string,
  format: ResponseFormat = ResponseFormat.MARKDOWN
): ToolResponse<T> {
  const text =
    format === ResponseFormat.JSON
      ? truncateOutput(JSON.stringify(data, null, 2))
      : truncateOutput(markdownText);

  return {
    content: [{ type: "text", text }],
    structuredContent: data,
  };
}

/**
 * Builds an MCP tool error response.
 */
export function buildErrorResponse(message: string): ToolResponse<Record<string, unknown>> {
  return {
    isError: true,
    content: [{ type: "text", text: message }],
  };
}
