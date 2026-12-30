/**
 * Rebuilds data/ski-areas.json from OpenStreetMap. Run it by hand, about once a
 * season: `node scripts/build-ski-areas.mjs [cache-dir]`. The server never runs it.
 *
 * Each area gets a point among its lifts, plus the lowest and highest lift
 * station. Those heights matter: a forecast for the valley town would turn
 * mountain snow into rain.
 *
 * Sources: OpenStreetMap through Overpass (ODbL), the Mapzen elevation data
 * served by OpenTopoData, and the USDA's list of SNOTEL stations. See data/README.md.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

const cache = process.argv[2] ?? ".cache";
mkdirSync(cache, { recursive: true });
const HEADERS = { "user-agent": "opensnow-mcp-build/1.0" };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function cached(name, load) {
  const file = `${cache}/${name}.json`;
  if (!existsSync(file)) writeFileSync(file, JSON.stringify(await load()));
  return JSON.parse(readFileSync(file, "utf8"));
}

async function getJson(url, init) {
  for (let attempt = 1; ; attempt++) {
    const response = await fetch(url, { ...init, headers: HEADERS }).catch((error) => ({ ok: false, status: error.message }));
    if (response.ok) return response.json();
    if (attempt === 5) throw new Error(`${new URL(url).host} answered ${response.status}`);
    await sleep(attempt * 20_000);
  }
}

const overpass = (query) =>
  getJson("https://overpass-api.de/api/interpreter", { method: "POST", body: new URLSearchParams({ data: `[out:json][timeout:300];${query}` }) }).then((data) => {
    if (data.remark) throw new Error(data.remark);
    return data.elements;
  });

const LIFTS = "^(chair_lift|gondola|cable_car|mixed_lift|drag_lift|t-bar|j-bar|platter|rope_tow|magic_carpet)$";
/**
 * Relations that OpenStreetMap outlines as ski areas without a name, and the name it gives
 * the resort on another object there. Drop an entry once the outline itself has the name.
 */
const NAMES = {
  14322044: "Hunter Mountain", // New York. Named on node 2622415427.
};
const unnamed = `id:${Object.keys(NAMES).join(",")}`;
const areas = await cached("areas", () => overpass(`(nwr[landuse=winter_sports][name];relation[site=piste][name];relation(${unnamed}););out body geom;`));
for (const area of areas) if (area.type === "relation" && NAMES[area.id]) area.tags = { name: NAMES[area.id], ...area.tags };
const lifts = await cached("lifts", () => overpass(`way[aerialway~"${LIFTS}"];out geom;`));
// Each region's tags, followed by the ids of the ski areas in it.
const within = (filter) => `area${filter}->.all;foreach.all->.one(.one out tags;(nwr(area.one)[landuse=winter_sports][name];relation(area.one)[site=piste][name];relation(area.one)(${unnamed}););out ids;);`;
const countries = await cached("countries", () => overpass(within('["ISO3166-1"][admin_level=2]')));
const states = await cached("states", () => overpass(within('["ISO3166-2"~"^(US|CA)-"][admin_level=4]')));

const key = ({ type, id }) => `${type}/${id}`;
function regions(elements, name) {
  const found = new Map();
  let current;
  for (const element of elements) {
    if (element.type === "area") current = name(element.tags);
    else if (!found.has(key(element))) found.set(key(element), current);
  }
  return found;
}
const countryOf = regions(countries, (tags) => tags["ISO3166-1"]);
const stateOf = regions(states, (tags) => ({ name: tags["name:en"] ?? tags.name, code: tags["ISO3166-2"] }));

/** Outer rings as closed lists of points. OSM can split one ring over several ways. */
function rings(area) {
  if (area.geometry) return [area.geometry];
  const parts = (area.members ?? []).filter((member) => member.type === "way" && member.role !== "inner" && member.geometry).map((member) => [...member.geometry]);
  const same = (a, b) => a.lat === b.lat && a.lon === b.lon;
  const closed = [];
  while (parts.length) {
    const ring = parts.pop();
    for (let joined = true; joined && !same(ring[0], ring.at(-1)); ) {
      joined = false;
      for (const [index, part] of parts.entries()) {
        if (!same(part[0], ring.at(-1)) && !same(part.at(-1), ring.at(-1))) continue;
        ring.push(...(same(part[0], ring.at(-1)) ? part : part.reverse()).slice(1));
        parts.splice(index, 1);
        joined = true;
        break;
      }
    }
    closed.push(ring);
  }
  return closed;
}

function contains(ring, { lat, lon }) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [a, b] = [ring[i], ring[j]];
    if (a.lat > lat !== b.lat > lat && lon < ((b.lon - a.lon) * (lat - a.lat)) / (b.lat - a.lat) + a.lon) inside = !inside;
  }
  return inside;
}

const spans = lifts.filter((lift) => lift.geometry?.length > 1).map(({ id, geometry }) => {
  const [a, b] = [geometry[0], geometry.at(-1)];
  return { id, ends: [a, b], middle: { lat: (a.lat + b.lat) / 2, lon: (a.lon + b.lon) / 2 } };
});
const closedDown = (tags) => ["disused", "abandoned", "demolished", "razed"].some((word) => tags[word] === "yes" || tags[`${word}:landuse`]);

const places = areas.flatMap((area) => {
  if (closedDown(area.tags) || !area.bounds) return [];
  const { minlat, maxlat, minlon, maxlon } = area.bounds;
  // A "site" lists its lifts. Any other area has an outline to look inside.
  const site = area.type === "relation" && !area.tags.landuse;
  const listed = new Set(site ? (area.members ?? []).map((member) => member.ref) : []);
  const outline = site ? [] : rings(area);
  const mine = spans.filter(({ id, middle }) => site ? listed.has(id) : middle.lat >= minlat && middle.lat <= maxlat && middle.lon >= minlon && middle.lon <= maxlon && outline.some((ring) => contains(ring, middle)));
  if (mine.length === 0) return [];
  // The lift nearest the middle of all of them, so the point is always on the mountain.
  const centre = { lat: mean(mine.map((lift) => lift.middle.lat)), lon: mean(mine.map((lift) => lift.middle.lon)) };
  const distance = ({ middle }) => Math.hypot(middle.lat - centre.lat, (middle.lon - centre.lon) * Math.cos((centre.lat * Math.PI) / 180));
  const point = mine.reduce((best, lift) => (distance(lift) < distance(best) ? lift : best)).middle;
  return [{ area, lifts: mine.length, point, ends: mine.flatMap((lift) => lift.ends) }];
});
function mean(values) {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}
console.log(`${areas.length} named areas, ${places.length} with a lift`);

const at = ({ lat, lon }) => `${lat.toFixed(4)},${lon.toFixed(4)}`;
const wanted = [...new Set(places.flatMap((place) => place.ends.map(at)))];
const heightsFile = `${cache}/heights.json`;
const heights = existsSync(heightsFile) ? JSON.parse(readFileSync(heightsFile, "utf8")) : {};
const missing = wanted.filter((point) => !(point in heights));
console.log(`${wanted.length} heights needed, ${missing.length} to fetch`);
for (let i = 0; i < missing.length; i += 100) {
  const batch = missing.slice(i, i + 100).map((point) => point.split(","));
  const { results } = await getJson("https://api.opentopodata.org/v1/mapzen", { method: "POST", body: new URLSearchParams({ locations: batch.map((p) => p.join(",")).join("|") }) });
  batch.forEach((point, index) => (heights[point.join(",")] = results[index].elevation));
  writeFileSync(heightsFile, JSON.stringify(heights));
  await sleep(1_100); // Its public API allows one request a second.
}

const title = ({ tags }) => tags["name:en"] ?? tags.int_name ?? tags["name:ja-Latn"] ?? tags.name;

// If any height is missing, it could be the top, and the forecast would be for the valley.
const measured = places.filter((place) => place.ends.every((end) => Number.isFinite(heights[at(end)])));

// "Engelberg-Titlis" and "Engelberg Titlis" are one resort.
const plain = (area) => title(area).normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

// The same resort can be mapped twice. Keep the one with more lifts.
const near = (a, b) => Math.abs(a.point.lat - b.point.lat) < 0.05 && Math.abs(a.point.lon - b.point.lon) < 0.08;
const distinct = measured.filter((place) => !measured.some((other) => other !== place && plain(other.area) === plain(place.area) && near(place, other) && (other.lifts > place.lifts || (other.lifts === place.lifts && key(other.area) < key(place.area)))));

// Measured snow, where a USDA station is close and at a height that says something about the resort.
const stations = await cached("stations", () => getJson("https://wcc.sc.egov.usda.gov/awdbRestApi/services/v1/stations?stationTriplets=*:*:SNTL&activeOnly=true"));
const MAX_KM = 15;
const MAX_OUTSIDE_M = 300;
function nearestStation(point, base, top) {
  const close = stations
    .map(({ stationTriplet, name: label, elevation, latitude, longitude }) => ({
      id: stationTriplet,
      name: label,
      height: Math.round(elevation * 0.3048),
      km: Math.hypot(latitude - point.lat, (longitude - point.lon) * Math.cos((point.lat * Math.PI) / 180)) * 111.2,
    }))
    .filter(({ km, height }) => km <= MAX_KM && height >= base - MAX_OUTSIDE_M && height <= top + MAX_OUTSIDE_M)
    .sort((a, b) => a.km - b.km)[0];
  return close ? [close.id, close.name, close.height, Math.round(close.km)] : null;
}

// Social networks, link shorteners, directories and other sites that are not the resort's own.
const NOT_OWN = ["facebook.com", "fb.com", "instagram.com", "twitter.com", "x.com", "youtube.com", "youtu.be", "tiktok.com", "vk.com", "tripadvisor.com", "wikipedia.org", "wikidata.org", "openstreetmap.org", "oma.sk", "bit.ly", "opensnow.com", "onthesnow.com", "onthesnow.sk", "holidayinfo.sk", "tourister.ru", "skisprungschanzen.com", "skinh.com", "snow.myswitzerland.com", "trailville.com", "wisconsintrailguide.com"];
const TRACKING = /^(utm_.*|fbclid|gclid|msclkid|mc_cid|mc_eid|igshid)$/i;

/** A clean http(s) link, or null. A broken one is dropped, not repaired. */
function cleanLink(text) {
  const link = text.trim();
  if (!link || /\s/.test(link)) return null;
  const full = /^[a-z][a-z\d+.-]*:/i.test(link) ? link : `https://${link}`;
  let url;
  try {
    // Not URL.canParse: in Node 22 it starts refusing names like "nägelihof.ch" after many calls.
    url = new URL(full);
  } catch {
    return null;
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || !/\.[a-z][a-z\d-]+$/.test(url.hostname)) return null;
  if (NOT_OWN.some((host) => url.hostname === host || url.hostname.endsWith(`.${host}`))) return null;
  for (const name of [...url.searchParams.keys()]) if (TRACKING.test(name)) url.searchParams.delete(name);
  if (/\butm_/i.test(url.hash)) url.hash = "";
  return url.href;
}

const ownWebsite = ({ tags }) => [tags.website, tags["contact:website"], tags.url].flatMap((value) => value?.split(";") ?? []).map(cleanLink).find(Boolean) ?? null;

// Each kept area's dropped copies. One near two kept areas could belong to either, so it is not used.
const copiesOf = new Map(distinct.map((place) => [place, []]));
for (const copy of measured.filter((place) => !copiesOf.has(place))) {
  const kept = distinct.filter((place) => near(place, copy) && plain(place.area) === plain(copy.area));
  if (kept.length === 1) copiesOf.get(kept[0]).push(copy);
}

/** The area's own site, or the one on a dropped copy of it. Never matched by name alone: two resorts are called Crystal Mountain. */
function websiteOf(place) {
  return [place, ...copiesOf.get(place)].map(({ area }) => ownWebsite(area)).find(Boolean) ?? null;
}

const rows = distinct.map((place) => {
  const { area, point, ends } = place;
  const { tags } = area;
  const levels = ends.map((end) => heights[at(end)]);
  const name = title(area);
  const others = [tags.name, tags.alt_name, tags["alt_name:en"], tags.short_name, tags.old_name, tags.official_name].flatMap((value) => value?.split(";") ?? []).map((value) => value.trim());
  const country = countryOf.get(key(area)) ?? "";
  const state = ["US", "CA"].includes(country) ? stateOf.get(key(area)) : undefined;
  const base = Math.round(Math.min(...levels));
  const top = Math.round(Math.max(...levels));
  return [name, [...new Set(others)].filter((other) => other && other !== name), state?.name ?? "", state?.code ?? country, Number(point.lat.toFixed(4)), Number(point.lon.toFixed(4)), base, top, nearestStation(point, base, top), websiteOf(place)];
});
rows.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[4] - b[4]));
writeFileSync("data/ski-areas.json", `[\n${rows.map((row) => JSON.stringify(row)).join(",\n")}\n]\n`);
console.log(`wrote ${rows.length} ski areas; ${rows.filter((row) => !row[3]).length} without a country, ${rows.filter((row) => row[8]).length} near a SNOTEL station, ${rows.filter((row) => row[9]).length} with a website`);
