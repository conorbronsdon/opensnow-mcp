import type { OpenSnowClient } from "./client.js";
import { OpenSnowError } from "./errors.js";
import { slugCandidates } from "./location.js";
import type { SnowForecastData } from "./schemas.js";
import { periodsAreTotals } from "./shape.js";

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
  const totals = periodsAreTotals(data);
  const unknown = data.forecast_snow_daily.some((day) => (day.precip_snow ?? 0) >= 1)
    ? "this ski day has snow, but no night and day periods line up with it; please report this"
    : "no ski day here has 1 inch or more; try a snowier place: npm run check -- <slug>";
  return [
    {
      ok: chances.length ? chances.every((chance) => chance >= 0 && chance <= 1) : null,
      text: "precipitation chance is a 0-1 fraction",
    },
    {
      ok: totals,
      text: `snow amounts are totals, not hourly rates${totals === null ? ` (${unknown})` : ""}`,
    },
  ];
}
