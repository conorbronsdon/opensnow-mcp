/**
 * Turns the public sources' data into tool results.
 *
 * - Several weather models are read. The expected amount is their median, and the
 *   low and high are the lowest and highest model.
 * - A model counts toward a total only if it has every hour of it. A missing hour
 *   is never read as zero.
 * - A ski day runs from 6 PM to 6 PM, so it is the night before plus that day, the
 *   same as OpenSnow's.
 */
import type { Units } from "./client.js";
import { type AlertFacts, type HourlyForecast, type Model, MODEL_IDS, MODELS, type SnowDepths } from "./public-client.js";
import { worthSending } from "./shape.js";
import type { Place } from "./ski-areas.js";

const DAY_S = 86_400;
const HOUR_S = 3_600;
const SKI_DAY_STARTS_BEFORE_MIDNIGHT_S = 6 * HOUR_S;
export const HISTORY_DAYS = 14;
export const OUTLOOK_DAYS = 7;

export const HEIGHT_CREDIT = "Lift heights: Mapzen terrain tiles, https://github.com/tilezen/joerd/blob/master/docs/attribution.md";

export const PUBLIC_CREDIT = {
  text: "Weather data by Open-Meteo.com",
  link_url: "https://open-meteo.com/",
  licence: "CC BY 4.0, https://creativecommons.org/licenses/by/4.0/. Changes: several models combined, hours added up by ski day.",
  also: ["Ski areas: © OpenStreetMap contributors, ODbL, https://www.openstreetmap.org/copyright", HEIGHT_CREDIT, "US alerts: National Weather Service, https://www.weather.gov/", "Canadian alerts: Data Source: Environment and Climate Change Canada, https://weather.gc.ca/warnings/index_e.html, licence https://eccc-msc.github.io/open-data/en/licence/", "Measured US snow depth: USDA NRCS SNOTEL, https://www.nrcs.usda.gov/"],
  note: "Free public data. Not from OpenSnow, so do not credit it to OpenSnow.",
};

export const WEBSITE_NOTE = "website is the resort's own site as listed in OpenStreetMap, and can be out of date. Lift, terrain and open status are not in this data. If asked, check that site if you can browse, and say when you read it. If website is null, search for the resort's official site instead. Never guess the status or the address.";

export interface PublicEntry {
  place: Place;
  forecast: HourlyForecast;
}
export type PublicFailure = { location: string; error: string };
export type AlertAnswer = AlertFacts[] | null | { not_covered: string } | { error: string };

const addDays = (date: string, days: number) => new Date(Date.parse(date) + days * DAY_S * 1_000).toISOString().slice(0, 10);
export const span = (first: string, days: number) => Array.from({ length: days }, (_, index) => addDays(first, index));

/** The ski date that a moment belongs to, YYYY-MM-DD at the place. */
export const skiDate = (unix: number, offset: number) => new Date((unix + offset + SKI_DAY_STARTS_BEFORE_MIDNIGHT_S) * 1_000).toISOString().slice(0, 10);
export const skiDateNow = (now: Date, offset: number) => skiDate(now.getTime() / 1_000, offset);
const calendarDate = (now: Date, offset: number) => new Date(now.getTime() + offset * 1_000).toISOString().slice(0, 10);

const modelNames = (entries: PublicEntry[]) => MODEL_IDS.filter((model) => entries.some(({ forecast }) => forecast.values[model])).map((model) => MODELS[model]);

type Day = Partial<Record<Model, Record<string, number[]>>>;

/** Each ski date's hourly values by model, holding only the complete 24-hour sets. */
function byDay({ time, offset, values }: HourlyForecast): Map<string, Day> {
  const hours = new Map<string, number[]>();
  // An amount stamped 6 PM fell between 5 and 6, so go by the middle of its hour.
  time.forEach((at, index) => {
    const date = skiDate(at - HOUR_S / 2, offset);
    hours.set(date, [...(hours.get(date) ?? []), index]);
  });
  const days = new Map<string, Day>();
  for (const [date, indexes] of hours) {
    const day: Day = {};
    for (const model of MODEL_IDS) {
      const fields = Object.entries(values[model] ?? {}).flatMap(([field, list]) => {
        const found = indexes.map((index) => list[index]).filter((value) => value != null);
        return found.length === 24 ? [[field, found] as const] : [];
      });
      day[model] = Object.fromEntries(fields);
    }
    days.set(date, day);
  }
  return days;
}

export const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
export function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}
export const round = (value: number) => Math.round(value * 10) / 10;

export const snow = (cm: number, units: Units) => round(units === "metric" ? cm : cm / 2.54);
export const height = (metres: number, units: Units) => Math.round(units === "metric" ? metres : metres / 0.3048);

/** Each model's snow over the dates, in cm, for the models that have every one of them. */
function totals(days: Map<string, Day>, dates: string[]): number[] {
  return MODEL_IDS.flatMap((model) => {
    const amounts = dates.map((date) => days.get(date)?.[model]?.snowfall);
    return dates.length > 0 && amounts.every((amount) => amount !== undefined) ? [sum(amounts.map((amount) => sum(amount!)))] : [];
  });
}

export function range(amounts: number[], units: Units) {
  if (amounts.length === 0) return { expected: null, low: null, high: null, models: 0 };
  return { expected: snow(median(amounts), units), low: snow(Math.min(...amounts), units), high: snow(Math.max(...amounts), units), models: amounts.length };
}

/** One number per model that has the field that day, from its hourly values. */
const each = (day: Day | undefined, field: string, work: (hours: number[]) => number) => MODEL_IDS.flatMap((model) => (day?.[model]?.[field] ? [work(day[model]![field]!)] : []));

function dayRow(days: Map<string, Day>, date: string, units: Units) {
  const day = days.get(date);
  const rain = each(day, "rain", sum);
  const gusts = each(day, "wind_gusts_10m", (hours) => Math.max(...hours));
  const lows = each(day, "temperature_2m", (hours) => Math.min(...hours));
  const highs = each(day, "temperature_2m", (hours) => Math.max(...hours));
  const degrees = (celsius: number) => Math.round(units === "metric" ? celsius : celsius * 1.8 + 32);
  return {
    date,
    weekday: new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: "UTC" }).format(Date.parse(date)),
    ...range(totals(days, [date]), units),
    rain: rain.length ? (units === "metric" ? round(median(rain)) : Math.round((median(rain) / 25.4) * 100) / 100) : null,
    max_gust: gusts.length ? Math.round(median(gusts) * (units === "metric" ? 1 : 0.621371)) : null,
    temperature: lows.length ? { low: degrees(median(lows)), high: degrees(median(highs)) } : null,
  };
}

const unitLabels = (units: Units) =>
  units === "metric" ? { snow: "cm", rain: "mm", temperature: "°C", wind: "km/h", elevation: "m" } : { snow: "in", rain: "in", temperature: "°F", wind: "mph", elevation: "ft" };

const describe = (place: Place, units: Units) => ({
  name: place.name,
  region: place.region,
  forecast_elevation: height(place.forecast_m, units),
  ...(place.base_m !== null && place.top_m !== null && { lift_elevations: { lowest: height(place.base_m, units), highest: height(place.top_m, units) } }),
});

/** Snow the models say has fallen, before the current ski day. */
function history(days: Map<string, Day>, today: string, units: Units) {
  const past = (count: number) => range(totals(days, span(addDays(today, -count), count)), units);
  return { through: addDays(today, -1), last_3_days: past(3), last_7_days: past(7), last_14_days: past(HISTORY_DAYS) };
}

/** Snow depth measured at the closest station. Missing days stay missing. */
function measured(place: Place, depths: SnowDepths | { error: string } | undefined, today: string, units: Units) {
  if (!place.station) return null;
  const { id, name, elevation_m, distance_km } = place.station;
  const station = { station: name, station_elevation: height(elevation_m, units), distance: units === "metric" ? `${distance_km} km` : `${Math.round(distance_km * 0.621371)} mi` };
  if (!depths || "error" in depths) return { ...station, error: depths?.error ?? "Not requested." };
  const readings = [...(depths.get(id) ?? [])].filter(([date]) => date <= today).sort(([a], [b]) => (a < b ? -1 : 1));
  const latest = readings.at(-1);
  if (!latest || latest[0] < addDays(today, -3)) return { ...station, error: "No snow depth reported in the last 3 days." };
  const inches = (value: number) => (units === "metric" ? Math.round(value * 2.54) : value);
  const earlier = depths.get(id)!.get(addDays(latest[0], -HISTORY_DAYS));
  return { ...station, date: latest[0], depth: inches(latest[1]), depth_14_days_before: earlier === undefined ? null : inches(earlier) };
}

function shapeAlerts(place: Place, answer: AlertAnswer) {
  if (!Array.isArray(answer)) return undefined;
  return answer.map((alert) => ({ place: place.name, ...alert }));
}

function alertSection(places: Place[], answers: Map<Place, AlertAnswer>) {
  const notChecked = places.flatMap((place) => {
    const answer = answers.get(place);
    if (answer === undefined) return [];
    if (answer === null) return [{ place: place.name, reason: "Outside the US and Canada. This server has no alert source there." }];
    if ("not_covered" in answer) return [{ place: place.name, reason: answer.not_covered }];
    return "error" in answer ? [{ place: place.name, reason: answer.error }] : [];
  });
  return {
    active: places.flatMap((place) => (answers.has(place) ? (shapeAlerts(place, answers.get(place)!) ?? []) : [])),
    ...(notChecked.length > 0 && { not_checked: notChecked, warning: "Do not treat places in not_checked as having no alerts." }),
  };
}

const HISTORY_NOTE = "Snow in the past is what the weather models worked out, not a measurement. measured_snow_depth is a real reading. Settling and wind lower it, so its change is not the snow that fell.";
const RANGE_NOTE = "expected is the middle of the weather models, low and high are the lowest and highest one, and models is how many had data. A ski day is the night before plus that day.";

export interface PublicOptions {
  units: Units;
  now: Date;
  nextDays: number;
  stormAmount: number;
}

export function shapePublicMorning(
  /** Undefined when only storms were asked for. */
  favorites: PublicEntry[] | undefined,
  watched: PublicEntry[],
  failed: PublicFailure[],
  alerts: Map<Place, AlertAnswer>,
  depths: SnowDepths | { error: string } | undefined,
  { units, now, nextDays, stormAmount }: PublicOptions,
) {
  const read = ({ place, forecast }: PublicEntry) => ({ place, days: byDay(forecast), today: skiDateNow(now, forecast.offset), offset: forecast.offset });
  const near = (favorites ?? []).map(read);
  const all = [...near, ...watched.map(read)];

  // Late in the day one time zone has moved on to the next ski day. Compare the same dates everywhere.
  const dates = near.length ? span(near.map(({ today }) => today).sort().at(-1)!, nextDays) : [];
  const rows = near.map(({ place, days, today, offset }) => {
    const total = range(totals(days, dates), units);
    return {
      ...describe(place, units),
      website: place.website,
      total,
      ski_days: dates.map((date) => dayRow(days, date, units)),
      recent_snow: history(days, today, units),
      measured_snow_depth: measured(place, depths, calendarDate(now, offset), units),
    };
  });
  rows.sort((a, b) => (b.total.expected ?? -1) - (a.total.expected ?? -1));
  const ranked = rows.flatMap(({ total }) => total.expected ?? []);

  const outlook = all.map(({ place, days, today }) => {
    const week = span(today, OUTLOOK_DAYS);
    const amounts = totals(days, week);
    return { place, amounts, total: range(amounts, units), snowiest: week.map((date) => dayRow(days, date, units)).filter((day) => (day.expected ?? 0) > 0).sort((a, b) => b.expected! - a.expected!).slice(0, 3).sort((a, b) => (a.date < b.date ? -1 : 1)) };
  });
  outlook.sort((a, b) => (b.total.expected ?? -1) - (a.total.expected ?? -1));
  // Compares the rounded amounts, so a total shown as 12 always counts as reaching 12.
  const reaching = ({ amounts }: (typeof outlook)[number]) => amounts.filter((cm) => snow(cm, units) >= stormAmount).length;
  const storm = (entry: (typeof outlook)[number]) => ({ ...describe(entry.place, units), total: entry.total, models_reaching_amount: reaching(entry), snowiest_days: entry.snowiest });
  const short = (entries: typeof outlook) => entries.map(({ place, total }) => ({ name: place.name, total }));
  const likely = outlook.filter(({ total }) => total.expected !== null && total.expected >= stormAmount);
  const possible = outlook.filter((entry) => !likely.includes(entry) && reaching(entry) > 0);
  const rest = outlook.filter((entry) => !likely.includes(entry) && !possible.includes(entry));
  const unknown = rest.filter(({ total }) => total.expected === null);

  return {
    credit: PUBLIC_CREDIT,
    units: unitLabels(units),
    how_to_read: `${RANGE_NOTE} ${HISTORY_NOTE}`,
    models: modelNames([...(favorites ?? []), ...watched]),
    ...(near.length > 0 && { website_note: WEBSITE_NOTE }),
    ...(favorites && { favorites: near.length
      ? { dates_compared: dates, resorts: rows.map((row) => ({ rank: row.total.expected === null ? null : 1 + ranked.filter((other) => other > row.total.expected!).length, ...row })) }
      : { error: "No forecast for any favorite. See failed." } }),
    storms: {
      at_least: stormAmount,
      over: `the next ${OUTLOOK_DAYS} ski days`,
      likely: likely.map(storm),
      possible: possible.map(storm),
      below_that: short(rest.filter((entry) => !unknown.includes(entry))),
      ...(unknown.length > 0 && { unknown: short(unknown) }),
    },
    alerts: alertSection(all.map(({ place }) => place), alerts),
    ...(failed.length > 0 && { failed }),
  };
}

/** Storms and alerts at any of the places, and whether they are worth a message. */
export function shapePublicStormsOnly(entries: PublicEntry[], failed: PublicFailure[], alerts: Map<Place, AlertAnswer>, options: PublicOptions) {
  const report = shapePublicMorning(undefined, entries, failed, alerts, undefined, options);
  const names = (places: { name: string }[]) => places.map(({ name }) => name);
  // Null means that no service covers the place. That is no failure, and would otherwise be news every day.
  const unanswered = entries.filter(({ place }) => {
    const answer = alerts.get(place);
    return answer === undefined || (answer !== null && "error" in answer);
  });
  return {
    ...worthSending({
      storms: names(report.storms.likely),
      alerts: report.alerts.active.map(({ place }) => place),
      noForecast: [...failed.map(({ location }) => location), ...names(report.storms.unknown ?? [])],
      noAlerts: unanswered.map(({ place }) => place.name),
    }),
    ...report,
  };
}

export function shapePublicForecast({ place, forecast }: PublicEntry, alerts: AlertAnswer, depths: SnowDepths | { error: string } | undefined, units: Units, now: Date) {
  const days = byDay(forecast);
  const { offset } = forecast;
  const today = skiDateNow(now, offset);
  const week = span(today, OUTLOOK_DAYS);
  return {
    credit: PUBLIC_CREDIT,
    units: unitLabels(units),
    how_to_read: `${RANGE_NOTE} ${HISTORY_NOTE}`,
    models: modelNames([{ place, forecast }]),
    ...describe(place, units),
    latitude: place.latitude,
    longitude: place.longitude,
    website: place.website,
    website_note: WEBSITE_NOTE,
    next_7_ski_days: range(totals(days, week), units),
    ski_days: week.map((date) => dayRow(days, date, units)),
    recent_snow: { ...history(days, today, units), by_ski_day: span(addDays(today, -HISTORY_DAYS), HISTORY_DAYS).map((date) => ({ date, ...range(totals(days, [date]), units) })) },
    measured_snow_depth: measured(place, depths, calendarDate(now, offset), units),
    alerts: alertSection([place], new Map([[place, alerts]])),
  };
}
