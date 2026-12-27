/**
 * Snow by part of day: 6-hour blocks for about the next 48 hours.
 *
 * - Blocks start at midnight, 6 AM, noon and 6 PM at the place. That splits morning
 *   from afternoon in 8 rows, and four blocks make one ski day. 3-hour blocks would
 *   double the rows, which is finer than the models agree on.
 * - Amounts and gusts are stamped at the end of their hour. Temperature and freezing
 *   level are readings at a moment, so a block has those from its start to its end,
 *   both included.
 * - A model counts for a number only if it has every value the block needs.
 * - There is no snow-to-liquid ratio, because Open-Meteo works out snowfall as 0.7 cm
 *   for every mm of water whatever the temperature.
 */
import type { Units } from "./client.js";
import { type HourlyForecast, MODEL_IDS, MODELS } from "./public-client.js";
import { height, median, type PublicEntry, range, round, sum } from "./public-shape.js";
import type { Place } from "./ski-areas.js";

const HOUR_S = 3_600;
const BLOCK_S = 6 * HOUR_S;
const BLOCKS = 8;

const NOTE =
  "Times are local. The first block starts with the current hour, so it can be short. expected, low, high and models are for snow, as in ski_days. Snow for the blocks need not add up to the ski day's, because the middle model can change. " +
  "temperature is at forecast_elevation: snow near or above freezing is heavy and wet, and colder snow is usually lighter. " +
  "freezing_level is the height above sea level where the air is at freezing, averaged over the block. It comes only from freezing_level_models, fewer than snow does, so say it is less certain. It is not the snow line: snow usually falls to somewhat below it. Rain is likely at the lowest lift only when the level is well above it.";

export function shapePartsOfDay({ place, forecast }: PublicEntry, units: Units, now: Date) {
  const blocks = upcoming(forecast, now).map((hours) => blockRow(place, forecast, hours, units));
  const withLevel = MODEL_IDS.filter((model) => forecast.values[model]?.freezing_level_height?.some((value) => value !== null));
  return { how_to_read: NOTE, freezing_level_models: withLevel.map((model) => MODELS[model]), blocks };
}

/** The end of each hour in each block, starting with the hour in progress. */
function upcoming({ time, offset }: HourlyForecast, now: Date): number[][] {
  const first = time[0]! + (Math.floor((now.getTime() / 1_000 - time[0]!) / HOUR_S) + 1) * HOUR_S;
  // Go by the middle of the hour, so the one ending at noon is in the morning.
  const blockOf = (end: number) => Math.floor((end - HOUR_S / 2 + offset) / BLOCK_S);
  const blocks: number[][] = Array.from({ length: BLOCKS }, () => []);
  for (let end = first; blockOf(end) < blockOf(first) + BLOCKS; end += HOUR_S) blocks[blockOf(end) - blockOf(first)]!.push(end);
  return blocks;
}

function blockRow(place: Place, { time, offset, values }: HourlyForecast, ends: number[], units: Units) {
  const start = ends[0]! - HOUR_S;
  /** One number per model that has the field at every one of the times. */
  const each = (field: string, times: number[], work: (found: number[]) => number) =>
    MODEL_IDS.flatMap((model) => {
      const found = times.map((at) => values[model]?.[field]?.[(at - time[0]!) / HOUR_S]).filter((value) => value != null);
      return found.length === times.length ? [work(found)] : [];
    });
  const moments = [start, ...ends];
  const rain = each("rain", ends, sum);
  const gusts = each("wind_gusts_10m", ends, (found) => Math.max(...found));
  const lows = each("temperature_2m", moments, (found) => Math.min(...found));
  const highs = each("temperature_2m", moments, (found) => Math.max(...found));
  // Below sea level GFS says 0 and ICON gives a negative height. Use 0 for both.
  const levels = each("freezing_level_height", moments, (found) => sum(found.map((metres) => Math.max(metres, 0))) / found.length);
  const degrees = (celsius: number) => Math.round(units === "metric" ? celsius : celsius * 1.8 + 32);
  const local = (at: number) => new Date((at + offset) * 1_000).toISOString().slice(0, 16);
  return {
    weekday: new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: "UTC" }).format((start + offset) * 1_000),
    start: local(start),
    end: local(ends.at(-1)!),
    ...range(each("snowfall", ends, sum), units),
    rain: rain.length ? (units === "metric" ? round(median(rain)) : Math.round((median(rain) / 25.4) * 100) / 100) : null,
    max_gust: gusts.length ? Math.round(median(gusts) * (units === "metric" ? 1 : 0.621371)) : null,
    temperature: lows.length ? { low: degrees(median(lows)), high: degrees(median(highs)) } : null,
    freezing_level: levels.length
      ? { position: position(place, levels), low: height(Math.min(...levels), units), high: height(Math.max(...levels), units), models: levels.length }
      : null,
  };
}

/** Where the freezing level is on the mountain, if every model puts it in the same part. */
function position({ base_m, top_m, forecast_m }: Place, levels: number[]): string {
  const where = (metres: number) => {
    if (base_m === null || top_m === null) return metres < forecast_m ? "below the forecast elevation" : "above the forecast elevation";
    return metres < base_m ? "below the lowest lift" : metres > top_m ? "above the highest lift" : "between the lowest and highest lift";
  };
  const found = new Set(levels.map(where));
  return found.size === 1 ? [...found][0]! : "models disagree";
}
