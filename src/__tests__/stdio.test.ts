/** Runs the built package the way an MCP client does. `npm test` builds it first. */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { describe, expect, it } from "vitest";
import { PUBLIC_TOOLS } from "../public-tools.js";
import { TOOLS } from "../tools.js";

const root = new URL("../../", import.meta.url);
const read = (name: string) => JSON.parse(readFileSync(new URL(name, root), "utf8"));
const entry = fileURLToPath(new URL("dist/index.js", root));
const pkg = read("package.json");

// Nothing here may reach the network: this preload makes every fetch fail with the URL in its message.
const preload = `data:text/javascript,${encodeURIComponent("globalThis.fetch = async (url) => { throw new TypeError('fetch failed ' + url, { cause: new Error(String(url)) }); }")}`;

describe.each([
  ["with a key", "dummy-key-123", [...TOOLS, ...PUBLIC_TOOLS], "opensnow_snow_report", "Could not reach api.opensnow.com"],
  ["without a key", "", PUBLIC_TOOLS, "snow_forecast", "Could not reach api.open-meteo.com"],
])("built server %s", (_, key, tools, name, message) => {
  it("starts, lists its tools and fails calls cleanly", async () => {
    const transport = new StdioClientTransport({ command: process.execPath, args: ["--import", preload, entry], env: { OPENSNOW_API_KEY: key }, stderr: "pipe" });
    let stderr = "";
    transport.stderr!.on("data", (chunk) => (stderr += chunk));
    const client = new Client({ name: "test", version: "0" });
    await client.connect(transport);
    try {
      expect(client.getServerVersion()).toMatchObject({ name: "opensnow-mcp", version: pkg.version });
      expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(tools.map((tool) => tool.name));
      const result = await client.callTool({ name, arguments: { location: "alta" } });
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result)).toContain(message);
      expect(JSON.stringify(result) + stderr).not.toContain("dummy-key-123");
    } finally {
      await client.close();
    }
  });
});

async function ask(args: string[], env: Record<string, string>, tool: string) {
  const transport = new StdioClientTransport({ command: process.execPath, args: ["--import", preload, entry, ...args], env, stderr: "pipe" });
  const client = new Client({ name: "test", version: "0" });
  await client.connect(transport);
  try {
    return JSON.stringify(await client.callTool({ name: tool, arguments: {} }));
  } finally {
    await client.close();
  }
}

it("sends the free sources nothing with the key in it", async () => {
  const log = `data:text/javascript,${encodeURIComponent("globalThis.fetch = async (url, init) => { console.error(String(url), JSON.stringify(init)); throw new TypeError('blocked'); }")}`;
  const transport = new StdioClientTransport({ command: process.execPath, args: ["--import", log, entry], env: { OPENSNOW_API_KEY: "dummy-key-123" }, stderr: "pipe" });
  let stderr = "";
  transport.stderr!.on("data", (chunk) => (stderr += chunk));
  const client = new Client({ name: "test", version: "0" });
  await client.connect(transport);
  try {
    await client.callTool({ name: "snow_forecast", arguments: { location: "Stevens Pass" } });
    await expect.poll(() => stderr).toMatch(/open-meteo[^]*(weather\.gov|usda\.gov)/);
    expect(stderr).not.toContain("dummy-key-123");
  } finally {
    await client.close();
  }
});

it("answers in demo mode with no key and no network", async () => {
  const result = await ask(["--demo"], {}, "opensnow_morning_report");
  expect(result).toContain("DEMO MODE");
  expect(result).toContain("Sample Peak");
});

it("reads saved resorts from the environment", async () => {
  const key = { OPENSNOW_API_KEY: "dummy-key-123" };
  expect(await ask([], key, "opensnow_morning_report")).toContain("No favorite resorts");
  expect(await ask([], { ...key, OPENSNOW_FAVORITES: "alta", OPENSNOW_WATCH: "vail" }, "opensnow_morning_report")).toMatch(/alta: Could not reach.*vail: Could not reach/);
  expect(await ask([], { OPENSNOW_FAVORITES: "Not A Resort; Nor This, Either" }, "snow_morning_report")).toMatch(/Not A Resort: No ski area.*Nor This, Either: No ski area/);
});

it("handles its command-line flags", () => {
  const run = (...args: string[]) => spawnSync(process.execPath, ["--import", preload, entry, ...args], { encoding: "utf8", env: { ...process.env, OPENSNOW_API_KEY: "dummy-key-123" } });
  expect(run("--version").stdout.trim()).toBe(pkg.version);
  expect(run("--help").status).toBe(0);
  expect(run("--nope").status).toBe(2);
  const noKey = spawnSync(process.execPath, ["--import", preload, entry, "--check"], { encoding: "utf8", env: { ...process.env, OPENSNOW_API_KEY: "" } });
  expect(noKey.status).toBe(1);
  expect(noKey.stderr).toContain("OPENSNOW_API_KEY is not set");
  const check = run("--check");
  expect(check.status).toBe(1);
  expect(check.stdout).toContain("FAILED");
  expect(check.stdout + check.stderr).not.toContain("dummy-key-123");
});

it("keeps the registry metadata in step with the package", () => {
  const server = read("server.json");
  expect(server.name).toBe(pkg.mcpName);
  expect(server.version).toBe(pkg.version);
  expect(server.packages[0]).toMatchObject({ identifier: pkg.name, version: pkg.version });
  // The install commands name an exact release file.
  for (const file of ["README.md", ".github/ISSUE_TEMPLATE/check_result.md"]) {
    const links = readFileSync(new URL(file, root), "utf8").match(/releases\/download\/\S+?\.tgz/g);
    expect(new Set(links), file).toEqual(new Set([`releases/download/v${pkg.version}/opensnow-mcp-${pkg.version}.tgz`]));
  }
  // The registry rejects longer descriptions.
  expect(server.description.length).toBeLessThanOrEqual(100);
});
