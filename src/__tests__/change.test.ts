import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { earlierForecasts, earlierRun, shapeChanges } from "../change.js";
import { OpenSnowClient } from "../client.js";
import { type EarlierForecast, type HourlyForecast, type Model, PublicClient } from "../public-client.js";
import { createServer } from "../server.js";
import { resolvePlace } from "../ski-areas.js";

const HOUR = 3_600;
/** 7 AM on Sunday, January 11 in Denver. The current ski day is the 11th, and the 7th is the 17th. */
const NOW = new Date("2026-01-11T14:00:00Z");
const RUN = "2026-01-10T00:00:00.000Z";
const DENVER = -7 * HOUR;
const GFS = "gfs_seamless";
const ECMWF = "ecmwf_ifs025";
const GEM = "gem_seamless";
const MODELS = [GFS, ECMWF, GEM] as const;

const place = resolvePlace("A = 40 -111 2500m");
const unix = (iso: string) => Date.parse(`${iso}:00:00Z`) / 1000;
/** cm by the UTC hour it finished falling. Null makes that hour missing. */
type Snow = Partial<Record<Model, Record<string, number | null> | null>>;
const STORM = "2026-01-16T20";

function hourly(from: number, hours: number, snow: Snow) {
  const time = Array.from({ length: hours }, (_, i) => from + i * HOUR);
  const lists: Partial<Record<Model, (number | null)[]>> = {};
  for (const model of [...MODELS, "icon_seamless"] as Model[]) {
    if (snow[model] === null) continue;
    const amounts = new Map(Object.entries(snow[model] ?? {}).map(([hour, value]) => [unix(hour), value]));
    lists[model] = time.map((at) => (amounts.has(at) ? amounts.get(at)! : 0));
  }
  return { time, lists };
}
function latest(snow: Snow = {}, { offset = DENVER, shift = 0, hours = 10 * 24 } = {}): HourlyForecast {
  const { time, lists } = hourly(unix("2026-01-09T07") + shift, hours, snow);
  return { time, offset, values: Object.fromEntries(Object.entries(lists).map(([model, snowfall]) => [model, { snowfall }])) };
}
function older(snow: Snow = {}): EarlierForecast {
  const { time, lists } = hourly(Date.parse(RUN) / 1000, 9 * 24, snow);
  return { time, snowfall: lists };
}
/** The same hour for each model in turn: GFS, ECMWF, GEM. */
const at = (amounts: number[], hour = STORM): Snow => Object.fromEntries(MODELS.map((model, i) => [model, { [hour]: amounts[i] ?? 0 }]));
const compare = (now: HourlyForecast, before: EarlierForecast | { error: string }, units: "metric" | "imperial" = "metric") => shapeChanges([{ place, forecast: now }], new Map([[place, before]]), units, NOW);

describe("the change since about a day ago", () => {
  it("compares each model with itself, then takes the middle change", () => {
    // The medians are 40 and 20, so subtracting them would wrongly say 20.
    const result = compare(latest(at([60, 40, 10])), older(at([20, 23, 0])));
    expect(result.big_changes).toEqual([{ name: "A", dates: { first: "2026-01-11", last: "2026-01-17" }, change: 17, low: 10, high: 40, models: 3, models_moving_that_way: 3 }]);
    expect(result).toMatchObject({ models_disagree: [], small_changes: [], big_change_is: 15, earlier_run: { started: RUN, hours_old: 38 } });
    expect(result).not.toHaveProperty("unknown");
  });

  it("reports a drop the same way", () => {
    const result = compare(latest(at([0, 5, 10])), older(at([30, 25, 12])));
    expect(result.big_changes).toMatchObject([{ change: -20, low: -30, high: -2, models_moving_that_way: 3 }]);
  });

  it.each([
    ["metric", 15, "big_changes", 15],
    ["metric", 14.9, "small_changes", 14.9],
    ["metric", -15, "big_changes", -15],
    ["metric", -14.9, "small_changes", -14.9],
    ["imperial", 15.2, "big_changes", 6],
    ["imperial", 15, "small_changes", 5.9],
    ["imperial", -15.2, "big_changes", -6],
    ["imperial", -15, "small_changes", -5.9],
  ] as const)("in %s puts %d cm in %s", (units, cm, list, change) => {
    const amounts = at([20 + cm, 20 + cm, 20 + cm]);
    const result = compare(latest(amounts), older(at([20, 20, 20])), units);
    expect(result[list]).toMatchObject([{ change }]);
    expect(result.big_changes.length + result.small_changes.length + result.models_disagree.length).toBe(1);
  });

  it("does not call it up or down when models moved far in opposite directions", () => {
    const mostlyUp = compare(latest(at([39, 18, 0])), older(at([0, 0, 23])));
    expect(mostlyUp.big_changes).toEqual([]);
    expect(mostlyUp.models_disagree).toMatchObject([{ change: 18, low: -23, high: 39, models: 3, models_moving_that_way: 2 }]);
    expect(compare(latest(at([35, 0, 0])), older(at([0, 9, 93]))).models_disagree).toMatchObject([{ change: -9, low: -93, high: 35 }]);
    // One model moving far while the others hold is not a split.
    expect(compare(latest(at([35, 0, 0])), older(at([0, 1, 0]))).small_changes).toMatchObject([{ change: 0, high: 35 }]);
  });

  it("does not let one of two models decide", () => {
    const result = compare(latest({ ...at([40, 0]), [GEM]: null }), older());
    expect(result.big_changes).toEqual([]);
    expect(result.models_disagree).toMatchObject([{ change: 20, low: 0, high: 40, models: 2, models_moving_that_way: 1 }]);
  });

  it("counts only the 7 ski days, by the hour the snow ended", () => {
    // 6 PM in Denver is 01 UTC. The first pair is inside, the second outside.
    const total = (hour: string) => compare(latest(at([20, 20, 20], hour)), older()).big_changes.length;
    expect([total("2026-01-11T02"), total("2026-01-18T01")]).toEqual([1, 1]);
    expect([total("2026-01-11T01"), total("2026-01-18T02")]).toEqual([0, 0]);
  });

  it("never reads a missing hour as no change", () => {
    const missing = { [STORM]: null };
    // Leaving GEM out changes the middle, from 20 to 30.
    const three = [latest(at([40, 20, 4])), older()] as const;
    expect(compare(...three).big_changes).toMatchObject([{ change: 20, models: 3 }]);
    expect(compare(three[0], older({ [GEM]: missing })).big_changes).toMatchObject([{ change: 30, models: 2 }]);
    expect(compare(latest({ ...at([40, 20]), [GEM]: missing }), older()).big_changes).toMatchObject([{ change: 30, models: 2 }]);
    expect(compare(three[0], older({ [GEM]: null })).big_changes).toMatchObject([{ change: 30, models: 2 }]);

    const one = compare(three[0], older({ [GEM]: missing, [GFS]: null }));
    expect(one).toMatchObject({ big_changes: [], models_disagree: [], small_changes: [], unknown: [{ name: "A", reason: expect.stringContaining("Fewer than two models") }] });
  });

  it("never uses ICON, whose older runs stop too early", () => {
    expect(compare(latest({ icon_seamless: { [STORM]: 90 } }), older()).small_changes).toMatchObject([{ change: 0, high: 0, models: 3 }]);
  });

  it("is unknown when the hours don't line up, the week is cut short, or there is no earlier forecast", () => {
    const reason = (...args: Parameters<typeof compare>) => {
      const { unknown, big_changes, small_changes, models_disagree } = compare(...args);
      expect([big_changes, small_changes, models_disagree]).toEqual([[], [], []]);
      return unknown![0]!.reason;
    };
    expect(reason(latest({}, { offset: 5.5 * HOUR, shift: HOUR / 2 }), older())).toContain("don't line up");
    expect(reason(latest({}, { hours: 8 * 24 }), older())).toContain("all 7 ski days");
    expect(reason(latest(), { error: "Open-Meteo returned 503." })).toBe("Open-Meteo returned 503.");
    expect(shapeChanges([{ place, forecast: latest() }], new Map(), "metric", NOW).unknown).toEqual([{ name: "A", reason: "Not requested." }]);
  });
});

describe("the earlier run", () => {
  it.each([
    ["2026-01-11T14:00:00Z", "2026-01-10T00:00:00.000Z"],
    ["2026-01-11T17:59:59Z", "2026-01-10T00:00:00.000Z"],
    ["2026-01-11T18:00:00Z", "2026-01-10T12:00:00.000Z"],
    ["2026-01-12T05:59:59Z", "2026-01-10T12:00:00.000Z"],
    ["2026-01-12T06:00:00Z", "2026-01-11T00:00:00.000Z"],
  ])("at %s is the one from %s", (now, run) => {
    expect(earlierRun(new Date(now)).toISOString()).toBe(run);
  });
});

/** Open-Meteo's answer for one past run. */
function runAnswer(snow: Snow = {}, start = RUN) {
  const { time, lists } = hourly(Date.parse(start) / 1000, 9 * 24, snow);
  const named = MODELS.flatMap((model) => (lists[model] ? [[`snowfall_${model}`, lists[model]] as const] : []));
  return { utc_offset_seconds: 0, hourly_units: Object.fromEntries([["time", "unixtime"], ...named.map(([name]) => [name, "cm"])]) as Record<string, string>, hourly: { time, ...Object.fromEntries(named) } as Record<string, (number | null)[]> };
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
function clientFor(answer: (url: URL) => Response | Promise<Response>) {
  const requests: URL[] = [];
  const fake = async (input: string | URL | Request) => {
    const url = new URL(String(input));
    requests.push(url);
    return answer(url);
  };
  return { requests, client: new PublicClient({ version: "9.9.9", fetch: fake as typeof fetch }) };
}
const places = Array.from({ length: 9 }, (_, i) => resolvePlace(`P${i} = ${40 + i} -111 2500m`));

describe("asking for the earlier run", () => {
  it("asks for one named run at the same height, once per place", async () => {
    const { client, requests } = clientFor(() => json(runAnswer(at([1, 2, 3]))));
    const answer = (await earlierForecasts(client, [places[0]!, places[1]!], NOW)).get(places[1]!) as EarlierForecast;
    expect(answer.snowfall[ECMWF]![answer.time.indexOf(unix(STORM))]).toBe(2);
    expect(requests.map((url) => url.host)).toEqual(["single-runs-api.open-meteo.com", "single-runs-api.open-meteo.com"]);
    expect(Object.fromEntries(requests[1]!.searchParams)).toEqual({ latitude: "41", longitude: "-111", elevation: "2500", hourly: "snowfall", models: "gfs_seamless,ecmwf_ifs025,gem_seamless", run: "2026-01-10T00:00", forecast_days: "9", timezone: "GMT", timeformat: "unixtime" });
  });

  it("keeps the other places when one fails", async () => {
    const { client } = clientFor((url) => (url.searchParams.get("latitude") === "40" ? json({}, 503) : json(runAnswer())));
    const answers = await earlierForecasts(client, places.slice(0, 2), NOW);
    expect(answers.get(places[0]!)).toEqual({ error: "Open-Meteo returned 503." });
    expect(answers.get(places[1]!)).toHaveProperty("snowfall");
  });

  const noRun = (model: string) => json({ error: true, reason: `The requested model run is not available. Model: ${model}, run: 2026-01-10T00:00Z` }, 400);
  const asked = (url: URL) => url.searchParams.get("models")!.split(",");

  it("compares the other models when one has no such run, and stops asking for that one", async () => {
    const { client, requests } = clientFor((url) => (asked(url).includes(ECMWF) ? noRun(ECMWF) : json(runAnswer({ ...at([1, 2, 3]), [ECMWF]: null }))));
    const answers = await earlierForecasts(client, places, NOW);
    for (const one of places) expect(Object.keys((answers.get(one) as EarlierForecast).snowfall)).toEqual([GFS, GEM]);
    expect(asked(requests.at(-1)!)).toEqual([GFS, GEM]);
    // Only the places asked for at the same time as the first each lose a request.
    expect(requests.length).toBeLessThanOrEqual(places.length + 4);
  });

  it("says so when fewer than two models have the run", async () => {
    const { client, requests } = clientFor((url) => noRun(asked(url)[0]!));
    const answers = await earlierForecasts(client, [place], NOW);
    expect(answers.get(place)).toEqual({ error: expect.stringContaining("enough weather models") });
    expect(requests).toHaveLength(2);
    // A model that was not asked for must not start a loop.
    const odd = clientFor(() => noRun("icon_seamless"));
    expect((await earlierForecasts(odd.client, [place], NOW)).get(place)).toEqual({ error: expect.stringContaining("does not have the earlier run") });
    expect(odd.requests).toHaveLength(1);
  });

  it("stops asking once it is told to slow down", async () => {
    const { client, requests } = clientFor(() => json({}, 429));
    const answers = await earlierForecasts(client, places, NOW);
    expect(requests.length).toBeLessThan(places.length);
    expect([...answers.values()]).toEqual(places.map(() => ({ error: expect.stringContaining("429") })));
  });

  it("gives up at the time limit", async () => {
    const none = clientFor(() => json(runAnswer()));
    expect((await earlierForecasts(none.client, places, NOW, 0)).get(places[8]!)).toEqual({ error: expect.stringContaining("too long") });
    expect(none.requests).toEqual([]);
    const slow = clientFor(() => { throw new DOMException("x", "TimeoutError"); });
    expect((await earlierForecasts(slow.client, [place], NOW)).get(place)).toEqual({ error: expect.stringContaining("too long") });
  });

  it("refuses an answer from another run, or in another shape", async () => {
    const problem = async (change: (answer: ReturnType<typeof runAnswer>) => void, start = RUN) => {
      const answer = runAnswer({}, start);
      change(answer);
      return (await earlierForecasts(clientFor(() => json(answer)).client, [place], NOW)).get(place);
    };
    const saying = (what: string) => ({ error: expect.stringContaining(`unexpected ${what}`) });
    expect(await problem(() => {}, "2026-01-10T12:00:00.000Z")).toEqual(saying("model run"));
    expect(await problem(({ hourly }) => hourly.time!.splice(5, 1))).toEqual(saying("gap in time"));
    expect(await problem(({ hourly }) => hourly[`snowfall_${GFS}`]!.pop())).toEqual(saying("length or unit"));
    expect(await problem(({ hourly_units }) => (hourly_units[`snowfall_${GFS}`] = "inch"))).toEqual(saying("length or unit"));
  });
});

describe("snow_morning_report", () => {
  async function report(earlier: () => Response) {
    const { time, lists } = hourly(unix("2026-01-09T07"), 10 * 24, at([50, 40, 45]));
    const forecast = { utc_offset_seconds: DENVER, hourly_units: Object.fromEntries(MODELS.map((model) => [`snowfall_${model}`, "cm"])), hourly: { time, ...Object.fromEntries(MODELS.map((model) => [`snowfall_${model}`, lists[model]])) } };
    const { client: publicData } = clientFor((url) => (url.host === "single-runs-api.open-meteo.com" ? earlier() : url.host === "api.weather.gov" ? json({ features: [] }) : json(forecast)));
    const [a, b] = InMemoryTransport.createLinkedPair();
    const mcp = new Client({ name: "test", version: "0" });
    await Promise.all([createServer(new OpenSnowClient({ apiKey: "" }), "9.9.9", { now: () => NOW, publicData, publicOnly: true }).connect(a), mcp.connect(b)]);
    const { content, isError } = await mcp.callTool({ name: "snow_morning_report", arguments: { favorites: ["A = 40 -111 2500m"], units: "metric" } });
    expect(isError).toBeFalsy();
    return JSON.parse((content as { text: string }[])[0]!.text);
  }

  it("lists a big change beside the storms", async () => {
    const { storms } = await report(() => json(runAnswer(at([10, 5, 7]))));
    expect(storms.likely).toMatchObject([{ name: "A", total: { expected: 45 } }]);
    expect(storms.forecast_change.big_changes).toMatchObject([{ name: "A", change: 38, low: 35, high: 40, models: 3 }]);
  });

  it("still works when the earlier run can't be fetched, and says why", async () => {
    const { storms, favorites } = await report(() => json({}, 500));
    expect(favorites.resorts).toHaveLength(1);
    expect(storms.likely).toHaveLength(1);
    expect(storms.forecast_change).toMatchObject({ big_changes: [], small_changes: [], unknown: [{ name: "A", reason: "Open-Meteo returned 500." }] });
  });
});
