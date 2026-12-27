/** Synthetic data in the documented shape. None of it came from OpenSnow. */
import { OpenSnowClient } from "../client.js";

export const KEY = "test key/+secret";
export const NOW = new Date("2026-01-10T18:00:00Z");

export const attribution = (slug: string) => ({
  link_url: `https://opensnow.com/location/${slug}`,
  link_text: "View Forecast Details",
  description: "Powered by OpenSnow",
  image_light_url: "https://blizzard.opensnow.com/logos/light.png",
  image_dark_url: "https://blizzard.opensnow.com/logos/dark.png",
});

const place = (slug: string, name: string) => ({ id: 7, slug, name, coordinates: { point: [-111.6, 40.6] }, elevation: 9000, timezone: "America/Denver" });

export const period = (label: string, part: "day" | "night", over: object = {}) => ({
  display_at: "2026-01-11T13:00:00Z",
  display_at_local_label: label,
  day_period: part,
  conditions_id: 1,
  conditions_label: "Snow",
  conditions_icon_url: "https://example.com/i.png",
  temp: 20,
  temp_min: 12,
  temp_max: 24,
  wind_dir: 315,
  wind_dir_label: "NW",
  wind_speed: 15,
  wind_gust_speed: 30,
  pop: 0.85,
  precip_type: 1,
  precip_snow: 4,
  precip_snow_min: 3,
  precip_snow_max: 6,
  snow_level: 5000,
  ...over,
});

export const snowTotal = (label: string, expected: number | null, low: number | null = null, high: number | null = null, daysLater = 0) => ({
  // 6 PM in Denver on Sunday, January 11, or that many days later.
  display_at: `2026-01-${12 + daysLater}T01:00:00Z`,
  display_at_local_label: label,
  precip_snow: expected,
  precip_snow_min: low,
  precip_snow_max: high,
  period_count: 2,
});

export const forecast = (slug: string, name: string, over: object = {}) => ({
  ...place(slug, name),
  forecast_current: period("Now", "day"),
  forecast_hourly: [period("9a", "day"), null],
  // The night starts 24 hours, and the day 12 hours, before their ski day ends.
  forecast_semi_daily: [period("Sat 10", "night", { display_at: "2026-01-11T01:00:00Z", precip_snow: 6 }), period("Sun 11", "day", { precip_snow: 3, wind_gust_speed: 45 })],
  forecast_snow_daily: [snowTotal("Sun 11", 9, 6, 13), snowTotal("Mon 12", 0.5, 0, 1, 1)],
  forecast_snow_summary: [snowTotal("Next 1-5 Days", 9.5, 6, 14)],
  attribution: attribution(slug),
  ...over,
});

export const report = (slug: string, name: string, over: object = {}) => ({
  ...place(slug, name),
  state_code: "US-UT",
  state_name: "Utah",
  country_code: "US",
  country_name: "United States",
  snow_report: {
    display_at: "2026-01-10T12:30:00Z",
    display_at_local_label: "Sat Jan 10 5:30 AM MST",
    status_id: 1,
    status_display: "Open",
    status_display_detail: null,
    status_notes: null,
    status_notes_html: "<p>Deep &amp; <b>light</b>.</p>",
    conditions: "Powder",
    lifts_open: 8,
    lifts_total: 10,
    runs_open: 42,
    runs_total: 100,
    area_open: null,
    area_total: 2614,
    percent_open: 0.42,
    precip_snow_24h: 0,
    precip_snow_48h: 8,
    precip_snow_72h: 10,
    precip_snow_5d: 22,
    precip_snow_season: 181,
    base_depth: null,
    base_depth_min: 60,
    base_depth_max: 90,
    ...over,
  },
  attribution: attribution(slug),
});

export const dailyRead = (over: object = {}) => ({
  daily_read: {
    id: 1,
    name: "Colorado",
    slug: "colorado",
    timezone: "America/Denver",
    post: {
      id: 1,
      title: "Storm incoming",
      summary: "Snow &amp; wind",
      author: { id: 1, name: "Sample Forecaster", title: "Meteorologist", photo_url: "https://example.com/p.png" },
      post_url: "https://opensnow.com/dailysnow/colorado/post/1",
      posted_at: "2026-01-10T13:00:00Z",
      updated_at: "2026-01-10T13:05:00Z",
      display_at_local_label: "Sat 10",
      post_type: "f",
      content: "<h2>Forecast</h2><p>Six inches.</p><ul><li>North</li><li>Central</li></ul>",
      content_extended: "<p>More next week.</p>",
      content_announcements: null,
      ...over,
    },
  },
  attribution: { ...attribution("x"), link_url: null, link_text: null },
});

export const alertsFor = (...places: [slug: string, id: number, warnings: object[]][]) => ({
  locations: places.map(([slug, id, warnings]) => ({
    id,
    name: slug.toUpperCase(),
    url: `https://opensnow.com/location/${slug}`,
    timezone: "America/Denver",
    warnings,
    attribution: attribution(slug),
  })),
});

export type Reply = object | { status: number; body?: unknown; headers?: Record<string, string> } | Error;

/** A client whose network is a table of path → reply. Records every URL it asks for. */
export function mockClient(replies: Record<string, Reply | Reply[]>, apiKey = KEY) {
  const urls: URL[] = [];
  const inits: RequestInit[] = [];
  const waits: number[] = [];
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    urls.push(url);
    inits.push(init ?? {});
    const entry = replies[url.pathname];
    const reply = Array.isArray(entry) ? entry.shift() : entry;
    if (reply === undefined) return new Response(JSON.stringify({ status_code: 404, error: "Not Found", messages: ["no such place"] }), { status: 404 });
    if (reply instanceof Error) throw reply;
    if ("status" in reply) {
      const { status, body, headers } = reply as { status: number; body?: unknown; headers?: Record<string, string> };
      return new Response(typeof body === "string" ? body : JSON.stringify(body ?? {}), { status, headers });
    }
    return new Response(JSON.stringify(reply));
  };
  const client = new OpenSnowClient({ apiKey, fetch: fetch as typeof globalThis.fetch, sleep: async (ms) => void waits.push(ms) });
  return { client, urls, inits, waits };
}
