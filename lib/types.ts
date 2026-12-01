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
 * Turn bank: every placement or deletion spends 1 turn; 1 turn is earned every `cooldownSeconds`, up to `maxTurns`.
 * nextTurnAt is when the next turn arrives (null when the bank is full or the cooldown is 0).
 */
export type TurnBank = { turns: number; maxTurns: number; nextTurnAt: string | null; cooldownSeconds: number };

/** GET /api/me — my anonymous name and how many turns I have. Sets the player cookie if missing. */
export type Me = TurnBank & { displayName: string };

/**
 * GET /api/cubes?south=&west=&north=&east=[&since=<id>]
 * Without `since`: every live cube in the box (max 5000). With `since`: only cubes with id > since.
 * removedIds: ids removed (by players or moderation) in the last 60 s when `since` is given (empty without `since`).
 */
export type CubesResponse = { cubes: Cube[]; latestId: number; removedIds: number[] };

/**
 * GET /api/tops?south=&west=&north=&east= (box at most 0.05° per side) — for each grid cell, its highest live cube,
 * so the zoomed-in map can show the top of every stack. latitude/longitude are the cell center.
 */
export type CellTop = { row: number; column: number; level: number; latitude: number; longitude: number; colorIndex: number };
export type TopsResponse = { tops: CellTop[] };

/**
 * POST /api/cubes body. The server snaps latitude/longitude to the grid cell. Responds with PlaceResponse.
 * Cubes may float: there is no support rule (players build in the air against client-only ghost blocks).
 * "unsupported" is no longer returned.
 */
export type PlaceRequest = { latitude: number; longitude: number; level: number; colorIndex: number };
export type PlaceResponse = TurnBank & { cube: Cube };

/** POST /api/cubes/remove body: delete any live cube (anyone's) for 1 turn. Responds with RemoveResponse; 404 "not_found" if already gone. */
export type RemoveRequest = { cubeId: number };
export type RemoveResponse = TurnBank & { cubeId: number };

/** GET /api/chat[?since=<id>] → last 50 messages, or messages after `since`. POST /api/chat { body } → ChatMessage. */
export type ChatMessage = { id: number; displayName: string; isGuest: boolean; body: string; createdAt: string };
export type ChatResponse = { messages: ChatMessage[] };

/** Events. */
export type RushHourRules = { cooldownSeconds: number };
export type TerritoryWarsRules = { name: string; south: number; west: number; north: number; east: number };
export type LandmarkRules = { name: string; latitude: number; longitude: number; heading: number };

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
  | "no_turns"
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

/** nextTurnAt accompanies "no_turns"; nextAllowedAt accompanies chat "rate_limited". */
export type ApiError = { error: string; code: ApiErrorCode; nextTurnAt?: string; nextAllowedAt?: string };
