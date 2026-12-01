/** Cubes: placing and deleting (grid snap, turn bank, and race safety), reading a map box, and stack tops for the map. */
import { MAX_BUILD_HEIGHT_CUBES, PALETTE } from "../constants";
import { query } from "../db";
import { cellCenter, cellFor, cellKey } from "../grid";
import type { Actor } from "../session";
import type { Cube, CubesResponse, PlaceResponse, RemoveResponse, TopsResponse } from "../types";
import { currentCooldownSeconds } from "./events";
import { ApiFailure, isRecord, numberParam } from "./http";
import { readTurnBank, refundTurn, spendTurn } from "./turns";

const MAX_BOX_SPAN_DEGREES = 0.05;
const MAX_CUBES_PER_RESPONSE = 5000;
const MAX_TOPS = 20_000;
const REMOVED_WINDOW_SECONDS = 60;

type CubeRow = {
  id: number | string; row: number | string; column_index: number | string; level: number; latitude: number; longitude: number;
  color_index: number; creator_name: string; placed_at: Date;
};

const CUBE_SELECT = `select c.id, c."row", c.column_index, c.level, c.latitude, c.longitude, c.color_index,
  coalesce(u.display_name, g.display_name) as creator_name, c.placed_at
  from cubes c left join users u on u.id = c.user_id left join guests g on g.token = c.guest_token`;

/** Converts a database cube row to the API shape (bigint columns arrive as bigint or string depending on driver). */
function toCube(row: CubeRow): Cube {
  return {
    id: Number(row.id), row: Number(row.row), column: Number(row.column_index), level: Number(row.level),
    latitude: row.latitude, longitude: row.longitude, colorIndex: Number(row.color_index),
    creatorName: row.creator_name, placedAt: new Date(row.placed_at).toISOString(),
  };
}

/** Validates a POST /api/cubes body; throws 400 "invalid" (or "too_high") on bad input. */
function parsePlaceRequest(body: unknown) {
  if (!isRecord(body)) throw new ApiFailure(400, "invalid", "body must be an object");
  const { latitude, longitude, level, colorIndex } = body;
  if (typeof latitude !== "number" || !Number.isFinite(latitude) || Math.abs(latitude) > 90) throw new ApiFailure(400, "invalid", "bad latitude");
  if (typeof longitude !== "number" || !Number.isFinite(longitude) || Math.abs(longitude) > 180) throw new ApiFailure(400, "invalid", "bad longitude");
  if (!Number.isInteger(colorIndex) || (colorIndex as number) < 0 || (colorIndex as number) >= PALETTE.length) throw new ApiFailure(400, "invalid", "bad colorIndex");
  if (!Number.isInteger(level) || (level as number) < 0) throw new ApiFailure(400, "invalid", "bad level");
  if ((level as number) >= MAX_BUILD_HEIGHT_CUBES) throw new ApiFailure(400, "too_high", "level too high");
  return { latitude, longitude, level: level as number, colorIndex: colorIndex as number };
}

/**
 * Spends one turn for an actor (using the current cooldown) or throws 429 "no_turns" with when the next turn arrives.
 * Callers must refundTurn if the action it paid for does not happen.
 */
async function requireTurn(actorKey: string): Promise<void> {
  const cooldownSeconds = await currentCooldownSeconds();
  if (await spendTurn(actorKey, cooldownSeconds)) return;
  const bank = await readTurnBank(actorKey, cooldownSeconds);
  throw new ApiFailure(429, "no_turns", "no turns left", bank.nextTurnAt ?? undefined);
}

/**
 * Places one cube for an actor: validate, snap to the grid, spend a turn atomically, then insert
 * with a partial unique index guarding the cell. Refunds the turn if the cell was taken. Throws ApiFailure.
 */
export async function placeCube(actor: Actor, body: unknown): Promise<PlaceResponse> {
  const request = parsePlaceRequest(body);
  if (actor.isBanned) throw new ApiFailure(403, "banned", "you are banned");
  const { row, column } = cellFor(request.latitude, request.longitude);
  const key = cellKey(row, column, request.level);
  await requireTurn(actor.key);
  const center = cellCenter(row, column);
  let inserted: { id: number | string; placed_at: Date }[];
  try {
    inserted = await query(
      `insert into cubes (cell_key, "row", column_index, level, latitude, longitude, color_index, user_id, guest_token)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9) on conflict (cell_key) where removed_at is null do nothing returning id, placed_at`,
      [key, row, column, request.level, center.latitude, center.longitude, request.colorIndex, actor.userId, actor.guestToken],
    );
  } catch (error) {
    await refundTurn(actor.key);
    throw error;
  }
  if (!inserted.length) {
    await refundTurn(actor.key);
    throw new ApiFailure(409, "occupied", "that spot is taken");
  }
  const cube: Cube = {
    id: Number(inserted[0].id), row, column, level: request.level, latitude: center.latitude, longitude: center.longitude,
    colorIndex: request.colorIndex, creatorName: actor.displayName, placedAt: new Date(inserted[0].placed_at).toISOString(),
  };
  return { cube, ...(await readTurnBank(actor.key, await currentCooldownSeconds())) };
}

/**
 * Deletes any live cube (anyone's) for one turn: spends the turn, then soft-deletes it, recording who did it. Refunds the turn
 * and throws 404 "not_found" if the cube is already gone. Throws 400 "invalid" on a bad cubeId.
 */
export async function removeCube(actor: Actor, body: unknown): Promise<RemoveResponse> {
  const cubeId = isRecord(body) ? body.cubeId : undefined;
  if (!Number.isInteger(cubeId) || (cubeId as number) <= 0) throw new ApiFailure(400, "invalid", "cubeId must be a positive integer");
  if (actor.isBanned) throw new ApiFailure(403, "banned", "you are banned");
  await requireTurn(actor.key);
  let removed: unknown[];
  try {
    removed = await query("update cubes set removed_at = now(), removed_by = $2 where id = $1 and removed_at is null returning id", [cubeId, actor.key]);
  } catch (error) {
    await refundTurn(actor.key);
    throw error;
  }
  if (!removed.length) {
    await refundTurn(actor.key);
    throw new ApiFailure(404, "not_found", "that cube is already gone");
  }
  return { cubeId: cubeId as number, ...(await readTurnBank(actor.key, await currentCooldownSeconds())) };
}

/** Parses south/west/north/east query params into an ordered box no larger than maxSpan degrees per side. ponytail: no antimeridian wrap. */
export function parseBox(search: URLSearchParams, maxSpan = Infinity) {
  const south = numberParam(search, "south");
  const west = numberParam(search, "west");
  const north = numberParam(search, "north");
  const east = numberParam(search, "east");
  if (south >= north || west >= east) throw new ApiFailure(400, "invalid", "box must have south < north and west < east");
  if (north - south > maxSpan + 1e-9 || east - west > maxSpan + 1e-9) throw new ApiFailure(400, "invalid", `box larger than ${maxSpan} degrees`);
  return { south, west, north, east };
}

/** Handles GET /api/cubes: live cubes in a small box, only newer than `since` when given, plus recently removed ids. */
export async function listCubes(search: URLSearchParams): Promise<CubesResponse> {
  const { south, west, north, east } = parseBox(search, MAX_BOX_SPAN_DEGREES);
  const sinceText = search.get("since");
  const since = sinceText === null ? null : Number(sinceText);
  if (since !== null && (!Number.isInteger(since) || since < 0)) throw new ApiFailure(400, "invalid", "since must be a non-negative integer");
  const rows = await query<CubeRow>(
    `${CUBE_SELECT} where c.removed_at is null and c.latitude between $1 and $3 and c.longitude between $2 and $4 and c.id > $5
     order by c.id limit ${MAX_CUBES_PER_RESPONSE}`,
    [south, west, north, east, since ?? 0],
  );
  const cubes = rows.map(toCube);
  // ponytail: cursor is the highest id seen; a cube whose id was allocated earlier but committed later can be missed until a full reload.
  const latestId = cubes.length ? cubes[cubes.length - 1].id : since ?? Number((await query<{ id: number }>("select coalesce(max(id), 0) as id from cubes"))[0].id);
  const removed =
    since === null
      ? []
      : await query<{ id: number | string }>(
          `select id from cubes where removed_at > now() - make_interval(secs => ${REMOVED_WINDOW_SECONDS})
           and latitude between $1 and $3 and longitude between $2 and $4`,
          [south, west, north, east],
        );
  return { cubes, latestId, removedIds: removed.map((row) => Number(row.id)) };
}

/** Handles GET /api/tops: the highest live cube of every grid cell in a small box, for the zoomed-in map view. */
export async function listTops(search: URLSearchParams): Promise<TopsResponse> {
  const { south, west, north, east } = parseBox(search, MAX_BOX_SPAN_DEGREES);
  const rows = await query<{ row: number | string; column_index: number | string; level: number; color_index: number; latitude: number; longitude: number }>(
    `select distinct on (row, column_index) row, column_index, level, color_index, latitude, longitude
     from cubes where removed_at is null and latitude between $1 and $3 and longitude between $2 and $4
     order by row, column_index, level desc limit ${MAX_TOPS}`,
    [south, west, north, east],
  );
  return {
    tops: rows.map((row) => ({
      row: Number(row.row),
      column: Number(row.column_index),
      level: Number(row.level),
      latitude: Number(row.latitude),
      longitude: Number(row.longitude),
      colorIndex: Number(row.color_index),
    })),
  };
}
