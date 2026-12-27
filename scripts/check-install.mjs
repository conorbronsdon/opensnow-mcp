/**
 * Packs the current build, installs and starts it with npx from an empty folder,
 * and looks up a resort. CI runs it on each operating system, after npm test.
 * It checks the code about to be released, not the release the README links to.
 */
import { execSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

// A space, because some user names, and so their folders, have one.
const folder = mkdtempSync(join(tmpdir(), "opensnow mcp "));
process.on("exit", () => {
  // Leaving a temporary folder behind is not a reason to fail.
  try { rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch {}
});
execSync(`npm pack --ignore-scripts --pack-destination "${folder}"`, { stdio: ["ignore", "ignore", "inherit"] });
const [file] = readdirSync(folder);

const { OPENSNOW_API_KEY: _, ...env } = process.env;
const client = new Client({ name: "check-install", version: "1" });
await client.connect(new StdioClientTransport({ command: "npx", args: ["-y", `./${file}`], cwd: folder, env: { ...env, npm_config_cache: join(folder, "cache") } }), { timeout: 120_000 });
const { tools } = await client.listTools();
const result = await client.callTool({ name: "find_ski_area", arguments: { name: "Stevens Pass" } });
await client.close();

const found = JSON.parse(result.content[0].text).ski_areas[0]?.name;
if (tools.length !== 4 || found !== "Stevens Pass") throw new Error(`Expected 4 tools and Stevens Pass, got ${tools.length} and ${found}`);
console.log(`Installed and answered on ${process.platform} ${process.arch}, Node ${process.version}`);
