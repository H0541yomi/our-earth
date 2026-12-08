/** Place search for the navigation box: instant name lookups over GeoNames towns of 5k+ people (places.json, biggest first). */
import type { Place, PlacesResponse } from "../types";
import places from "./places.json";

const MAX_RESULTS = 6;
/** [name, region, country, latitude, longitude]; built by scripts/build-cities.ts. */
const PLACES = places as [string, string, string, number, number][];

/** Lowercases text and strips accents, so "sao" matches "São Paulo". */
function fold(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

/** Folded [name, "region country"] per place, built on the first search. */
let folded: [string, string][] | null = null;

/**
 * Returns up to MAX_RESULTS cities for partly typed text, biggest first: names that start with the text, then names with
 * a later word that does. Text after a comma narrows by region or country ("paris, tex" finds Paris, Texas).
 */
export function searchPlaces(search: URLSearchParams): PlacesResponse {
  const [namePart, areaPart = ""] = fold(search.get("q") ?? "").split(",", 2).map((part) => part.trim());
  if (namePart.length < 2) return { places: [] };
  folded ??= PLACES.map(([name, region, country]) => [fold(name), fold(`${region} ${country}`)]);
  const starts: Place[] = [];
  const contains: Place[] = [];
  for (let index = 0; index < PLACES.length && starts.length < MAX_RESULTS; index += 1) {
    const [name, area] = folded[index];
    if (areaPart && !area.split(" ").some((word) => word.startsWith(areaPart)) && !area.startsWith(areaPart)) continue;
    const bucket = name.startsWith(namePart) ? starts : name.includes(` ${namePart}`) ? contains : null;
    if (!bucket) continue;
    const [displayName, region, country, latitude, longitude] = PLACES[index];
    bucket.push({ name: displayName, detail: [region, country].filter(Boolean).join(", "), latitude, longitude });
  }
  return { places: [...starts, ...contains].slice(0, MAX_RESULTS) };
}
