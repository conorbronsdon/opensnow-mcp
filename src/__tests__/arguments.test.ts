import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { OpenSnowClient } from "../client.js";
import { PublicClient } from "../public-client.js";
import { PUBLIC_TOOLS } from "../public-tools.js";
import { createServer } from "../server.js";
import { TOOLS } from "../tools.js";

/** Arguments each tool accepts, so the unknown one is the only thing wrong. */
const VALID: Record<string, Record<string, unknown>> = {
  opensnow_morning_report: { favorites: ["alta"] },
  opensnow_snow_forecast: { location: "alta" },
  opensnow_compare_resorts: { locations: ["alta", "snowbird"] },
  opensnow_snow_report: { location: "alta" },
  opensnow_daily_snow: { region: "utah" },
  opensnow_point_forecast: { latitude: 40, longitude: -111, elevation: 2500 },
  opensnow_weather_alerts: { locations: ["alta"] },
  snow_morning_report: { favorites: ["A = 40 -111 2500m"] },
  snow_forecast: { location: "A = 40 -111 2500m" },
  snow_forecaster_discussion: { location: "A = 40 -111 2500m" },
  find_ski_area: { name: "alta" },
};

async function connect() {
  const requests: string[] = [];
  const fake = (async (input: string | URL | Request) => {
    requests.push(new URL(String(input)).host);
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const server = createServer(new OpenSnowClient({ apiKey: "key", fetch: fake }), "9.9.9", { publicData: new PublicClient({ version: "9.9.9", fetch: fake }) });
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown>) => {
    const { isError, content } = await client.callTool({ name, arguments: args });
    return { isError: isError === true, text: (content as { text: string }[])[0]!.text };
  };
  return { client, requests, call };
}

describe("unknown arguments", () => {
  it("covers every registered tool", async () => {
    const { tools } = await (await connect()).client.listTools();
    expect(tools.map(({ name }) => name).sort()).toEqual(Object.keys(VALID).sort());
    for (const { name, inputSchema } of tools) expect(inputSchema.additionalProperties, name).toBe(false);
  });

  it.each([...TOOLS, ...PUBLIC_TOOLS].map(({ name, inputSchema }) => [name, Object.keys(inputSchema)] as const))("are refused by %s before any request", async (name, valid) => {
    const { call, requests } = await connect();
    const { isError, text } = await call(name, { ...VALID[name], made_up: 1 });
    expect(isError).toBe(true);
    expect(text).toContain(`Unknown argument: "made_up". Valid arguments: ${valid.map((one) => `"${one}"`).join(", ")}.`);
    expect(requests).toEqual([]);
    // Without it the same arguments get past the check.
    expect((await call(name, VALID[name]!)).text).not.toContain("Input validation error");
  });

  it("does not hide what is wrong with a known argument", async () => {
    const { text } = await (await connect()).call("snow_forecast", { location: "Alta", units: "kelvin", made_up: 1, other: 2 });
    expect(text).toContain('"imperial"|"metric"');
    expect(text).toContain('Unknown argument: "made_up", "other".');
  });
});
