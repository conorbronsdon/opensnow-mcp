/**
 * HTTP for the free public sources: Open-Meteo, the US National Weather Service,
 * Environment and Climate Change Canada and the USDA's SNOTEL stations. None of them needs a key. This client is never
 * given the OpenSnow key, so it cannot send it anywhere.
 */
import { z } from "zod";
import { OpenSnowError } from "./errors.js";
import type { Place } from "./ski-areas.js";

/** Open-Meteo's names for the weather models used, and who runs them. */
export const MODELS = {
  gfs_seamless: "GFS (US)",
  ecmwf_ifs025: "ECMWF (Europe)",
  icon_seamless: "ICON (Germany)",
  gem_seamless: "GEM (Canada)",
} as const;
export type Model = keyof typeof MODELS;
export const MODEL_IDS = Object.keys(MODELS) as Model[];

/**
 * The models whose older runs reach a week past today. ICON's stop at 180 hours,
 * which is almost always too short.
 */
export const RUN_MODELS = ["gfs_seamless", "ecmwf_ifs025", "gem_seamless"] as const satisfies readonly Model[];
/** Enough for a run up to 42 hours old to cover the next 7 days. */
const RUN_DAYS = 9;

/** One day more than is shown, because the first ski day in the data starts partway through. */
const PAST_DAYS = 15;
const FORECAST_DAYS = 8;
const HOUR_S = 3_600;

const series = z.array(z.number().nullable());
const Forecast = z.object({
  utc_offset_seconds: z.number(),
  hourly_units: z.record(z.string(), z.string()),
  hourly: z.object({ time: z.array(z.number()).min(1) }).catchall(series),
});
type ForecastData = z.output<typeof Forecast>;

/** Hourly values by model. A model that returned nothing for a place is left out. */
export interface HourlyForecast {
  /** Unix seconds at the END of each hour. Amounts are for the hour before it. */
  time: number[];
  offset: number;
  values: Partial<Record<Model, Record<string, (number | null)[]>>>;
}

/** Snowfall in cm from one past model run, at the same hours as `time` in HourlyForecast. */
export interface EarlierForecast {
  time: number[];
  snowfall: Partial<Record<Model, (number | null)[]>>;
}

/** Thrown when Open-Meteo refuses a request because one model has no such run. */
export class MissingRunError extends OpenSnowError {
  constructor(readonly model: string) {
    super("bad_request", "Open-Meteo does not have the earlier run from one of the weather models.");
  }
}

const Alerts = z.object({
  features: z.array(
    z.object({
      properties: z.object({
        event: z.string(),
        headline: z.string().nullish(),
        severity: z.string().nullish(),
        status: z.string().nullish(),
        onset: z.string().nullish(),
        ends: z.string().nullish(),
        expires: z.string().nullish(),
        description: z.string().nullish(),
        web: z.string().nullish(),
      }),
    }),
  ),
});

/** Every field the server relies on is required, so a change of format is a failure and never "no alerts". */
const CanadianAlerts = z.object({
  numberMatched: z.number(),
  features: z.array(
    z.object({
      properties: z.object({
        alert_name_en: z.string().min(1),
        status_en: z.string().min(1),
        feature_name_en: z.string().nullish(),
        risk_colour_en: z.string().nullish(),
        validity_datetime: z.string().nullish(),
        event_end_datetime: z.string().nullish(),
        expiration_datetime: z.string().nullish(),
      }),
    }),
  ),
});
/** Far more than one point ever has. */
const MAX_CANADIAN_ALERTS = 100;

export interface AlertFacts {
  event: string;
  headline: string | null;
  severity: string | null;
  starts: string | null;
  ends: string | null;
  /** Canadian alerts only: the forecast area, and the level on Canada's own scale of yellow, orange and red. */
  area?: string | null;
  colour?: string | null;
  source?: string;
}

const Snotel = z.array(
  z.object({
    stationTriplet: z.string(),
    data: z.array(
      z.object({
        stationElement: z.object({ elementCode: z.string(), storedUnitCode: z.string() }),
        values: z.array(z.object({ date: z.string(), value: z.number().nullish() })),
      }),
    ),
  }),
);
/** Snow depth in inches by date, for each station id. */
export type SnowDepths = Map<string, Map<string, number>>;

const Point = z.object({ properties: z.object({ cwa: z.string().regex(/^[A-Z]{3}$/) }) });
const Issued = z.iso.datetime({ offset: true });
const Products = z.object({ "@graph": z.array(z.object({ id: z.string().regex(/^[\w-]+$/), issuanceTime: Issued })) });
const Product = z.object({ issuanceTime: Issued, productText: z.string().regex(/\S/) });

export interface Discussion {
  /** The forecast office's three-letter code, such as SEW for Seattle. */
  office: string;
  issued: string;
  text: string;
}

export interface PublicClientOptions {
  version: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export class PublicClient {
  readonly #fetch: typeof fetch;
  readonly #timeoutMs: number;
  readonly #userAgent: string;

  constructor(options: PublicClientOptions) {
    this.#fetch = options.fetch ?? fetch;
    this.#timeoutMs = options.timeoutMs ?? 20_000;
    this.#userAgent = `opensnow-mcp/${options.version}`;
  }

  /** About two weeks back and a week ahead, in the order of `places`. One request. `extra` fields count against the quota too. */
  async forecast(places: Place[], extra: Record<string, string> = {}): Promise<HourlyForecast[]> {
    const units = { ...UNITS, ...extra };
    const fields = Object.keys(units);
    const url = new URL("https://api.open-meteo.com/v1/forecast");
    const query = {
      latitude: places.map((place) => place.latitude).join(","),
      longitude: places.map((place) => place.longitude).join(","),
      elevation: places.map((place) => place.forecast_m).join(","),
      hourly: fields.join(","),
      models: MODEL_IDS.join(","),
      past_days: String(PAST_DAYS),
      forecast_days: String(FORECAST_DAYS),
      timezone: places.map(() => "auto").join(","),
      timeformat: "unixtime",
    };
    for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
    // A single place comes back on its own instead of in a list.
    const body = await this.#get("Open-Meteo", url, z.union([z.array(Forecast), Forecast.transform((one) => [one])]));
    if (body.length !== places.length) throw unexpected("Open-Meteo", "number of places");
    const forecasts = body.map((data) => byModel(data, units));
    // One place with no data shows as unknown. None with any means something is wrong.
    if (forecasts.every(({ values }) => Object.keys(values).length === 0)) throw unexpected("Open-Meteo", "answer with no snowfall");
    return forecasts;
  }

  /** What each model's run that started at `run` said for one place. Open-Meteo refuses the whole request if any one of `models` lacks the run. */
  async earlierForecast(place: Place, run: Date, timeoutMs = this.#timeoutMs, models: readonly Model[] = RUN_MODELS): Promise<EarlierForecast> {
    const url = new URL("https://single-runs-api.open-meteo.com/v1/forecast");
    const query = {
      latitude: String(place.latitude),
      longitude: String(place.longitude),
      elevation: String(place.forecast_m),
      hourly: "snowfall",
      models: models.join(","),
      run: run.toISOString().slice(0, 16),
      forecast_days: String(RUN_DAYS),
      timezone: "GMT",
      timeformat: "unixtime",
    };
    for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
    const { hourly, hourly_units } = await this.#get("Open-Meteo", url, Forecast, timeoutMs);
    const { time } = hourly;
    // Another start means another run, and the comparison would be wrong.
    if (time[0] !== run.getTime() / 1_000) throw unexpected("Open-Meteo", "model run");
    if (time.some((at, index) => index > 0 && at - time[index - 1]! !== HOUR_S)) throw unexpected("Open-Meteo", "gap in time");
    const snowfall: EarlierForecast["snowfall"] = {};
    for (const model of models) {
      const list = hourly[`snowfall_${model}`] as (number | null)[] | undefined;
      if (!list) continue;
      if (list.length !== time.length || hourly_units[`snowfall_${model}`] !== UNITS.snowfall) throw unexpected("Open-Meteo", "length or unit");
      snowfall[model] = list;
    }
    return { time, snowfall };
  }

  /** Active alerts at a point, from the US or Canadian weather service. Null where neither covers it, or the reason when that can't be told. */
  async alerts(place: Place): Promise<AlertFacts[] | null | { not_covered: string }> {
    if (place.region !== null && /(?:^|, )Canada$/.test(place.region)) return this.#canadianAlerts(place);
    const found = await this.#usAlerts(place);
    if (found !== null || place.region !== null || !nearCanada(place)) return found;
    // A bare point doesn't say its country, and Canada's service answers with an empty list for places it doesn't cover.
    const canadian = await this.#canadianAlerts(place);
    // Not an error: nothing failed, and asking again gives the same answer.
    if (canadian.length === 0) return { not_covered: "Outside the US. Canada's weather service lists no alert at this point, but this server can't tell whether the point is in Canada. Check a nearby Canadian resort by name." };
    return canadian;
  }

  async #canadianAlerts(place: Place): Promise<AlertFacts[]> {
    const source = "Environment and Climate Change Canada";
    const url = new URL("https://api.weather.gc.ca/collections/weather-alerts/items");
    const point = `${place.longitude.toFixed(4)},${place.latitude.toFixed(4)}`;
    const query = { f: "json", bbox: `${point},${point}`, skipGeometry: "true", limit: String(MAX_CANADIAN_ALERTS) };
    for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
    const { features, numberMatched } = await this.#get(source, url, CanadianAlerts);
    if (features.length !== numberMatched) throw unexpected(source, "number of alerts");
    // An alert stays in the list for a while after it is called off.
    return features.filter(({ properties }) => properties.status_en.toLowerCase() !== "ended").map(({ properties: alert }) => ({
      event: alert.alert_name_en,
      headline: null,
      severity: null,
      starts: alert.validity_datetime ?? null,
      ends: alert.event_end_datetime ?? alert.expiration_datetime ?? null,
      area: alert.feature_name_en ?? null,
      colour: alert.risk_colour_en ?? null,
      source,
    }));
  }

  async #usAlerts(place: Place): Promise<AlertFacts[] | null> {
    const url = new URL("https://api.weather.gov/alerts/active");
    url.searchParams.set("point", `${place.latitude.toFixed(4)},${place.longitude.toFixed(4)}`);
    try {
      const { features } = await this.#get("The National Weather Service", url, Alerts);
      return features.map((feature) => feature.properties).filter((alert) => alert.status === "Actual").map((alert) => ({ event: alert.event, headline: alert.headline ?? null, severity: alert.severity ?? null, starts: alert.onset ?? null, ends: alert.ends ?? alert.expires ?? null }));
    } catch (error) {
      // It answers 400 for points outside the US.
      if (error instanceof OpenSnowError && error.kind === "bad_request") return null;
      throw error;
    }
  }

  /** Daily snow depth at SNOTEL stations, from `from` to `to` (YYYY-MM-DD). One request. */
  async snowDepths(stations: string[], from: string, to: string): Promise<SnowDepths> {
    const url = new URL("https://wcc.sc.egov.usda.gov/awdbRestApi/services/v1/data");
    const query = { stationTriplets: stations.join(","), elements: "SNWD", duration: "DAILY", beginDate: from, endDate: to };
    for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
    const depths: SnowDepths = new Map();
    for (const { stationTriplet, data } of await this.#get("The USDA SNOTEL service", url, Snotel)) {
      const depth = data.find(({ stationElement }) => stationElement.elementCode === "SNWD");
      if (!depth) continue;
      if (depth.stationElement.storedUnitCode !== "in") throw unexpected("The USDA SNOTEL service", "units");
      depths.set(stationTriplet, new Map(depth.values.flatMap(({ date, value }) => (value == null ? [] : [[date.slice(0, 10), value] as const]))));
    }
    return depths;
  }

  /** The newest forecast discussion for the area around a point in the US. Three requests, each needing the one before. */
  async discussion(place: Place): Promise<Discussion> {
    const source = "The National Weather Service";
    const api = "https://api.weather.gov";
    const short = (degrees: number) => Number(degrees.toFixed(4));
    const point = await this.#get(source, new URL(`${api}/points/${short(place.latitude)},${short(place.longitude)}`), Point).catch((error: unknown) => {
      if (error instanceof OpenSnowError && error.kind === "not_found") throw new OpenSnowError("not_found", `No forecast discussion for ${place.name}. The source is the US National Weather Service, which covers only the US.`);
      throw error;
    });
    const office = point.properties.cwa;
    const list = await this.#get(source, new URL(`${api}/products/types/AFD/locations/${office}`), Products);
    const [newest] = list["@graph"].sort((a, b) => Date.parse(b.issuanceTime) - Date.parse(a.issuanceTime));
    if (!newest) throw new OpenSnowError("bad_response", `${source} lists no forecast discussion from its ${office} office right now.`);
    const { issuanceTime, productText } = await this.#get(source, new URL(`${api}/products/${newest.id}`), Product);
    return { office, issued: issuanceTime, text: productText };
  }

  async #get<T extends z.ZodType>(source: string, url: URL, schema: T, timeoutMs = this.#timeoutMs): Promise<z.output<T>> {
    let response: Response;
    let text: string;
    try {
      response = await this.#fetch(url, { headers: { accept: "application/json", "user-agent": this.#userAgent }, redirect: "error", signal: AbortSignal.timeout(timeoutMs) });
      text = await response.text();
    } catch (error) {
      throw error instanceof Error && error.name === "TimeoutError"
        ? new OpenSnowError("timeout", `${source} did not answer within ${timeoutMs / 1000} seconds.`)
        : new OpenSnowError("network", `Could not reach ${url.host}.`);
    }
    if (response.status === 429) throw new OpenSnowError("rate_limited", `${source} is limiting requests from this network (429). Try again in an hour, or tomorrow if that fails too.`);
    // The weather service's answer for a point it doesn't cover. Its other 404s are failures.
    if (response.status === 404 && text.includes("/problems/InvalidPoint")) throw new OpenSnowError("not_found", `${source} does not cover this point.`);
    const missingRun = response.status === 400 ? /model run is not available\. Model: (\w+)/.exec(text)?.[1] : undefined;
    if (missingRun) throw new MissingRunError(missingRun);
    if (!response.ok) throw new OpenSnowError(response.status === 400 ? "bad_request" : "server", `${source} returned ${response.status}.`);
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      throw unexpected(source, "JSON");
    }
    const parsed = schema.safeParse(body);
    if (!parsed.success) throw unexpected(source, "format");
    return parsed.data;
  }
}

const unexpected = (source: string, what: string) =>
  new OpenSnowError("bad_response", `${source} sent an unexpected ${what}. It may have changed; please report this at https://github.com/conorbronsdon/opensnow-mcp/issues.`);

/** A box around Canada. It also holds places that are not in Canada. */
const nearCanada = ({ latitude, longitude }: Place) => latitude >= 41 && latitude <= 84 && longitude >= -142 && longitude <= -52;

/** The hourly fields asked for, and the unit each must come back in. */
const UNITS: Record<string, string> = { snowfall: "cm", rain: "mm", showers: "mm", temperature_2m: "°C", wind_gusts_10m: "km/h" };
/** Metres above sea level. Only GFS and ICON have it. */
export const FREEZING_LEVEL = { freezing_level_height: "m" };

/** Checks everything the arithmetic later depends on: units, lengths, and hours with no gaps. */
function byModel({ hourly: { time, ...hourly }, hourly_units, utc_offset_seconds }: ForecastData, units: Record<string, string>): HourlyForecast {
  if (time.some((at, index) => index > 0 && at - time[index - 1]! !== HOUR_S)) throw unexpected("Open-Meteo", "gap in time");
  const values: HourlyForecast["values"] = {};
  for (const model of MODEL_IDS) {
    const found = Object.entries(units).map(([field, unit]) => {
      const name = `${field}_${model}`;
      const list = hourly[name] as (number | null)[] | undefined;
      // A model without the field sends only nulls, with the unit "undefined".
      const wrongUnit = hourly_units[name] !== unit && list?.some((value) => value !== null);
      if (list && (list.length !== time.length || wrongUnit)) throw unexpected("Open-Meteo", "length or unit");
      return [field, list ?? time.map(() => null)] as const;
    });
    if (!found.some(([field, list]) => field === "snowfall" && list.some((value) => value !== null))) continue;
    // Open-Meteo leaves showers out of rain. Without both, the hour's rain is unknown.
    const { showers, ...rest } = Object.fromEntries(found);
    values[model] = { ...rest, rain: rest.rain!.map((rain, hour) => (rain === null || showers![hour] == null ? null : rain + showers![hour]!)) };
  }
  return { time, offset: utc_offset_seconds, values };
}
