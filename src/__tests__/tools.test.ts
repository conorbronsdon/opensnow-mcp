import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it, vi } from "vitest";
import { runCheck } from "../check.js";
import type { OpenSnowClient } from "../client.js";
import { createServer, INSTRUCTIONS } from "../server.js";
import { TOOLS } from "../tools.js";
import { alertsFor, attribution, dailyRead, forecast, KEY, mockClient, NOW, period, type Reply, report, snowTotal } from "./fixtures.js";

async function connect(replies: Record<string, Reply | Reply[]> = {}, key = KEY) {
  const mock = mockClient(replies, key);
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([createServer(mock.client, "9.9.9", () => NOW).connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args });
    const text = (result.content as { text: string }[])[0]!.text;
    return { isError: result.isError === true, text, data: result.isError ? undefined : JSON.parse(text) };
  };
  return { ...mock, mcp: client, call };
}

const ALTA = { "/forecast/snow-detail/alta": forecast("alta", "Alta"), "/snow-report/alta": report("alta", "Alta") };

describe("the server", () => {
  it("lists exactly these tools, all marked read-only with every hint set", async () => {
    const { mcp } = await connect();
    const { tools } = await mcp.listTools();
    expect(tools.map((tool) => tool.name)).toEqual([
      "opensnow_snow_forecast",
      "opensnow_snow_report",
      "opensnow_compare_resorts",
      "opensnow_daily_snow",
      "opensnow_point_forecast",
      "opensnow_weather_alerts",
    ]);
    expect(TOOLS).toHaveLength(tools.length);
    for (const tool of tools) {
      expect(tool.annotations).toEqual({ readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true });
      for (const [name, schema] of Object.entries(tool.inputSchema.properties ?? {})) {
        expect((schema as { description?: string }).description, `${tool.name}.${name}`).toBeTruthy();
      }
    }
    expect(mcp.getInstructions()).toBe(INSTRUCTIONS);
    // OpenSnow's API terms require both wherever the data is shown.
    expect(INSTRUCTIONS).toContain("Powered by OpenSnow");
    expect(INSTRUCTIONS).toContain("credit.logo_light_url");
  });

  it("credits OpenSnow in every result", async () => {
    const { call } = await connect({
      ...ALTA,
      "/forecast/snow-detail/vail": forecast("vail", "Vail"),
      "/snow-report/vail": report("vail", "Vail"),
      "/daily-reads/colorado/content": dailyRead(),
      "/forecast/-111,40": { timezone: "America/Denver", attribution: attribution("x") },
      "/forecast/snow-display/alta": alertsFor(["alta", 7, []]),
    });
    const args: Record<string, Record<string, unknown>> = {
      opensnow_snow_forecast: { location: "alta" },
      opensnow_snow_report: { location: "alta" },
      opensnow_compare_resorts: { locations: ["alta", "vail"] },
      opensnow_daily_snow: { region: "colorado" },
      opensnow_point_forecast: { latitude: 40, longitude: -111, elevation: 9000 },
      opensnow_weather_alerts: { locations: ["alta"] },
    };
    for (const { name } of TOOLS) {
      const { data } = await call(name, args[name]!);
      expect(data.credit, name).toMatchObject({ text: "Powered by OpenSnow", logo_light_url: expect.any(String), logo_dark_url: expect.any(String) });
    }
  });

  it("returns API failures as tool errors, without the key", async () => {
    const { call } = await connect({ "/snow-report/alta": { status: 401, body: { messages: [`bad ${KEY}`] } } });
    const { isError, text } = await call("opensnow_snow_report", { location: "alta" });
    expect(isError).toBe(true);
    expect(text).toBe("OpenSnow did not accept OPENSNOW_API_KEY (401). OpenSnow said: bad [redacted]");
  });
});

describe("unexpected errors", () => {
  it("hides unexpected errors from the result and the log, because their text could hold the key", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = { snowReport: async () => { throw new TypeError(`bad url ?api_key=${KEY}`); } } as unknown as OpenSnowClient;
    const client = new Client({ name: "test", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([createServer(broken, "0").connect(a), client.connect(b)]);
    const result = await client.callTool({ name: "opensnow_snow_report", arguments: { location: "alta" } });
    const lines = logged.mock.calls.flat();
    logged.mockRestore();
    expect(result).toMatchObject({ isError: true, content: [{ text: "opensnow-mcp hit an unexpected internal error." }] });
    expect(lines).toEqual(["opensnow_snow_report: unexpected TypeError"]);
  });
});

describe("opensnow_snow_forecast", () => {
  it("labels ski days, ranges, units and percentages", async () => {
    const { call } = await connect(ALTA);
    const { data } = await call("opensnow_snow_forecast", { location: "alta" });
    expect(data.credit).toMatchObject({ link_text: "View Forecast Details", link_url: "https://opensnow.com/location/alta" });
    expect(data.units).toEqual({ snow: "in", temperature: "°F", wind: "mph", elevation: "ft", area: "acres" });
    expect(data.total).toEqual({ expected: 9.5, ski_days_counted: 2 });
    expect(data.ski_days[0]).toEqual({ day: "Sun 11", expected: 9, low: 6, high: 13, ends_at_utc: "2026-01-12T01:00:00Z" });
    expect(data.day_and_night[0]).toEqual({
      when: "Sat 10",
      starts_at_utc: "2026-01-11T01:00:00Z",
      part: "night",
      conditions: "Snow",
      temp: 20,
      temp_low: 12,
      temp_high: 24,
      wind: 15,
      wind_gust: 30,
      wind_from: "NW",
      precip: "snow",
      precip_chance_pct: 85,
      snow_level: 5000,
      snow: { expected: 6, low: 3, high: 6 },
    });
    expect(data).not.toHaveProperty("next_hours");
    expect(data).not.toHaveProperty("day_and_night_warning");
  });

  const only = (precip_snow: number | null) => ({ precip_snow, precip_snow_min: precip_snow, precip_snow_max: precip_snow });
  const night = (amount: number | null) => period("Sat 10", "night", { display_at: "2026-01-11T01:00:00Z", ...only(amount) });
  const day = (amount: number | null) => period("Sun 11", "day", only(amount));
  const dayBefore = (precip_snow: number) => period("Sat 10", "day", { display_at: "2026-01-10T13:00:00Z", precip_snow });
  it.each([
    ["totals", 12, [night(6), day(6)], false],
    ["totals, with snow the day before", 12, [dayBefore(3), night(6), day(6)], false],
    ["hourly rates", 12, [night(0.5), day(0.5)], true],
    ["hourly rates after a snowy day before", 1, [dayBefore(1), night(0), day(0.08)], true],
    ["too little snow to tell", 0.9, [night(0.4), day(0.5)], true],
    ["a missing night", 12, [day(6)], true],
    // Averages over 12 hours add up to exactly twice the average over 24.
    ["every amount an hourly rate, ski days included", 1.5, [night(1.5), day(1.5)], true],
    ["no snow", 0, [night(0), day(0)], false],
    ["no day and night amounts", 12, [night(null), day(null)], false],
    ["none expected, but some possible", 0, [night(0), period("Sun 11", "day", { precip_snow: 0, precip_snow_max: 2 })], true],
  ])("warns unless day and night amounts are confirmed totals: %s", async (_, total, semi, warns) => {
    const { call } = await connect({ "/forecast/snow-detail/alta": forecast("alta", "Alta", { forecast_snow_daily: [snowTotal("Sun 11", total)], forecast_semi_daily: semi }) });
    const { data } = await call("opensnow_snow_forecast", { location: "alta" });
    expect("day_and_night_warning" in data).toBe(warns);
  });

  it("keeps missing numbers as null", async () => {
    const { call } = await connect({
      "/forecast/snow-detail/alta": forecast("alta", "Alta", {
        forecast_current: null,
        forecast_semi_daily: [period("Sat 10", "night", { precip_snow: null, precip_snow_min: null, precip_snow_max: null, pop: null, precip_type: null })],
        forecast_snow_daily: [snowTotal("Sun 11", null)],
      }),
    });
    const { data } = await call("opensnow_snow_forecast", { location: "alta", include_hourly: true, units: "metric" });
    expect(data.total).toEqual({ expected: null, ski_days_counted: 0 });
    expect(data.day_and_night[0]).toMatchObject({ precip: null, precip_chance_pct: null, snow: { expected: null, low: null, high: null } });
    expect(data.current).toBeNull();
    expect(data.next_hours).toHaveLength(1);
    expect(data.units.snow).toBe("cm");
  });
});

describe("opensnow_snow_report", () => {
  it("keeps zero and null apart, and dates the report", async () => {
    const { call } = await connect(ALTA);
    const { data } = await call("opensnow_snow_report", { location: "alta" });
    expect(data.report).toMatchObject({
      status: "Open",
      new_snow_24h: 0,
      base_depth: null,
      base_depth_low: 60,
      base_depth_high: 90,
      report_age_hours: 5.5,
      lifts_open: 8,
      lifts_total: 10,
      area_open: null,
      resort_notes: "Deep & light.",
    });
  });
  it("does not turn a missing report into a closed resort", async () => {
    const { call } = await connect({ "/snow-report/alta": { ...report("alta", "Alta"), snow_report: null } });
    const { data } = await call("opensnow_snow_report", { location: "alta" });
    expect(data.report).toBeNull();
    expect(data.note).toContain("does not mean it is closed");
  });
});

describe("opensnow_compare_resorts", () => {
  const days = (...amounts: (number | null)[]) => ({ forecast_snow_daily: amounts.map((amount, i) => snowTotal(`D${i + 1}`, amount)) });
  const three = {
    "/forecast/snow-detail/steady": forecast("steady", "Steady", days(4, 4, 4)),
    "/forecast/snow-detail/spike": forecast("spike", "Spike", days(0, 10, 0)),
    "/forecast/snow-detail/unknown": forecast("unknown", "Unknown", days(null, null, null)),
    "/snow-report/steady": report("steady", "Steady", { precip_snow_24h: null }),
    "/snow-report/spike": report("spike", "Spike", { precip_snow_24h: 0 }),
    "/snow-report/unknown": report("unknown", "Unknown", { precip_snow_24h: 7 }),
  };
  const locations = ["unknown", "spike", "steady"];
  const ranks = (data: { resorts: { rank: number | null; name: string }[] }) => data.resorts.map((row) => [row.rank, row.name]);

  it.each([
    ["forecast_total", [[1, "Steady"], [2, "Spike"], [null, "Unknown"]]],
    ["best_ski_day", [[1, "Spike"], [2, "Steady"], [null, "Unknown"]]],
    ["reported_24h", [[1, "Unknown"], [2, "Spike"], [null, "Steady"]]],
  ])("ranks by %s with unknown values last and unranked", async (rank_by, expected) => {
    const { call } = await connect(three);
    const { data } = await call("opensnow_compare_resorts", { locations, rank_by, include_reports: false });
    expect(data.ranked_by).toBe(rank_by);
    expect(ranks(data)).toEqual(expected);
  });

  it.each(["forecast_total", "best_ski_day"])("does not rank a partial forecast by %s", async (rank_by) => {
    const { call } = await connect({
      ...three,
      "/forecast/snow-detail/spike": forecast("spike", "Spike", days(20, null, null)),
      "/forecast/snow-detail/unknown": forecast("unknown", "Unknown", { forecast_snow_daily: [snowTotal("D1", 1), null, null] }),
    });
    const { data } = await call("opensnow_compare_resorts", { locations, rank_by, include_reports: false });
    expect(ranks(data)).toEqual([[1, "Steady"], [null, "Spike"], [null, "Unknown"]]);
    expect(data.resorts[1].not_ranked).toContain("missing for some ski days");
    expect(data.resorts[0]).not.toHaveProperty("not_ranked");
    expect(data.ranked_over_ski_days).toBe(3);
  });

  it.each([
    ["not when they miss different days", days(9, null, 1), days(null, 2, 2), [[null, "Spike"], [null, "Steady"]], 0],
    ["not when a day is null", { forecast_snow_daily: [snowTotal("D1", 9), null, snowTotal("D3", 1)] }, days(2, 2, null), [[1, "Steady"], [null, "Spike"]], 2],
    ["when all stop at the same day, and says how many days that is", days(9, 1, null), days(2, 2, null), [[1, "Spike"], [2, "Steady"]], 2],
  ])("ranks equally partial forecasts: %s", async (_, spike, steady, expected, over) => {
    const { call } = await connect({ "/forecast/snow-detail/spike": forecast("spike", "Spike", spike), "/forecast/snow-detail/steady": forecast("steady", "Steady", steady) });
    const { data } = await call("opensnow_compare_resorts", { locations: ["spike", "steady"], include_reports: false });
    expect(ranks(data)).toEqual(expected);
    expect(data.ranked_over_ski_days).toBe(over);
  });

  it("gives equal amounts the same rank", async () => {
    const { call } = await connect({ ...three, "/forecast/snow-detail/spike": forecast("spike", "Spike", days(0, 12, 0)), "/forecast/snow-detail/unknown": forecast("unknown", "Unknown", days(1, 1, 1)) });
    const { data } = await call("opensnow_compare_resorts", { locations, include_reports: false });
    expect(ranks(data)).toEqual([[1, "Spike"], [1, "Steady"], [3, "Unknown"]]);
  });

  it("only attaches a report for the place the forecast came from", async () => {
    const { call, urls } = await connect({
      ...three,
      "/forecast/snow-detail/bigpeak": forecast("bigpeak", "Bigpeak"),
      "/snow-report/big-peak": report("big-peak", "A different Big Peak"),
    });
    const { data } = await call("opensnow_compare_resorts", { locations: ["Big Peak", "steady"] });
    expect(data.resorts.find((row: { name: string }) => row.name === "Bigpeak").report.error).toContain("bigpeak");
    expect(urls.map((url) => url.pathname)).not.toContain("/snow-report/big-peak");
  });

  it("fetches no report when the forecast does not say which place it is for", async () => {
    const { call, urls } = await connect({
      ...three,
      "/forecast/snow-detail/bigpeak": forecast("bigpeak", "Bigpeak", { slug: null, id: null }),
      "/snow-report/big-peak": report("big-peak", "A different Big Peak"),
    });
    const { data } = await call("opensnow_compare_resorts", { locations: ["Big Peak", "steady"] });
    expect(data.resorts.find((row: { name: string }) => row.name === "Bigpeak").report.error).toContain("did not identify its location");
    expect(urls.filter((url) => url.pathname.includes("peak")).map((url) => url.pathname)).toEqual(["/forecast/snow-detail/bigpeak"]);
  });

  it.each([
    ["the same date in two time zones", "2026-01-11T23:00:00Z", "America/New_York", false],
    ["a window that has already moved to the next day", "2026-01-12T23:00:00Z", "America/New_York", true],
    ["no time zone, so nobody can tell", "2026-01-11T23:00:00Z", null, true],
    ["an unknown time zone", "2026-01-11T23:00:00Z", "Mars/Base", true],
  ])("warns when forecasts start on different dates: %s", async (_, display_at, timezone, warns) => {
    // Steady's first ski day ends 2026-01-12T01:00Z, which is January 11 in Denver.
    const { call } = await connect({ ...three, "/forecast/snow-detail/spike": forecast("spike", "Spike", { timezone, forecast_snow_daily: [{ ...snowTotal("D1", 5), display_at }] }) });
    const { data } = await call("opensnow_compare_resorts", { locations: ["spike", "steady"], include_reports: false });
    expect("dates_warning" in data).toBe(warns);
  });

  it("warns when no forecast has a usable date", async () => {
    const undated = { ...days(1, 2, 3), timezone: null };
    const { call } = await connect({ "/forecast/snow-detail/spike": forecast("spike", "Spike", undated), "/forecast/snow-detail/steady": forecast("steady", "Steady", undated) });
    const { data } = await call("opensnow_compare_resorts", { locations: ["spike", "steady"], include_reports: false });
    expect(data).toHaveProperty("dates_warning");
  });

  it("reports gusts, rain, links and the short report", async () => {
    const wet = [period("Sat 10", "day", { precip_type: 3 }), period("Sat 10", "night", { precip_type: 2, wind_gust_speed: 61 }), period("Sun 11", "day")];
    const { call } = await connect({ ...three, "/forecast/snow-detail/spike": forecast("spike", "Spike", { ...days(0, 10, 0), forecast_semi_daily: wet }) });
    const { data } = await call("opensnow_compare_resorts", { locations: ["spike", "steady"], rank_by: "best_ski_day" });
    expect(data.resorts[0]).toMatchObject({
      link_url: "https://opensnow.com/location/spike",
      best_ski_day: { day: "D2", expected: 10 },
      max_gust: 61,
      rain_or_mix: ["Sat 10 day (rain)", "Sat 10 night (rain/snow mix)"],
      report: { status: "Open", new_snow_24h: 0, lifts_open: 8 },
    });
  });

  it.each([
    ["36 hours", "2026-01-09T06:00:00Z", [[1, "Spike"], [2, "Steady"]]],
    ["just over", "2026-01-09T05:00:00Z", [[1, "Steady"], [null, "Spike"]]],
    ["undated", null, [[1, "Steady"], [null, "Spike"]]],
  ])("does not rank an old report as the last 24 hours: %s", async (_, display_at, expected) => {
    const { call } = await connect({ ...three, "/snow-report/spike": report("spike", "Spike", { precip_snow_24h: 10, display_at }), "/snow-report/steady": report("steady", "Steady", { precip_snow_24h: 4 }) });
    const { data } = await call("opensnow_compare_resorts", { locations: ["spike", "steady"], rank_by: "reported_24h" });
    expect(ranks(data)).toEqual(expected);
  });

  it("lists a place once when two spellings find it", async () => {
    const { call } = await connect({ ...three, "/forecast/snow-detail/big-peak": forecast("big-peak", "Big Peak") });
    const { data } = await call("opensnow_compare_resorts", { locations: ["Big Peak", "big-peak", "steady"], include_reports: false });
    expect(data.resorts.map((row: { name: string }) => row.name).sort()).toEqual(["Big Peak", "Steady"]);
  });

  it("asks once per resort and skips reports when told to", async () => {
    const { call, urls } = await connect(three);
    await call("opensnow_compare_resorts", { locations: ["spike", "SPIKE", "https://opensnow.com/location/spike", "steady"], include_reports: false });
    expect(urls.map((url) => url.pathname).sort()).toEqual(["/forecast/snow-detail/spike", "/forecast/snow-detail/steady"]);
  });

  it("keeps going when one resort or one report fails, and says so", async () => {
    const { call } = await connect({ ...three, "/snow-report/spike": { status: 500 } });
    const { data } = await call("opensnow_compare_resorts", { locations: ["nowhere", "spike", "steady"] });
    expect(data.resorts.map((row: { name: string }) => row.name)).toEqual(["Steady", "Spike"]);
    expect(data.resorts[1].report.error).toContain("500");
    expect(data.failed).toEqual([{ location: "nowhere", error: expect.stringContaining('"nowhere"') }]);
  });

  it("fails as a whole when the key is bad or nothing was found", async () => {
    const bad = await connect({ "/forecast/snow-detail/spike": { status: 401 }, "/snow-report/spike": { status: 401 } });
    expect((await bad.call("opensnow_compare_resorts", { locations: ["spike", "steady"] })).text).toBe("OpenSnow did not accept OPENSNOW_API_KEY (401).");
    const none = await connect();
    expect((await none.call("opensnow_compare_resorts", { locations: ["a", "b"] })).text).toContain("None of these could be compared");
  });

  it("does not leave an unhandled rejection when both requests fail", async () => {
    const unhandled: unknown[] = [];
    const listen = (reason: unknown) => void unhandled.push(reason);
    process.on("unhandledRejection", listen);
    const { call } = await connect({ "/forecast/snow-detail/spike": { status: 401 }, "/snow-report/spike": { status: 401 }, "/forecast/snow-detail/steady": { status: 401 }, "/snow-report/steady": { status: 401 } });
    await call("opensnow_compare_resorts", { locations: ["spike", "steady"] });
    await new Promise((resolve) => setTimeout(resolve, 20));
    process.off("unhandledRejection", listen);
    expect(unhandled).toEqual([]);
  });
});

describe("opensnow_daily_snow", () => {
  it("returns text, author and link", async () => {
    const { call, urls } = await connect({ "/daily-reads/colorado/content": dailyRead() });
    const { data } = await call("opensnow_daily_snow", { region: "https://opensnow.com/dailysnow/colorado" });
    expect(urls[0]!.pathname).toBe("/daily-reads/colorado/content");
    expect(data.post).toMatchObject({
      title: "Storm incoming",
      author: "Sample Forecaster",
      type: "full forecast",
      url: "https://opensnow.com/dailysnow/colorado/post/1",
      summary: "Snow & wind",
      forecast: "Forecast\nSix inches.\n\n- North\n- Central",
      extended_forecast: "More next week.",
      announcements: null,
      truncated: false,
    });
    expect(data.credit).not.toHaveProperty("link_url");
  });
  it("spends max_chars on the main forecast first", async () => {
    const { call } = await connect({ "/daily-reads/colorado/content": dailyRead({ content: `<p>${"snow ".repeat(300)}</p>` }) });
    const { data } = await call("opensnow_daily_snow", { region: "colorado", max_chars: 500 });
    expect(data.post.forecast.length).toBeLessThanOrEqual(500);
    expect(data.post.forecast.length).toBeGreaterThan(480);
    expect(data.post.truncated).toBe(true);
  });
  it("handles a region with no post", async () => {
    const reply = dailyRead();
    const { call } = await connect({ "/daily-reads/colorado/content": { ...reply, daily_read: { ...reply.daily_read, post: null } } });
    expect((await call("opensnow_daily_snow", { region: "colorado" })).data.post).toBeNull();
  });
});

describe("opensnow_point_forecast", () => {
  it("says it has no snowfall amounts", async () => {
    const { call } = await connect({ "/forecast/-111.6,40.6": { timezone: "America/Denver", forecast_daily: [period("Sat 10", "day")] } });
    const { data } = await call("opensnow_point_forecast", { latitude: 40.6, longitude: -111.6, elevation: 9000 });
    expect(data.point).toEqual({ latitude: 40.6, longitude: -111.6, elevation: 9000, timezone: "America/Denver" });
    expect(data.daily[0]).not.toHaveProperty("snow");
    expect(data.note).toContain("no snowfall amounts");
  });
  it("rejects swapped coordinates and a missing elevation before any request", async () => {
    const { call, urls } = await connect();
    expect((await call("opensnow_point_forecast", { latitude: -111.6, longitude: 40.6, elevation: 9000 })).isError).toBe(true);
    expect((await call("opensnow_point_forecast", { latitude: 40.6, longitude: -111.6 })).isError).toBe(true);
    expect(urls).toHaveLength(0);
  });
});

describe("opensnow_weather_alerts", () => {
  const warning = { id: 1, valid: { from: "2026-01-10 04:00:00", to: "2026-01-11 12:00:00" }, title: "Winter Storm Warning", full: "Heavy snow.", issued_at: "2026-01-09 16:14:00" };
  it("separates no alerts from not checked", async () => {
    const { call, urls } = await connect({ "/forecast/snow-display/alta,vail,30": alertsFor(["alta", 7, [warning]], ["other", 30, []]) });
    const { data } = await call("opensnow_weather_alerts", { locations: ["alta", "Vail", 30] });
    expect(urls).toHaveLength(1);
    expect(data.locations[0].alerts).toEqual([{ title: "Winter Storm Warning", valid_from_local: "2026-01-10 04:00:00", valid_to_local: "2026-01-11 12:00:00", text: "Heavy snow." }]);
    expect(data.locations[1].alerts).toEqual([]);
    expect(data.not_checked).toEqual(["vail"]);
  });
  it("never reads a 404 as an all-clear", async () => {
    const { call } = await connect();
    const { isError, text } = await call("opensnow_weather_alerts", { locations: ["nowhere"] });
    expect(isError).toBe(true);
    expect(text).toContain("NOT checked");
  });
});

describe("--check", () => {
  const routes = {
    ...ALTA,
    "/forecast/-111.6518,35.1987": { timezone: "America/Phoenix" },
    "/daily-reads/colorado/content": dailyRead(),
    "/forecast/snow-display/alta": alertsFor(["alta", 7, []]),
  };
  const check = async (replies: Record<string, Reply>) => {
    const lines: string[] = [];
    const ok = await runCheck(mockClient(replies).client, "alta", (line) => void lines.push(line));
    return { ok, lines };
  };
  it("passes when every route and assumption holds", async () => {
    const { ok, lines } = await check(routes);
    expect(ok).toBe(true);
    expect(lines.map((line) => line.slice(0, 9).trim())).toEqual(Array(7).fill("ok"));
  });
  it("accepts a key that only covers some routes", async () => {
    const { ok, lines } = await check({ ...routes, "/daily-reads/colorado/content": { status: 403 } });
    expect(ok).toBe(true);
    expect(lines[3]).toMatch(/^no access {2}Daily Snow: .*access level 10/);
  });
  it("says unknown, not failed, when a night is missing", async () => {
    const { ok, lines } = await check({ ...routes, "/forecast/snow-detail/alta": forecast("alta", "Alta", { forecast_semi_daily: [period("Sun 11", "day", { precip_snow: 3 })] }) });
    expect(ok).toBe(true);
    expect(lines.at(-1)).toMatch(/^unknown .*no night and day periods line up/);
    const dry = await check({ ...routes, "/forecast/snow-detail/alta": forecast("alta", "Alta", { forecast_snow_daily: [snowTotal("Sun 11", 0.5)] }) });
    expect(dry.lines.at(-1)).toMatch(/^unknown .*try a snowier place/);
  });
  it("fails on a wrong assumption, a bad key or a changed format", async () => {
    const night = "2026-01-11T01:00:00Z";
    const hourly = forecast("alta", "Alta", { forecast_semi_daily: [period("a", "night", { display_at: night, precip_snow: 0.5 }), period("b", "day", { precip_snow: 0.25 })] });
    expect((await check({ ...routes, "/forecast/snow-detail/alta": hourly })).ok).toBe(false);
    const percent = forecast("alta", "Alta", { forecast_semi_daily: [period("a", "night", { pop: 85 })] });
    expect((await check({ ...routes, "/forecast/snow-detail/alta": percent })).ok).toBe(false);
    expect((await check({ ...routes, "/snow-report/alta": { status: 401 } })).ok).toBe(false);
    expect((await check({ ...routes, "/snow-report/alta": { nope: true } })).ok).toBe(false);
  });
});
