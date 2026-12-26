import type { z } from "zod";
import { MISSING_KEY_MESSAGE, OpenSnowError, redact } from "./errors.js";
import { notFoundHelp, type PlaceKind, slugCandidates } from "./location.js";
import { AlertsResponse, DailyReadResponse, PointForecastResponse, SnowForecastResponse, SnowReportResponse } from "./schemas.js";

const BASE_URL = "https://api.opensnow.com";
const API_VERSION = "1";
const RETRY_STATUSES = new Set([429, 502, 503, 504]);
const MAX_RETRY_WAIT_MS = 5_000;

export type Units = "imperial" | "metric";

export interface ClientOptions {
  apiKey: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

interface Route<T extends z.ZodType> {
  /** Names the route in errors. Never the URL, which carries the key. */
  label: string;
  path: string;
  query?: Record<string, string>;
  schema: T;
  /** API access level the docs list for this route, when they list one. */
  level?: 5 | 10;
}

export class OpenSnowClient {
  readonly #apiKey: string;
  readonly #fetch: typeof fetch;
  readonly #timeoutMs: number;
  readonly #sleep: (ms: number) => Promise<void>;

  constructor(options: ClientOptions) {
    this.#apiKey = options.apiKey.trim();
    this.#fetch = options.fetch ?? fetch;
    this.#timeoutMs = options.timeoutMs ?? 15_000;
    this.#sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  snowForecast(location: string | number, units: Units) {
    return this.#byPlace("location", location, "snow forecast", (slug, label) => ({
      label,
      path: `/forecast/snow-detail/${slug}`,
      query: { units },
      schema: SnowForecastResponse,
      level: 10,
    }));
  }

  snowReport(location: string | number, units: Units) {
    return this.#byPlace("location", location, "snow report", (slug, label) => ({
      label,
      path: `/snow-report/${slug}`,
      query: { units },
      schema: SnowReportResponse,
      level: 10,
    }));
  }

  dailySnow(region: string | number) {
    return this.#byPlace("region", region, "Daily Snow", (slug, label) => ({
      label,
      path: `/daily-reads/${slug}/content`,
      schema: DailyReadResponse,
      level: 10,
    }));
  }

  pointForecast(point: { latitude: number; longitude: number; elevation: number; units: Units; hours: number; days: number }) {
    // The API wants lng,lat in that order, rounded to 4 places.
    const lngLat = `${coordinate(point.longitude)},${coordinate(point.latitude)}`;
    return this.#get({
      label: "point forecast",
      path: `/forecast/${lngLat}`,
      query: {
        elev: String(Math.round(point.elevation)),
        units: point.units,
        hours: String(point.hours),
        days: String(point.days),
      },
      schema: PointForecastResponse,
      level: 5,
    });
  }

  /** `slugs` must already be normalized. One request covers up to 50 locations. */
  async alerts(slugs: string[]) {
    try {
      return await this.#get({
        label: "weather alerts",
        path: `/forecast/snow-display/${slugs.join(",")}`,
        schema: AlertsResponse,
      });
    } catch (error) {
      if (!(error instanceof OpenSnowError) || error.kind !== "not_found") throw error;
      // "Not found" here must never read as "no alerts".
      throw new OpenSnowError(
        "not_found",
        `Alerts were NOT checked: OpenSnow did not recognize at least one of ${slugs.join(", ")}. ${notFoundHelp("location")}`,
      );
    }
  }

  /** Try each spelling of a place, moving on only when the API says "not found". */
  async #byPlace<T extends z.ZodType>(
    kind: PlaceKind,
    input: string | number,
    label: string,
    route: (slug: string, label: string) => Route<T>,
  ): Promise<z.output<T>> {
    const candidates = slugCandidates(input, kind);
    for (const slug of candidates) {
      try {
        return await this.#get(route(slug, label));
      } catch (error) {
        if (!(error instanceof OpenSnowError) || error.kind !== "not_found") throw error;
      }
    }
    const tried = candidates.map((slug) => `"${slug}"`).join(" and ");
    throw new OpenSnowError("not_found", `OpenSnow has no ${label} for ${tried}. ${notFoundHelp(kind)}`);
  }

  async #get<T extends z.ZodType>(route: Route<T>): Promise<z.output<T>> {
    if (!this.#apiKey) throw new OpenSnowError("missing_key", MISSING_KEY_MESSAGE);

    let response = await this.#send(route);
    if (RETRY_STATUSES.has(response.status)) {
      const wait = retryWaitMs(response.headers.get("retry-after"));
      if (wait !== undefined) {
        await response.body?.cancel();
        await this.#sleep(wait);
        response = await this.#send(route);
      }
    }

    const text = await this.#read(response, route.label);
    if (!response.ok) throw this.#httpError(response.status, text, route);

    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      throw new OpenSnowError("bad_response", `OpenSnow's ${route.label} response was not valid JSON.`);
    }
    const parsed = route.schema.safeParse(body);
    if (!parsed.success) {
      const where = parsed.error.issues.slice(0, 3).map((issue) => issue.path.join(".") || "(root)");
      throw new OpenSnowError(
        "bad_response",
        `OpenSnow's ${route.label} response did not match its documented format at: ${where.join(", ")}. The API may have changed; please report this at https://github.com/conorbronsdon/opensnow-mcp/issues.`,
      );
    }
    return parsed.data;
  }

  async #send(route: Route<z.ZodType>): Promise<Response> {
    const url = new URL(route.path, BASE_URL);
    for (const [name, value] of Object.entries(route.query ?? {})) url.searchParams.set(name, value);
    url.searchParams.set("v", API_VERSION);
    url.searchParams.set("api_key", this.#apiKey);
    try {
      return await this.#fetch(url, {
        headers: { accept: "application/json" },
        // The key is in the URL, so never follow a redirect to somewhere else with it.
        redirect: "error",
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
    } catch (error) {
      throw this.#transportError(error, route.label);
    }
  }

  async #read(response: Response, label: string): Promise<string> {
    try {
      return await response.text();
    } catch (error) {
      throw this.#transportError(error, label);
    }
  }

  /** Deliberately drops the underlying error, whose text or cause may hold the URL. */
  #transportError(error: unknown, label: string): OpenSnowError {
    return error instanceof Error && error.name === "TimeoutError"
      ? new OpenSnowError("timeout", `OpenSnow did not answer the ${label} request within ${this.#timeoutMs / 1000} seconds.`)
      : new OpenSnowError("network", `Could not reach api.opensnow.com for the ${label} request.`);
  }

  #httpError(status: number, body: string, route: Route<z.ZodType>): OpenSnowError {
    const detail = redact(apiMessage(body), this.#apiKey).slice(0, 300);
    const said = detail ? ` OpenSnow said: ${detail}` : "";
    const level = route.level ? ` The ${route.label} route needs API access level ${route.level}.` : "";
    switch (status) {
      case 400:
        return new OpenSnowError("bad_request", `OpenSnow rejected the ${route.label} request (400).${said}`);
      case 401:
        return new OpenSnowError("unauthorized", `OpenSnow did not accept OPENSNOW_API_KEY (401).${said}`);
      case 403:
        return new OpenSnowError("forbidden", `This API key cannot use the ${route.label} route (403).${level}${said}`);
      case 404:
        return new OpenSnowError("not_found", `OpenSnow has no ${route.label} there (404).${said}`);
      case 429:
        return new OpenSnowError("rate_limited", `OpenSnow is rate limiting this key (429). Wait before trying again.${said}`);
      default:
        return new OpenSnowError(status >= 500 ? "server" : "bad_request", `OpenSnow returned ${status} for the ${route.label} request.${said}`);
    }
  }
}

function coordinate(value: number): string {
  return String(Number(value.toFixed(4)));
}

/** Undefined means the API asked for a longer wait than a tool call should sit through. */
function retryWaitMs(header: string | null): number | undefined {
  const seconds = header === null ? 1 : Number(header);
  if (!Number.isFinite(seconds) || seconds < 0) return 1_000;
  return seconds * 1_000 <= MAX_RETRY_WAIT_MS ? seconds * 1_000 : undefined;
}

/** The documented error body is { status_code, error, messages[] }. */
function apiMessage(body: string): string {
  try {
    const parsed = JSON.parse(body) as { error?: unknown; messages?: unknown };
    const messages = Array.isArray(parsed.messages) ? parsed.messages.filter((m) => typeof m === "string") : [];
    return messages.join("; ") || (typeof parsed.error === "string" ? parsed.error : "");
  } catch {
    return "";
  }
}
