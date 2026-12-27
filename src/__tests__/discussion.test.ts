import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { OpenSnowClient } from "../client.js";
import { parseDiscussion, unwrap } from "../discussion.js";
import { PublicClient } from "../public-client.js";
import { createServer } from "../server.js";

const NOW = new Date("2026-01-11T14:00:00Z");
const HEADER = ["", "000", "FXUS65 KZZZ 111000", "AFDZZZ", "", "Area Forecast Discussion", "National Weather Service Sample City UT", "300 AM MST Sun Jan 11 2026", ""];
const discussion = (...lines: string[]) => [...HEADER, ...lines].join("\n");

/** Made up. No office wrote any of this. */
const TEXT = discussion(
  ".SYNOPSIS...A made-up storm crosses the sample mountains on Monday and",
  "leaves by Tuesday.",
  "",
  "&&",
  "",
  ".SHORT TERM /TODAY THROUGH MONDAY/...",
  "Issued at 215 AM MST Sun Jan 11 2026",
  "",
  "Snow starts late tonight above the made-up snow level, with mid-",
  "level winds from the west.",
  "",
  "A second paragraph.",
  "",
  "&&",
  "",
  ".AVIATION...Clouds at the sample airport.",
  "",
  ".OUTLOOK...",
  "More flying weather.",
  "&&",
  "",
  ".NEVER SEEN BEFORE...",
  "Still useful.",
  "",
  "&&",
  "",
  ".ZZZ WATCHES/WARNINGS/ADVISORIES...",
  "UT...None.",
  "",
  "&&",
  "",
  "$$",
  "",
  "SHORT TERM...Nobody",
);

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const problem = (type: string) => json({ type: `https://api.weather.gov/problems/${type}`, status: 404 }, 404);
const product = (text: unknown, issuanceTime = "2026-01-11T10:00:00+00:00") => json({ issuanceTime, productText: text });

interface World {
  point?: () => Response;
  list?: () => Response;
  product?: () => Response;
}

async function ask(world: World = {}, location = "Hut = 40 -111.123456 2500m") {
  const requests: { url: string; headers: Headers; method: string }[] = [];
  const fake = async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    requests.push({ url, headers: new Headers(init?.headers), method: init?.method ?? "GET" });
    if (url.startsWith("https://api.weather.gov/points/")) return (world.point ?? (() => json({ properties: { cwa: "ZZZ" } })))();
    if (url === "https://api.weather.gov/products/types/AFD/locations/ZZZ") return (world.list ?? (() => json({ "@graph": [{ id: "new-1", issuanceTime: "2026-01-11T10:00:00+00:00" }] })))();
    if (url.startsWith("https://api.weather.gov/products/")) return (world.product ?? (() => product(TEXT)))();
    throw new Error(`unexpected request ${url}`);
  };
  const publicData = new PublicClient({ version: "9.9.9", fetch: fake as typeof fetch });
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([createServer(new OpenSnowClient({ apiKey: "" }), "9.9.9", { now: () => NOW, publicData, publicOnly: true }).connect(a), client.connect(b)]);
  const result = await client.callTool({ name: "snow_forecaster_discussion", arguments: { location } });
  const text = (result.content as { text: string }[])[0]!.text;
  return { requests, isError: result.isError === true, text, data: result.isError ? undefined : JSON.parse(text) };
}

describe("snow_forecaster_discussion", () => {
  it("returns the sections useful to skiers and names the ones it left out", async () => {
    const { data } = await ask();
    expect(data.sections).toEqual([
      { heading: "SYNOPSIS", written: null, text: "A made-up storm crosses the sample mountains on Monday and leaves by Tuesday." },
      { heading: "SHORT TERM /TODAY THROUGH MONDAY/", written: "Issued at 215 AM MST Sun Jan 11 2026", text: "Snow starts late tonight above the made-up snow level, with mid-level winds from the west.\n\nA second paragraph." },
      { heading: "NEVER SEEN BEFORE", written: null, text: "Still useful." },
    ]);
    expect(data.left_out).toEqual(["AVIATION", "OUTLOOK", "ZZZ WATCHES/WARNINGS/ADVISORIES"]);
    expect(data).not.toHaveProperty("full_text");
    expect(data).not.toHaveProperty("cut");
  });

  it("says who wrote it, when, and that it covers a region", async () => {
    const { data } = await ask();
    expect(data).toMatchObject({ name: "Hut", office: { id: "ZZZ", name: "Sample City UT" }, issued: "2026-01-11T10:00:00+00:00", age_hours: 4, old: false });
    expect(data).not.toHaveProperty("warning");
    expect(data.covers).toContain("not Hut alone");
    expect(data.credit).toMatchObject({ text: expect.stringContaining("National Weather Service"), link_url: "https://forecast.weather.gov/product.php?site=ZZZ&issuedby=ZZZ&product=AFD", note: expect.stringContaining("Not from OpenSnow") });
  });

  it("makes three plain requests, with a short point and no personal details", async () => {
    const { requests } = await ask();
    expect(requests.map(({ url }) => url)).toEqual(["https://api.weather.gov/points/40,-111.1235", "https://api.weather.gov/products/types/AFD/locations/ZZZ", "https://api.weather.gov/products/new-1"]);
    for (const { headers, method } of requests) {
      expect(method).toBe("GET");
      expect([...headers]).toEqual([["accept", "application/json"], ["user-agent", "opensnow-mcp/9.9.9"]]);
    }
  });

  it("reads the newest one, whatever order they are listed in", async () => {
    // The time zones make the order of the text differ from the order in time.
    const list = () => json({ "@graph": [{ id: "a", issuanceTime: "2026-01-11T09:00:00+00:00" }, { id: "b", issuanceTime: "2026-01-11T05:00:00-07:00" }, { id: "c", issuanceTime: "2026-01-11T11:00:00+00:00" }] });
    expect((await ask({ list })).requests.at(-1)!.url).toBe("https://api.weather.gov/products/b");
  });

  it("warns when it is old", async () => {
    const at = async (issued: string) => (await ask({ product: () => product(TEXT, issued) })).data;
    const fresh = await at("2026-01-10T20:00:00+00:00");
    expect(fresh).toMatchObject({ age_hours: 18, old: false });
    expect(fresh).not.toHaveProperty("warning");
    expect(await at("2026-01-10T19:30:00+00:00")).toMatchObject({ age_hours: 18.5, old: true, warning: expect.stringContaining("19 hours ago") });
  });

  it("returns the full text when it finds no section it knows", async () => {
    const plain = (await ask({ product: () => product("Nothing here has a heading.\n\nNot even this.") })).data;
    expect(plain.sections).toEqual([{ heading: null, written: null, text: "Nothing here has a heading.\n\nNot even this." }]);
    expect(plain).toMatchObject({ office: { id: "ZZZ", name: null }, full_text: expect.stringContaining("full text") });
    const flying = (await ask({ product: () => product(discussion(".AVIATION...", "Only flying weather.", "&&", "$$")) })).data;
    expect(flying.sections[0].text).toContain("Only flying weather.");
    expect(flying).toHaveProperty("full_text");
    expect(flying).not.toHaveProperty("left_out");
  });

  it("says when text was cut, and which sections", async () => {
    const long = Array.from({ length: 300 }, () => "Forty-one characters of made-up forecast.");
    const { data } = await ask({ product: () => product(discussion(".SYNOPSIS...", "Short.", "&&", ".DISCUSSION...", ...long, "&&", ".LONG TERM...", "Later.")) });
    expect(data.sections.map(({ heading }: { heading: string }) => heading)).toEqual(["SYNOPSIS", "DISCUSSION"]);
    const kept = data.sections[1].text;
    expect(kept.length).toBeLessThanOrEqual(12_000 - "Short.".length);
    expect(kept.length).toBeGreaterThan(11_900);
    expect(kept).toMatch(/ (Forty-one|characters|of|made-up|forecast\.)$/);
    expect(data.cut).toEqual({ sections: ["DISCUSSION", "LONG TERM"], warning: expect.stringContaining("12000 characters was cut") });
  });

  it("explains that places outside the US are not covered", async () => {
    const { isError, text, requests } = await ask({ point: () => problem("InvalidPoint") }, "Whistler");
    expect(isError).toBe(true);
    expect(text).toBe("No forecast discussion for Whistler Blackcomb. The source is the US National Weather Service, which covers only the US.");
    expect(requests).toHaveLength(1);
  });

  it("never mistakes a failure for a place outside the US, or for nothing to report", async () => {
    const failure = async (world: World) => {
      const { isError, text } = await ask(world);
      expect(isError).toBe(true);
      expect(text).not.toContain("covers only the US");
      return text;
    };
    expect(await failure({ point: () => problem("NotFound") })).toBe("The National Weather Service returned 404.");
    expect(await failure({ point: () => json({}, 403) })).toBe("The National Weather Service returned 403.");
    expect(await failure({ point: () => json({}, 503) })).toBe("The National Weather Service returned 503.");
    expect(await failure({ point: () => json({}, 429) })).toContain("limiting requests");
    expect(await failure({ point: () => { throw new DOMException("x", "TimeoutError"); } })).toContain("did not answer within 20 seconds");
    expect(await failure({ point: () => { throw new TypeError("fetch failed"); } })).toBe("Could not reach api.weather.gov.");
    expect(await failure({ point: () => json({ properties: { cwa: null } }) })).toContain("unexpected format");
    expect(await failure({ point: () => json({ properties: { cwa: "../" } }) })).toContain("unexpected format");
    expect(await failure({ list: () => json({}, 500) })).toBe("The National Weather Service returned 500.");
    expect(await failure({ list: () => json({ "@graph": [] }) })).toBe("The National Weather Service lists no forecast discussion from its ZZZ office right now.");
    expect(await failure({ list: () => json({}) })).toContain("unexpected format");
    expect(await failure({ list: () => json({ "@graph": [{ id: "a", issuanceTime: "yesterday" }] }) })).toContain("unexpected format");
    expect(await failure({ list: () => json({ "@graph": [{ id: "a/../b", issuanceTime: "2026-01-11T10:00:00+00:00" }] }) })).toContain("unexpected format");
    expect(await failure({ product: () => problem("NotFound") })).toBe("The National Weather Service returned 404.");
    expect(await failure({ product: () => product(" \n") })).toContain("unexpected format");
    expect(await failure({ product: () => product(null) })).toContain("unexpected format");
    expect(await failure({ product: () => product(TEXT, "") })).toContain("unexpected format");
    expect(await failure({ product: () => new Response("<html>") })).toContain("unexpected JSON");
  });
});

describe("reading the layouts offices use", () => {
  const headings = (...lines: string[]) => {
    const { sections, leftOut } = parseDiscussion(discussion(...lines));
    return [sections.map(({ heading, written, text }) => [heading, written, text]), leftOut];
  };

  it("takes a section's own time from its heading or first line", () => {
    expect(headings(".KEY MESSAGES, Issued 1125 AM MST Sun Jan 11 2026...", "", "- One.", "&&", ".DISCUSSION...", "As of 223 PM EST Sunday...", "", "Two.")).toEqual([
      [["KEY MESSAGES", "Issued 1125 AM MST Sun Jan 11 2026", "- One."], ["DISCUSSION", "As of 223 PM EST Sunday", "Two."]],
      [],
    ]);
    // Here the time is part of a sentence.
    expect(headings(".NEAR TERM...", "As of 223 PM EST Sunday...Snow is falling.")).toEqual([[["NEAR TERM", null, "As of 223 PM EST Sunday...Snow is falling."]], []]);
  });

  it("handles mixed case, wrapped headings, Windows line ends and a missing &&", () => {
    expect(headings(".ZZZ Watches/Warnings/Advisories...", "None.", ".Fire Weather...", "Dry.", ".LONG TERM /WEDNESDAY NIGHT THROUGH", "SATURDAY/...", "Snow.", ".AVALANCHE...", "Heavy snow.")).toEqual([
      [["LONG TERM /WEDNESDAY NIGHT THROUGH SATURDAY/", null, "Snow."], ["AVALANCHE", null, "Heavy snow."]],
      ["ZZZ Watches/Warnings/Advisories", "Fire Weather"],
    ]);
    expect(parseDiscussion(TEXT.replaceAll("\n", "\r\n"))).toEqual(parseDiscussion(TEXT));
  });

  it("keeps text that sits under no heading, but not signatures", () => {
    expect(headings("...Updated for the made-up storm...", "", ".DISCUSSION...", "Snow.", "&&", "", "Loose text.", "$$", "Nobody")).toEqual([
      [[null, null, "...Updated for the made-up storm..."], ["DISCUSSION", null, "Snow."], [null, null, "Loose text."]],
      [],
    ]);
  });

  it("joins a short start beside its heading to the next line", () => {
    const { sections } = parseDiscussion(discussion(".SHORT TERM /THIS AFTERNOON THROUGH SATURDAY NIGHT/...Snow", "continues over the passes.", "", "Totals:", "Pass 4 in"));
    expect(sections).toEqual([{ heading: "SHORT TERM /THIS AFTERNOON THROUGH SATURDAY NIGHT/", written: null, text: "Snow continues over the passes.\n\nTotals:\nPass 4 in" }]);
  });

  it("joins wrapped lines and keeps paragraphs, lists and tables", () => {
    expect(unwrap(["This line is long enough that it was wrapped ", "by the office. A dash - can also sit at the very end -", "like that.", "", "", "- First item, which is also long enough to have", "  wrapped.", "- Second.", "", "1. One.", "2. Two.", "", "Summit      4   10   20   30   40   50   60", "Base        1    2    3    4    5    6    7"])).toBe(
      "This line is long enough that it was wrapped by the office. A dash - can also sit at the very end - like that.\n\n- First item, which is also long enough to have wrapped.\n- Second.\n\n1. One.\n2. Two.\n\nSummit      4   10   20   30   40   50   60\nBase        1    2    3    4    5    6    7",
    );
  });
});
