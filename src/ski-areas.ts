/**
 * Turns a resort name into a point on the mountain, from the list in
 * data/ski-areas.json. It is built from OpenStreetMap, not from OpenSnow, and
 * nothing here uses the network.
 */
import { readFileSync } from "node:fs";
import { OpenSnowError } from "./errors.js";

export interface Station {
  id: string;
  name: string;
  elevation_m: number;
  distance_km: number;
}

export interface Place {
  name: string;
  /** "Washington, United States". Null for coordinates. */
  region: string | null;
  latitude: number;
  longitude: number;
  /** Lowest and highest lift station. Null for coordinates. */
  base_m: number | null;
  top_m: number | null;
  /** The height the forecast is for: halfway up, or the one given with coordinates. */
  forecast_m: number;
  /** Null outside the US and wherever no station is close. */
  station: Station | null;
  /** The resort's own site, as listed in OpenStreetMap. Null when none is listed, and for coordinates. */
  website: string | null;
}

type Row = [name: string, others: string[], state: string, code: string, latitude: number, longitude: number, base: number, top: number, station: [string, string, number, number] | null, website: string | null];

interface Entry extends Place {
  /** Each known name, simplified. */
  names: string[];
  /** Words that say where it is, such as "washington", "wa" and "us". */
  where: Set<string>;
}

let entries: Entry[] | undefined;

function load(): Entry[] {
  const country = new Intl.DisplayNames(["en"], { type: "region" });
  const rows = JSON.parse(readFileSync(new URL("../data/ski-areas.json", import.meta.url), "utf8")) as Row[];
  return rows.map(([name, others, state, code, latitude, longitude, base, top, station, website]) => {
    const [countryCode = "", stateCode = ""] = code.split("-");
    const countryName = countryCode ? (country.of(countryCode) ?? countryCode) : "";
    return {
      name,
      region: [state, countryName].filter(Boolean).join(", ") || null,
      latitude,
      longitude,
      base_m: base,
      top_m: top,
      forecast_m: Math.round((base + top) / 2),
      station: station && { id: station[0], name: station[1], elevation_m: station[2], distance_km: station[3] },
      website,
      names: [name, ...others].map(simplify),
      where: new Set(simplify(`${state} ${countryName} ${countryCode} ${stateCode}`).split(" ")),
    };
  });
}

/** Lowercase words with no accents or punctuation, and one spelling of "Mt" and "St". */
function simplify(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\bmount\b/g, "mt")
    .replace(/\bsaint\b/g, "st")
    .trim();
}

/** "Alta Ski Area" and "Alta" are the same resort to a skier. */
const GENERIC = new Set(["ski", "snowboard", "area", "resort", "mountain", "mtn", "alpine", "the"]);
const core = (name: string) => {
  const words = name.split(" ").filter((word) => !GENERIC.has(word));
  return words.length ? words.join(" ") : name;
};

/**
 * What people drop when they say a name short: "Baker" for Mt Baker, "Timberline" for
 * Timberline Lodge. A short name asked for must not settle on another resort that
 * happens to have it as its whole name.
 */
const short = (name: string) => core(name).replace(/^mt (?=.)/, "").replace(/(?<=.) lodge$/, "");

/** Within about 30 km, so another name for the same resort or a part of it. */
const nearby = (a: Place, b: Place) => Math.hypot(a.latitude - b.latitude, (a.longitude - b.longitude) * Math.cos((a.latitude * Math.PI) / 180)) < 0.27;

/** Ski areas a name could mean. More than one means the name is not enough to tell them apart. */
export function findSkiAreas(query: string): Place[] {
  entries ??= load();
  const words = simplify(query).split(" ").filter(Boolean);
  if (words.length === 0) return [];
  // Words at the end can say where it is: "crystal mountain washington".
  for (let used = words.length; used > 0; used--) {
    const asked = words.slice(0, used).join(" ");
    const where = words.slice(used);
    const named = (matches: (name: string) => boolean) => entries!.filter((entry) => where.every((word) => entry.where.has(word)) && entry.names.some(matches));
    if (named((name) => core(name) === core(asked)).length === 0) continue;
    // Short forms only add places it could also mean. They never settle a name by themselves.
    const found = named((name) => core(name) === core(asked) || (core(asked) === asked && short(name) === asked));
    // "Sugarloaf" is one resort's whole name and another's short one, so the exact
    // name settles it only once the region is given or they are all in one spot.
    const exact = found.filter((entry) => entry.names[0] === asked);
    const settled = exact.length > 0 && (where.length > 0 || found.every((entry) => nearby(entry, exact[0]!)));
    return (settled ? exact : found).map(toPlace);
  }
  const found = entries.filter((entry) =>
    entry.names.some((name) => {
      const parts = new Set(name.split(" "));
      return words.some((word) => parts.has(word) && !GENERIC.has(word)) && words.every((word) => parts.has(word) || entry.where.has(word));
    }),
  );
  return found.map(toPlace);
}

const toPlace = ({ names: _, where: __, ...place }: Entry): Place => place;

const COORDINATES = /^(?:(.+?)\s*=\s*)?(-?\d{1,2}(?:\.\d+)?)[\s,]+(-?\d{1,3}(?:\.\d+)?)[\s,]+(\d{1,5})\s*(ft|m)$/i;
const MAX_SUGGESTIONS = 8;

/** One place for a name, page URL or coordinates. Never guesses between two. */
export function resolvePlace(input: string): Place {
  const text = input.trim();
  const point = COORDINATES.exec(text);
  if (point) {
    const [, name, latitude, longitude, height, unit] = point;
    const forecast_m = Math.round(Number(height) * (unit!.toLowerCase() === "ft" ? 0.3048 : 1));
    if (Math.abs(Number(latitude)) > 90 || Math.abs(Number(longitude)) > 180 || forecast_m > 9_000) throw new OpenSnowError("invalid_input", `"${text}" is not a point on Earth. Use latitude, longitude, height.`);
    return { name: name ?? `${latitude}, ${longitude}`, region: null, latitude: Number(latitude), longitude: Number(longitude), base_m: null, top_m: null, forecast_m, station: null, website: null };
  }
  // The same saved list works with and without an OpenSnow key, so accept its page links.
  const name = /opensnow\.com\/location\/([^/?#]+)/i.exec(text)?.[1] ?? text;
  const found = findSkiAreas(name);
  if (found.length === 1) return found[0]!;
  if (found.length === 0) {
    throw new OpenSnowError("not_found", `No ski area called "${name}" in the built-in list. Try its full name, or give a point as "Name = 47.745 -121.089 1500m" (latitude, longitude, height).`);
  }
  const options = found.slice(0, MAX_SUGGESTIONS).map((place) => `${place.name}${place.region ? ` (${place.region})` : ""}`);
  throw new OpenSnowError("invalid_input", `"${name}" matches ${found.length} ski areas: ${options.join("; ")}${found.length > options.length ? "; and more" : ""}. Use the full name, add the state or country, or give a point as "Name = 47.745 -121.089 1500m".`);
}
