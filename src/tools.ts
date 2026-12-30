import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { OpenSnowClient, Units } from "./client.js";
import { OpenSnowError } from "./errors.js";
import type { PublicClient } from "./public-client.js";
import { slugCandidates } from "./location.js";
import type { CompareEntry } from "./shape.js";
import { shapeAlerts, shapeComparison, shapeDailySnow, shapeMorningReport, shapePointForecast, shapeSnowForecast, shapeSnowReport, shapeStormsOnly } from "./shape.js";

/** Resorts the user saved in the server's settings, as slugs, page URLs or ids. */
export interface SavedPlaces {
  favorites: string[];
  watch: string[];
}

export interface ToolContext {
  client: OpenSnowClient;
  /** Only the snow_ tools use this, and only this. */
  publicData?: PublicClient;
  now: () => Date;
  saved: SavedPlaces;
}

export interface Tool {
  name: string;
  title: string;
  description: string;
  inputSchema: z.ZodRawShape;
  annotations: ToolAnnotations;
  run: (args: any, context: ToolContext) => Promise<unknown>;
}

/** Every tool is a GET. MCP's defaults for omitted hints are the unsafe values, so all four are set. */
const READ_ONLY: ToolAnnotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };

export const CONCURRENCY = 4;
export const MAX_PLACES = 10;

const locationArg = z
  .union([z.string().min(1).max(200), z.number().int().positive()])
  .describe(
    'OpenSnow location: a slug ("alta", "aspenhighlands"), the page URL (opensnow.com/location/<slug>), or a numeric id. A plain name like "Aspen Highlands" is tried as a slug. Check the returned name is the place you meant.',
  );
const dateArg = z.string().regex(/^\d{4}-\d\d-\d\d$/, "Use YYYY-MM-DD").optional();
export const stormsOnlyArg = z
  .boolean()
  .default(false)
  .describe(
    "Set this for a scheduled task that should speak up only when there is something to say. Checks every favorite and watched resort for storms and alerts, and leaves out the ranking and recent snow. If worth_sending is false, send nothing. If it is true, cover everything in reasons, and name any place that was not checked. If the call itself fails, say that the snow check failed.",
  );
export const unitsArg = z.enum(["imperial", "metric"]).default("imperial").describe("imperial: in, °F, mph, ft. metric: cm, °C, km/h, m.");

export function tool<Shape extends z.ZodRawShape>(definition: {
  name: string;
  title: string;
  description: string;
  inputSchema: Shape;
  run: (args: z.output<z.ZodObject<Shape>>, context: ToolContext) => Promise<unknown>;
}): Tool {
  return { ...definition, annotations: READ_ONLY };
}

export const TOOLS: Tool[] = [
  tool({
    name: "opensnow_morning_report",
    title: "Morning snow report",
    description:
      "Use this for a daily snow briefing, or when someone asks how their mountains look. In one call: their favorite resorts ranked by snow over the next few ski days, with what fell in the last 24 hours, 72 hours, 5 days and season; storms worth chasing at any favorite or watched resort; and weather alerts. With no arguments it uses the resorts saved in this server's settings. Lead with the best favorite, mention storms only if there are any, and keep it short. Uses 2 API requests per favorite, 1 per watched resort, 1 for alerts, and 1 more when a name has to be tried twice.",
    inputSchema: {
      favorites: z.array(locationArg).min(1).max(MAX_PLACES).optional().describe("Resorts to rank. Defaults to the saved favorites."),
      watch: z.array(locationArg).max(MAX_PLACES).optional().describe("Farther resorts to mention only when a storm is coming. Defaults to the saved watch list."),
      next_days: z.number().int().min(1).max(5).default(2).describe("Rank favorites on this many ski days, starting with the first in the forecast."),
      storm_amount: z.number().positive().optional().describe("Forecast total over about 5 days that counts as a storm. Default 12 in, or 30 cm."),
      storms_only: stormsOnlyArg,
      units: unitsArg,
    },
    run: async ({ favorites, watch, next_days, storm_amount, storms_only, units }, { client, now, saved }) => {
      const mine = favorites ?? saved.favorites;
      if (mine.length === 0 && !(storms_only && (watch ?? saved.watch).length > 0)) {
        throw new OpenSnowError("invalid_input", "No favorite resorts. Pass favorites, or save them by setting OPENSNOW_FAVORITES in this server's config, for example OPENSNOW_FAVORITES=alta,snowbird.");
      }
      const known = new Set(mine.map(dedupeKey));
      const others = (watch ?? saved.watch).filter((location) => !known.has(dedupeKey(location)));
      // The input schema limits arguments, but not the saved lists.
      if (mine.length > MAX_PLACES || others.length > MAX_PLACES) throw new OpenSnowError("invalid_input", `The morning report takes at most ${MAX_PLACES} favorites and ${MAX_PLACES} watched resorts.`);
      const near = await fetchResorts(client, mine, units, !storms_only);
      const far = await fetchResorts(client, others, units, false);
      const nearby = new Set(near.found.map(placeOf));
      far.found = far.found.filter((entry) => placeOf(entry) == null || !nearby.has(placeOf(entry)));
      const slugs = [...near.found, ...far.found].flatMap((entry) => placeOf(entry) ?? []).map(String);
      if (near.found.length + far.found.length === 0) throw nothingFound([...near.failed, ...far.failed]);
      const unidentified = [...near.found, ...far.found].flatMap((entry) => (placeOf(entry) == null ? [entry.forecast.name ?? "unnamed place"] : []));
      const alerts = slugs.length ? await client.alerts(slugs).catch(reportFailure) : { error: "OpenSnow did not identify any of these places." };
      const options = { units, now: now(), nextDays: next_days, stormAmount: storm_amount ?? (units === "metric" ? 30 : 12) };
      if (storms_only) return shapeStormsOnly([...near.found, ...far.found], [...near.failed, ...far.failed], alerts, slugs, unidentified, options);
      return shapeMorningReport(near, far, alerts, slugs, unidentified, options);
    },
  }),
  tool({
    name: "opensnow_snow_forecast",
    title: "Snow forecast",
    description:
      "Use this for how much snow one resort or named location will get over the next 5 days. Returns ski-day totals with a low-high range, a day and night breakdown (snow, temperature, wind, rain/snow type, snow level) and current conditions. A ski day counts the night before plus that day, so it is the new snow you would ski that day, not a calendar-day total. For several resorts use opensnow_compare_resorts. For what has already fallen use opensnow_snow_report.",
    inputSchema: {
      location: locationArg,
      units: unitsArg,
      include_hourly: z.boolean().default(false).describe("Also return the next 6 hours, hour by hour."),
    },
    run: async ({ location, units, include_hourly }, { client }) =>
      shapeSnowForecast(await client.snowForecast(location, units), units, include_hourly),
  }),
  tool({
    name: "opensnow_snow_report",
    title: "Resort snow report",
    description:
      "Use this for what a ski resort is reporting now: open or closed, new snow in the last 24h/48h/72h/5 days, season snowfall, base depth, lifts, runs and terrain open, surface conditions and the resort's notes. These are the resort's own numbers. Check report_age_hours before calling them current.",
    inputSchema: { location: locationArg, units: unitsArg },
    run: async ({ location, units }, { client, now }) => shapeSnowReport(await client.snowReport(location, units), units, now()),
  }),
  tool({
    name: "opensnow_compare_resorts",
    title: "Compare resorts",
    description:
      "Use this to decide where to ski: ranks 2 to 10 resorts by forecast snow or by snow already reported. For a weekend or a trip, set from_date and to_date so only those days count. Each row has the total for the dates compared, every ski day with its low-high range, the strongest gust, any rain or mixed periods, and a short snow report. Resorts missing a number for any of the dates come last with rank null and the reason. Uses 2 API requests per resort, or 1 with include_reports false, and 1 more when a name has to be tried twice.",
    inputSchema: {
      locations: z.array(locationArg).min(2).max(10).describe("The resorts to compare."),
      from_date: dateArg.describe("First ski day to compare, YYYY-MM-DD at the resort. Snow from the night before counts toward it."),
      to_date: dateArg.describe("Last ski day to compare, YYYY-MM-DD. Forecasts reach about 5 days ahead."),
      rank_by: z
        .enum(["forecast_total", "best_ski_day", "reported_24h"])
        .default("forecast_total")
        .describe("forecast_total: all forecast snow on the dates compared. best_ski_day: biggest single ski day. reported_24h: new snow the resort reports for the last 24 hours; reports over 36 hours old are not ranked."),
      include_reports: z.boolean().default(true).describe("Add each resort's current snow report. Always on when ranking by reported_24h."),
      units: unitsArg,
    },
    run: async ({ locations, from_date, to_date, rank_by, include_reports, units }, { client, now }) => {
      if (from_date && to_date && from_date > to_date) throw new OpenSnowError("invalid_input", "from_date is after to_date.");
      const { found, failed } = await fetchResorts(client, locations, units, include_reports || rank_by === "reported_24h");
      if (found.length === 0) throw nothingFound(failed);
      return shapeComparison(found, failed, { units, rankBy: rank_by, now: now(), from: from_date, to: to_date });
    },
  }),
  tool({
    name: "opensnow_daily_snow",
    title: "Daily Snow post",
    description:
      'Use this for the reasoning behind a forecast: the latest Daily Snow, a written regional forecast by an OpenSnow meteorologist, covering storm timing, confidence and where to go. Takes a region such as "colorado" or "tahoe", not a resort. Summarize it in your own words, name the author and link the post.',
    inputSchema: {
      region: z
        .union([z.string().min(1).max(200), z.number().int().positive()])
        .describe('Region slug ("colorado", "tahoe", "telluride"), the region\'s Daily Snow page URL, or a numeric id.'),
      include_extended: z.boolean().default(true).describe("Include the extended forecast section."),
      max_chars: z.number().int().min(500).max(20_000).default(8_000).describe("Longest post text to return. The main forecast is kept first."),
    },
    run: async ({ region, include_extended, max_chars }, { client }) =>
      shapeDailySnow(await client.dailySnow(region), { includeExtended: include_extended, maxChars: max_chars }),
  }),
  tool({
    name: "opensnow_point_forecast",
    title: "Point forecast",
    description:
      "Use this for the weather at an exact spot on land with no OpenSnow page, such as a trailhead, hut or summit: temperature, wind, gusts, conditions, precipitation type and chance. It has NO snowfall amounts. Needs the elevation, because mountain weather depends on it.",
    inputSchema: {
      latitude: z.number().min(-90).max(90).describe("Decimal degrees, north positive."),
      longitude: z.number().min(-180).max(180).describe("Decimal degrees, east positive. All of the US and Canada is negative."),
      elevation: z.number().min(-1_500).max(30_000).describe("Elevation of the spot, in FEET when units is imperial and METERS when units is metric."),
      units: unitsArg,
      days: z.number().int().min(0).max(5).default(5).describe("Daily periods to return."),
      hours: z.number().int().min(0).max(24).default(0).describe("Hourly periods to return."),
    },
    run: async ({ latitude, longitude, elevation, units, days, hours }, { client }) =>
      shapePointForecast(
        await client.pointForecast({ latitude, longitude, elevation, units, days, hours }),
        { latitude, longitude, elevation },
        units as Units,
      ),
  }),
  tool({
    name: "opensnow_weather_alerts",
    title: "Weather alerts",
    description:
      "Use this for active weather alerts, such as winter storm warnings, at up to 50 locations in one request. An empty alerts list means OpenSnow lists none for that location. Locations under not_checked got no answer, so say so. This is not an avalanche forecast.",
    inputSchema: {
      locations: z
        .array(z.union([z.string().min(1).max(200), z.number().int().positive()]).describe('A slug ("alta"), page URL or numeric id. Plain names are unreliable here: "Aspen Highlands" is only tried as "aspenhighlands".'))
        .min(1)
        .max(50)
        .describe("Locations to check. If OpenSnow does not recognize one of them, the whole request can fail."),
    },
    run: async ({ locations }, { client }) => {
      // One batched request cannot fall back per location, so use the likeliest slug for each.
      const slugs = [...new Set(locations.map((location) => slugKey(location)))];
      return shapeAlerts(await client.alerts(slugs), slugs);
    },
  }),
];

/** Forecasts, and reports if wanted, for each distinct place. A place that fails is listed, not thrown. */
async function fetchResorts(client: OpenSnowClient, locations: (string | number)[], units: Units, withReports: boolean) {
  const wanted = [...new Map(locations.map((location) => [dedupeKey(location), location])).values()];
  // Filled by index, so the output order does not depend on which request finished first.
  const outcomes: (CompareEntry | { location: string; error: string })[] = [];

  await forEachLimit(wanted, CONCURRENCY, async (location, index) => {
    try {
      const forecast = await client.snowForecast(location, units);
      // Ask for the place the forecast returned. Trying the name again could match a different one.
      const place = forecast.slug ?? forecast.id;
      let report: CompareEntry["report"];
      if (withReports) {
        report = place == null ? { error: "The forecast did not identify its location, so no report was fetched." } : await client.snowReport(place, units).catch(reportFailure);
      }
      outcomes[index] = { forecast, report };
    } catch (error) {
      if (!(error instanceof OpenSnowError) || error.isKeyProblem) throw error;
      outcomes[index] = { location: String(location), error: error.message };
    }
  });

  // Two spellings can turn out to be the same place.
  const seen = new Set<string | number>();
  const found = outcomes.filter((outcome): outcome is CompareEntry => {
    if (!("forecast" in outcome)) return false;
    const place = placeOf(outcome);
    if (place == null) return true;
    return !seen.has(place) && Boolean(seen.add(place));
  });
  return { found, failed: outcomes.filter((outcome) => "error" in outcome) };
}

const placeOf = ({ forecast }: CompareEntry) => forecast.slug ?? forecast.id;

const slugKey = (location: string | number) => slugCandidates(location)[0]!;

/** Never throws, so one malformed entry is reported as that place's failure and the others still work. */
function dedupeKey(location: string | number): string {
  try {
    return slugKey(location);
  } catch {
    return `invalid: ${location}`;
  }
}

const nothingFound = (failed: { location: string; error: string }[]) =>
  new OpenSnowError("not_found", `No forecast for any of these. ${failed.map((failure) => `${failure.location}: ${failure.error}`).join(" | ")}`);

export function reportFailure(error: unknown): { error: string } {
  if (!(error instanceof OpenSnowError) || error.isKeyProblem) throw error;
  return { error: error.message };
}

export async function forEachLimit<T>(items: T[], limit: number, work: (item: T, index: number) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      await work(items[index]!, index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}
