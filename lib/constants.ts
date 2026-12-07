/** Game-wide tuning constants. Shared by server and client so both agree on sizes and limits. */

/** Side length of every cube, in meters. Prototype knob; not expected to change in production. */
export const CUBE_SIDE_METERS = 2;

/** Credits a cube costs in an ordinary spot, before the location and activity multipliers (see lib/server/pricing.ts). */
export const BASE_PLACE_COST = 100;

/**
 * Seconds it takes to earn BASE_PLACE_COST credits outside of events; credits accrue continuously. A Rush Hour's
 * cooldownSeconds replaces it. Set to 0 in dev to make the bank refill instantly.
 */
export const SECONDS_PER_BASE_COST = 30;

/** Most credits a player can bank: 30 minutes of earning (60 ordinary cubes, about 4 in Midtown Manhattan). New players start full. */
export const MAX_CREDITS = 6000;

/** Ghost blocks (free, shared blueprint blocks) fade out and disappear this long after they are placed. */
export const GHOST_LIFETIME_SECONDS = 15;
/** Most ghost blocks one player can have alive at once, so a spammer cannot flood everyone's public view. */
export const MAX_LIVE_GHOSTS_PER_PLAYER = 200;

/** Highest stack level allowed; level 0 sits on the ground. */
export const MAX_BUILD_HEIGHT_CUBES = 100;

/** How far around the player cubes are loaded, in meters. */
export const CUBE_LOAD_RADIUS_METERS = 200;

/** Client polling intervals (no WebSockets on Vercel). */
export const CUBE_POLL_MILLISECONDS = 1500;
export const CHAT_POLL_MILLISECONDS = 1500;
export const EVENTS_POLL_MILLISECONDS = 30_000;

/** UI hidden for now (code and API stay in place). Flip to true to bring a feature back. `names`: the player-name chip and cube creator names. */
export const FEATURES = { chat: false, events: false, names: false } as const;

/** Chat limits. */
export const CHAT_MAX_LENGTH = 200;
export const CHAT_MIN_INTERVAL_SECONDS_GUEST = 3;
export const CHAT_MIN_INTERVAL_SECONDS_USER = 1;

/** The 16-color palette (r/place 2017). Cubes store an index into this array. */
export const PALETTE = [
  "#FFFFFF", "#E4E4E4", "#888888", "#222222",
  "#FFA7D1", "#E50000", "#E59500", "#A06A42",
  "#E5D900", "#94E044", "#02BE01", "#00D3DD",
  "#0083C7", "#0000EA", "#CF6EE4", "#820080",
] as const;

/** Brush index of the eraser tool, one past the last color (client-only; never sent as a colorIndex). */
export const ERASER_INDEX = PALETTE.length;
