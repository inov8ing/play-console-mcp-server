#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { SERVER_NAME, SERVER_VERSION } from "./constants.js";
import { registerAppTools } from "./tools/apps.js";
import { registerListingTools } from "./tools/listings.js";
import { registerPreflightTools } from "./tools/preflight.js";
import { registerReleaseTools } from "./tools/releases.js";
import { registerTesterTools } from "./tools/testers.js";
import { registerVitalsAndReviewTools } from "./tools/vitalsAndReviews.js";

export function createServer(): McpServer {
  const server = new McpServer({
    name: SERVER_NAME,
    version: SERVER_VERSION,
  });

  registerAppTools(server);
  registerReleaseTools(server);
  registerTesterTools(server);
  registerListingTools(server);
  registerPreflightTools(server);
  registerVitalsAndReviewTools(server);

  return server;
}

async function main(): Promise<void> {
  const cliFlags = ["--help", "-h", "--version", "-v", "--doctor", "--setup"];
  const hasCliFlag = process.argv.slice(2).some((arg) => cliFlags.includes(arg));

  if (hasCliFlag) {
    const { handleCliArgs } = await import("./cli/setupAndDoctor.js");
    const exitCode = await handleCliArgs(process.argv.slice(2));
    process.exit(exitCode ?? 0);
  }

  const server = createServer();
  const transport = new StdioServerTransport();

  const shutdown = async (): Promise<void> => {
    try {
      await server.close();
    } finally {
      process.exit(0);
    }
  };

  process.once("SIGINT", () => void shutdown());
  process.once("SIGTERM", () => void shutdown());

  await server.connect(transport);
  console.error(`${SERVER_NAME} v${SERVER_VERSION} running on stdio`);
}

main().catch((err) => {
  console.error("Fatal server error:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
