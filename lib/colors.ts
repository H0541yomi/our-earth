/**
 * Cube colors: the fixed 16-color PALETTE plus WEEKLY_COLOR_COUNT limited colors that change every week (Monday 00:00 UTC).
 * A cube stores one color index. Index 16 + week * 3 + slot is that week's slot-th limited color, computed from the week
 * number alone, so a limited-color cube keeps its color forever while players can only pick the current week's three.
 */
import { PALETTE } from "./constants";

const WEEK_MILLISECONDS = 7 * 24 * 60 * 60 * 1000;
/** Monday 5 January 2026, 00:00 UTC: the start of week 0. */
const FIRST_WEEK_START = Date.UTC(2026, 0, 5);
export const WEEKLY_COLOR_COUNT = 3;
const FALLBACK_COLOR = "#888888";

/** Returns which week (0 = the week of 5 January 2026) a moment falls in. */
export function weekNumber(at: number): number {
  return Math.floor((at - FIRST_WEEK_START) / WEEK_MILLISECONDS);
}

/** Returns when the week containing `at` ends (milliseconds), so the HUD can count down the limited colors. */
export function weekEndsAt(at: number): number {
  return FIRST_WEEK_START + (weekNumber(at) + 1) * WEEK_MILLISECONDS;
}

/** Returns the color indices of the limited colors on offer at `at`. */
export function weeklyColorIndices(at: number): number[] {
  const first = PALETTE.length + weekNumber(at) * WEEKLY_COLOR_COUNT;
  return Array.from({ length: WEEKLY_COLOR_COUNT }, (_, slot) => first + slot);
}

/** Returns every color index a player may place with at `at`: the fixed palette, then this week's limited colors. */
export function availableColorIndices(at: number): number[] {
  return [...PALETTE.keys(), ...weeklyColorIndices(at)];
}

/** Returns true if a color index may be used for a new block at `at`. */
export function isColorAvailable(colorIndex: number, at: number): boolean {
  return (colorIndex >= 0 && colorIndex < PALETTE.length) || weeklyColorIndices(at).includes(colorIndex);
}

/** Returns a deterministic pseudo-random generator (mulberry32) for a seed, so every browser and the server agree. */
function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** Converts hue (degrees), saturation and lightness (0-1) to a "#RRGGBB" string. */
function hslToHex(hue: number, saturation: number, lightness: number): string {
  const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
  const channel = (offset: number) => {
    const position = (offset + hue / 30) % 12;
    const value = lightness - chroma / 2 * Math.max(-1, Math.min(position - 3, 9 - position, 1));
    return Math.round(value * 255).toString(16).padStart(2, "0");
  };
  return `#${channel(0)}${channel(8)}${channel(4)}`.toUpperCase();
}

const weeklyColorCache = new Map<number, string[]>();

/**
 * Returns a week's limited colors. Random RGB gives too many muddy, near-black and near-white picks, so each color is a
 * random hue (the three spread roughly 120 degrees apart, so they differ from each other) with vivid saturation and
 * mid lightness.
 */
export function weeklyColors(week: number): string[] {
  const cached = weeklyColorCache.get(week);
  if (cached) return cached;
  const random = seededRandom(week * 0x9e3779b1 + 0x5eed);
  const firstHue = random() * 360;
  const colors = Array.from({ length: WEEKLY_COLOR_COUNT }, (_, slot) => {
    const hue = (firstHue + (slot * 360) / WEEKLY_COLOR_COUNT + (random() - 0.5) * 50 + 360) % 360;
    return hslToHex(hue, 0.65 + random() * 0.3, 0.45 + random() * 0.17);
  });
  weeklyColorCache.set(week, colors);
  return colors;
}

/** Returns the "#RRGGBB" color for any stored color index (fixed palette or a past or current limited color). */
export function colorHex(colorIndex: number): string {
  if (colorIndex < PALETTE.length) return PALETTE[colorIndex] ?? FALLBACK_COLOR;
  const offset = colorIndex - PALETTE.length;
  return weeklyColors(Math.floor(offset / WEEKLY_COLOR_COUNT))[offset % WEEKLY_COLOR_COUNT] ?? FALLBACK_COLOR;
}
