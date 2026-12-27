#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { runCheck } from "./check.js";
import { OpenSnowClient } from "./client.js";
import { DEMO_NOTICE, DEMO_SAVED, demoFetch } from "./demo.js";
import { MISSING_KEY_MESSAGE } from "./errors.js";
import { PublicClient } from "./public-client.js";
import { createServer } from "./server.js";
import { placeList } from "./settings.js";

const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };

const USAGE = `opensnow-mcp ${version}: snow forecasts for AI agents. Unofficial and read-only

  opensnow-mcp                  run the MCP server on stdio
  opensnow-mcp --demo           run it with made-up data: no key, no network
  opensnow-mcp --check [slug]   test OPENSNOW_API_KEY against every route (default: alta)
  opensnow-mcp --version
  opensnow-mcp --help

Settings (environment variables):
  OPENSNOW_API_KEY     optional: your OpenSnow partner API key. Without it, the
                       server uses free public weather sources
  OPENSNOW_FAVORITES   resorts for the morning report, for example Alta,Snowbird
  OPENSNOW_WATCH       farther resorts to mention only when a storm is coming`;

async function main(): Promise<void> {
  const [flag, value] = process.argv.slice(2);
  if (flag === "--version") return console.log(version);
  if (flag === "--help") return console.log(USAGE);

  if (flag === "--demo") {
    const demo = new OpenSnowClient({ apiKey: "demo", fetch: demoFetch() });
    console.error(DEMO_NOTICE);
    await createServer(demo, version, { notice: DEMO_NOTICE, saved: DEMO_SAVED }).connect(new StdioServerTransport());
    return;
  }

  const apiKey = process.env.OPENSNOW_API_KEY ?? "";
  const client = new OpenSnowClient({ apiKey });

  if (flag === "--check") {
    if (!apiKey.trim()) {
      console.error(MISSING_KEY_MESSAGE);
      process.exitCode = 1;
      return;
    }
    if (!(await runCheck(client, value ?? "alta", console.log))) process.exitCode = 1;
    return;
  }
  if (flag !== undefined) {
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }

  const publicOnly = !apiKey.trim();
  if (publicOnly) console.error("No OPENSNOW_API_KEY, so using free public sources only.");
  const saved = { favorites: placeList(process.env.OPENSNOW_FAVORITES), watch: placeList(process.env.OPENSNOW_WATCH) };
  await createServer(client, version, { saved, publicData: new PublicClient({ version }), publicOnly }).connect(new StdioServerTransport());
}

main().catch((error: unknown) => {
  // The name only: an unexpected error's text could hold a request URL, and so the key.
  console.error(`opensnow-mcp stopped: ${error instanceof Error ? error.name : "unknown error"}`);
  process.exitCode = 1;
});
