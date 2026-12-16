/** Game-wide tuning constants. Shared by server and client so both agree on sizes and limits. */

/** Side length of every cube, in meters. Prototype knob; not expected to change in production. */
export const CUBE_SIDE_METERS = 2;

/**
 * Credits per "base cube" before the location and activity multipliers (see lib/server/pricing.ts). It also sets the earn
 * rate (BASE_PLACE_COST per SECONDS_PER_BASE_COST), so prices are scaled separately by PLACE_COST_MULTIPLIER.
 */
export const BASE_PLACE_COST = 100;

/** Every final cube price (placing and deleting) is multiplied by this: 0.5 halves them without slowing how fast credits are earned. */
export const PLACE_COST_MULTIPLIER = 0.5;

/** Temporary switch: placing and deleting cubes costs nothing (kudos rewards still use the normal price). Set false to charge again. */
export const BLOCKS_FREE = true;

/**
 * Seconds it takes to earn BASE_PLACE_COST credits outside of events; credits accrue continuously. A Rush Hour's
 * cooldownSeconds replaces it. Set to 0 in dev to make the bank refill instantly.
 */
export const SECONDS_PER_BASE_COST = 30;

/** Most credits a player can bank: 30 minutes of earning (120 ordinary cubes, about 9 in Midtown Manhattan). New players start full. */
export const MAX_CREDITS = 6000;

/** Deleting your most recently placed cube within this long refunds what you paid for it (an undo), instead of charging. */
export const UNDO_SECONDS = 5;

/**
 * Kudos (called likes in the code and database): giving one pays the cube's builder this many times the spot's price
 * at that moment, if they are online.
 */
export const LIKE_REWARD_MULTIPLIER = 6;
/**
 * When true, a like from the builder's own network (same home or school Wi-Fi, which shares one public IP) still counts
 * but pays nothing, so a second window or device cannot farm credits. Off for now.
 */
export const LIKE_SAME_NETWORK_CHECK = false;
/** Kudos each player can give per day, across all cubes; the day resets at midnight New York time, like the landmark rotation. */
export const LIKES_PER_DAY = 5;
/** A player counts as online for this long after their last request (the game refreshes /api/me every minute). */
export const ONLINE_SECONDS = 120;

/**
 * Ghost blocks (free, shared blueprint blocks) fade out and disappear this long after they are placed, unless their owner
 * places another block (ghost or real) touching the same connected structure, which restarts the clock for all of it.
 * They also disappear when their builder goes offline (see ONLINE_SECONDS), and do not come back when they return.
 */
export const GHOST_LIFETIME_SECONDS = 20 * 60;
/** Most ghost blocks one player can have alive at once, so a spammer cannot flood everyone's public view. */
export const MAX_LIVE_GHOSTS_PER_PLAYER = 10_000;

/** Highest stack level allowed; level 0 sits on the ground. */
export const MAX_BUILD_HEIGHT_CUBES = 100;

/** How far around the player cubes are loaded, in meters: far enough that the fog (300 m) mostly hides where they stop. */
export const CUBE_LOAD_RADIUS_METERS = 400;
/** Most cubes one GET /api/cubes returns (oldest first); a box with more comes in pages via `since`. */
export const MAX_CUBES_PER_RESPONSE = 5000;

/** Client polling intervals (no WebSockets on Vercel). */
export const CUBE_POLL_MILLISECONDS = 1500;
export const CHAT_POLL_MILLISECONDS = 1500;
export const EVENTS_POLL_MILLISECONDS = 30_000;

/**
 * UI hidden for now (code and API stay in place). Flip to true to bring a feature back. `events`: the whole event banner
 * (Rush Hour, Territory Wars, landmarks); `landmarks`: only the landmark cards; `names`: cube creator names and the profile button.
 */
export const FEATURES = { chat: false, events: false, landmarks: true, names: true } as const;

/** Inside an active landmark event's radius every cube costs this times its normal price (half price). */
export const LANDMARK_COST_MULTIPLIER = 0.5;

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

