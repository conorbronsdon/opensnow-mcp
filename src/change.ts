/**
 * How much the snow forecast for the next 7 ski days changed since about a day ago.
 *
 * - Both forecasts cover the same place, the same hours and the same models.
 * - Each model is compared with its own earlier run. The change is the median of
 *   those changes, never one median minus another.
 * - A model missing any hour in either forecast is left out. With fewer than two
 *   models the change is unknown, which is not the same as no change.
 */
import type { Units } from "./client.js";
import { OpenSnowError } from "./errors.js";
import { type EarlierForecast, type HourlyForecast, MissingRunError, type Model, type PublicClient, RUN_MODELS } from "./public-client.js";
import { median, OUTLOOK_DAYS, type PublicEntry, skiDate, skiDateNow, snow, span } from "./public-shape.js";
import type { Place } from "./ski-areas.js";
import { CONCURRENCY, forEachLimit, reportFailure } from "./tools.js";

const HOUR_MS = 3_600_000;
/**
 * A run comes out about 6 hours after its start, so one that was out this time
 * yesterday started at least 30 hours ago.
 */
const MIN_AGE_HOURS = 30;
/** Only the midnight and noon UTC runs reach a week ahead in every model. */
const RUN_EVERY_HOURS = 12;
/** The older run can be slow to load. The rest of the report waits no longer than this for it. */
const TIME_LIMIT_MS = 30_000;
/** One model alone can't show whether the forecast moved. */
const MIN_MODELS = 2;
/** Half the default storm amount. Smaller changes from one day to the next are common. */
const BIG_CHANGE = { imperial: 6, metric: 15 };

export type EarlierAnswer = EarlierForecast | { error: string };

/** The start of the newest run that was already out this time yesterday. It is 30 to 42 hours old. */
export function earlierRun(now: Date): Date {
  const step = RUN_EVERY_HOURS * HOUR_MS;
  return new Date(Math.floor((now.getTime() - MIN_AGE_HOURS * HOUR_MS) / step) * step);
}

/**
 * The earlier forecast for each place, or why there is none. It never throws for a
 * failed request. One request per place: Open-Meteo loads old runs one place at a
 * time, and 20 places in one request took over 100 seconds. The quota cost is the same.
 */
export async function earlierForecasts(client: PublicClient, places: Place[], now: Date, limitMs = TIME_LIMIT_MS): Promise<Map<Place, EarlierAnswer>> {
  const run = earlierRun(now);
  const deadline = Date.now() + limitMs;
  const answers = new Map<Place, EarlierAnswer>();
  const tooSlow = { error: "The earlier forecast took too long to load. Asking again in a few minutes may work." };
  let refused: { error: string } | undefined;
  /** A run is missing for the whole world at once, so what one place finds out holds for the rest. */
  let models: readonly Model[] = RUN_MODELS;
  const ask = async (place: Place): Promise<EarlierAnswer> => {
    const left = deadline - Date.now();
    if (refused || left <= 0) return refused ?? tooSlow;
    if (models.length < MIN_MODELS) return { error: "Open-Meteo does not have the earlier run from enough weather models to compare." };
    const asked = models;
    try {
      return await client.earlierForecast(place, run, left, asked);
    } catch (error) {
      // One model without the run must not hide the others. Each retry has one model fewer, so this ends.
      if (error instanceof MissingRunError && asked.some((model) => model === error.model)) {
        models = models.filter((model) => model !== error.model);
        return ask(place);
      }
      const failure = reportFailure(error);
      const kind = error instanceof OpenSnowError ? error.kind : undefined;
      if (kind === "rate_limited") refused = failure;
      return kind === "timeout" ? tooSlow : failure;
    }
  };
  await forEachLimit(places, CONCURRENCY, async (place) => void answers.set(place, await ask(place)));
  return answers;
}

/** Each model's change in cm over the dates, for the models with every hour in both forecasts. */
function changes({ time, offset, values }: HourlyForecast, earlier: EarlierForecast, dates: string[]): number[] | { error: string } {
  const wanted = new Set(dates);
  const hours = time.flatMap((at, index) => (wanted.has(skiDate(at - 1_800, offset)) ? [index] : []));
  const before = new Map(earlier.time.map((at, index) => [at, index]));
  // Where the clock is half an hour off UTC, the two forecasts split the hours differently.
  if (!hours.some((index) => before.has(time[index]!))) return { error: "The hours of the two forecasts don't line up here." };
  if (hours.length !== dates.length * 24) return { error: "The forecast does not cover all 7 ski days." };
  return RUN_MODELS.flatMap((model) => {
    let change = 0;
    for (const index of hours) {
      const now = values[model]?.snowfall?.[index];
      const then = earlier.snowfall[model]?.[before.get(time[index]!) ?? -1];
      if (now == null || then == null) return [];
      change += now - then;
    }
    return [change];
  });
}

/** Rounds up and down changes alike, so both reach the threshold at the same size. */
const signed = (cm: number, units: Units) => (cm < 0 ? 0 - snow(-cm, units) : snow(cm, units));

export function shapeChanges(entries: PublicEntry[], earlier: Map<Place, EarlierAnswer>, units: Units, now: Date) {
  const run = earlierRun(now);
  const limit = BIG_CHANGE[units];
  const unknown: { name: string; reason: string }[] = [];
  const known = entries.flatMap(({ place, forecast }) => {
    const dates = span(skiDateNow(now, forecast.offset), OUTLOOK_DAYS);
    const answer = earlier.get(place) ?? { error: "Not requested." };
    const found = "error" in answer ? answer : changes(forecast, answer, dates);
    const amounts = "error" in found ? [] : found.map((cm) => signed(cm, units));
    if ("error" in found || amounts.length < MIN_MODELS) {
      unknown.push({ name: place.name, reason: "error" in found ? found.error : "Fewer than two models have every hour in both forecasts." });
      return [];
    }
    const change = signed(median(found), units);
    const sameWay = amounts.filter((amount) => amount * change > 0).length;
    const splitBothWays = Math.max(...amounts) >= limit && Math.min(...amounts) <= -limit;
    const reaches = Math.abs(change) >= limit;
    const kind = splitBothWays || (reaches && sameWay < 2) ? "disagree" : reaches ? "big" : "small";
    const row = { name: place.name, dates: { first: dates[0]!, last: dates.at(-1)! }, change, low: Math.min(...amounts), high: Math.max(...amounts), models: amounts.length, models_moving_that_way: sameWay };
    return [{ kind, row }];
  });
  const list = (kind: string) => known.filter((entry) => entry.kind === kind).map(({ row }) => row).sort((a, b) => Math.abs(b.change) - Math.abs(a.change));
  return {
    how_to_read:
      "change is how much the snow total for these dates moved since the earlier run: above 0 is up, below 0 is down. It is the middle of the models' own changes, and low and high are the lowest and highest. It is one comparison, not a trend, and does not show which forecast is right. For the next 2 to 3 days some models switch to a finer version, which can cause part of a change. Places in unknown could not be compared, so never say their forecast did not change.",
    earlier_run: { started: run.toISOString(), hours_old: Math.round((now.getTime() - run.getTime()) / HOUR_MS) },
    big_change_is: limit,
    big_changes: list("big"),
    models_disagree: list("disagree"),
    small_changes: list("small"),
    ...(unknown.length > 0 && { unknown }),
  };
}
