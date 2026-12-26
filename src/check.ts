import type { OpenSnowClient } from "./client.js";
import { OpenSnowError } from "./errors.js";
import { slugCandidates } from "./location.js";
import type { SnowForecastData } from "./schemas.js";

/**
 * `opensnow-mcp --check [slug]`: call every route once with the real key and
 * report what it can use. It also tests two things the API docs leave unclear.
 */
export async function runCheck(client: OpenSnowClient, slug: string, print: (line: string) => void): Promise<boolean> {
  let forecast: SnowForecastData | undefined;
  const routes: [string, () => Promise<unknown>][] = [
    // The example point from OpenSnow's own docs: Flagstaff, Arizona.
    ["point forecast", () => client.pointForecast({ latitude: 35.1987, longitude: -111.6518, elevation: 6906, units: "imperial", hours: 0, days: 1 })],
    ["snow forecast", async () => (forecast = await client.snowForecast(slug, "imperial"))],
    ["snow report", () => client.snowReport(slug, "imperial")],
    ["Daily Snow", () => client.dailySnow("colorado")],
    ["weather alerts", async () => client.alerts(slugCandidates(slug).slice(0, 1))],
  ];
  const results = await Promise.all(
    routes.map(async ([name, call]) => {
      try {
        await call();
        return { name, state: "ok", detail: "" };
      } catch (error) {
        if (!(error instanceof OpenSnowError)) throw error;
        return { name, state: error.kind === "forbidden" ? "no access" : "FAILED", detail: error.message };
      }
    }),
  );
  for (const { name, state, detail } of results) print(`${state.padEnd(9)}  ${name}${detail && `: ${detail}`}`);

  const assumptions = forecast ? checkAssumptions(forecast) : [];
  for (const { ok, text } of assumptions) print(`${(ok === null ? "unknown" : ok ? "ok" : "FAILED").padEnd(9)}  ${text}`);

  return (
    results.some((result) => result.state === "ok") &&
    results.every((result) => result.state !== "FAILED") &&
    assumptions.every((assumption) => assumption.ok !== false)
  );
}

export function checkAssumptions(data: SnowForecastData): { ok: boolean | null; text: string }[] {
  const chances = data.forecast_semi_daily.flatMap((period) => (period.pop == null ? [] : [period.pop]));
  const sum = (items: { precip_snow?: number | null }[]) => items.reduce((total, item) => total + (item.precip_snow ?? 0), 0);
  const skiDays = sum(data.forecast_snow_daily);
  const periods = sum(data.forecast_semi_daily);
  return [
    {
      ok: chances.length ? chances.every((chance) => chance >= 0 && chance <= 1) : null,
      text: "precipitation chance is a 0-1 fraction",
    },
    {
      // Labelled "in/h" in the docs. As hourly rates, 12-hour periods would add up to about 1/12 of the ski days.
      ok: skiDays >= 1 ? periods >= skiDays * 0.5 : null,
      text: `day and night snow amounts are totals, not hourly rates${skiDays >= 1 ? "" : " (needs a location with at least 1 inch forecast; pass its slug)"}`,
    },
  ];
}
