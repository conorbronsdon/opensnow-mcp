import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { OpenSnowClient } from "../client.js";
import { MODEL_IDS, type Model, PublicClient } from "../public-client.js";
import { PUBLIC_TOOLS } from "../public-tools.js";
import { createServer, INSTRUCTIONS, PUBLIC_INSTRUCTIONS, type ServerOptions } from "../server.js";
import { placeList } from "../settings.js";
import { findSkiAreas, resolvePlace } from "../ski-areas.js";
import { TOOLS } from "../tools.js";

const HOUR = 3_600;
/** 7 AM on Sunday, January 11 in Denver. The current ski day is the 11th. */
const NOW = new Date("2026-01-11T14:00:00Z");
const DENVER = -7 * HOUR;
const [GFS, ECMWF, ICON, GEM] = MODEL_IDS as [Model, Model, Model, Model];

type Snow = Partial<Record<Model, Record<string, number | null>>>;
interface Weather {
  offset?: number;
  /** Snow in cm by the LOCAL hour it finished falling, "2026-01-11T07". Null makes that hour missing. */
  snow?: Snow;
  /** Amounts for every model, unless `snow` says otherwise. */
  all?: Record<string, number | null>;
  gust?: number;
  rain?: Record<string, number>;
  showers?: Record<string, number | null>;
}

/** Open-Meteo's answer for one place: 15 days back, 8 ahead, from local midnight. */
function openMeteo({ offset = DENVER, snow = {}, all = {}, gust = 20, rain = {}, showers = {} }: Weather = {}) {
  const midnight = Math.floor((NOW.getTime() / 1000 + offset) / 86_400) * 86_400 - offset;
  const time = Array.from({ length: 23 * 24 }, (_, i) => midnight - 15 * 86_400 + i * HOUR);
  const local = time.map((at) => new Date((at + offset) * 1000).toISOString().slice(0, 13));
  const hourly: Record<string, (number | null)[]> = { time };
  const hourly_units: Record<string, string> = { time: "unixtime" };
  for (const model of MODEL_IDS) {
    const amounts = { ...all, ...snow[model] };
    const add = (field: string, unit: string, values: (number | null)[]) => {
      hourly[`${field}_${model}`] = values;
      hourly_units[`${field}_${model}`] = unit;
    };
    add("snowfall", "cm", local.map((hour) => (hour in amounts ? amounts[hour]! : 0)));
    add("rain", "mm", local.map((hour) => rain[hour] ?? 0));
    add("showers", "mm", local.map((hour) => (hour in showers ? showers[hour]! : 0)));
    add("temperature_2m", "°C", local.map((_, i) => (i % 24 === 12 ? 0 : -10)));
    add("wind_gusts_10m", "km/h", local.map(() => gust));
  }
  return { utc_offset_seconds: offset, hourly_units, hourly };
}

const alert = (event: string, status = "Actual") => ({ properties: { event, headline: `${event} until Monday`, severity: "Severe", status, onset: "2026-01-11T05:00:00-07:00", ends: null, expires: "2026-01-12T05:00:00-07:00" } });
const canadianAlert = (name: string, more: Record<string, unknown> = {}) => ({ geometry: null, properties: { alert_name_en: name, status_en: "issued", feature_name_en: "Made-up Valley", risk_colour_en: "yellow", validity_datetime: "2026-01-11T12:00:00.000Z", event_end_datetime: "2026-01-12T12:00:00.000Z", expiration_datetime: "2026-01-12T04:00:00.000Z", ...more } });
const canadian = (features: unknown[], numberMatched = features.length) => json({ type: "FeatureCollection", features, numberMatched, numberReturned: features.length });
const depthData = (id: string, depths: Record<string, number | null>, unit = "in") => ({ stationTriplet: id, data: [{ stationElement: { elementCode: "SNWD", storedUnitCode: unit }, values: Object.entries(depths).map(([date, value]) => ({ date, value })) }] });

interface World {
  weather?: Weather[];
  forecast?: () => Response;
  alerts?: (point: string) => Response;
  canada?: () => Response;
  snotel?: () => Response;
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

function publicClient({ weather = [{}], forecast, alerts = () => json({ features: [] }), canada = () => canadian([]), snotel = () => json([]) }: World = {}) {
  const requests: { url: URL; headers: Headers }[] = [];
  const fake = async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    requests.push({ url, headers: new Headers(init?.headers) });
    if (url.host === "api.weather.gov") return alerts(url.searchParams.get("point")!);
    if (url.host === "api.weather.gc.ca") return canada();
    if (url.host === "wcc.sc.egov.usda.gov") return snotel();
    if (url.host !== "api.open-meteo.com") throw new Error(`unexpected host ${url.host}`);
    if (forecast) return forecast();
    const count = url.searchParams.get("latitude")!.split(",").length;
    const places = Array.from({ length: count }, (_, i) => openMeteo(weather[i] ?? {}));
    return json(count === 1 ? places[0] : places);
  };
  return { requests, publicData: new PublicClient({ version: "9.9.9", fetch: fake as typeof fetch }) };
}

async function connect(world: World = {}, options: ServerOptions = {}, key = "") {
  const { requests, publicData } = publicClient(world);
  const opensnow = new OpenSnowClient({ apiKey: key, fetch: async () => { throw new Error("no OpenSnow requests expected"); } });
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([createServer(opensnow, "9.9.9", { now: () => NOW, publicData, publicOnly: true, ...options }).connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    const text = (result.content as { text: string }[])[0]!.text;
    return { isError: result.isError === true, text, data: result.isError ? undefined : JSON.parse(text) };
  };
  return { requests, mcp: client, call };
}

// Points, so these tests don't depend on the ski-area list.
const A = "A = 40 -111 2500m";
const B = "B = 41 -111 2500m";
const names = (rows: { name: string }[]) => rows.map((row) => row.name);

describe("the server without a key", () => {
  it("offers only the free tools, all read-only and described", async () => {
    const { mcp } = await connect();
    const { tools } = await mcp.listTools();
    expect(names(tools)).toEqual(["snow_morning_report", "snow_forecast", "snow_forecaster_discussion", "find_ski_area"]);
    for (const tool of tools) {
      expect(tool.annotations).toEqual({ readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true });
      for (const [name, schema] of Object.entries(tool.inputSchema.properties ?? {})) expect((schema as { description?: string }).description, `${tool.name}.${name}`).toBeTruthy();
    }
    expect(mcp.getInstructions()).toBe(PUBLIC_INSTRUCTIONS);
  });

  it("offers both sets with a key", async () => {
    const { mcp } = await connect({}, { publicOnly: false }, "key");
    expect(names((await mcp.listTools()).tools)).toEqual([...TOOLS, ...PUBLIC_TOOLS].map((tool) => tool.name));
    expect(mcp.getInstructions()).toBe(`${INSTRUCTIONS}\n\n${PUBLIC_INSTRUCTIONS}`);
  });

  it("credits the real source in every result, never OpenSnow", async () => {
    const { call } = await connect();
    for (const [name, args] of [["snow_morning_report", { favorites: [A] }], ["snow_forecast", { location: A }], ["find_ski_area", { name: "alta" }]] as const) {
      const { data, text } = await call(name, args);
      expect(data.credit, name).toMatchObject({ text: expect.stringMatching(/Open-Meteo|OpenStreetMap/), link_url: expect.stringMatching(/^https:/), note: expect.stringContaining("Not from OpenSnow") });
      expect(text).not.toMatch(/Powered by OpenSnow/);
    }
  });

  it("sends the OpenSnow key to none of the free sources", async () => {
    const { call, requests } = await connect({}, { publicOnly: false }, "secret-key-123");
    await call("snow_morning_report", { favorites: ["Stevens Pass", "Revelstoke"] });
    expect(new Set(requests.map(({ url }) => url.host))).toEqual(new Set(["api.open-meteo.com", "single-runs-api.open-meteo.com", "api.weather.gov", "api.weather.gc.ca", "wcc.sc.egov.usda.gov"]));
    for (const { url, headers } of requests) {
      expect(url.href + JSON.stringify([...headers])).not.toContain("secret-key-123");
      expect(headers.get("user-agent")).toBe("opensnow-mcp/9.9.9");
    }
  });
});

describe("snow_forecast", () => {
  const forecastFor = async (weather: Weather, args: Record<string, unknown> = {}) => (await (await connect({ weather: [weather] })).call("snow_forecast", { location: A, units: "metric", ...args })).data;

  it("counts the night before with the day, from 6 PM to 6 PM", async () => {
    const data = await forecastFor({ all: { "2026-01-11T18": 1, "2026-01-11T19": 2, "2026-01-12T18": 4, "2026-01-12T19": 8 } });
    expect(data.ski_days.slice(0, 3).map((day: { date: string; expected: number }) => [day.date, day.expected])).toEqual([["2026-01-11", 1], ["2026-01-12", 6], ["2026-01-13", 8]]);
    expect(data.ski_days).toHaveLength(7);
    expect(data.ski_days[0]).toMatchObject({ weekday: "Sun" });
  });

  it("gives the middle model, and the lowest and highest as the range", async () => {
    const at = (amount: number) => ({ "2026-01-12T12": amount });
    const { ski_days, next_7_ski_days } = await forecastFor({ snow: { [GFS]: at(2), [ECMWF]: at(10), [ICON]: at(6), [GEM]: at(30) } });
    expect(ski_days[1]).toMatchObject({ expected: 8, low: 2, high: 30, models: 4 });
    expect(next_7_ski_days).toEqual({ expected: 8, low: 2, high: 30, models: 4 });
  });

  it("drops a model from any total it has a missing hour in, instead of reading it as zero", async () => {
    const { ski_days, next_7_ski_days } = await forecastFor({ all: { "2026-01-12T12": 5 }, snow: { [ICON]: { "2026-01-12T12": 50, "2026-01-12T13": null } } });
    expect(ski_days[1]).toMatchObject({ expected: 5, high: 5, models: 3 });
    expect(ski_days[2]).toMatchObject({ expected: 0, models: 4 });
    expect(next_7_ski_days.models).toBe(3);
  });

  it("reports null, not zero, when no model has the whole day", async () => {
    const { ski_days, next_7_ski_days } = await forecastFor({ all: { "2026-01-12T12": null } });
    expect(ski_days[1]).toMatchObject({ expected: null, low: null, high: null, models: 0 });
    expect(next_7_ski_days.expected).toBeNull();
  });

  it("looks back over 3, 7 and 14 ski days, not counting the current one", async () => {
    const { recent_snow } = await forecastFor({ all: { "2026-01-11T05": 100, "2026-01-10T12": 1, "2026-01-07T19": 2, "2026-01-07T18": 4, "2026-01-03T19": 8, "2025-12-27T19": 16, "2025-12-27T18": 32 } });
    expect(recent_snow).toMatchObject({ through: "2026-01-10", last_3_days: { expected: 3 }, last_7_days: { expected: 7 + 8 }, last_14_days: { expected: 15 + 16, models: 4 } });
    expect(recent_snow.by_ski_day).toHaveLength(14);
    expect(recent_snow.by_ski_day[0]).toMatchObject({ date: "2025-12-28", expected: 16 });
  });

  it("counts showers as rain, and doesn't guess when they are missing", async () => {
    const rain = { "2026-01-11T13": 10 };
    expect((await forecastFor({ rain, showers: { "2026-01-11T13": 2, "2026-01-11T14": 0.5 } })).ski_days[0]).toMatchObject({ rain: 12.5 });
    expect((await forecastFor({ rain, showers: { "2026-01-11T14": null } })).ski_days[0]).toMatchObject({ rain: null, expected: 0, models: 4 });
  });

  it("converts units", async () => {
    const weather = { all: { "2026-01-11T12": 25.4 }, gust: 100, rain: { "2026-01-11T13": 12.7 } };
    expect((await forecastFor(weather)).ski_days[0]).toMatchObject({ expected: 25.4, rain: 12.7, max_gust: 100, temperature: { low: -10, high: 0 } });
    const imperial = await forecastFor(weather, { units: "imperial" });
    expect(imperial.ski_days[0]).toMatchObject({ expected: 10, rain: 0.5, max_gust: 62, temperature: { low: 14, high: 32 } });
    expect(imperial).toMatchObject({ units: { snow: "in" }, forecast_elevation: 8202 });
  });

  it("asks for the height of the mountain, not the valley", async () => {
    const { call, requests } = await connect();
    const { data } = await call("snow_forecast", { location: "Revelstoke Mountain Resort", units: "metric" });
    expect(data.lift_elevations.lowest).toBeLessThan(data.forecast_elevation);
    expect(data.forecast_elevation).toBeGreaterThan(1_000);
    expect(requests[0]!.url.searchParams.get("elevation")).toBe(String(data.forecast_elevation));
  });
});

describe("snow_morning_report", () => {
  const morning = async (world: World, args: Record<string, unknown> = {}) => (await connect(world)).call("snow_morning_report", { favorites: [A, B], units: "metric", ...args });

  it("ranks favorites on the next ski days only, sharing a rank when equal", async () => {
    const { data } = await morning({ weather: [{ all: { "2026-01-11T12": 1, "2026-01-13T12": 90 } }, { all: { "2026-01-12T12": 5 } }, { all: { "2026-01-11T12": 1 } }] }, { favorites: [A, B, "C = 42 -111 2500m"] });
    expect(data.favorites.dates_compared).toEqual(["2026-01-11", "2026-01-12"]);
    expect(data.favorites.resorts.map((row: { rank: number; name: string; total: { expected: number } }) => [row.rank, row.name, row.total.expected])).toEqual([[1, "B", 5], [2, "A", 1], [2, "C", 1]]);
  });

  it("leaves a place without full data unranked and last", async () => {
    const { data } = await morning({ weather: [{ all: { "2026-01-12T12": null } }, {}] });
    expect(data.favorites.resorts.map((row: { rank: number; name: string }) => [row.rank, row.name])).toEqual([[1, "B"], [null, "A"]]);
  });

  it("compares the same dates when one time zone is already on the next ski day", async () => {
    // It is 11 PM on the 11th in Japan, so the ski day there is the 12th.
    const { data } = await morning({ weather: [{ all: { "2026-01-11T12": 50 } }, { offset: 9 * HOUR, all: { "2026-01-12T12": 3 } }] });
    expect(data.favorites.dates_compared).toEqual(["2026-01-12", "2026-01-13"]);
    expect(names(data.favorites.resorts)).toEqual(["B", "A"]);
  });

  it("separates storms most models show from ones only some do", async () => {
    const at = (amount: number) => ({ "2026-01-16T12": amount });
    const { data } = await morning(
      { weather: [{ all: at(30) }, { all: at(5), snow: { [GEM]: at(80) } }, { all: at(29) }, { all: { "2026-01-16T12": null } }] },
      { watch: ["C = 42 -111 2500m", "D = 43 -111 2500m"] },
    );
    expect(data.storms.at_least).toBe(30);
    expect(data.storms.likely).toMatchObject([{ name: "A", models_reaching_amount: 4, snowiest_days: [{ date: "2026-01-16", expected: 30 }] }]);
    expect(data.storms.possible).toMatchObject([{ name: "B", models_reaching_amount: 1, total: { expected: 5, high: 80 } }]);
    expect(names(data.storms.below_that)).toEqual(["C"]);
    expect(names(data.storms.unknown)).toEqual(["D"]);
  });

  it("does not count snow after the 7th ski day as part of a storm", async () => {
    const { data } = await morning({ weather: [{ all: { "2026-01-17T18": 40 } }, { all: { "2026-01-17T19": 40 } }] });
    expect(names(data.storms.likely)).toEqual(["A"]);
  });

  it("uses saved resorts, and can report storms alone", async () => {
    const saved = { favorites: [A], watch: [B, A] };
    const { call, requests } = await connect({ weather: [{}, { all: { "2026-01-12T12": 60 } }] }, { saved });
    const { data } = await call("snow_morning_report");
    expect(names(data.favorites.resorts)).toEqual(["A"]);
    expect(names(data.storms.likely)).toEqual(["B"]);
    expect(names(data.storms.below_that)).toEqual(["A"]);
    expect(requests.filter(({ url }) => url.host === "api.open-meteo.com")).toHaveLength(1);
    const storms = (await call("snow_morning_report", { favorites: [] })).data;
    expect(storms).not.toHaveProperty("favorites");
    expect(storms.storms.below_that.length + storms.storms.likely.length).toBe(2);
  });

  it("lists a name it can't place, and still reports the others", async () => {
    const { data } = await morning({}, { favorites: ["Nowhere At All", A] });
    expect(data.failed).toEqual([{ location: "Nowhere At All", error: expect.stringContaining("No ski area called") }]);
    expect(names(data.favorites.resorts)).toEqual(["A"]);
    const none = await morning({}, { favorites: ["Nowhere At All"] });
    expect(none).toMatchObject({ isError: true, text: expect.stringContaining("Nowhere At All") });
    const onlyWatched = await morning({}, { favorites: ["Nowhere At All"], watch: [A] });
    expect(onlyWatched.data.favorites).toEqual({ error: expect.stringContaining("See failed") });
  });

  it("shows a place with no data as unknown beside one that has it", async () => {
    const empty = openMeteo();
    for (const name of Object.keys(empty.hourly)) if (name !== "time") empty.hourly[name] = empty.hourly[name]!.map(() => null);
    const { data } = await morning({ forecast: () => json([empty, openMeteo({ all: { "2026-01-11T12": 5 } })]) });
    expect(data.favorites.resorts.map((row: { rank: number; name: string }) => [row.rank, row.name])).toEqual([[1, "B"], [null, "A"]]);
    expect(names(data.storms.unknown)).toEqual(["A"]);
  });

  it("explains itself when nothing is saved, or too much is", async () => {
    expect(await (await connect()).call("snow_morning_report")).toMatchObject({ isError: true, text: expect.stringContaining("OPENSNOW_FAVORITES") });
    const many = Array.from({ length: 11 }, (_, i) => `P${i} = ${i} 0 1000m`);
    expect(await (await connect({}, { saved: { favorites: many, watch: [] } })).call("snow_morning_report")).toMatchObject({ isError: true, text: expect.stringContaining("at most 10") });
  });
});

describe("snow_morning_report with storms_only", () => {
  const big = { all: { "2026-01-16T12": 40 } };
  const check = async (world: World, args: Record<string, unknown> = {}, options: ServerOptions = {}) => {
    const server = await connect(world, options);
    return { ...server, ...(await server.call("snow_morning_report", { units: "metric", storms_only: true, ...args })) };
  };

  it("reports uncertain Canadian coverage without treating it as a failed storm check", async () => {
    const { data } = await check(
      { alerts: () => json({}, 400), canada: () => canadian([]) },
      { favorites: ["Hut = 51 -118 2000m"] },
    );
    expect(data).toMatchObject({
      worth_sending: false,
      reasons: [],
      alerts: { not_checked: [{ place: "Hut", reason: expect.stringContaining("can't tell") }] },
    });
  });

  it("says there is nothing to send when every place was checked and is quiet", async () => {
    const { data } = await check({}, { favorites: [A], watch: [B] });
    expect(data).toMatchObject({ worth_sending: false, reasons: [], storms: { likely: [], possible: [] }, alerts: { active: [] } });
    expect(names(data.storms.below_that)).toEqual(["A", "B"]);
  });

  it("counts a storm at a favorite as well as at a watched resort", async () => {
    const { data } = await check({ weather: [big, big, {}] }, {}, { saved: { favorites: [A], watch: [B, "C = 42 -111 2500m"] } });
    expect(data).toMatchObject({ worth_sending: true, reasons: ["Storm likely: A, B"] });
    expect(data).not.toHaveProperty("favorites");
  });

  it("does not send for a storm that only some models show, but lists it", async () => {
    const { data } = await check({ weather: [{ snow: { [GEM]: { "2026-01-16T12": 80 } } }] }, { favorites: [A] });
    expect(data).toMatchObject({ worth_sending: false, storms: { possible: [{ name: "A" }] } });
  });

  it("sends for a weather alert", async () => {
    const { data } = await check({ alerts: (point) => json({ features: point.startsWith("41") ? [alert("Winter Storm Warning"), alert("High Wind Warning")] : [] }) }, { favorites: [A, B] });
    expect(data).toMatchObject({ worth_sending: true, reasons: ["Weather alert: B"], alerts: { active: [{ event: "Winter Storm Warning" }, { event: "High Wind Warning" }] } });
  });

  it("never stays quiet about a place it could not check", async () => {
    const unnamed = await check({}, { favorites: ["Nowhere At All", A] });
    expect(unnamed.data).toMatchObject({ worth_sending: true, reasons: ["Forecast not checked: Nowhere At All"], failed: [{ location: "Nowhere At All" }] });
    const blank = await check({ weather: [{ all: { "2026-01-16T12": null } }] }, { favorites: [A] });
    expect(blank.data).toMatchObject({ worth_sending: true, reasons: ["Forecast not checked: A"] });
    const alertsDown = await check({ alerts: () => json({}, 503) }, { favorites: [A, B] });
    expect(alertsDown.data).toMatchObject({ worth_sending: true, reasons: ["Alerts not checked: A, B"] });
    expect(await check({ forecast: () => json({}, 500) }, { favorites: [A] })).toMatchObject({ isError: true, text: "Open-Meteo returned 500." });
  });

  it("does not send every day for a place no alert service covers", async () => {
    const { data } = await check({ alerts: () => json({}, 400) }, { favorites: [A] });
    expect(data).toMatchObject({ worth_sending: false, reasons: [], alerts: { not_checked: [{ place: "A", reason: expect.stringContaining("Outside the US") }] } });
  });

  it("asks only for the forecast and the alerts", async () => {
    const { requests, data } = await check({}, { favorites: ["Stevens Pass"] });
    expect(requests.map(({ url }) => url.host).sort()).toEqual(["api.open-meteo.com", "api.weather.gov"]);
    expect(data.storms).not.toHaveProperty("forecast_change");
    expect((await (await connect({})).call("snow_morning_report", { favorites: [A] })).data).not.toHaveProperty("worth_sending");
  });
});

describe("alerts", () => {
  const alertsFor = async (alerts: World["alerts"]) => (await (await connect({ alerts })).call("snow_morning_report", { favorites: [A, B] })).data.alerts;

  it("lists real alerts and drops tests", async () => {
    const result = await alertsFor((point) => json({ features: point.startsWith("40") ? [alert("Winter Storm Warning"), alert("Test Message", "Test")] : [] }));
    expect(result).toEqual({ active: [{ place: "A", event: "Winter Storm Warning", headline: "Winter Storm Warning until Monday", severity: "Severe", starts: "2026-01-11T05:00:00-07:00", ends: "2026-01-12T05:00:00-07:00" }] });
  });

  it("never lets an unchecked place look alert-free", async () => {
    const result = await alertsFor((point) => (point.startsWith("40") ? json({}, 400) : json({}, 503)));
    expect(result).toMatchObject({ active: [], warning: expect.stringContaining("not_checked") });
    expect(result.not_checked).toEqual([{ place: "A", reason: expect.stringContaining("Outside the US") }, { place: "B", reason: expect.stringContaining("503") }]);
    // Being refused is not the same as being outside the US.
    expect((await alertsFor(() => json({}, 403))).not_checked[0].reason).toContain("403");
  });
});

describe("alerts in Canada", () => {
  const REVELSTOKE = "Revelstoke Mountain Resort";
  const alertsAt = async (location: string, world: World) => {
    const { call, requests } = await connect(world);
    const { data } = await call("snow_forecast", { location });
    return { alerts: data.alerts, asked: requests.map(({ url }) => url).filter(({ host }) => host.startsWith("api.weather.")) };
  };

  it("lists a named resort's alerts from Canada's weather service, in its own words", async () => {
    const { alerts, asked } = await alertsAt(REVELSTOKE, { canada: () => canadian([canadianAlert("snowfall warning"), canadianAlert("special weather statement", { status_en: "continued", risk_colour_en: null, event_end_datetime: null })]) });
    const shared = { place: REVELSTOKE, headline: null, severity: null, starts: "2026-01-11T12:00:00.000Z", area: "Made-up Valley", source: "Environment and Climate Change Canada" };
    expect(alerts).toEqual({ active: [{ ...shared, event: "snowfall warning", colour: "yellow", ends: "2026-01-12T12:00:00.000Z" }, { ...shared, event: "special weather statement", colour: null, ends: "2026-01-12T04:00:00.000Z" }] });
    expect(asked.map(({ host }) => host)).toEqual(["api.weather.gc.ca"]);
    const { latitude, longitude } = resolvePlace(REVELSTOKE);
    const [west, south, east, north] = asked[0]!.searchParams.get("bbox")!.split(",").map(Number);
    expect([west, south, east, north]).toEqual([longitude, latitude, longitude, latitude]);
  });

  it("leaves out alerts that are over", async () => {
    const { alerts } = await alertsAt(REVELSTOKE, { canada: () => canadian([canadianAlert("wind warning", { status_en: "ended" }), canadianAlert("snowfall warning")]) });
    expect(alerts.active.map(({ event }: { event: string }) => event)).toEqual(["snowfall warning"]);
  });

  it("lists the resort as not checked when the request fails, changes format or is cut short", async () => {
    const { status_en: _, ...noStatus } = canadianAlert("wind warning").properties;
    for (const [canada, reason] of [
      [() => json({}, 503), "503"],
      [() => json({}, 400), "400"],
      [() => json({ features: [] }), "unexpected format"],
      [() => canadian([{ properties: noStatus }]), "unexpected format"],
      [() => canadian([canadianAlert("wind warning", { status_en: "ended" })], 2), "number of alerts"],
    ] as const) {
      const { alerts } = await alertsAt(REVELSTOKE, { canada });
      expect(alerts).toMatchObject({ active: [], not_checked: [{ place: REVELSTOKE, reason: expect.stringContaining(reason) }], warning: expect.any(String) });
    }
  });

  it("never lets a point that may not be in Canada look alert-free", async () => {
    const outside = () => json({}, 400);
    const point = "Hut = 51 -118 2000m";
    const empty = (await alertsAt(point, { alerts: outside })).alerts;
    expect(empty).toMatchObject({ active: [], not_checked: [{ place: "Hut", reason: expect.stringContaining("can't tell") }] });
    const found = (await alertsAt(point, { alerts: outside, canada: () => canadian([canadianAlert("snowfall warning")]) })).alerts;
    expect(found).toMatchObject({ active: [{ place: "Hut", event: "snowfall warning" }] });
    expect(found).not.toHaveProperty("not_checked");
    // Nothing failed, so it must be told apart from a check that did.
    const { publicData } = publicClient({ alerts: outside });
    expect(await publicData.alerts(resolvePlace(point))).toEqual({ not_covered: expect.stringContaining("can't tell") });
    // A failed US check is not a sign that the point is in Canada.
    expect((await alertsAt(point, { alerts: () => json({}, 503) })).asked.map(({ host }) => host)).toEqual(["api.weather.gov"]);
    expect((await alertsAt("Alps = 46 7.7 2000m", { alerts: outside })).asked.map(({ host }) => host)).toEqual(["api.weather.gov"]);
  });
});

describe("measured snow depth", () => {
  const STEVENS = resolvePlace("Stevens Pass").station!.id;
  const depthsFor = async (snotel: World["snotel"], units = "imperial") => (await (await connect({ snotel })).call("snow_forecast", { location: "Stevens Pass", units })).data.measured_snow_depth;

  it("gives the latest reading and the one 14 days before it", async () => {
    const snotel = () => json([depthData(STEVENS, { "2025-12-26": 9, "2025-12-27": 20, "2026-01-09": 48, "2026-01-10": 50, "2026-01-11": null })]);
    expect(await depthsFor(snotel)).toMatchObject({ station: "Stevens Pass", date: "2026-01-10", depth: 50, depth_14_days_before: 20 });
    expect(await depthsFor(snotel, "metric")).toMatchObject({ depth: 127, depth_14_days_before: 51 });
  });

  it("says so when a reading is missing, old or could not be fetched", async () => {
    expect(await depthsFor(() => json([depthData(STEVENS, { "2026-01-10": 50 })]))).toMatchObject({ depth: 50, depth_14_days_before: null });
    // The ski day is already the 12th at 7 PM, but the reading is three calendar days old.
    const evening = await connect({ weather: [{ offset: -8 * HOUR }], snotel: () => json([depthData(STEVENS, { "2026-01-08": 50 })]) }, { now: () => new Date("2026-01-12T03:00:00Z") });
    expect((await evening.call("snow_forecast", { location: "Stevens Pass" })).data.measured_snow_depth).toMatchObject({ date: "2026-01-08", depth: 50 });
    expect(await depthsFor(() => json([depthData(STEVENS, { "2026-01-07": 50 })]))).toMatchObject({ error: expect.stringContaining("last 3 days") });
    expect(await depthsFor(() => json([]))).toMatchObject({ error: expect.any(String) });
    expect(await depthsFor(() => json({}, 500))).toMatchObject({ station: "Stevens Pass", error: expect.stringContaining("500") });
    expect(await depthsFor(() => json([depthData(STEVENS, { "2026-01-10": 50 }, "cm")]))).toMatchObject({ error: expect.stringContaining("unexpected units") });
  });

  it("is null where there is no station", async () => {
    const { call, requests } = await connect();
    expect((await call("snow_forecast", { location: A })).data.measured_snow_depth).toBeNull();
    expect(requests.map(({ url }) => url.host)).not.toContain("wcc.sc.egov.usda.gov");
  });
});

describe("bad answers from Open-Meteo", () => {
  const failure = async (forecast: World["forecast"]) => {
    const { isError, text } = await (await connect({ forecast })).call("snow_forecast", { location: A });
    expect(isError).toBe(true);
    expect(text).not.toContain("latitude=");
    return text;
  };
  const broken = (change: (answer: ReturnType<typeof openMeteo>) => void) => () => {
    const answer = openMeteo();
    change(answer);
    return json(answer);
  };

  it("become clear errors, not wrong numbers", async () => {
    expect(await failure(() => json({}, 429))).toContain("Try again in an hour");
    expect(await failure(() => json({}, 500))).toContain("Open-Meteo returned 500");
    expect(await failure(() => new Response("<html>"))).toContain("unexpected JSON");
    expect(await failure(() => json({ hourly: {} }))).toContain("unexpected format");
    expect(await failure(() => { throw new TypeError("fetch failed https://api.open-meteo.com/?latitude=40"); })).toBe("Could not reach api.open-meteo.com.");
    expect(await failure(() => { throw new DOMException("x", "TimeoutError"); })).toContain("did not answer within 20 seconds");
    expect(await failure(() => json([openMeteo(), openMeteo()]))).toContain("number of places");
    expect(await failure(broken(({ hourly }) => hourly.time!.splice(5, 1)))).toContain("gap in time");
    expect(await failure(broken(({ hourly }) => hourly[`snowfall_${GFS}`]!.pop()))).toContain("length or unit");
    expect(await failure(broken(({ hourly_units }) => (hourly_units[`snowfall_${GFS}`] = "inch")))).toContain("length or unit");
    expect(await failure(broken(({ hourly }) => MODEL_IDS.forEach((model) => delete hourly[`snowfall_${model}`])))).toContain("no snowfall");
  });

  it("work with the models that did answer", async () => {
    const { call } = await connect({ forecast: broken(({ hourly }) => delete hourly[`snowfall_${ICON}`]) });
    const { data } = await call("snow_forecast", { location: A });
    expect(data.models).toEqual(["GFS (US)", "ECMWF (Europe)", "GEM (Canada)"]);
    expect((await call("snow_morning_report", { favorites: [A] })).data.models).toEqual(data.models);
    expect(data.ski_days[0].models).toBe(3);
  });
});

describe("finding a ski area", () => {
  it.each([
    ["Stevens Pass", "Stevens Pass", "Washington"],
    ["stevens-pass", "Stevens Pass", "Washington"],
    ["https://opensnow.com/location/stevens-pass", "Stevens Pass", "Washington"],
    ["Crystal Mountain Washington", "Crystal Mountain", "Washington"],
    ["crystal mountain, WA", "Crystal Mountain", "Washington"],
    ["Revelstoke", "Revelstoke Mountain Resort", "British Columbia"],
    ["Fernie", "Fernie Alpine Resort", "British Columbia"],
    ["alta", "Alta Ski Area", "Utah"],
    ["Whistler", "Whistler Blackcomb", "British Columbia"],
    ["Niseko United", "Niseko United", "Japan"],
  ])("finds %s", (query, name, region) => {
    expect(resolvePlace(query)).toMatchObject({ name, region: expect.stringContaining(region) });
  });

  it("asks instead of guessing between two", () => {
    expect(() => resolvePlace("Crystal Mountain")).toThrow(/matches \d+ ski areas: .*Michigan.*Washington/);
    // Only Washington's is also listed under this name, but both could be meant.
    expect(() => resolvePlace("Crystal Mountain Resort")).toThrow(/matches \d+ ski areas: .*Michigan.*Washington/);
  });

  it.each([
    ["Baker", "Maine", "Washington"],
    ["Timberline", "Oregon", "West Virginia"],
  ])("asks which one a short name means: %s", (name, one, other) => {
    expect(() => resolvePlace(name)).toThrow(new RegExp(`matches 2 ski areas: .*${one}.*${other}`));
  });

  it("still takes a full name, a short name with its state, or a short name only one place has", () => {
    const region = (name: string) => resolvePlace(name).region!.split(",")[0];
    expect(["Mt Baker", "Baker Washington", "Baker Mountain", "Timberline Lodge", "Timberline Oregon", "Bachelor", "Alta"].map(region)).toEqual(["Washington", "Washington", "Maine", "Oregon", "Oregon", "Oregon", "Utah"]);
  });

  it("finds Hunter Mountain in New York, not the resort in Japan", () => {
    for (const name of ["Hunter", "Hunter Mountain", "Hunter Mountain NY"]) expect(resolvePlace(name), name).toMatchObject({ name: "Hunter Mountain", region: "New York, United States" });
    expect(resolvePlace("Hunter Japan").name).toBe("Hunter Mountain Shiobara Ski Area");
    const { base_m, top_m, latitude, longitude } = resolvePlace("Hunter");
    expect([latitude, longitude].map(Math.round)).toEqual([42, -74]);
    expect([base_m, top_m]).toEqual([495, 973]);
  });

  it("does not settle on a short name alone when it could mean several places", () => {
    for (const name of ["Seymour", "Snow"]) expect(() => resolvePlace(name), name).toThrow(/matches \d+ ski areas/);
  });

  it("lets the exact name settle it once the region is known, or when all are in one spot", () => {
    expect(findSkiAreas("Bluewood").map((place) => place.name)).toEqual(["Bluewood"]);
    expect(findSkiAreas("Bluewood Ski Area Washington").map((place) => place.name)).toEqual(["Bluewood Ski Area"]);
  });

  it("gives a location that picks out each match", async () => {
    const { call } = await connect();
    // Two hills called Nollen are both in Switzerland, so only a point tells them apart.
    for (const name of ["Crystal Mountain", "Nollen"]) {
      const { data } = await call("find_ski_area", { name });
      expect(data.matches).toBeGreaterThan(1);
      for (const { location, latitude } of data.ski_areas) expect(resolvePlace(location).latitude).toBe(latitude);
    }
  });

  it("does not match on words like mountain or resort alone", () => {
    expect(findSkiAreas("Nowhere Mountain Resort")).toEqual([]);
    expect(findSkiAreas("mountain resort")).toEqual([]);
    expect(findSkiAreas("  ")).toEqual([]);
  });

  it("reads points, with the height in feet or metres", () => {
    expect(resolvePlace("Hut = 47.745, -121.089, 5000 ft")).toMatchObject({ name: "Hut", latitude: 47.745, longitude: -121.089, forecast_m: 1524, station: null });
    expect(resolvePlace("47.745 -121.089 1500m")).toMatchObject({ name: "47.745, -121.089", forecast_m: 1500 });
    expect(() => resolvePlace("95 0 100m")).toThrow("not a point on Earth");
  });

  it("forecasts for halfway up the lifts", () => {
    expect(findSkiAreas("United States")).toEqual([]);
    for (const query of ["Alta Ski Area", "Snowbird", "Vail"]) {
      const { base_m, top_m, forecast_m } = resolvePlace(query);
      expect(top_m! - base_m!).toBeGreaterThan(500);
      expect(forecast_m).toBe(Math.round((base_m! + top_m!) / 2));
    }
  });

  it("splits saved lists on semicolons when names hold commas", () => {
    expect(placeList("Crystal Mountain, WA; Alta")).toEqual(["Crystal Mountain, WA", "Alta"]);
    expect(placeList("alta, snowbird")).toEqual(["alta", "snowbird"]);
  });
});
