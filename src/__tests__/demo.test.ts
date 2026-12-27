import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { OpenSnowClient } from "../client.js";
import { DEMO_NOTICE, DEMO_SAVED, demoFetch } from "../demo.js";
import { createServer } from "../server.js";
import { TOOLS } from "../tools.js";

async function demo(at: string) {
  const now = () => new Date(at);
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const server = createServer(new OpenSnowClient({ apiKey: "demo", fetch: demoFetch(now), sleep: async () => {} }), "0", { now, notice: DEMO_NOTICE, saved: DEMO_SAVED });
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args });
    return { isError: result.isError === true, text: (result.content as { text: string }[])[0]!.text };
  };
  return { client, call };
}

const ARGS: Record<string, Record<string, unknown>> = {
  opensnow_morning_report: {},
  opensnow_snow_forecast: { location: "sample-peak" },
  opensnow_snow_report: { location: "Example Ridge" },
  opensnow_compare_resorts: { locations: ["sample-peak", "example-ridge", "demo-bowl"], units: "metric" },
  opensnow_daily_snow: { region: "demo-region" },
  opensnow_point_forecast: { latitude: 40, longitude: -111, elevation: 9000 },
  opensnow_weather_alerts: { locations: ["demo-bowl"] },
};

describe("demo mode", () => {
  it("marks every result as made up, and never credits it to OpenSnow", async () => {
    const { client, call } = await demo("2026-01-10T18:00:00Z");
    expect(client.getInstructions()).toContain(DEMO_NOTICE);
    for (const { name } of TOOLS) {
      const { isError, text } = await call(name, ARGS[name]!);
      expect(isError, `${name}: ${text}`).toBe(false);
      expect(JSON.parse(text).notice).toBe(DEMO_NOTICE);
      expect(text, name).not.toMatch(/Powered by OpenSnow|opensnow\.com/);
    }
    const failed = await call("opensnow_snow_report", { location: "alta" });
    expect(failed).toMatchObject({ isError: true, text: expect.stringContaining(DEMO_NOTICE) });
  });

  // Winter, both sides of the 6 PM cutoff, and the two nights the clocks change.
  it.each(["2026-01-10T18:00:00Z", "2026-01-11T01:30:00Z", "2026-01-11T00:59:00Z", "2026-03-07T20:00:00Z", "2026-10-31T20:00:00Z"])("is a consistent forecast at %s", async (at) => {
    const { call } = await demo(at);
    const { ski_days, day_and_night_warning } = JSON.parse((await call("opensnow_snow_forecast", { location: "sample-peak" })).text);
    expect(day_and_night_warning).toBeUndefined();
    expect(ski_days.map((day: { expected: number }) => day.expected)).toEqual([0, 5, 10, 1, 0]);
    expect(new Set(ski_days.map((day: { date: string }) => day.date)).size).toBe(5);
    const report = JSON.parse((await call("opensnow_morning_report", {})).text);
    expect(report.favorites.resorts.map((row: { rank: number }) => row.rank)).toEqual([1, 2]);
    expect(report.storms.places.map((place: { name: string }) => place.name)).toEqual(["Sample Peak", "Demo Bowl"]);
    expect(report.alerts).not.toHaveProperty("not_checked");
    expect(report.favorites.resorts[0]).toMatchObject({ name: "Example Ridge", ski_days: [{ day: expect.stringMatching(/^[A-Z][a-z]{2} \d+$/) }, {}] });
  });
});
