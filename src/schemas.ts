/**
 * Response shapes from https://opensnow.com/api/ (read 2026-12-26), limited to
 * the fields this server uses.
 *
 * Nearly every value is nullish on purpose. The docs mark most of them nullable,
 * and a missing number should reach the model as "not reported", not fail the call.
 * Containers stay strict, so a real format change is reported instead of being
 * read as "no snow".
 */
import { z } from "zod";

const num = z.number().nullish();
const str = z.string().nullish();

const Attribution = z.object({
  link_url: str,
  link_text: str,
  description: str,
  image_light_url: str,
  image_dark_url: str,
});

const Location = {
  id: num,
  slug: str,
  name: str,
  elevation: num,
  timezone: str,
  attribution: Attribution.nullish(),
};

const Period = z.object({
  display_at: str,
  display_at_local_label: str,
  day_period: str,
  conditions_label: str,
  temp: num,
  temp_min: num,
  temp_max: num,
  wind_dir_label: str,
  wind_speed: num,
  wind_gust_speed: num,
  /** Documented as "%" but with range 0..1, so it is a fraction. */
  pop: num,
  precip_type: num,
  precip_snow: num,
  precip_snow_min: num,
  precip_snow_max: num,
  snow_level: num,
});

const SnowTotal = z.object({
  display_at: str,
  display_at_local_label: str,
  precip_snow: num,
  precip_snow_min: num,
  precip_snow_max: num,
});

/** Arrays are documented with nullable items. */
const list = <T extends z.ZodType>(item: T) =>
  z.array(item.nullable()).transform((items) => items.filter((entry): entry is NonNullable<typeof entry> => entry !== null));

/** GET /forecast/snow-detail/:id_or_slug */
export const SnowForecastResponse = z.object({
  ...Location,
  forecast_current: Period.nullish(),
  forecast_hourly: list(Period).nullish(),
  forecast_semi_daily: list(Period),
  /** Ski days end a day apart (23 hours when clocks go forward). Closer than that is one day listed twice, and neither amount can be trusted. */
  forecast_snow_daily: list(SnowTotal).transform((days) => {
    const ends = days.map((day) => Date.parse(day.display_at ?? ""));
    const repeated = (end: number) => ends.filter((other) => Math.abs(other - end) < 20 * 3_600_000).length > 1;
    return days.map((day, i) => (repeated(ends[i]!) ? { ...day, precip_snow: null, precip_snow_min: null, precip_snow_max: null } : day));
  }),
  forecast_snow_summary: list(SnowTotal).nullish(),
});

/** GET /forecast/:point. No snowfall amounts are documented for this route. */
export const PointForecastResponse = z.object({
  timezone: str,
  forecast_current: Period.nullish(),
  forecast_hourly: list(Period).nullish(),
  forecast_daily: list(Period).nullish(),
  attribution: Attribution.nullish(),
});

/** GET /snow-report/:id_or_slug */
export const SnowReportResponse = z.object({
  ...Location,
  state_name: str,
  country_name: str,
  snow_report: z
    .object({
      display_at: str,
      display_at_local_label: str,
      status_display: str,
      status_display_detail: str,
      status_notes: str,
      status_notes_html: str,
      conditions: str,
      lifts_open: num,
      lifts_total: num,
      runs_open: num,
      runs_total: num,
      area_open: num,
      area_total: num,
      precip_snow_24h: num,
      precip_snow_48h: num,
      precip_snow_72h: num,
      precip_snow_5d: num,
      precip_snow_season: num,
      base_depth: num,
      base_depth_min: num,
      base_depth_max: num,
    })
    .nullable(),
});

/** GET /daily-reads/:id_or_slug/content */
export const DailyReadResponse = z.object({
  daily_read: z.object({
    name: str,
    slug: str,
    post: z
      .object({
        title: str,
        summary: str,
        author: z.object({ name: str, title: str }).nullish(),
        post_url: str,
        display_at_local_label: str,
        posted_at: str,
        updated_at: str,
        post_type: str,
        content: str,
        content_extended: str,
        content_announcements: str,
      })
      .nullable(),
  }),
  attribution: Attribution.nullish(),
});

/** GET /forecast/snow-display/:ids_or_slugs. Used only for its weather alerts. */
export const AlertsResponse = z.object({
  locations: z.array(
    z.object({
      id: num,
      name: str,
      url: str,
      timezone: str,
      warnings: z.array(
        z.object({
          title: str,
          full: str,
          issued_at: str,
          valid: z.object({ from: str, to: str }).nullish(),
        }),
      ),
      attribution: Attribution.nullish(),
    }),
  ),
});

export type AttributionData = z.output<typeof Attribution>;
export type PeriodData = z.output<typeof Period>;
export type SnowTotalData = z.output<typeof SnowTotal>;
export type SnowForecastData = z.output<typeof SnowForecastResponse>;
export type PointForecastData = z.output<typeof PointForecastResponse>;
export type SnowReportData = z.output<typeof SnowReportResponse>;
export type DailyReadData = z.output<typeof DailyReadResponse>;
export type AlertsData = z.output<typeof AlertsResponse>;
