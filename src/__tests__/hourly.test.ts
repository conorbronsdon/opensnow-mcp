import { describe, expect, it } from "vitest";
import { OpenSnowClient } from "../client.js";
import { type Model, MODEL_IDS, PublicClient } from "../public-client.js";
import { PUBLIC_TOOLS } from "../public-tools.js";
import { resolvePlace } from "../ski-areas.js";

const HOUR = 3_600;
const DENVER = -7 * HOUR;
/** 7:20 AM on Sunday, January 11 in Denver. */
const NOW = "2026-01-11T14:20:00Z";
const [GFS, ECMWF, ICON, GEM] = MODEL_IDS as [Model, Model, Model, Model];
const UNITS = { snowfall: "cm", rain: "mm", showers: "mm", temperature_2m: "°C", wind_gusts_10m: "km/h", freezing_level_height: "m" };
type Field = keyof typeof UNITS;

interface Weather {
  now?: string;
  offset?: number;
  /** Values by LOCAL time stamp, for every model. The rest are 0, or 2,000 for the freezing level. */
  all?: Partial<Record<Field, Record<string, number | null>>>;
  model?: Partial<Record<Model, Weather["all"]>>;
  change?: (answer: { hourly: Record<string, (number | null)[]>; hourly_units: Record<string, string> }) => void;
}

/** Like Open-Meteo, ECMWF and GEM send the freezing level as nulls with the unit "undefined". */
function openMeteo({ now = NOW, offset = DENVER, all = {}, model: byModel = {}, change }: Weather, fields: Field[]) {
  const midnight = Math.floor((Date.parse(now) / 1000 + offset) / 86_400) * 86_400 - offset;
  const time = Array.from({ length: 23 * 24 }, (_, i) => midnight - 15 * 86_400 + i * HOUR);
  const local = time.map((at) => new Date((at + offset) * 1000).toISOString().slice(0, 13));
  const answer = { utc_offset_seconds: offset, hourly_units: { time: "unixtime" } as Record<string, string>, hourly: { time } as Record<string, (number | null)[]> };
  for (const model of MODEL_IDS) {
    for (const field of fields) {
      const lacking = field === "freezing_level_height" && (model === ECMWF || model === GEM);
      const amounts = { ...all[field], ...byModel[model]?.[field] };
      answer.hourly[`${field}_${model}`] = local.map((hour) => (lacking ? null : hour in amounts ? amounts[hour]! : field === "freezing_level_height" ? 2_000 : 0));
      answer.hourly_units[`${field}_${model}`] = lacking ? "undefined" : UNITS[field];
    }
  }
  change?.(answer);
  return answer;
}

const POINT = "A = 40 -111 2500m";

async function run(weather: Weather = {}, args: Record<string, unknown> = {}) {
  const requested: string[][] = [];
  const fake = async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.host === "api.weather.gov") return Response.json({ features: [] });
    if (url.host !== "api.open-meteo.com") return Response.json([]);
    const fields = url.searchParams.get("hourly")!.split(",") as Field[];
    requested.push(fields);
    return Response.json(openMeteo(weather, fields));
  };
  const publicData = new PublicClient({ version: "9.9.9", fetch: fake as typeof fetch });
  const tool = PUBLIC_TOOLS.find(({ name }) => name === "snow_forecast")!;
  const context = { client: new OpenSnowClient({ apiKey: "" }), publicData, now: () => new Date(weather.now ?? NOW), saved: { favorites: [], watch: [] } };
  const data = (await tool.run({ location: POINT, units: "metric", by_part_of_day: true, ...args }, context)) as any;
  return { data, requested, blocks: data.parts_of_day?.blocks };
}

const times = (blocks: { start: string; end: string }[]) => blocks.map(({ start, end }) => [start, end]);
/** A value at each stamp from `from` to `to`, both included. */
const hours = (date: string, from: number, to: number, value: number | null) => Object.fromEntries(Array.from({ length: to - from + 1 }, (_, i) => [`${date}T${String(from + i).padStart(2, "0")}`, value]));

describe("snow_forecast by part of day", () => {
  it("is off by default, and then costs nothing extra", async () => {
    const plain = await run({}, { by_part_of_day: false });
    expect(plain.data).not.toHaveProperty("parts_of_day");
    expect(plain.requested).toEqual([["snowfall", "rain", "showers", "temperature_2m", "wind_gusts_10m"]]);
    const detailed = await run();
    expect(detailed.requested).toEqual([["snowfall", "rain", "showers", "temperature_2m", "wind_gusts_10m", "freezing_level_height"]]);
    const { parts_of_day: _, ...rest } = detailed.data;
    expect(rest).toEqual(plain.data);
  });

  it("gives 8 blocks on the local clock, from the hour in progress", async () => {
    const { blocks } = await run();
    expect(times(blocks)).toEqual([
      ["2026-01-11T07:00", "2026-01-11T12:00"],
      ["2026-01-11T12:00", "2026-01-11T18:00"],
      ["2026-01-11T18:00", "2026-01-12T00:00"],
      ["2026-01-12T00:00", "2026-01-12T06:00"],
      ["2026-01-12T06:00", "2026-01-12T12:00"],
      ["2026-01-12T12:00", "2026-01-12T18:00"],
      ["2026-01-12T18:00", "2026-01-13T00:00"],
      ["2026-01-13T00:00", "2026-01-13T06:00"],
    ]);
    expect(blocks.map(({ weekday }: { weekday: string }) => weekday)).toEqual(["Sun", "Sun", "Sun", "Mon", "Mon", "Mon", "Mon", "Tue"]);
  });

  it("starts the next block exactly on its edge, and not a second before", async () => {
    expect(times((await run({ now: "2026-01-11T19:00:00Z" })).blocks)[0]).toEqual(["2026-01-11T12:00", "2026-01-11T18:00"]);
    expect(times((await run({ now: "2026-01-11T18:59:59Z" })).blocks)[0]).toEqual(["2026-01-11T11:00", "2026-01-11T12:00"]);
  });

  it("uses the place's own clock, even 5:45 from UTC", async () => {
    // 2:20 PM UTC is 8:05 PM in Nepal.
    const { blocks } = await run({ offset: 5.75 * HOUR, all: { snowfall: { "2026-01-11T20": 1, "2026-01-11T21": 2, "2026-01-12T00": 4, "2026-01-12T01": 8 } } });
    expect(times(blocks).slice(0, 2)).toEqual([["2026-01-11T20:00", "2026-01-12T00:00"], ["2026-01-12T00:00", "2026-01-12T06:00"]]);
    expect(blocks.slice(0, 2).map(({ expected }: { expected: number }) => expected)).toEqual([6, 8]);
  });

  it("counts an amount in the hour before its stamp, and skips hours already past", async () => {
    const amounts = { "2026-01-11T07": 100, "2026-01-11T08": 1, "2026-01-11T12": 2, "2026-01-11T13": 4, "2026-01-11T18": 8, "2026-01-11T19": 16 };
    const { blocks } = await run({ all: { snowfall: amounts, rain: amounts, wind_gusts_10m: amounts } });
    expect(blocks.slice(0, 3)).toMatchObject([
      { expected: 3, rain: 3, max_gust: 2 },
      { expected: 12, rain: 12, max_gust: 8 },
      { expected: 16, rain: 16, max_gust: 16 },
    ]);
  });

  it("gives temperature and freezing level from the start of a block to its end", async () => {
    const { blocks } = await run({ all: { temperature_2m: { "2026-01-11T12": 5, "2026-01-11T15": -3, "2026-01-11T19": 9 }, freezing_level_height: { "2026-01-11T12": 2_700, "2026-01-11T18": 2_700 } } });
    expect(blocks[0].temperature).toEqual({ low: 0, high: 5 });
    expect(blocks[1].temperature).toEqual({ low: -3, high: 5 });
    expect(blocks[1].freezing_level).toMatchObject({ low: 2_200, high: 2_200 });
    expect(blocks[2].temperature).toEqual({ low: 0, high: 9 });
  });

  it("gives the middle, lowest and highest model for snow", async () => {
    const at = (cm: number) => ({ snowfall: { "2026-01-11T15": cm } });
    const { blocks } = await run({ model: { [GFS]: at(2), [ECMWF]: at(10), [ICON]: at(6), [GEM]: at(30) } });
    expect(blocks[1]).toMatchObject({ expected: 8, low: 2, high: 30, models: 4 });
  });

  it("drops a model from a block with a missing hour, instead of reading it as zero", async () => {
    const { blocks } = await run({ all: { snowfall: { "2026-01-11T15": 5 } }, model: { [ICON]: { snowfall: { "2026-01-11T15": 50, "2026-01-11T18": null }, freezing_level_height: { "2026-01-11T12": null } } } });
    expect(blocks[1]).toMatchObject({ expected: 5, high: 5, models: 3, freezing_level: { models: 1 } });
    // Noon ends the first block and starts the second. 6 PM's snow is in the second only.
    expect(blocks[0]).toMatchObject({ models: 4, freezing_level: { models: 1 } });
    expect(blocks[2]).toMatchObject({ models: 4, freezing_level: { models: 2 } });
  });

  it("reports null, not zero, when no model has the whole block", async () => {
    const gap = { "2026-01-11T15": null };
    const { blocks } = await run({ all: { snowfall: gap, rain: gap, temperature_2m: gap, wind_gusts_10m: gap, freezing_level_height: gap } });
    expect(blocks[1]).toEqual({ weekday: "Sun", start: "2026-01-11T12:00", end: "2026-01-11T18:00", expected: null, low: null, high: null, models: 0, rain: null, max_gust: null, temperature: null, freezing_level: null });
    expect(blocks[2]).toMatchObject({ expected: 0, rain: 0, models: 4 });
  });

  it("reports null for hours past the end of the data", async () => {
    const { blocks } = await run({ change: ({ hourly }) => Object.values(hourly).forEach((list) => list.splice(16 * 24)) });
    expect(blocks).toHaveLength(8);
    // The last hour left is stamped 11 PM on the 11th.
    expect(blocks[1]).toMatchObject({ expected: 0, models: 4 });
    expect(blocks[2]).toMatchObject({ start: "2026-01-11T18:00", end: "2026-01-12T00:00", expected: null, models: 0 });
  });

  it("converts units", async () => {
    const weather: Weather = { all: { snowfall: { "2026-01-11T15": 25.4 }, rain: { "2026-01-11T15": 12.7 }, wind_gusts_10m: { "2026-01-11T15": 100 }, temperature_2m: { "2026-01-11T15": -10 } } };
    expect((await run(weather)).blocks[1]).toMatchObject({ expected: 25.4, rain: 12.7, max_gust: 100, temperature: { low: -10, high: 0 }, freezing_level: { low: 2_000, high: 2_000 } });
    expect((await run(weather, { units: "imperial" })).blocks[1]).toMatchObject({ expected: 10, rain: 0.5, max_gust: 62, temperature: { low: 14, high: 32 }, freezing_level: { low: 6_562, high: 6_562 } });
  });
});

describe("freezing level", () => {
  const level = (gfs: number, icon: number): Weather => ({ model: { [GFS]: { freezing_level_height: hours("2026-01-11", 12, 18, gfs) }, [ICON]: { freezing_level_height: hours("2026-01-11", 12, 18, icon) } } });

  it("names the models it rests on, and says it is not the snow line", async () => {
    const { data, blocks } = await run(level(1_000, 1_600));
    expect(data.parts_of_day.freezing_level_models).toEqual(["GFS (US)", "ICON (Germany)"]);
    expect(data.parts_of_day.how_to_read).toContain("not the snow line");
    expect(data.models).toHaveLength(4);
    expect(blocks[1]).toMatchObject({ models: 4, freezing_level: { position: "below the forecast elevation", low: 1_000, high: 1_600, models: 2 } });
  });

  it("is compared with the lifts, or with the forecast elevation of a point", async () => {
    const { base_m, top_m } = resolvePlace("Stevens Pass") as { base_m: number; top_m: number };
    const at = async (gfs: number, icon: number, location: string) => (await run(level(gfs, icon), { location })).blocks[1].freezing_level.position;
    expect(await at(base_m - 200, base_m - 1, "Stevens Pass")).toBe("below the lowest lift");
    expect(await at(base_m, top_m, "Stevens Pass")).toBe("between the lowest and highest lift");
    expect(await at(top_m + 1, top_m + 900, "Stevens Pass")).toBe("above the highest lift");
    expect(await at(base_m - 1, base_m, "Stevens Pass")).toBe("models disagree");
    expect(await at(2_499, 2_000, POINT)).toBe("below the forecast elevation");
    expect(await at(2_500, 3_000, POINT)).toBe("above the forecast elevation");
    expect(await at(2_499, 2_500, POINT)).toBe("models disagree");
  });

  it("stops at sea level, as GFS does", async () => {
    expect((await run(level(0, -900))).blocks[1].freezing_level).toEqual({ position: "below the forecast elevation", low: 0, high: 0, models: 2 });
  });

  it("is null when no model has it, and the rest still works", async () => {
    const drop: Weather["change"] = ({ hourly, hourly_units }) => {
      for (const model of MODEL_IDS) {
        delete hourly[`freezing_level_height_${model}`];
        delete hourly_units[`freezing_level_height_${model}`];
      }
    };
    const { data, blocks } = await run({ all: { snowfall: { "2026-01-11T15": 5 } }, change: drop });
    expect(data.parts_of_day.freezing_level_models).toEqual([]);
    expect(blocks[1]).toMatchObject({ expected: 5, models: 4, freezing_level: null });
  });

  it("is refused in another unit", async () => {
    await expect(run({ change: ({ hourly_units }) => (hourly_units[`freezing_level_height_${GFS}`] = "ft") })).rejects.toThrow("length or unit");
  });
});
