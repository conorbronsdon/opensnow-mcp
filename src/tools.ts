import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { OpenSnowClient, Units } from "./client.js";
import { OpenSnowError } from "./errors.js";
import { slugCandidates } from "./location.js";
import type { CompareEntry } from "./shape.js";
import { shapeAlerts, shapeComparison, shapeDailySnow, shapePointForecast, shapeSnowForecast, shapeSnowReport } from "./shape.js";

export interface ToolContext {
  client: OpenSnowClient;
  now: () => Date;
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

const COMPARE_CONCURRENCY = 4;

const locationArg = z
  .union([z.string().min(1).max(200), z.number().int().positive()])
  .describe(
    'OpenSnow location: a slug ("alta", "aspenhighlands"), the page URL (opensnow.com/location/<slug>), or a numeric id. A plain name like "Aspen Highlands" is tried as a slug. Check the returned name is the place you meant.',
  );
const unitsArg = z.enum(["imperial", "metric"]).default("imperial").describe("imperial: in, °F, mph, ft. metric: cm, °C, km/h, m.");

function tool<Shape extends z.ZodRawShape>(definition: {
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
      "Use this to decide where to ski: ranks 2 to 10 resorts by forecast snow or by snow already reported. Each row has the 5-day total, every ski day with its low-high range, the strongest gust, any rain or mixed periods, and a short snow report. For a weekend, read the matching entries in ski_days, because the rank covers every day in ranked_over_ski_days, usually 5. Resorts missing a number, or forecast days the others have, come last with rank null and the reason. Uses 2 API requests per resort, or 1 with include_reports false, and 1 more when a name has to be tried twice.",
    inputSchema: {
      locations: z.array(locationArg).min(2).max(10).describe("The resorts to compare."),
      rank_by: z
        .enum(["forecast_total", "best_ski_day", "reported_24h"])
        .default("forecast_total")
        .describe("forecast_total: 5-day forecast. best_ski_day: biggest single ski day. reported_24h: new snow the resort reports for the last 24 hours; reports over 36 hours old are not ranked."),
      include_reports: z.boolean().default(true).describe("Add each resort's current snow report. Always on when ranking by reported_24h."),
      units: unitsArg,
    },
    run: async ({ locations, rank_by, include_reports, units }, { client, now }) => {
      const wanted = [...new Map(locations.map((location) => [slugKey(location), location])).values()];
      const withReports = include_reports || rank_by === "reported_24h";
      // Filled by index, so the output order does not depend on which request finished first.
      const outcomes: (CompareEntry | { location: string; error: string })[] = [];

      await forEachLimit(wanted, COMPARE_CONCURRENCY, async (location, index) => {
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
      const found = outcomes.filter((outcome) => {
        if (!("forecast" in outcome)) return false;
        const place = outcome.forecast.slug ?? outcome.forecast.id;
        if (place == null) return true;
        return !seen.has(place) && Boolean(seen.add(place));
      }) as CompareEntry[];
      const failed = outcomes.filter((outcome) => "error" in outcome);
      if (found.length === 0) {
        throw new OpenSnowError("not_found", `None of these could be compared. ${failed.map((f) => `${f.location}: ${f.error}`).join(" | ")}`);
      }
      return shapeComparison(found, failed, { units, rankBy: rank_by, now: now() });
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

const slugKey = (location: string | number) => slugCandidates(location)[0]!;

function reportFailure(error: unknown): { error: string } {
  if (!(error instanceof OpenSnowError) || error.isKeyProblem) throw error;
  return { error: error.message };
}

async function forEachLimit<T>(items: T[], limit: number, work: (item: T, index: number) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      await work(items[index]!, index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}
