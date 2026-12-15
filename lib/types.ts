/**
 * The HTTP API contract between the browser and the route handlers in app/api.
 * Every response is JSON. Errors use ApiError with a non-2xx status.
 * Identity: no logins. An anonymous player cookie (with a random name) is issued on the first GET /api/me.
 */

/** One placed cube. latitude/longitude are the cell center from lib/grid.ts. */
export type Cube = {
  id: number;
  row: number;
  column: number;
  level: number;
  latitude: number;
  longitude: number;
  colorIndex: number;
  creatorName: string;
  placedAt: string;
};

/**
 * Credit bank: credits accrue continuously at `creditsPerSecond` up to `maxCredits`; placing or deleting a cube spends
 * that spot's cost. `credits` is the balance at the moment the server answered (fractional; show it floored).
 */
export type CreditBank = { credits: number; maxCredits: number; creditsPerSecond: number };

/** GET /api/me — my anonymous name and my credit bank. Sets the player cookie if missing. */
export type Me = CreditBank & { displayName: string };

/**
 * GET /api/cost?latitude=&longitude= — what one cube costs at a point right now: the location's base cost
 * (country and city population) times how busy its ~1 km area has been (blocks per day and per hour), capped at maxCredits.
 */
export type CostResponse = { cost: number };

/**
 * GET /api/teleport?kind=random|hotspot — a place worth visiting. random: a random live cube. hotspot: the latest cube
 * in the ~1 km tile where the most different players built in the last 6 hours (else the last 7 days).
 * 404 "not_found" when there are no cubes yet.
 */
export type TeleportResponse = { latitude: number; longitude: number };

/** Another player's ghost block: a free blueprint block that lives GHOST_LIFETIME_SECONDS. ageMilliseconds avoids clock skew. */
export type Ghost = {
  id: number; row: number; column: number; level: number; latitude: number; longitude: number; colorIndex: number; ageMilliseconds: number;
  creatorName: string;
  /** True for the viewer's own ghosts, so a reload gets them back. */
  mine: boolean;
};

/**
 * GET /api/cubes?south=&west=&north=&east=[&since=<id>][&ghosts=1]
 * Without `since`: every live cube in the box (max 5000). With `since`: only cubes with id > since.
 * removedIds: ids removed (by players or moderation) in the last 60 s when `since` is given (empty without `since`).
 * ghosts: with `ghosts=1`, every live ghost block in the box except the caller's own (absent otherwise).
 */
/**
 * With ghosts=1: `liveGhosts` is [id, ageMilliseconds] for every live ghost in the box (for ages and removals), and `ghosts`
 * has full details only for ids above `ghostsSince` (all of them without it), so polls stay small.
 */
export type CubesResponse = { cubes: Cube[]; latestId: number; removedIds: number[]; ghosts?: Ghost[]; liveGhosts?: [number, number][] };

/**
 * POST /api/ghosts with a PlaceRequest body: shares a free ghost block for GHOST_LIFETIME_SECONDS. Responds with its id;
 * 429 "rate_limited" past MAX_LIVE_GHOSTS_PER_PLAYER live ghosts.
 * POST /api/ghosts/remove { ghostId } removes one of the caller's own ghosts early; responds { ok: true } (also when already gone).
 * POST /api/ghosts/refresh { ghostIds } restarts the lifetime of the caller's own live ghosts among them; responds { ok: true }.
 */
export type GhostResponse = { id: number };
export type RemoveGhostRequest = { ghostId: number } | { all: true };
export type RefreshGhostsRequest = { ghostIds: number[] };

/**
 * GET /api/tops?south=&west=&north=&east= (box at most 0.05° per side) — for each grid cell, its highest live cube,
 * so the zoomed-in map can show the top of every stack. latitude/longitude are the cell center.
 */
export type CellTop = { row: number; column: number; level: number; latitude: number; longitude: number; colorIndex: number };
export type TopsResponse = { tops: CellTop[] };

/**
 * POST /api/cubes (and POST /api/ghosts) body. The server snaps latitude/longitude to the grid cell. Responds with PlaceResponse.
 * Cubes may float: there is no support rule (players build in the air against client-only ghost blocks).
 * "unsupported" is no longer returned.
 */
export type PlaceRequest = { latitude: number; longitude: number; level: number; colorIndex: number };
export type PlaceResponse = CreditBank & { cube: Cube };

/** POST /api/cubes/remove body: delete any live cube (anyone's) for the same cost as placing there. Responds with RemoveResponse; 404 "not_found" if already gone. */
export type RemoveRequest = { cubeId: number };
/** refunded: credits given back when the removal was an undo (your latest cube, within UNDO_SECONDS), else 0. */
export type RemoveResponse = CreditBank & { cubeId: number; refunded: number };

/**
 * POST /api/cubes/like { cubeId }: gives someone else's cube kudos (a "like"), once per player. If its builder is online
 * they get LIKE_REWARD_MULTIPLIER × the spot's current price (past the credit cap if need be). usedToday: the giver's kudos
 * so far today, this one included. 409 "conflict" if already liked, 400 for your own cube,
 * 429 "rate_limited" past LIKES_PER_DAY likes today (New York time). creditsAwarded is 0 when the builder is offline or
 * (with LIKE_SAME_NETWORK_CHECK on) on the liker's network.
 */
export type LikeRequest = { cubeId: number };
export type LikeResponse = { creditsAwarded: number; builderOnline: boolean; usedToday: number };

/** GET /api/chat[?since=<id>] → last 50 messages, or messages after `since`. POST /api/chat { body } → ChatMessage. */
export type ChatMessage = { id: number; displayName: string; isGuest: boolean; body: string; createdAt: string };
export type ChatResponse = { messages: ChatMessage[] };

/** One place search suggestion: its name, a "region, country" line, and where it is. */
export type Place = { name: string; detail: string; latitude: number; longitude: number };
/** GET /api/places?q= → up to 6 cities matching partly typed text, biggest first. */
export type PlacesResponse = { places: Place[] };

/** Events. */
/** cooldownSeconds: seconds to earn one base-cost cube's credits while the Rush Hour runs. */
export type RushHourRules = { cooldownSeconds: number };
export type TerritoryWarsRules = { name: string; south: number; west: number; north: number; east: number };
/** radiusMeters: cubes within this distance of the landmark cost LANDMARK_COST_MULTIPLIER times the normal price while it runs. */
export type LandmarkRules = { name: string; latitude: number; longitude: number; heading: number; radiusMeters: number };

export type GameEvent =
  | { id: string; type: "rush_hour"; title: string; startsAt: string; endsAt: string; rules: RushHourRules }
  | { id: string; type: "territory_wars"; title: string; startsAt: string; endsAt: string; rules: TerritoryWarsRules }
  | { id: string; type: "landmark_of_the_week"; title: string; startsAt: string; endsAt: string; rules: LandmarkRules };

export type LeaderboardEntry = { displayName: string; cubes: number };

/** GET /api/events → events active now or starting within 7 days, the current cooldown, and Territory Wars standings. */
export type EventsResponse = {
  events: GameEvent[];
  cooldownSeconds: number;
  leaderboards: { eventId: string; entries: LeaderboardEntry[] }[];
};

/** POST /api/reports body → { ok: true }. */
export type ReportRequest = { targetType: "cube" | "chat"; targetId: number; reason: string };

export type ApiErrorCode =
  | "no_credits"
  | "not_found"
  | "occupied"
  | "unsupported"
  | "too_high"
  | "banned"
  | "invalid"
  | "rate_limited"
  | "unauthorized"
  | "conflict"
  | "internal";

/** nextAllowedAt accompanies chat "rate_limited". */
export type ApiError = { error: string; code: ApiErrorCode; nextAllowedAt?: string };
