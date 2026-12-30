import { z } from "zod";
import { earlierForecasts, shapeChanges } from "./change.js";
import { shapeDiscussion } from "./discussion.js";
import { OpenSnowError } from "./errors.js";
import { shapePartsOfDay } from "./hourly.js";
import { FREEZING_LEVEL, type PublicClient } from "./public-client.js";
import { type AlertAnswer, HISTORY_DAYS, type PublicEntry, type PublicFailure, HEIGHT_CREDIT, PUBLIC_CREDIT, WEBSITE_NOTE, shapePublicForecast, shapePublicMorning, shapePublicStormsOnly, skiDateNow } from "./public-shape.js";
import { findSkiAreas, type Place, resolvePlace } from "./ski-areas.js";
import { CONCURRENCY, forEachLimit, MAX_PLACES, reportFailure, stormsOnlyArg, type Tool, type ToolContext, tool, unitsArg } from "./tools.js";

const placeArg = z
  .string()
  .min(1)
  .max(200)
  .describe('Ski area name, with the state or country if several share it ("Stevens Pass", "Crystal Mountain Washington"), or a point as "Name = 47.745 -121.089 1500m" (latitude, longitude, height in m or ft).');

/** Tools on free public data. They work with no key, for ski areas worldwide. */
export const PUBLIC_TOOLS: Tool[] = [
  tool({
    name: "snow_morning_report",
    title: "Morning snow report (free sources)",
    description:
      "Use this for a daily snow briefing, or when someone asks how their mountains look. Needs no key and covers ski areas worldwide. In one call: favorite resorts ranked by snow over the next few ski days, the last 3, 7 and 14 days of snow at each, storms at any favorite or watched resort in the next 7 days, and US and Canadian weather alerts. With no arguments it uses the resorts saved in this server's settings. Lead with the best favorite. If two ranges mostly overlap, call it close. Mention storms only if there are any, and say when only some models show one. storms.forecast_change compares the same dates with a forecast from about a day ago: mention big_changes, with their range, and say so when the models disagree. Keep it short. For storms and alerts alone, set storms_only. For the why behind a US forecast use snow_forecaster_discussion.",
    inputSchema: {
      favorites: z.array(placeArg).max(MAX_PLACES).optional().describe("Resorts to rank. Defaults to the saved favorites."),
      watch: z.array(placeArg).max(MAX_PLACES).optional().describe("Farther resorts to mention only when a storm is coming. Defaults to the saved watch list."),
      next_days: z.number().int().min(1).max(5).default(2).describe("Rank favorites on this many ski days, starting with the current one."),
      storm_amount: z.number().positive().optional().describe("Snow over 7 days that counts as a storm. Default 12 in, or 30 cm."),
      storms_only: stormsOnlyArg,
      units: unitsArg,
    },
    run: async ({ favorites, watch, next_days, storm_amount, storms_only, units }, context) => {
      const mine = favorites ?? context.saved.favorites;
      const others = watch ?? context.saved.watch;
      if (mine.length + others.length === 0) {
        throw new OpenSnowError("invalid_input", "No resorts. Pass favorites, or save them by setting OPENSNOW_FAVORITES in this server's config, for example OPENSNOW_FAVORITES=Stevens Pass,Alta.");
      }
      // The input schema limits arguments, but not the saved lists.
      if (mine.length > MAX_PLACES || others.length > MAX_PLACES) throw new OpenSnowError("invalid_input", `The morning report takes at most ${MAX_PLACES} favorites and ${MAX_PLACES} watched resorts.`);

      const failed: PublicFailure[] = [];
      const near = resolveAll(mine, [], failed);
      const far = resolveAll(others, near, failed);
      const places = [...near, ...far];
      if (places.length === 0) throw new OpenSnowError("not_found", failed.map(({ location, error }) => `${location}: ${error}`).join(" | "));

      const client = publicClient(context);
      const alerts = new Map<Place, AlertAnswer>();
      const now = context.now();
      const [forecasts, depths, earlier] = await Promise.all([
        client.forecast(places),
        storms_only ? undefined : snowDepths(client, near, now),
        storms_only ? undefined : earlierForecasts(client, places, now),
        forEachLimit(places, CONCURRENCY, async (place) => void alerts.set(place, await client.alerts(place).catch(reportFailure))),
      ]);
      const entries = places.map((place, index): PublicEntry => ({ place, forecast: forecasts[index]! }));
      const options = { units, now, nextDays: next_days, stormAmount: storm_amount ?? (units === "metric" ? 30 : 12) };
      if (storms_only || !earlier) return shapePublicStormsOnly(entries, failed, alerts, options);
      const report = shapePublicMorning(mine.length ? entries.slice(0, near.length) : undefined, entries.slice(near.length), failed, alerts, depths, options);
      return { ...report, storms: { ...report.storms, forecast_change: shapeChanges(entries, earlier, units, now) } };
    },
  }),
  tool({
    name: "snow_forecast",
    title: "Snow forecast and history (free sources)",
    description:
      "Use this for one ski area or point in detail: snow, rain, wind and temperature for each of the next 7 ski days, snow for each of the last 14, measured snow depth where a US station is close, and US and Canadian weather alerts. Needs no key and works worldwide. Set by_part_of_day when the question is about timing, rain or snow, how heavy the snow will be, or whether morning or afternoon is better. To compare or rank several resorts use snow_morning_report.",
    inputSchema: {
      location: placeArg,
      units: unitsArg,
      by_part_of_day: z.boolean().default(false).describe("Also return the next 48 hours or so in 6-hour blocks: snow, rain, gusts, temperature and freezing level."),
    },
    run: async ({ location, units, by_part_of_day }, context) => {
      const client = publicClient(context);
      const place = resolvePlace(location);
      const [[forecast], alerts, depths] = await Promise.all([client.forecast([place], by_part_of_day ? FREEZING_LEVEL : {}), client.alerts(place).catch(reportFailure), snowDepths(client, [place], context.now())]);
      const entry = { place, forecast: forecast! };
      const now = context.now();
      return { ...shapePublicForecast(entry, alerts, depths, units, now), ...(by_part_of_day && { parts_of_day: shapePartsOfDay(entry, units, now) }) };
    },
  }),
  tool({
    name: "snow_forecaster_discussion",
    title: "Forecaster discussion (US National Weather Service)",
    description:
      "Use this for the why behind a US snow forecast: what the National Weather Service's own forecasters wrote about the storms, timing, snow levels and how sure they are. Needs no key. US only, one ski area or point at a time. The text covers the office's whole region, not just the resort, so pick out what matters for that mountain and explain the jargon. For snow amounts and weather alerts at the resort use snow_forecast.",
    inputSchema: { location: placeArg },
    run: async ({ location }, context) => {
      const place = resolvePlace(location);
      return shapeDiscussion(place, await publicClient(context).discussion(place), context.now());
    },
  }),
  tool({
    name: "find_ski_area",
    title: "Find a ski area",
    description:
      "Use this when a resort name is not recognized or matches several places, or to check which one a name means before saving it. Searches a built-in list of ski areas with lifts, worldwide. It uses no network. Pass a match's location value to the other snow_ tools.",
    inputSchema: { name: z.string().min(1).max(200).describe("All or part of the name, with a state or country to narrow it.") },
    run: async ({ name }) => {
      const found = findSkiAreas(name);
      return {
        credit: { text: "© OpenStreetMap contributors", link_url: "https://www.openstreetmap.org/copyright", licence: "ODbL", also: [HEIGHT_CREDIT], note: PUBLIC_CREDIT.note },
        matches: found.length,
        website_note: WEBSITE_NOTE,
        ski_areas: found.slice(0, 20).map((place) => ({ location: locationFor(place), name: place.name, region: place.region, latitude: place.latitude, longitude: place.longitude, lowest_lift_m: place.base_m, highest_lift_m: place.top_m, website: place.website })),
      };
    },
  }),
];

function publicClient({ publicData }: ToolContext): PublicClient {
  if (!publicData) throw new Error("public tools registered without a client");
  return publicData;
}

/** Text that resolvePlace turns back into this place: its name and region, or a point if another shares both. */
function locationFor({ name, region, latitude, longitude, forecast_m }: Place): string {
  const label = [name, region].filter(Boolean).join(", ");
  return findSkiAreas(label).length === 1 ? label : `${name} = ${latitude} ${longitude} ${forecast_m}m`;
}

const samePlace = (a: Place, b: Place) => a.latitude === b.latitude && a.longitude === b.longitude && a.forecast_m === b.forecast_m;

/** Distinct places not already in `taken`. A name that fails is listed, and the others still work. */
function resolveAll(inputs: string[], taken: Place[], failed: PublicFailure[]): Place[] {
  const places: Place[] = [];
  for (const input of inputs) {
    try {
      const place = resolvePlace(input);
      if (![...taken, ...places].some((other) => samePlace(other, place))) places.push(place);
    } catch (error) {
      failed.push({ location: input, ...reportFailure(error) });
    }
  }
  return places;
}

/** Measured depth is an extra, so its failure is reported beside a forecast that still works. */
async function snowDepths(client: PublicClient, places: Place[], now: Date) {
  const stations = [...new Set(places.flatMap((place) => place.station?.id ?? []))];
  if (stations.length === 0) return undefined;
  const today = Math.floor(now.getTime() / 1_000);
  // A few extra days on both ends, because the newest reading can be late.
  return client.snowDepths(stations, skiDateNow(new Date((today - (HISTORY_DAYS + 4) * 86_400) * 1_000), 0), skiDateNow(now, 0)).catch(reportFailure);
}
