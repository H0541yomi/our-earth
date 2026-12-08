/**
 * Remembers where the player was (the globe camera, and their spot in the world while they are in it) in localStorage,
 * so a page reload puts them back in the same view instead of the zoomed-out default.
 */

/** Where the globe camera was. */
export type GlobeSpot = { latitude: number; longitude: number; zoom: number };
/** Where the player stood in the world: eye height in meters, heading in degrees clockwise from north, pitch in radians. */
export type WorldSpot = { latitude: number; longitude: number; up: number; heading: number; pitch: number };

const GLOBE_KEY = "our-earth:globe-view";
const WORLD_KEY = "our-earth:world-view";

/** Reads a saved spot, or null when it is missing, unreadable, or has a field that is not a finite number. */
function read<T extends Record<string, number>>(key: string, fields: (keyof T)[]): T | null {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "null") as T | null;
    return value && fields.every((field) => Number.isFinite(value[field])) ? value : null;
  } catch {
    return null;
  }
}

/** Returns the last globe camera, if any. */
export function savedGlobe(): GlobeSpot | null {
  return read<GlobeSpot>(GLOBE_KEY, ["latitude", "longitude", "zoom"]);
}

/** Stores the globe camera. */
export function saveGlobe(spot: GlobeSpot) {
  localStorage.setItem(GLOBE_KEY, JSON.stringify(spot));
}

/** Returns the player's spot in the world if they were in it when the page closed. */
export function savedWorld(): WorldSpot | null {
  return read<WorldSpot>(WORLD_KEY, ["latitude", "longitude", "up", "heading", "pitch"]);
}

/** Stores the player's spot in the world. */
export function saveWorld(spot: WorldSpot) {
  localStorage.setItem(WORLD_KEY, JSON.stringify(spot));
}

/** Forgets the world spot once the player leaves the world, so the next load opens on the globe. */
export function forgetWorld() {
  localStorage.removeItem(WORLD_KEY);
}
