/** Prints a morning report from demo mode. docs/demo.tape records this. Run `npm run build` first. */
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const server = new URL("../dist/index.js", import.meta.url);
const client = new Client({ name: "demo", version: "1" });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [fileURLToPath(server), "--demo"], stderr: "ignore" }));
const result = await client.callTool({ name: "opensnow_morning_report", arguments: {} });
await client.close();

const { favorites, storms, alerts } = JSON.parse(result.content[0].text);
const paint = (code, text) => `\x1b[${code}m${text}\x1b[0m`;
const range = ({ low, high }) => `${low}-${high} in`;

console.log(paint("33", "\n  Demo data: made-up resorts, not an OpenSnow forecast"));
console.log(paint("1;36", "\n  Your favorites, next 2 ski days"));
for (const { rank, name, total_expected, best_ski_day, report } of favorites.resorts) {
  console.log(`  ${rank}. ${name.padEnd(15)}${paint("1", `${total_expected} in`)}   best ${best_ski_day.day}   last 24 h: ${report.new_snow_24h} in   last 5 days: ${report.new_snow_5d} in`);
}
console.log(paint("1;36", `\n  Storms, ${storms.at_least} in or more over about 5 days`));
for (const { name, total, ski_days } of storms.places) {
  const best = ski_days.reduce((a, b) => (b.expected > a.expected ? b : a));
  console.log(`  ${name.padEnd(18)}${paint("1", `${total.expected} in`)}  biggest day ${best.day}: ${range(best)}`);
}
console.log(paint("1;36", "\n  Alerts"));
for (const { name, alerts: list } of alerts.locations) for (const { title } of list) console.log(`  ${name.padEnd(18)}${title}`);
console.log();
