import { OpenSnowError } from "./errors.js";

/** The API documents ids and slugs as ^[0-9a-zA-Z-]+$. A leading "-" is a reserved negative id. */
const SLUG = /^[0-9a-z][0-9a-z-]*$/;

/** Locations and Daily Snow regions are separate id spaces with their own pages. */
export type PlaceKind = "location" | "region";

const PAGES: Record<PlaceKind, { path: string; help: string }> = {
  location: {
    path: "location",
    help: "Use the slug from the location's OpenSnow page (opensnow.com/location/<slug>), the full page URL, or a numeric location id.",
  },
  region: {
    path: "dailysnow",
    help: "Use the region's slug from its Daily Snow page (opensnow.com/dailysnow/<slug>), such as colorado or tahoe, the full page URL, or a numeric id.",
  },
};

export const notFoundHelp = (kind: PlaceKind) =>
  `OpenSnow has no search endpoint, so this server cannot look names up. ${PAGES[kind].help}`;

/**
 * Turn what a person or model typed into slugs worth trying, best guess first.
 *
 * OpenSnow has no search endpoint, and its slugs follow two styles
 * ("aspenhighlands", "vail-ski-resort"), so a multi-word name gives two candidates.
 */
export function slugCandidates(input: string | number, kind: PlaceKind = "location"): string[] {
  const raw = String(input).trim();
  if (/^https?:\/\//i.test(raw) || /^(www\.)?opensnow\.com\//i.test(raw)) return [slugFromUrl(raw, kind)];

  const lower = raw.toLowerCase();
  if (SLUG.test(lower)) return [lower];

  const words = lower
    .normalize("NFD")
    .replace(/[\u0300-\u036f'’.]/g, "")
    .split(/[^0-9a-z]+/)
    .filter(Boolean);
  // A signed number is not a name: "-9999" must not quietly become location 9999.
  if (words.length === 0 || /^[-+]\d+$/.test(raw)) {
    throw new OpenSnowError("invalid_input", `"${raw.slice(0, 80)}" is not a usable ${kind}. ${PAGES[kind].help}`);
  }
  return [...new Set([words.join(""), words.join("-")])];
}

function slugFromUrl(raw: string, kind: PlaceKind): string {
  let url: URL | undefined;
  try {
    url = new URL(/^https?:/i.test(raw) ? raw : `https://${raw}`);
  } catch {
    // Falls through to the error below.
  }
  const [page, slug = ""] = (url?.pathname ?? "").toLowerCase().split("/").filter(Boolean);
  if (!url || !/^(www\.)?opensnow\.com$/.test(url.hostname) || page !== PAGES[kind].path || !SLUG.test(slug)) {
    throw new OpenSnowError("invalid_input", `That is not an OpenSnow ${kind} URL. ${PAGES[kind].help}`);
  }
  return slug;
}

/** The slug in a location URL the API returned, or undefined if it is not one. */
export function slugOfUrl(url: string | null | undefined): string | undefined {
  try {
    return url ? slugFromUrl(url, "location") : undefined;
  } catch {
    return undefined;
  }
}
