/** Game-wide tuning constants. Shared by server and client so both agree on sizes and limits. */

/** Side length of every cube, in meters. Prototype knob; not expected to change in production. */
export const CUBE_SIDE_METERS = 2;

/**
 * Seconds it takes to earn one turn (outside of events). Placing or deleting a cube costs one turn.
 * DEV MODE: 0 means the turn bank refills instantly. Set back to 30 for launch.
 */
export const PLACE_COOLDOWN_SECONDS = 0;

/** Most turns a player can bank (60 turns = 30 min of waiting at a 30 s cooldown). New players start full. */
export const MAX_TURNS = 60;

/** Highest stack level allowed; level 0 sits on the ground. */
export const MAX_BUILD_HEIGHT_CUBES = 100;

/** How far around the player cubes are loaded, in meters. */
export const CUBE_LOAD_RADIUS_METERS = 200;

/** Client polling intervals (no WebSockets on Vercel). */
export const CUBE_POLL_MILLISECONDS = 1500;
export const CHAT_POLL_MILLISECONDS = 1500;
export const EVENTS_POLL_MILLISECONDS = 30_000;

/** UI hidden for now (code and API stay in place). Flip to true to bring a feature back. `names`: the player-name chip and cube creator names. */
export const FEATURES = { chat: false, events: false, search: false, names: false } as const;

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
