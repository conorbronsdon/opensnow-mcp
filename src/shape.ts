/**
 * Turns API responses into compact, labelled results for a model.
 *
 * Two rules hold throughout: null stays null ("not reported" is not zero), and
 * every result carries OpenSnow's credit, which its API terms require.
 */
import type { Units } from "./client.js";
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

function skiDay(total: SnowTotalData) {
  // For these totals the API's display_at is the END of the accumulation period.
  return { day: total.display_at_local_label ?? null, ...amounts(total), ends_at_utc: total.display_at ?? null };
}

/** Sum of the ski days that have a number. Null when none do. */
function skiDayTotal(data: SnowForecastData) {
  const known = data.forecast_snow_daily.flatMap((day) => (day.precip_snow == null ? [] : [day.precip_snow]));
  return {
    expected: known.length ? round(known.reduce((sum, value) => sum + value, 0)) : null,
    ski_days_counted: known.length,
  };
}

/**
 * Do the day and night snow amounts look like totals? The docs label every snow
 * amount "in/h", even ones they describe as totals. As hourly rates, 12-hour
 * periods would add up to about 1/12 of the ski days. The first ski day is left
 * out because its night may be over and gone from the day and night list.
 * Null when there is too little snow to tell.
 */
export function periodsLookLikeTotals(data: SnowForecastData): boolean | null {
  const sum = (items: { precip_snow?: Maybe<number> }[]) => items.reduce((total, item) => total + (item.precip_snow ?? 0), 0);
  const laterSkiDays = sum(data.forecast_snow_daily.slice(1));
  if (laterSkiDays < 1 || data.forecast_semi_daily.every((period) => period.precip_snow == null)) return null;
  return sum(data.forecast_semi_daily) >= laterSkiDays * 0.5;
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
    ski_days: data.forecast_snow_daily.map(skiDay),
    opensnow_summary: (data.forecast_snow_summary ?? []).map((entry) => ({
      label: entry.display_at_local_label ?? null,
      ...amounts(entry),
    })),
    day_and_night: data.forecast_semi_daily.map((period) => ({ ...weather(period), snow: amounts(period) })),
    ...(periodsLookLikeTotals(data) === false && {
      day_and_night_warning: "The day_and_night snow amounts do not add up to ski_days, so they may be hourly rates. Use ski_days for amounts.",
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
      new_snow_72h: report.precip_snow_72h ?? null,
      new_snow_5d: report.precip_snow_5d ?? null,
      season_snowfall: report.precip_snow_season ?? null,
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
  const returned = new Set(data.locations.flatMap((entry) => [String(entry.id), slugOfUrl(entry.url)]));
  const notChecked = requested.filter((slug) => !returned.has(slug));
  return {
    credit: credit(data.locations[0]?.attribution),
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

export type RankBy = "forecast_total" | "best_ski_day" | "reported_24h";

export interface CompareEntry {
  forecast: SnowForecastData;
  /** Undefined when not requested; an Error message when it could not be fetched. */
  report?: SnowReportData | { error: string };
}

export function shapeComparison(entries: CompareEntry[], failed: { location: string; error: string }[], options: { units: Units; rankBy: RankBy; now: Date }) {
  // A total with days missing looks smaller than it is, so only resorts with the most days known are ranked.
  const fullForecast = Math.max(...entries.map(({ forecast }) => skiDayTotal(forecast).ski_days_counted));
  const rows = entries.map(({ forecast, report }) => {
    const days = forecast.forecast_snow_daily.map(skiDay);
    const best = days.reduce<(typeof days)[number] | null>(
      (top, day) => (day.expected !== null && (top === null || day.expected > (top.expected ?? -1)) ? day : top),
      null,
    );
    const gusts = forecast.forecast_semi_daily.flatMap((period) => (period.wind_gust_speed == null ? [] : [period.wind_gust_speed]));
    const facts = report && "snow_report" in report && report.snow_report ? reportFacts(report.snow_report, options.now) : null;
    const total = skiDayTotal(forecast);
    const value = { forecast_total: total.expected, best_ski_day: best?.expected ?? null, reported_24h: facts?.new_snow_24h ?? null }[options.rankBy];
    const notRanked =
      value === null
        ? "No number to rank."
        : options.rankBy !== "reported_24h" && total.ski_days_counted < fullForecast
          ? `Only ${total.ski_days_counted} ski days have a forecast, against ${fullForecast} elsewhere, so the real amount may be higher.`
          : null;
    return {
      value,
      notRanked,
      row: {
        name: forecast.name ?? null,
        slug: forecast.slug ?? null,
        link_url: forecast.attribution?.link_url ?? null,
        total,
        best_ski_day: best && { day: best.day, expected: best.expected },
        ski_days: days.map(({ ends_at_utc: _, ...day }) => day),
        max_gust: gusts.length ? Math.max(...gusts) : null,
        rain_or_mix: forecast.forecast_semi_daily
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
    resorts: rows.map(({ value, notRanked, row }) => ({
      // Equal amounts share a rank.
      rank: value === null || notRanked ? null : 1 + ranked.filter((other) => other > value).length,
      ...(notRanked && { not_ranked: notRanked }),
      ...row,
    })),
    ...(failed.length > 0 && { failed }),
  };
}
