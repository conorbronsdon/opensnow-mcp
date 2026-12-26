import { describe, expect, it, vi } from "vitest";
import { OpenSnowClient } from "../client.js";
import { OpenSnowError } from "../errors.js";
import { slugCandidates } from "../location.js";
import { forecast, KEY, mockClient, report } from "./fixtures.js";

const failure = async (promise: Promise<unknown>) => {
  const error = await promise.then(() => undefined, (e: unknown) => e);
  expect(error).toBeInstanceOf(OpenSnowError);
  return error as OpenSnowError;
};

describe("slugCandidates", () => {
  it.each([
    ["alta", ["alta"]],
    [" Alta ", ["alta"]],
    [13, ["13"]],
    ["vail-ski-resort", ["vail-ski-resort"]],
    ["Aspen Highlands", ["aspenhighlands", "aspen-highlands"]],
    ["Mt. Bachelor", ["mtbachelor", "mt-bachelor"]],
    ["Devil's Head", ["devilshead", "devils-head"]],
    ["Val d’Isère", ["valdisere", "val-disere"]],
    ["https://opensnow.com/location/alta", ["alta"]],
    ["https://www.opensnow.com/location/Alta/snow-summary?x=1#y", ["alta"]],
    ["opensnow.com/location/alta", ["alta"]],
  ])("%j -> %j", (input, expected) => expect(slugCandidates(input)).toEqual(expected));

  it.each(["", "   ", "!!!", "-9999", "https://evil.example/location/alta", "https://opensnow.com.evil.example/location/alta", "https://opensnow.com/dailysnow/utah", "https://opensnow.com/location/", "https://opensnow.com/location/..%2Fx"])(
    "rejects %j",
    (input) => expect(() => slugCandidates(input)).toThrow(OpenSnowError),
  );

  it("reads region pages only as regions", () => {
    expect(slugCandidates("https://opensnow.com/dailysnow/tahoe", "region")).toEqual(["tahoe"]);
    expect(() => slugCandidates("https://opensnow.com/location/alta", "region")).toThrow(/dailysnow/);
  });

  it("cannot produce a path separator or query from hostile text", () => {
    for (const input of ["../../maps/tiles?source=x", "alta/../../x", "alta?api_key=1", "alta#x", "a%2fb"]) {
      for (const slug of slugCandidates(input)) expect(slug).toMatch(/^[0-9a-z][0-9a-z-]*$/);
    }
  });
});

describe("requests", () => {
  it("sends exactly the documented URL, version and key", async () => {
    const { client, urls, inits } = mockClient({ "/forecast/snow-detail/alta": forecast("alta", "Alta") });
    await client.snowForecast("alta", "metric");
    expect(urls.map(String)).toEqual(["https://api.opensnow.com/forecast/snow-detail/alta?units=metric&v=1&api_key=test+key%2F%2Bsecret"]);
    expect(urls[0]!.searchParams.get("api_key")).toBe(KEY);
    expect(inits[0]!.redirect).toBe("error");
  });

  it("puts longitude before latitude and rounds to 4 places", async () => {
    const { client, urls } = mockClient({ "/forecast/-111.6518,35.1987": { timezone: "America/Phoenix" } });
    await client.pointForecast({ latitude: 35.19871, longitude: -111.65184, elevation: 6906.4, units: "imperial", hours: 3, days: 5 });
    expect(urls[0]!.pathname).toBe("/forecast/-111.6518,35.1987");
    expect(Object.fromEntries(urls[0]!.searchParams)).toEqual({ elev: "6906", units: "imperial", hours: "3", days: "5", v: "1", api_key: KEY });
  });

  it("tries the second spelling only after a 404", async () => {
    const { client, urls } = mockClient({ "/snow-report/aspen-highlands": report("aspen-highlands", "Aspen Highlands") });
    expect((await client.snowReport("Aspen Highlands", "imperial")).name).toBe("Aspen Highlands");
    expect(urls.map((url) => url.pathname)).toEqual(["/snow-report/aspenhighlands", "/snow-report/aspen-highlands"]);

    const denied = mockClient({ "/snow-report/aspenhighlands": { status: 403 } });
    expect((await failure(denied.client.snowReport("Aspen Highlands", "imperial"))).kind).toBe("forbidden");
    expect(denied.urls).toHaveLength(1);
  });

  it("makes no request without a key", async () => {
    const { client, urls } = mockClient({}, "  ");
    const error = await failure(client.snowForecast("alta", "imperial"));
    expect(error.kind).toBe("missing_key");
    expect(error.message).toContain("OPENSNOW_API_KEY");
    expect(urls).toHaveLength(0);
  });
});

describe("retries", () => {
  const path = "/forecast/snow-detail/alta";
  it("retries once, honouring a short Retry-After", async () => {
    const { client, urls, waits } = mockClient({ [path]: [{ status: 429, headers: { "retry-after": "2" } }, forecast("alta", "Alta")] });
    expect((await client.snowForecast("alta", "imperial")).name).toBe("Alta");
    expect([urls.length, waits]).toEqual([2, [2000]]);
  });
  it("does not sit through a long Retry-After", async () => {
    const { client, urls, waits } = mockClient({ [path]: { status: 429, headers: { "retry-after": "3600" } } });
    expect((await failure(client.snowForecast("alta", "imperial"))).kind).toBe("rate_limited");
    expect([urls.length, waits]).toEqual([1, []]);
  });
  it("gives up after the second failure, and never retries a 500", async () => {
    const twice = mockClient({ [path]: { status: 503 } });
    expect((await failure(twice.client.snowForecast("alta", "imperial"))).kind).toBe("server");
    expect([twice.urls.length, twice.waits]).toEqual([2, [1000]]);
    const once = mockClient({ [path]: { status: 500 } });
    await failure(once.client.snowForecast("alta", "imperial"));
    expect(once.urls).toHaveLength(1);
  });
});

describe("errors", () => {
  const path = "/forecast/snow-detail/alta";
  it.each([
    [400, "bad_request", "(400)"],
    [401, "unauthorized", "OPENSNOW_API_KEY"],
    [403, "forbidden", "access level 10"],
    [404, "not_found", "opensnow.com/location/<slug>"],
    [418, "bad_request", "418"],
    [500, "server", "500"],
  ])("explains a %i", async (status, kind, text) => {
    const { client } = mockClient({ [path]: { status, body: { status_code: status, error: "X", messages: ["why it failed"] } } });
    const error = await failure(client.snowForecast("alta", "imperial"));
    expect(error.kind).toBe(kind);
    expect(error.message).toContain(text);
  });

  it("reports a changed format by field, without quoting the response", async () => {
    const { client } = mockClient({ [path]: { ...forecast("alta", "Alta"), forecast_snow_daily: "SENTINEL" } });
    const error = await failure(client.snowForecast("alta", "imperial"));
    expect(error.kind).toBe("bad_response");
    expect(error.message).toContain("forecast_snow_daily");
    expect(error.message).not.toContain("SENTINEL");
  });

  it("reports a non-JSON body", async () => {
    const { client } = mockClient({ [path]: { status: 200, body: "<html>" } });
    expect((await failure(client.snowForecast("alta", "imperial"))).kind).toBe("bad_response");
  });

  it("never exposes the key, whatever fails", async () => {
    // Raw, both standard encodings, lowercase escapes, a mix, and encoded twice.
    const forms = [KEY, encodeURIComponent(KEY), "test+key%2F%2Bsecret", "test%20key%2f%2bsecret", "test%20key/%2Bsecret", "test%2520key%252F%252Bsecret"];
    const url = `https://api.opensnow.com/x?api_key=${forms[2]}`;
    const cases = [
      new TypeError(`fetch failed ${url}`, { cause: new Error(url) }),
      Object.assign(new Error(url), { name: "TimeoutError" }),
      ...[400, 401, 403, 404, 429, 500].map((status) => ({ status, body: { messages: forms.map((form) => `bad key ${form}`) } })),
      { status: 200, body: `not json ${KEY}` },
      { status: 200, body: { forecast_snow_daily: KEY } },
    ];
    for (const reply of cases) {
      const { client } = mockClient({ [path]: reply });
      const error = await failure(client.snowForecast("alta", "imperial"));
      const everything = [error.message, String(error.stack), JSON.stringify(error), String(error.cause)].join("\n");
      for (const form of forms) expect(everything).not.toContain(form);
    }
  });

  it("times out for real", async () => {
    const hang = vi.fn((_url: unknown, init?: RequestInit) => new Promise<Response>((_, reject) => init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason))));
    const client = new OpenSnowClient({ apiKey: KEY, fetch: hang as unknown as typeof fetch, timeoutMs: 20 });
    expect((await failure(client.snowForecast("alta", "imperial"))).kind).toBe("timeout");
  });
});
