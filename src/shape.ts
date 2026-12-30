/**
 * Turns API responses into compact, labelled results for a model.
 *
 * Two rules hold throughout: null stays null ("not reported" is not zero), and
 * every result carries OpenSnow's credit, which its API terms require.
 */
import type { Units } from "./client.js";
import { OpenSnowError } from "./errors.js";
import { htmlToText, truncate } from "./html.js";
import { slugOfUrl } from "./location.js";
import type {
  AlertsData,
  AttributionData,
  DailyReadData,
  PeriodData,
  PointForecastData,
  SnowForecastData,
  SnowReportData,
  SnowTotalData,
} from "./schemas.js";

type Maybe<T> = T | null | undefined;

const PRECIP_TYPES: Record<number, string> = { 0: "none", 1: "snow", 2: "rain/snow mix", 3: "rain" };
const POST_TYPES: Record<string, string> = { f: "full forecast", u: "update", m: "news" };

export function credit(attribution: Maybe<AttributionData>) {
  return {
    text: attribution?.description || "Powered by OpenSnow",
    ...(attribution?.link_url && {
      link_text: attribution.link_text || "View Forecast Details",
      link_url: attribution.link_url,
    }),
    ...(attribution?.image_light_url && { logo_light_url: attribution.image_light_url }),
    ...(attribution?.image_dark_url && { logo_dark_url: attribution.image_dark_url }),
  };
}

export function unitLabels(units: Units) {
  return units === "metric"
    ? { snow: "cm", temperature: "°C", wind: "km/h", elevation: "m", area: "hectares" }
    : { snow: "in", temperature: "°F", wind: "mph", elevation: "ft", area: "acres" };
}

/** The docs label `pop` "%" but give its range as 0..1. */
function percent(fraction: Maybe<number>): number | null {
  return fraction == null ? null : Math.round(fraction * 100);
}

function amounts(snow: { precip_snow?: Maybe<number>; precip_snow_min?: Maybe<number>; precip_snow_max?: Maybe<number> }) {
  return { expected: snow.precip_snow ?? null, low: snow.precip_snow_min ?? null, high: snow.precip_snow_max ?? null };
}

function weather(period: PeriodData) {
  return {
    when: period.display_at_local_label ?? null,
    starts_at_utc: period.display_at ?? null,
    ...(period.day_period && { part: period.day_period }),
    conditions: period.conditions_label ?? null,
    temp: period.temp ?? null,
    ...(period.temp_min !== undefined && { temp_low: period.temp_min }),
    ...(period.temp_max !== undefined && { temp_high: period.temp_max }),
    wind: period.wind_speed ?? null,
    wind_gust: period.wind_gust_speed ?? null,
    wind_from: period.wind_dir_label ?? null,
    precip: period.precip_type == null ? null : (PRECIP_TYPES[period.precip_type] ?? `type ${period.precip_type}`),
    precip_chance_pct: percent(period.pop),
    ...(period.snow_level !== undefined && { snow_level: period.snow_level }),
  };
}

function skiDay(total: SnowTotalData, timezone: Maybe<string>) {
  // For these totals the API's display_at is the END of the accumulation period.
  return {
    day: total.display_at_local_label ?? null,
    date: localDate(Date.parse(total.display_at ?? ""), timezone),
    ...amounts(total),
    ends_at_utc: total.display_at ?? null,
  };
}

/** YYYY-MM-DD at the location, or null if the API did not give enough to know. */
function localDate(time: number, timezone: Maybe<string>): string | null {
  if (Number.isNaN(time) || !timezone) return null;
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: timezone }).format(time);
  } catch {
    return null; // Not a time zone this runtime knows.
  }
}

/** Sum of the ski days that have a number. Null when none do. */
function skiDayTotal(data: SnowForecastData) {
  const known = data.forecast_snow_daily.flatMap((day) => (day.precip_snow == null ? [] : [day.precip_snow]));
  return {
    expected: known.length ? round(known.reduce((sum, value) => sum + value, 0)) : null,
    ski_days_counted: known.length,
  };
}

const HOUR = 3_600_000;

/**
 * Are the day and night snow amounts totals? The docs label every snow amount
 * "in/h", even ones they describe as totals. A ski day is its night plus its day,
 * so those two should add up to it. If only they were hourly rates they would come
 * to 1/12 of it, and if every amount were one they would come to exactly twice it.
 * Null when no ski day has both periods and enough snow to tell. This is about
 * what the field means, so one day that can be checked settles it for the rest.
 */
export function periodsAreTotals(data: SnowForecastData): boolean | null {
  const checks = data.forecast_snow_daily.flatMap((day) => {
    const end = Date.parse(day.display_at ?? "");
    if (!((day.precip_snow ?? 0) >= 1)) return [];
    // The night starts 24 hours before the ski day ends and the day 12 hours before. The spare hour allows for clock changes.
    const parts = data.forecast_semi_daily.flatMap((period) => {
      const hoursBefore = (end - Date.parse(period.display_at ?? "")) / HOUR;
      return hoursBefore >= 11 && hoursBefore <= 25 && period.precip_snow != null ? [period.precip_snow] : [];
    });
    if (parts.length !== 2) return [];
    const ratio = (parts[0]! + parts[1]!) / day.precip_snow!;
    return [ratio >= 0.67 && ratio <= 1.5];
  });
  return checks.length ? checks.every(Boolean) : null;
}

const round = (value: number) => Math.round(value * 10) / 10;

function location(data: SnowForecastData | SnowReportData) {
  return {
    name: data.name ?? null,
    slug: data.slug ?? null,
    id: data.id ?? null,
    elevation: data.elevation ?? null,
    timezone: data.timezone ?? null,
  };
}

export function shapeSnowForecast(data: SnowForecastData, units: Units, includeHourly: boolean) {
  return {
    credit: credit(data.attribution),
    location: location(data),
    units: unitLabels(units),
    total: skiDayTotal(data),
    ski_days: data.forecast_snow_daily.map((day) => skiDay(day, data.timezone)),
    opensnow_summary: (data.forecast_snow_summary ?? []).map((entry) => ({
      label: entry.display_at_local_label ?? null,
      ...amounts(entry),
    })),
    day_and_night: data.forecast_semi_daily.map((period) => ({ ...weather(period), snow: amounts(period) })),
    ...(data.forecast_semi_daily.some((period) => period.precip_snow || period.precip_snow_max) &&
      periodsAreTotals(data) !== true && {
        day_and_night_warning:
          "The day_and_night snow amounts could not be confirmed as totals. They may be hourly rates. Use ski_days for amounts.",
      }),
    current: data.forecast_current ? weather(data.forecast_current) : null,
    ...(includeHourly && { next_hours: (data.forecast_hourly ?? []).map(weather) }),
  };
}

export function shapePointForecast(
  data: PointForecastData,
  point: { latitude: number; longitude: number; elevation: number },
  units: Units,
) {
  return {
    credit: credit(data.attribution),
    point: { ...point, timezone: data.timezone ?? null },
    units: unitLabels(units),
    current: data.forecast_current ? weather(data.forecast_current) : null,
    daily: (data.forecast_daily ?? []).map(weather),
    hourly: (data.forecast_hourly ?? []).map(weather),
    note: "OpenSnow's point route has no snowfall amounts. Use opensnow_snow_forecast at a named location for those.",
  };
}

function reportFacts(report: NonNullable<SnowReportData["snow_report"]>, now: Date) {
  const reported = Date.parse(report.display_at ?? "");
  return {
    status: report.status_display ?? null,
    status_detail: report.status_display_detail ?? null,
    reported_at: report.display_at_local_label ?? report.display_at ?? null,
    report_age_hours: Number.isNaN(reported) ? null : round((now.getTime() - reported) / 3_600_000),
    new_snow_24h: report.precip_snow_24h ?? null,
    new_snow_72h: report.precip_snow_72h ?? null,
    new_snow_5d: report.precip_snow_5d ?? null,
    season_snowfall: report.precip_snow_season ?? null,
    base_depth: report.base_depth ?? null,
    lifts_open: report.lifts_open ?? null,
    lifts_total: report.lifts_total ?? null,
  };
}

export function shapeSnowReport(data: SnowReportData, units: Units, now: Date) {
  const report = data.snow_report;
  const base = {
    credit: credit(data.attribution),
    location: { ...location(data), state: data.state_name ?? null, country: data.country_name ?? null },
    units: unitLabels(units),
  };
  if (!report) return { ...base, report: null, note: "OpenSnow has no snow report for this location. That does not mean it is closed." };

  const notes = report.status_notes || htmlToText(report.status_notes_html ?? "");
  return {
    ...base,
    report: {
      ...reportFacts(report, now),
      surface: report.conditions ?? null,
      new_snow_48h: report.precip_snow_48h ?? null,
      base_depth_low: report.base_depth_min ?? null,
      base_depth_high: report.base_depth_max ?? null,
      runs_open: report.runs_open ?? null,
      runs_total: report.runs_total ?? null,
      area_open: report.area_open ?? null,
      area_total: report.area_total ?? null,
      resort_notes: notes ? truncate(notes, 1_500).text : null,
    },
  };
}

export function shapeDailySnow(data: DailyReadData, options: { includeExtended: boolean; maxChars: number }) {
  const { post, name, slug } = data.daily_read;
  const base = { credit: credit(data.attribution), region: { name: name ?? null, slug: slug ?? null } };
  if (!post) return { ...base, post: null, note: "There is no current Daily Snow post for this region." };

  // The main forecast gets the space first; announcements and the outlook share what is left.
  let left = options.maxChars;
  let truncated = false;
  const section = (html: Maybe<string>) => {
    const full = htmlToText(html ?? "");
    if (!full) return null;
    if (left === 0) {
      truncated = true;
      return null;
    }
    const part = truncate(full, left);
    left = Math.max(0, left - part.text.length);
    truncated ||= part.truncated;
    return part.text;
  };
  const forecast = section(post.content);
  const extended = options.includeExtended ? section(post.content_extended) : null;
  const announcements = section(post.content_announcements);
  return {
    ...base,
    post: {
      title: post.title ?? null,
      author: post.author?.name ?? null,
      author_title: post.author?.title ?? null,
      type: post.post_type ? (POST_TYPES[post.post_type] ?? post.post_type) : null,
      posted: post.display_at_local_label ?? post.posted_at ?? null,
      posted_at_utc: post.posted_at ?? null,
      updated_at_utc: post.updated_at ?? null,
      url: post.post_url ?? null,
      summary: post.summary ? htmlToText(post.summary) : null,
      forecast,
      ...(options.includeExtended && { extended_forecast: extended }),
      announcements,
      truncated,
    },
  };
}

export function shapeAlerts(data: AlertsData, requested: string[]) {
  return { credit: credit(data.locations[0]?.attribution), ...alertFacts(data, requested) };
}

function alertFacts(data: AlertsData, requested: string[]) {
  const returned = new Set(data.locations.flatMap((entry) => [String(entry.id), slugOfUrl(entry.url)]));
  const notChecked = requested.filter((slug) => !returned.has(slug));
  return {
    locations: data.locations.map((entry) => ({
      name: entry.name ?? null,
      url: entry.attribution?.link_url ?? entry.url ?? null,
      timezone: entry.timezone ?? null,
      alerts: entry.warnings.map((warning) => ({
        title: warning.title ?? null,
        valid_from_local: warning.valid?.from ?? null,
        valid_to_local: warning.valid?.to ?? null,
        text: warning.full ? truncate(htmlToText(warning.full), 1_500).text : null,
      })),
    })),
    ...(notChecked.length > 0 && {
      not_checked: notChecked,
      warning: "OpenSnow returned nothing for the locations in not_checked. Do not treat them as having no alerts.",
    }),
  };
}

/** Resorts usually report once a day. Beyond this, "last 24 hours" describes some earlier day. */
const MAX_REPORT_AGE_HOURS = 36;

export type RankBy = "forecast_total" | "best_ski_day" | "reported_24h";

export interface CompareEntry {
  forecast: SnowForecastData;
  /** Undefined when not requested; an Error message when it could not be fetched. */
  report?: SnowReportData | { error: string };
}

export interface CompareOptions {
  units: Units;
  rankBy: RankBy;
  now: Date;
  /** Ski dates to compare, YYYY-MM-DD, inclusive. Open-ended when left out. */
  from?: string;
  to?: string;
  /** The exact dates to rank on, when the caller has already worked them out. */
  dates?: string[];
}

export function shapeComparison(entries: CompareEntry[], failed: { location: string; error: string }[], options: CompareOptions) {
  const resorts = entries.map(({ forecast, report }) => ({
    forecast,
    report,
    days: forecast.forecast_snow_daily.map((day) => skiDay(day, forecast.timezone)),
  }));
  const { dates, note } = options.dates ? { dates: options.dates, note: undefined } : sharedDates(resorts.map(({ days }) => days), options);

  const rows = resorts.map(({ forecast, report, days }) => {
    // A resort that is missing a day looks less snowy than it is, so it needs a number for every date to be ranked.
    const compared = days.flatMap((day) => (day.date !== null && dates.includes(day.date) && day.expected !== null ? [{ ...day, expected: day.expected }] : []));
    const total = compared.length ? round(compared.reduce((sum, day) => sum + day.expected, 0)) : null;
    const best = compared.reduce<(typeof compared)[number] | null>((top, day) => (top === null || day.expected > top.expected ? day : top), null);
    // A night belongs to the ski day after it. Both 12-hour periods end on their ski day.
    const periods = forecast.forecast_semi_daily.filter((period) =>
      inRange(localDate(Date.parse(period.display_at ?? "") + 11 * HOUR, forecast.timezone), options),
    );
    const gusts = periods.flatMap((period) => (period.wind_gust_speed == null ? [] : [period.wind_gust_speed]));
    const facts = report && "snow_report" in report && report.snow_report ? reportFacts(report.snow_report, options.now) : null;

    const value = { forecast_total: total, best_ski_day: best?.expected ?? null, reported_24h: facts?.new_snow_24h ?? null }[options.rankBy];
    const notRanked =
      options.rankBy !== "reported_24h" && days.some((day) => day.expected !== null && day.date === null)
        ? "It has forecast snow with no usable date, which can't be lined up with the others."
        : value === null
          ? "No number to rank."
        : options.rankBy === "reported_24h"
          ? (facts?.report_age_hours ?? Infinity) <= MAX_REPORT_AGE_HOURS
            ? null
            : "The report is too old, or has no date, so its 24-hour snow is not from the last 24 hours."
          : compared.length < dates.length
            ? "The forecast is missing for some of the dates, so the real amount may be higher."
            : null;
    return {
      value,
      notRanked,
      row: {
        name: forecast.name ?? null,
        slug: forecast.slug ?? null,
        link_url: forecast.attribution?.link_url ?? null,
        total_expected: total,
        best_ski_day: best && { day: best.day, date: best.date, expected: best.expected },
        ski_days: days.filter((day) => inRange(day.date, options)).map(({ ends_at_utc: _, ...day }) => day),
        max_gust: gusts.length ? Math.max(...gusts) : null,
        rain_or_mix: periods
          .filter((period) => period.precip_type === 2 || period.precip_type === 3)
          .map((period) => [period.display_at_local_label, period.day_period, `(${PRECIP_TYPES[period.precip_type!]})`].filter(Boolean).join(" ")),
        ...(report && { report: "error" in report ? { error: report.error } : facts }),
      },
    };
  });
  // Unknown and partial values go last and unranked, so "not reported" never looks like "0 inches".
  rows.sort((a, b) => Number(a.notRanked !== null) - Number(b.notRanked !== null) || (b.value ?? -1) - (a.value ?? -1));
  const ranked = rows.flatMap(({ value, notRanked }) => (value === null || notRanked ? [] : [value]));
  return {
    credit: { ...credit(entries[0]?.forecast.attribution), link_url: undefined, link_text: undefined, note: "Link each resort's own link_url." },
    units: unitLabels(options.units),
    ranked_by: options.rankBy,
    dates_compared: dates,
    ...(note && { dates_note: note }),
    resorts: rows.map(({ value, notRanked, row }) => ({
      // Equal amounts share a rank.
      rank: value === null || notRanked ? null : 1 + ranked.filter((other) => other > value).length,
      ...(notRanked && { not_ranked: notRanked }),
      ...row,
    })),
    ...(failed.length > 0 && { failed }),
  };
}

type DateRange = Pick<CompareOptions, "from" | "to">;

const addDays = (date: string, days: number) => new Date(Date.parse(date) + days * 24 * HOUR).toISOString().slice(0, 10);

/** Every date from first to last, both included. Stops after a month, so one absurd date can't flood a note. */
function calendar(first?: string, last?: string): string[] {
  const dates: string[] = [];
  if (first && last) for (let date = first; date <= last && dates.length < 31; date = addDays(date, 1)) dates.push(date);
  return dates;
}

const noAmounts = (dates: string[]) => `No forecast has a snow amount for: ${dates.join(", ")}.`;
const notCounted = (dates: string[]) => `Not counted, because not every forecast covers them: ${dates.join(", ")}.`;

/** Days with no date stay in, because leaving them out would hide them. */
const inRange = (date: string | null, { from, to }: DateRange) => date === null || ((!from || date >= from) && (!to || date <= to));

/**
 * The dates to compare: in the range asked for, listed by every resort, and with
 * a number from at least one. Forecasts can start on different dates, because
 * late in the day one time zone has already moved on to tomorrow.
 */
function sharedDates(resorts: { date: string | null; expected: number | null }[][], range: DateRange): { dates: string[]; left: string[]; blank: string[]; note?: string } {
  const dated = resorts.map((days) => days.filter((day) => day.date !== null)).filter((days) => days.length > 0);
  const lists = dated.map((days) => new Set(days.map((day) => day.date!)));
  const shared = [...(lists[0] ?? [])].filter((date) => lists.every((list) => list.has(date))).sort();
  const known = new Set(dated.flat().flatMap((day) => (day.expected === null ? [] : [day.date!])));
  const dates = shared.filter((date) => inRange(date, range) && known.has(date));
  const left = [...known].filter((date) => inRange(date, range) && !dates.includes(date)).sort();
  // Checked against the calendar, because a day can be missing from every forecast.
  const listed = lists.flatMap((list) => [...list]).sort();
  const blank = calendar(listed[0], listed.at(-1)).filter((date) => inRange(date, range) && !known.has(date));
  const notes = [...(left.length ? [notCounted(left)] : []), ...(blank.length ? [noAmounts(blank)] : [])];

  if (range.from || range.to) {
    const covers = shared.length ? `These forecasts share ${shared[0]} to ${shared.at(-1)}.` : "These forecasts share no dates.";
    if (blank.length > 0 && dates.length === 0) throw new OpenSnowError("invalid_input", `OpenSnow gives no snow amounts for these dates: ${blank.join(", ")}.`);
    if (dates.length === 0) throw new OpenSnowError("invalid_input", `No forecast for the dates you asked for. ${covers} OpenSnow forecasts about 5 days ahead.`);
    if ((range.from && range.from < shared[0]!) || (range.to && range.to > shared.at(-1)!)) notes.push(`Some of the dates you asked for are not covered. ${covers}`);
  }
  return { dates, left, blank, ...(notes.length > 0 && { note: notes.join(" ") }) };
}

/** Ski days in a full OpenSnow snow forecast. */
const FORECAST_DAYS = 5;

export interface MorningOptions {
  units: Units;
  now: Date;
  /** How many ski days ahead to rank the favorites on. */
  nextDays: number;
  /** Forecast total that makes a place worth mentioning. */
  stormAmount: number;
}

type Failure = { location: string; error: string };

/** Yes or no, and why, for a task that stays quiet unless there is something to say. A failed check is a reason too. */
export function worthSending({ storms, alerts, noForecast, noAlerts }: Record<"storms" | "alerts" | "noForecast" | "noAlerts", string[]>) {
  const reason = (what: string, places: string[]) => (places.length > 0 ? [`${what}: ${[...new Set(places)].join(", ")}`] : []);
  const reasons = [...reason("Storm likely", storms), ...reason("Weather alert", alerts), ...reason("Forecast not checked", noForecast), ...reason("Alerts not checked", noAlerts)];
  return { worth_sending: reasons.length > 0, reasons };
}

/** Storms and alerts from a morning report, without its ranking. */
export function shapeStormsOnly(found: CompareEntry[], failed: Failure[], alerts: AlertsData | { error: string }, requestedAlerts: string[], unidentified: string[], options: MorningOptions) {
  const { favorites: _, ...report } = shapeMorningReport({ found, failed }, { found: [], failed: [] }, alerts, requestedAlerts, unidentified, options);
  const nameOf = ({ forecast }: CompareEntry) => forecast.name ?? String(forecast.slug ?? forecast.id ?? "unnamed place");
  const names = new Map(found.map((entry) => [String(entry.forecast.slug ?? entry.forecast.id), nameOf(entry)]));
  const named = (places: { name: string | null }[]) => places.map(({ name }) => name ?? "unnamed place");
  const checked = "error" in alerts ? undefined : alertFacts(alerts, requestedAlerts);
  return {
    ...worthSending({
      storms: named(report.storms.places),
      alerts: named(checked?.locations.filter((place) => place.alerts.length > 0) ?? []),
      noForecast: [...failed.map(({ location }) => location), ...named(report.storms.unknown_days_missing)],
      noAlerts: checked ? [...(checked.not_checked ?? []).map((slug) => names.get(slug) ?? slug), ...unidentified] : found.map(nameOf),
    }),
    ...report,
  };
}

/**
 * One morning's worth: favorites ranked over the next few ski days, storms
 * anywhere on either list, and alerts.
 */
export function shapeMorningReport(
  favorites: { found: CompareEntry[]; failed: Failure[] },
  watched: { found: CompareEntry[]; failed: Failure[] },
  alerts: AlertsData | { error: string } | undefined,
  requestedAlerts: string[],
  /** Names of places OpenSnow gave no slug or id for, so alerts could not be requested. */
  unidentified: string[],
  options: MorningOptions,
) {
  const { units, now, nextDays, stormAmount } = options;
  const shared = sharedDates(favorites.found.map(({ forecast }) => forecast.forecast_snow_daily.map((day) => skiDay(day, forecast.timezone))), {});
  // The next days on the calendar. A later day never stands in for one that is missing.
  const firstDay = [...shared.dates, ...shared.left, ...shared.blank].sort()[0];
  const window = firstDay ? calendar(firstDay, addDays(firstDay, nextDays - 1)) : [];
  const inWindow = (date: string) => window.includes(date);
  const dates = shared.dates.filter(inWindow);
  const skipped = shared.left.filter(inWindow);
  const blank = shared.blank.filter(inWindow);
  const notes = [...(skipped.length ? [notCounted(skipped)] : []), ...(blank.length ? [noAmounts(blank)] : [])];
  if (dates.length < nextDays) notes.push(`Only ${dates.length} of the ${nextDays} ski days asked for could be compared.`);
  const ranking = favorites.found.length
    ? shapeComparison(favorites.found, [], { units, now, rankBy: "forecast_total", from: firstDay, to: window.at(-1), dates })
    : undefined;

  const outlook = [...favorites.found, ...watched.found].map(({ forecast }) => {
    const days = forecast.forecast_snow_daily.map((day) => skiDay(day, forecast.timezone));
    return {
      name: forecast.name ?? null,
      link_url: forecast.attribution?.link_url ?? null,
      total: skiDayTotal(forecast),
      listed: days.length,
      known: [...new Set(days.flatMap((day) => (day.date !== null && day.expected !== null ? [day.date] : [])))].sort(),
      ski_days: days.filter((day) => day.expected !== 0).map(({ ends_at_utc: _, ...day }) => day),
    };
  });
  const bySnow = (a: (typeof outlook)[number], b: (typeof outlook)[number]) => (b.total.expected ?? -1) - (a.total.expected ?? -1);
  const isStorm = ({ total }: (typeof outlook)[number]) => total.expected !== null && total.expected >= stormAmount;
  const short = (places: typeof outlook) => places.map(({ name, total }) => ({ name, total }));
  // Missing days could hold a storm, so a low total only counts as low when the forecast is complete.
  const complete = ({ known, listed }: (typeof outlook)[number]) => known.length >= FORECAST_DAYS && known.length === listed && known.length === calendar(known[0], known.at(-1)).length;
  const rest = outlook.filter((place) => !isStorm(place)).sort(bySnow);
  const failed = [...favorites.failed, ...watched.failed];
  const first = favorites.found[0] ?? watched.found[0];
  return {
    credit: { ...credit(first?.forecast.attribution), link_url: undefined, link_text: undefined, note: "Link each resort's own link_url." },
    units: unitLabels(units),
    favorites: !ranking ? { error: "No forecast for any favorite. See failed." } : { dates_compared: ranking.dates_compared, ...(notes.length > 0 && { dates_note: notes.join(" ") }), resorts: ranking.resorts },
    storms: {
      at_least: stormAmount,
      over: "the whole forecast, about 5 days",
      places: outlook.filter(isStorm).sort(bySnow).map(({ known: _, listed: __, ...place }) => place),
      below_that: short(rest.filter(complete)),
      unknown_days_missing: short(rest.filter((place) => !complete(place))),
    },
    ...(alerts && { alerts: "error" in alerts ? { error: `Alerts were not checked. ${alerts.error}` } : { ...alertFacts(alerts, requestedAlerts), ...(unidentified.length > 0 && { not_requested: unidentified, not_requested_reason: "OpenSnow did not identify these places, so their alerts were not checked." }) } }),
    ...(failed.length > 0 && { failed }),
  };
}
