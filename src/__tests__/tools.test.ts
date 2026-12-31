import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it, vi } from "vitest";
import { runCheck } from "../check.js";
import type { OpenSnowClient } from "../client.js";
import { createServer, INSTRUCTIONS, type ServerOptions } from "../server.js";
import { placeList } from "../settings.js";
import { TOOLS } from "../tools.js";
import { alertsFor, attribution, dailyRead, forecast, KEY, mockClient, NOW, period, type Reply, report, snowTotal } from "./fixtures.js";

async function connect(replies: Record<string, Reply | Reply[]> = {}, key = KEY, options: ServerOptions = {}) {
  const mock = mockClient(replies, key);
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([createServer(mock.client, "9.9.9", { now: () => NOW, ...options }).connect(a), client.connect(b)]);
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
      "opensnow_morning_report",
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
      opensnow_morning_report: { favorites: ["alta"], watch: ["vail"] },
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
    expect(data.ski_days[0]).toEqual({ day: "Sun 11", date: "2026-01-11", expected: 9, low: 6, high: 13, ends_at_utc: "2026-01-12T01:00:00Z" });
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
  const days = (...amounts: (number | null)[]) => ({ forecast_snow_daily: amounts.map((amount, i) => snowTotal(`D${i + 1}`, amount, null, null, i)) });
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
    const { call } = await connect({ ...three, "/forecast/snow-detail/spike": forecast("spike", "Spike", days(20, null, null)) });
    const { data } = await call("opensnow_compare_resorts", { locations, rank_by, include_reports: false });
    expect(ranks(data)).toEqual([[1, "Steady"], [null, "Spike"], [null, "Unknown"]]);
    expect(data.resorts[1].not_ranked).toContain("missing for some of the dates");
    expect(data.resorts[0]).not.toHaveProperty("not_ranked");
    expect(data.dates_compared).toEqual(["2026-01-11", "2026-01-12", "2026-01-13"]);
    expect(data).not.toHaveProperty("dates_note");
  });

  it.each([
    ["not when they miss different days", days(9, null, 1), days(null, 2, 2), [[null, "Spike"], [null, "Steady"]], [11, 12, 13], undefined],
    ["on the dates both list, naming the ones left out", { forecast_snow_daily: [snowTotal("D1", 9), null, snowTotal("D3", 1, null, null, 2)] }, days(2, 3, null), [[null, "Steady"], [1, "Spike"]].reverse(), [11, 13], "Not counted, because not every forecast covers them: 2026-01-12."],
    ["when all stop at the same day", days(9, 1, null), days(2, 2, null), [[1, "Spike"], [2, "Steady"]], [11, 12], "No forecast has a snow amount for: 2026-01-13."],
    ["when no forecast lists a day at all", { forecast_snow_daily: [snowTotal("D1", 9), null, snowTotal("D3", 1, null, null, 2)] }, { forecast_snow_daily: [snowTotal("D1", 2), null, snowTotal("D3", 2, null, null, 2)] }, [[1, "Spike"], [2, "Steady"]], [11, 13], "No forecast has a snow amount for: 2026-01-12."],
    ["not when some of the snow has no date", { forecast_snow_daily: [snowTotal("D1", 1), { ...snowTotal("D2", 20), display_at: null }] }, days(2), [[1, "Steady"], [null, "Spike"]], [11], undefined],
    ["not when one date is listed twice and another is missing", { forecast_snow_daily: [snowTotal("D1", 5), snowTotal("D1", 5), snowTotal("D2", null, null, null, 1)] }, days(2, 2), [[1, "Steady"], [null, "Spike"]], [11, 12], undefined],
    ["not when a date is listed twice", { forecast_snow_daily: [snowTotal("D1", 5), snowTotal("D1", 5)] }, days(2), [[1, "Steady"], [null, "Spike"]], [11], undefined],
    ["when all miss a day in the middle", days(9, null, 1), days(2, null, 2), [[1, "Spike"], [2, "Steady"]], [11, 13], "No forecast has a snow amount for: 2026-01-12."],
  ])("ranks equally partial forecasts: %s", async (_, spike, steady, expected, dates, leftOut) => {
    const { call } = await connect({ "/forecast/snow-detail/spike": forecast("spike", "Spike", spike), "/forecast/snow-detail/steady": forecast("steady", "Steady", steady) });
    const { data } = await call("opensnow_compare_resorts", { locations: ["spike", "steady"], include_reports: false });
    expect(ranks(data)).toEqual(expected);
    expect(data.dates_compared).toEqual(dates.map((date) => `2026-01-${date}`));
    expect(data.dates_note).toBe(leftOut);
  });

  it("compares only the dates asked for, wind and rain included", async () => {
    const semi = [
      period("Sat 10", "night", { display_at: "2026-01-11T01:00:00Z", wind_gust_speed: 70, precip_type: 2 }),
      period("Sun 11", "day", { wind_gust_speed: 60 }),
      period("Sun 11", "night", { display_at: "2026-01-12T01:00:00Z", wind_gust_speed: 40, precip_type: 3 }),
      period("Mon 12", "day", { display_at: "2026-01-12T13:00:00Z", wind_gust_speed: 20 }),
    ];
    const { call } = await connect({ ...three, "/forecast/snow-detail/steady": forecast("steady", "Steady", { ...days(9, 1, 2), forecast_semi_daily: semi }) });
    const compare = async (args: object) => (await call("opensnow_compare_resorts", { locations: ["spike", "steady"], include_reports: false, ...args })).data;

    const monday = await compare({ from_date: "2026-01-12", to_date: "2026-01-12" });
    expect(monday.dates_compared).toEqual(["2026-01-12"]);
    expect(ranks(monday)).toEqual([[1, "Spike"], [2, "Steady"]]);
    // Sunday night's snow and rain belong to Monday, the ski day after it.
    expect(monday.resorts[1]).toMatchObject({ total_expected: 1, max_gust: 40, rain_or_mix: ["Sun 11 night (rain)"], ski_days: [{ date: "2026-01-12" }] });
    const sunday = await compare({ to_date: "2026-01-11" });
    expect(ranks(sunday)).toEqual([[1, "Steady"], [2, "Spike"]]);
    expect(sunday.resorts[0]).toMatchObject({ total_expected: 9, max_gust: 70, rain_or_mix: ["Sat 10 night (rain/snow mix)"] });
    expect((await compare({ from_date: "2026-01-12" })).dates_compared).toEqual(["2026-01-12", "2026-01-13"]);
  });

  it("keeps the note short when one date is absurd", async () => {
    const stray = { forecast_snow_daily: [...days(1, 1).forecast_snow_daily, { ...snowTotal("D9", 1), display_at: "2036-01-12T01:00:00Z" }] };
    const { call } = await connect({ ...three, "/forecast/snow-detail/spike": forecast("spike", "Spike", stray) });
    const { data } = await call("opensnow_compare_resorts", { locations: ["spike", "steady"], include_reports: false });
    expect(data.dates_note.length).toBeLessThan(700);
  });

  it("says which of the dates asked for it can't cover", async () => {
    const { call } = await connect(three);
    const compare = (args: object) => call("opensnow_compare_resorts", { locations: ["spike", "steady"], include_reports: false, ...args });
    const { data } = await compare({ from_date: "2026-01-13", to_date: "2026-01-20" });
    expect(data.dates_compared).toEqual(["2026-01-13"]);
    expect(data.dates_note).toBe("Some of the dates you asked for are not covered. These forecasts share 2026-01-11 to 2026-01-13.");
    expect((await compare({ from_date: "2026-01-09", to_date: "2026-01-11" })).data.dates_note).toContain("not covered");
    expect((await compare({ from_date: "2026-01-11", to_date: "2026-01-13" })).data).not.toHaveProperty("dates_note");
    expect((await compare({ from_date: "2026-02-01" })).text).toContain("No forecast for the dates you asked for. These forecasts share 2026-01-11 to 2026-01-13.");
    expect((await compare({ from_date: "2026-01-13", to_date: "2026-01-11" })).text).toBe("from_date is after to_date.");
    const blank = await connect({ "/forecast/snow-detail/spike": forecast("spike", "Spike", days(1, null)), "/forecast/snow-detail/steady": forecast("steady", "Steady", days(1, null)) });
    expect((await blank.call("opensnow_compare_resorts", { locations: ["spike", "steady"], from_date: "2026-01-12" })).text).toContain("gives no snow amounts for these dates: 2026-01-12.");
    expect((await compare({ from_date: "Saturday" })).text).toContain("Use YYYY-MM-DD");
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
    ["the same date in two time zones", "2026-01-11T23:00:00Z", "America/New_York", ["2026-01-11"], 5],
    ["a window that has already moved to the next day", "2026-01-12T23:00:00Z", "America/New_York", ["2026-01-12"], 5],
    ["no time zone", "2026-01-11T23:00:00Z", null, ["2026-01-11", "2026-01-12", "2026-01-13"], null],
    ["an unknown time zone", "2026-01-11T23:00:00Z", "Mars/Base", ["2026-01-11", "2026-01-12", "2026-01-13"], null],
  ])("lines ski days up by their date at the resort: %s", async (_, display_at, timezone, dates, total) => {
    const { call } = await connect({ ...three, "/forecast/snow-detail/spike": forecast("spike", "Spike", { timezone, forecast_snow_daily: [{ ...snowTotal("D1", 5), display_at }] }) });
    const { data } = await call("opensnow_compare_resorts", { locations: ["spike", "steady"], include_reports: false });
    const reversed = await call("opensnow_compare_resorts", { locations: ["steady", "spike"], include_reports: false });
    expect(reversed.data.dates_compared).toEqual(dates);
    expect(data.dates_compared).toEqual(dates);
    const spike = data.resorts.find((row: { name: string }) => row.name === "Spike");
    expect(spike.total_expected).toBe(total);
    expect(spike.not_ranked).toEqual(total === null ? expect.stringContaining("no usable date") : undefined);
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
    expect((await none.call("opensnow_compare_resorts", { locations: ["a", "b"] })).text).toContain("No forecast for any of these");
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

describe("opensnow_morning_report", () => {
  const days = (...amounts: (number | null)[]) => ({ forecast_snow_daily: amounts.map((amount, i) => snowTotal(`D${i + 1}`, amount, null, null, i)) });
  const routes = {
    "/forecast/snow-detail/home": forecast("home", "Home", days(1, 1, 9, 0, 0)),
    "/forecast/snow-detail/local": forecast("local", "Local", days(2, 3, 0, 0, 0)),
    "/forecast/snow-detail/far": forecast("far", "Far", days(0, 5, 15, 0, 0)),
    "/forecast/snow-detail/dry": forecast("dry", "Dry", days(0, 0, 1, 0, 0)),
    "/forecast/snow-detail/blank": forecast("blank", "Blank", days(null, null, null)),
    "/snow-report/home": report("home", "Home", { precip_snow_24h: 6 }),
    "/snow-report/local": report("local", "Local"),
    "/forecast/snow-display/home,local,far,dry,blank": alertsFor(["home", 1, [{ title: "Winter Storm Warning" }]], ["local", 2, []], ["far", 3, []], ["dry", 4, []]),
  };
  const saved = { favorites: ["home", "local"], watch: ["far", "dry", "blank", "home"] };
  const morning = async (args = {}, replies: Record<string, Reply | Reply[]> = routes, places = saved) => {
    const server = await connect(replies, KEY, { saved: places });
    return { ...server, ...(await server.call("opensnow_morning_report", args)) };
  };

  it("ranks the saved favorites over the next two ski days, with recent snow", async () => {
    const { data, urls } = await morning();
    expect(data.favorites.dates_compared).toEqual(["2026-01-11", "2026-01-12"]);
    expect(data.favorites.resorts.map((row: Record<string, unknown>) => [row.rank, row.name, row.total_expected])).toEqual([[1, "Local", 5], [2, "Home", 2]]);
    expect(data.favorites.resorts[1].report).toMatchObject({ new_snow_24h: 6, new_snow_72h: 10, new_snow_5d: 22, season_snowfall: 181, report_age_hours: 5.5 });
    // Two per favorite, one per watched resort, one for all the alerts. "home" is on both lists.
    expect(urls).toHaveLength(8);
  });

  it("names storms at any saved resort, and never calls an unknown forecast quiet", async () => {
    const { data } = await morning();
    expect(data.storms.at_least).toBe(12);
    expect(data.storms.places).toMatchObject([{ name: "Far", link_url: "https://opensnow.com/location/far", total: { expected: 20 }, ski_days: [{ date: "2026-01-12", expected: 5 }, { date: "2026-01-13", expected: 15 }] }]);
    expect(data.storms.below_that.map((place: { name: string }) => place.name)).toEqual(["Home", "Local", "Dry"]);
    expect(data.storms.unknown_days_missing).toEqual([{ name: "Blank", total: { expected: null, ski_days_counted: 0 } }]);
    // The amount itself counts as a storm.
    expect((await morning({ storm_amount: 11 })).data.storms.places.map((place: { name: string }) => place.name)).toEqual(["Far", "Home"]);
    expect((await morning({ units: "metric" })).data.storms.at_least).toBe(30);
  });

  it("includes alerts, and says which places were not checked", async () => {
    const { data } = await morning();
    expect(data.alerts.locations[0]).toMatchObject({ name: "HOME", alerts: [{ title: "Winter Storm Warning" }] });
    expect(data.alerts.not_checked).toEqual(["blank"]);
    const down = await morning({}, { ...routes, "/forecast/snow-display/home,local,far,dry,blank": { status: 404 } });
    expect(down.data.favorites.resorts).toHaveLength(2);
    expect(down.data.alerts.error).toMatch(/^Alerts were not checked\. /);
  });

  it.each([
    ["missing days", days(2, null, null, null, null)],
    ["a short forecast", days(2, 0, 0, 0)],
    ["a first day with no amount", days(null, 0, 0, 0, 0, 0)],
    ["five days that skip one", { forecast_snow_daily: days(2, 0, 9, 0, 0, 0).forecast_snow_daily.map((day, i) => (i === 2 ? null : day)) }],
    ["a day with no date", { forecast_snow_daily: [...days(2, 0, 0, 0).forecast_snow_daily, { ...snowTotal("D5", 0), display_at: null }] }],
  ])("does not call a place quiet with %s", async (_, partial) => {
    const { data } = await morning({}, { ...routes, "/forecast/snow-detail/dry": forecast("dry", "Dry", partial) });
    expect(data.storms.unknown_days_missing.map((place: { name: string }) => place.name)).toEqual(["Dry", "Blank"]);
  });

  it("keeps both ski days when clocks go forward between them", async () => {
    // 5 PM in Denver on March 13 and 14, 2027: 23 hours apart, and the same date in UTC.
    const spring = { forecast_snow_daily: ["2027-03-14T00:00:00Z", "2027-03-14T23:00:00Z"].map((display_at, i) => ({ ...snowTotal(`D${i}`, 4), display_at })) };
    const { call } = await connect({ "/forecast/snow-detail/home": forecast("home", "Home", spring) });
    const { data } = await call("opensnow_snow_forecast", { location: "home" });
    expect(data.total).toEqual({ expected: 8, ski_days_counted: 2 });
    expect(data.ski_days.map((day: { date: string }) => day.date)).toEqual(["2027-03-13", "2027-03-14"]);
  });

  it("does not make a storm out of a day listed twice", async () => {
    const twice = { forecast_snow_daily: [snowTotal("D1", 7), snowTotal("D1", 7), ...days(0, 0, 0, 0, 0).forecast_snow_daily.slice(1)] };
    const { data } = await morning({}, { ...routes, "/forecast/snow-detail/dry": forecast("dry", "Dry", twice) });
    expect(data.storms.places.map((place: { name: string }) => place.name)).toEqual(["Far"]);
    expect(data.storms.unknown_days_missing.map((place: { name: string }) => place.name)).toContain("Dry");
  });

  it("says when it skips a day that one favorite has and another lacks", async () => {
    const late = { forecast_snow_daily: [1, 2, 3, 4].map((day) => snowTotal(`D${day}`, 1, null, null, day)) };
    const { data } = await morning({}, { ...routes, "/forecast/snow-detail/local": forecast("local", "Local", late) });
    expect(data.favorites.dates_compared).toEqual(["2026-01-12"]);
    expect(data.favorites.dates_note).toBe("Not counted, because not every forecast covers them: 2026-01-11. Only 1 of the 2 ski days asked for could be compared.");
    expect((await morning()).data.favorites).not.toHaveProperty("dates_note");
    // A later day only one of them has doesn't matter for the next two.
    const longer = await morning({}, { ...routes, "/forecast/snow-detail/local": forecast("local", "Local", days(2, 3, 0, 0, 0, 4)) });
    expect(longer.data.favorites).not.toHaveProperty("dates_note");
  });

  it("names a place whose alerts could not be looked up", async () => {
    const lost = forecast("dry", "Dry", { ...days(0, 0, 0, 0, 0), slug: null, id: null });
    const alerts = { "/forecast/snow-display/home,local,far,blank": routes["/forecast/snow-display/home,local,far,dry,blank"] };
    const { data } = await morning({}, { ...routes, ...alerts, "/forecast/snow-detail/dry": lost });
    expect(data.alerts).toMatchObject({ not_checked: ["blank"], not_requested: ["Dry"], not_requested_reason: expect.stringContaining("not checked") });
    const only = await morning({ favorites: ["dry"], watch: [] }, { "/forecast/snow-detail/dry": lost });
    expect(only.data.alerts.error).toMatch(/^Alerts were not checked\. /);
  });

  it("takes other resorts and more days for one report", async () => {
    const { data } = await morning({ favorites: ["dry", "home"], watch: [], next_days: 3 });
    expect(data.favorites.resorts.map((row: Record<string, unknown>) => [row.name, row.total_expected])).toEqual([["Home", 11], ["Dry", 1]]);
    expect(data.storms.places).toEqual([]);
  });

  it("carries on without a resort it can't find", async () => {
    const { data } = await morning({}, routes, { favorites: ["home", "typo"], watch: ["gone"] });
    expect(data.favorites.resorts.map((row: { name: string }) => row.name)).toEqual(["Home"]);
    expect(data.failed.map((failure: { location: string }) => failure.location)).toEqual(["typo", "gone"]);
    expect((await morning({}, {})).text).toContain("No forecast for any of these");
  });

  it("reports a malformed saved entry without losing the rest", async () => {
    const { data } = await morning({}, routes, { favorites: ["home", "local"], watch: ["https://opensnow.com/dailysnow/utah"] });
    expect(data.favorites.resorts).toHaveLength(2);
    expect(data.failed).toEqual([{ location: "https://opensnow.com/dailysnow/utah", error: expect.any(String) }]);
  });

  it("says so when no favorite was found", async () => {
    const { data } = await morning({ favorites: ["typo"], watch: ["far"] });
    expect(data.favorites).toEqual({ error: "No forecast for any favorite. See failed." });
  });

  it("says when a day has no amount at any favorite", async () => {
    const { data } = await morning({}, { ...routes, "/forecast/snow-detail/home": forecast("home", "Home", days(null, 1, 1)), "/forecast/snow-detail/local": forecast("local", "Local", days(null, 2, 2)) });
    expect(data.favorites.dates_compared).toEqual(["2026-01-12"]);
    expect(data.favorites.dates_note).toBe("No forecast has a snow amount for: 2026-01-11. Only 1 of the 2 ski days asked for could be compared.");
    // A blank day after the window doesn't matter.
    const tail = days(1, 1, null, 2);
    const fine = await morning({}, { ...routes, "/forecast/snow-detail/home": forecast("home", "Home", tail), "/forecast/snow-detail/local": forecast("local", "Local", tail) });
    expect(fine.data.favorites).not.toHaveProperty("dates_note");
    // With neither day known, nobody is ranked on a later one.
    const later = days(null, null, 9);
    const none = await morning({}, { ...routes, "/forecast/snow-detail/home": forecast("home", "Home", later), "/forecast/snow-detail/local": forecast("local", "Local", later) });
    expect(none.data.favorites.dates_compared).toEqual([]);
    expect(none.data.favorites.resorts.map((row: { rank: number | null }) => row.rank)).toEqual([null, null]);
    expect(none.data.favorites.dates_note).toContain("Only 0 of the 2");
  });

  it("says when fewer days could be compared than asked for", async () => {
    const { data } = await morning({}, { ...routes, "/forecast/snow-detail/local": forecast("local", "Local", days(2)) });
    expect(data.favorites.dates_note).toBe("Not counted, because not every forecast covers them: 2026-01-12. Only 1 of the 2 ski days asked for could be compared.");
  });

  it("keeps a watched resort when neither it nor a favorite is identified", async () => {
    const unnamed = { slug: null, id: null };
    const { data } = await morning({ favorites: ["home"], watch: ["far"] }, {
      "/forecast/snow-detail/home": forecast("home", "Home", { ...days(1, 1, 0, 0, 0), ...unnamed }),
      "/forecast/snow-detail/far": forecast("far", "Far", { ...days(0, 5, 15, 0, 0), ...unnamed }),
    });
    expect(data.storms.places.map((place: { name: string }) => place.name)).toEqual(["Far"]);
  });

  it("lists a watched resort once when another spelling is a favorite", async () => {
    const replies = { ...routes, "/forecast/snow-detail/7": routes["/forecast/snow-detail/home"] };
    const { data } = await morning({ favorites: ["home"], watch: ["7"] }, replies);
    expect(data.storms.below_that).toHaveLength(1);
  });

  describe("with storms_only", () => {
    const quiet = {
      "/forecast/snow-detail/home": routes["/forecast/snow-detail/home"],
      "/forecast/snow-detail/dry": routes["/forecast/snow-detail/dry"],
      "/forecast/snow-display/home,dry": alertsFor(["home", 1, []], ["dry", 4, []]),
    };
    const places = { favorites: ["home"], watch: ["dry"] };

    it("says there is nothing to send, and asks for no snow report", async () => {
      const { data, urls } = await morning({ storms_only: true }, quiet, places);
      expect(data).toMatchObject({ worth_sending: false, reasons: [], storms: { places: [] } });
      expect(data).not.toHaveProperty("favorites");
      expect(urls).toHaveLength(3);
      expect(urls.join()).not.toContain("snow-report");
      expect((await morning()).data).not.toHaveProperty("worth_sending");
    });

    it("gives every reason to send, by name", async () => {
      const { data } = await morning({ storms_only: true }, routes, { ...saved, watch: [...saved.watch, "typo"] });
      expect(data.worth_sending).toBe(true);
      expect(data.reasons).toEqual(["Storm likely: Far", "Weather alert: HOME", "Forecast not checked: typo, Blank", "Alerts not checked: Blank"]);
      expect((await morning({ storms_only: true, storm_amount: 11 }, quiet, places)).data.reasons).toEqual(["Storm likely: Home"]);
    });

    it("never stays quiet when the alerts could not be checked", async () => {
      const down = await morning({ storms_only: true }, { ...quiet, "/forecast/snow-display/home,dry": { status: 404 } }, places);
      expect(down.data).toMatchObject({ worth_sending: true, reasons: ["Alerts not checked: Home, Dry"], alerts: { error: expect.any(String) } });
      const lost = { ...quiet, "/forecast/snow-detail/dry": forecast("dry", "Dry", { ...days(0, 0, 0, 0, 0), slug: null, id: null }), "/forecast/snow-display/home": alertsFor(["home", 1, []]) };
      expect((await morning({ storms_only: true }, lost, places)).data).toMatchObject({ worth_sending: true, reasons: ["Alerts not checked: Dry"] });
    });

    it("works with only a watch list saved", async () => {
      const replies = { ...quiet, "/forecast/snow-display/dry": alertsFor(["dry", 4, []]) };
      expect((await morning({ storms_only: true }, replies, { favorites: [], watch: ["dry"] })).data).toMatchObject({ worth_sending: false, storms: { below_that: [{ name: "Dry" }] } });
      expect((await morning({ storms_only: true }, replies, { favorites: [], watch: [] })).text).toContain("OPENSNOW_FAVORITES=alta,snowbird");
      expect((await morning({}, replies, { favorites: [], watch: ["dry"] })).text).toContain("OPENSNOW_FAVORITES=alta,snowbird");
    });
  });

  it("explains how to save favorites, and limits how many", async () => {
    expect((await morning({}, routes, { favorites: [], watch: [] })).text).toContain("OPENSNOW_FAVORITES=alta,snowbird");
    const { text, urls } = await morning({}, routes, { favorites: Array.from({ length: 11 }, (_, i) => `place${i}`), watch: [] });
    expect(text).toContain("at most 10 favorites");
    expect(urls).toHaveLength(0);
  });
});

describe("placeList", () => {
  it.each([
    [undefined, []],
    ["", []],
    [" alta, snowbird ,,https://opensnow.com/location/brighton\n42", ["alta", "snowbird", "https://opensnow.com/location/brighton", "42"]],
    ["${user_config.favorites}", []],
  ])("reads %j", (setting, expected) => {
    expect(placeList(setting)).toEqual(expected);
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
