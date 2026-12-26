#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { runCheck } from "./check.js";
import { OpenSnowClient } from "./client.js";
import { MISSING_KEY_MESSAGE } from "./errors.js";
import { createServer } from "./server.js";

const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };

const USAGE = `opensnow-mcp ${version}: unofficial, read-only MCP server for the OpenSnow API

  opensnow-mcp                  run the MCP server on stdio
  opensnow-mcp --check [slug]   test OPENSNOW_API_KEY against every route (default: alta)
  opensnow-mcp --version
  opensnow-mcp --help`;

async function main(): Promise<void> {
  const [flag, value] = process.argv.slice(2);
  if (flag === "--version") return console.log(version);
  if (flag === "--help") return console.log(USAGE);

  const apiKey = process.env.OPENSNOW_API_KEY ?? "";
  const client = new OpenSnowClient({ apiKey });

  if (flag === "--check") {
    if (!(await runCheck(client, value ?? "alta", console.log))) process.exitCode = 1;
    return;
  }
  if (flag !== undefined) {
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }

  // Start without a key anyway, so clients and directories can still list the tools.
  if (!apiKey.trim()) console.error(MISSING_KEY_MESSAGE);
  await createServer(client, version).connect(new StdioServerTransport());
}

main().catch((error: unknown) => {
  // The name only: an unexpected error's text could hold a request URL, and so the key.
  console.error(`opensnow-mcp stopped: ${error instanceof Error ? error.name : "unknown error"}`);
  process.exitCode = 1;
});
