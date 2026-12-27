/**
 * `--demo`: the real server over made-up data, so people can try it without an
 * API key. The places do not exist, and the server puts DEMO_NOTICE on every
 * result, so none of this can pass for an OpenSnow forecast.
 */
const PLACES: Record<string, Place> = {
  // Amounts are [night, day] in inches, one pair per ski day.
  "sample-peak": { id: 1, name: "Sample Peak", elevation: 10_450, timezone: "America/Denver", snow: [[0, 0], [2, 3], [6, 4], [1, 0], [0, 0]], gust: 35, new24h: 1, base: 48 },
  "example-ridge": { id: 2, name: "Example Ridge", elevation: 9_100, timezone: "America/Denver", snow: [[0, 1], [4, 2], [1, 0], [0, 0], [0, 0]], gust: 25, new24h: 3, base: 61 },
  "demo-bowl": { id: 3, name: "Demo Bowl", elevation: 7_200, timezone: "America/Los_Angeles", snow: [[1, 0], [5, 6], [2, 0], [0, 0], [0, 0]], gust: 62, new24h: 0, base: 33, rainOnDay: 1 },
};
const REGION = "demo-region";

export const DEMO_NOTICE = `DEMO MODE: made-up data, not from OpenSnow. Say so in your answer. The only places are ${Object.keys(PLACES).join(", ")}, and the only Daily Snow region is ${REGION}.`;

export const DEMO_SAVED = { favorites: ["sample-peak", "example-ridge"], watch: ["demo-bowl"] };

interface Place {
  id: number;
  name: string;
  elevation: number;
  timezone: string;
  snow: [night: number, day: number][];
  gust: number;
  new24h: number;
  base: number;
  /** Index of a ski day whose daytime starts as rain. */
  rainOnDay?: number;
}

const HOUR = 3_600_000;
const attribution = { description: "Demo data, not from OpenSnow" };

/** Stands in for the network. Answers the routes the client uses, in the documented format. */
export function demoFetch(now: () => Date = () => new Date()): typeof fetch {
  return async (input) => {
    const url = new URL(String(input));
    const body = respond(url.pathname, url.searchParams.get("units") === "metric", now());
    return new Response(JSON.stringify(body ?? {}), { status: body ? 200 : 404 });
  };
}

function respond(path: string, metric: boolean, now: Date): object | undefined {
  const [, area, route, last] = path.split("/");
  const place = (slug = "") => {
    const found = Object.entries(PLACES).find(([key, { id }]) => key === slug || String(id) === slug);
    return found && { slug: found[0], ...found[1] };
  };
  if (area === "daily-reads") return route === REGION ? dailySnow(now) : undefined;
  if (area === "snow-report") return snowReport(place(route), metric, now);
  if (route === "snow-detail") return snowForecast(place(last), metric, now);
  if (route === "snow-display") {
    const places = (last ?? "").split(",").map(place);
    return places.every((found) => found !== undefined) ? { locations: places.map((found) => alerts(found, now)) } : undefined;
  }
  return pointForecast(metric, now);
}

type Named = Place & { slug: string };
const header = ({ id, slug, name, elevation, timezone }: Named, metric: boolean) => ({
  id,
  slug,
  name,
  elevation: metric ? Math.round(elevation * 0.3048) : elevation,
  timezone,
  attribution,
});
const inches = (amount: number, metric: boolean) => (metric ? Math.round(amount * 2.54 * 10) / 10 : amount);
const degrees = (fahrenheit: number, metric: boolean) => (metric ? Math.round((fahrenheit - 32) / 1.8) : fahrenheit);
const speed = (mph: number, metric: boolean) => (metric ? Math.round(mph * 1.609) : mph);

function snowForecast(place: Named | undefined, metric: boolean, now: Date) {
  if (!place) return undefined;
  const firstEnd = nextSixPm(now, place.timezone);
  const part = (time: number, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-US", { timeZone: place.timezone, ...options }).format(time);
  const label = (time: number) => `${part(time, { weekday: "short" })} ${part(time, { day: "numeric" })}`;
  const amounts = (expected: number) => ({
    precip_snow: inches(expected, metric),
    precip_snow_min: inches(Math.floor(expected * 0.6), metric),
    precip_snow_max: inches(Math.ceil(expected * 1.5), metric),
  });
  const period = (start: number, half: "day" | "night", snow: number, rain: boolean) => ({
    display_at: new Date(start).toISOString(),
    display_at_local_label: label(start),
    day_period: half,
    conditions_label: rain ? "Rain/Snow" : snow > 0 ? "Snow" : "Partly Cloudy",
    temp: degrees(rain ? 34 : half === "day" ? 26 : 14, metric),
    wind_speed: speed(Math.round(place.gust / 2), metric),
    wind_gust_speed: speed(snow > 0 ? place.gust : 15, metric),
    wind_dir_label: "W",
    pop: snow > 0 ? 0.8 : 0.1,
    precip_type: rain ? 2 : snow > 0 ? 1 : 0,
    ...amounts(snow),
  });
  const days = place.snow.map(([night, day], index) => ({ night, day, end: firstEnd + index * 24 * HOUR, rain: index === place.rainOnDay }));
  const total = (snow: number, end: number, text: string) => ({ display_at: new Date(end).toISOString(), display_at_local_label: text, ...amounts(snow) });
  return {
    ...header(place, metric),
    forecast_semi_daily: days.flatMap(({ night, day, end, rain }) => [period(end - 24 * HOUR, "night", night, false), period(end - 12 * HOUR, "day", day, rain)]),
    forecast_snow_daily: days.map(({ night, day, end }) => total(night + day, end, label(end))),
    forecast_snow_summary: [total(days.reduce((sum, { night, day }) => sum + night + day, 0), days.at(-1)!.end, "Next 1-5 Days")],
  };
}

function snowReport(place: Named | undefined, metric: boolean, now: Date) {
  if (!place) return undefined;
  const at = now.getTime() - 5 * HOUR;
  return {
    ...header(place, metric),
    snow_report: {
      display_at: new Date(at).toISOString(),
      status_display: "Open",
      status_notes: "Made-up report for demo mode.",
      conditions: "Packed powder",
      lifts_open: 9,
      lifts_total: 11,
      precip_snow_24h: inches(place.new24h, metric),
      precip_snow_72h: inches(place.new24h + 5, metric),
      precip_snow_5d: inches(place.new24h + 14, metric),
      precip_snow_season: inches(place.base * 3, metric),
      base_depth: inches(place.base, metric),
    },
  };
}

function dailySnow(now: Date) {
  return {
    daily_read: {
      name: "Demo Region",
      slug: REGION,
      post: {
        title: "A made-up storm for demo mode",
        summary: "Snow arrives tomorrow night and favors Sample Peak a day later.",
        author: { name: "Demo Forecaster", title: "Not a real person" },
        posted_at: new Date(now.getTime() - 4 * HOUR).toISOString(),
        post_type: "f",
        content: "<h2>Summary</h2><p>Demo Bowl gets the first and heaviest snow, with strong wind and some rain. Sample Peak does best the day after.</p>",
        content_extended: "<p>Drier after that.</p>",
      },
    },
    attribution,
  };
}

function alerts(place: Named, now: Date) {
  const local = (time: number) => new Intl.DateTimeFormat("sv-SE", { timeZone: place.timezone, dateStyle: "short", timeStyle: "medium" }).format(time);
  const windy = place.gust > 50;
  return {
    ...header(place, false),
    // The server matches alerts to places by this URL, and shows the link in attribution instead.
    url: `https://opensnow.com/location/${place.slug}`,
    attribution: { ...attribution, link_url: `https://example.com/${place.slug}` },
    warnings: windy ? [{ title: "High Wind Warning (made up)", full: "Demo alert. Gusts to 60 mph.", valid: { from: local(now.getTime()), to: local(now.getTime() + 24 * HOUR) } }] : [],
  };
}

function pointForecast(metric: boolean, now: Date) {
  return {
    timezone: "America/Denver",
    forecast_current: { display_at: now.toISOString(), conditions_label: "Partly Cloudy", temp: degrees(24, metric), wind_speed: speed(10, metric), wind_gust_speed: speed(18, metric), pop: 0.1, precip_type: 0 },
    attribution,
  };
}

/** The next 6 PM at a place, when OpenSnow's ski days end. */
function nextSixPm(now: Date, timezone: string): number {
  const hour = Math.floor(now.getTime() / HOUR) * HOUR;
  const at = (time: number) => Number(new Intl.DateTimeFormat("en-US", { timeZone: timezone, hour: "numeric", hourCycle: "h23" }).format(time));
  for (let ahead = 1; ahead <= 25; ahead++) if (at(hour + ahead * HOUR) === 18) return hour + ahead * HOUR;
  return hour + 24 * HOUR;
}
