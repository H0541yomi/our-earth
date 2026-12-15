/** Cubes: placing and deleting (grid snap, credit bank, and race safety), reading a map box, and stack tops for the map. */
import { isColorAvailable } from "../colors";
import { BLOCKS_FREE, MAX_BUILD_HEIGHT_CUBES, UNDO_SECONDS } from "../constants";
import { query } from "../db";
import { cellCenter, cellFor, cellKey } from "../grid";
import type { Actor } from "../session";
import type { CostResponse, Cube, CubesResponse, PlaceResponse, RemoveResponse, TeleportResponse, TopsResponse } from "../types";
import { creditsPerSecondFor, readCreditBank, refundCredits, spendCredits } from "./credits";
import { currentCooldownSeconds } from "./events";
import { listGhosts } from "./ghosts";
import { ApiFailure, isRecord, numberParam } from "./http";
import { ACTIVITY_TILE_DEGREES, DAILY_WINDOW_DAYS, HOURLY_WINDOW_HOURS, placementCost } from "./pricing";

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

/** Validates a POST /api/cubes (or /api/ghosts) body; throws 400 "invalid" (or "too_high") on bad input. */
export function parsePlaceRequest(body: unknown) {
  if (!isRecord(body)) throw new ApiFailure(400, "invalid", "body must be an object");
  const { latitude, longitude, level, colorIndex } = body;
  if (typeof latitude !== "number" || !Number.isFinite(latitude) || Math.abs(latitude) > 90) throw new ApiFailure(400, "invalid", "bad latitude");
  if (typeof longitude !== "number" || !Number.isFinite(longitude) || Math.abs(longitude) > 180) throw new ApiFailure(400, "invalid", "bad longitude");
  if (!Number.isInteger(colorIndex) || !isColorAvailable(colorIndex as number, Date.now())) throw new ApiFailure(400, "invalid", "That color is not available anymore");
  if (!Number.isInteger(level) || (level as number) < 0) throw new ApiFailure(400, "invalid", "bad level");
  if ((level as number) >= MAX_BUILD_HEIGHT_CUBES) throw new ApiFailure(400, "too_high", "level too high");
  return { latitude, longitude, level: level as number, colorIndex: colorIndex as number };
}

/** Returns the current earn rate: the default, or an active Rush Hour's faster one. */
async function currentCreditsPerSecond(): Promise<number> {
  return creditsPerSecondFor(await currentCooldownSeconds());
}

/**
 * Spends the price of one cube at a point for an actor and returns that price, or throws 429 "no_credits".
 * Callers must refundCredits with the returned price if the action it paid for does not happen.
 */
async function requireCredits(actorKey: string, latitude: number, longitude: number): Promise<number> {
  if (BLOCKS_FREE) return 0;
  const cost = await placementCost(latitude, longitude);
  if (await spendCredits(actorKey, cost, await currentCreditsPerSecond())) return cost;
  throw new ApiFailure(429, "no_credits", `not enough credits (this spot costs ${cost})`);
}

/** Handles GET /api/cost: the price of one cube at a point right now. */
export async function priceAt(search: URLSearchParams): Promise<CostResponse> {
  const latitude = numberParam(search, "latitude");
  const longitude = numberParam(search, "longitude");
  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) throw new ApiFailure(400, "invalid", "bad coordinates");
  return { cost: BLOCKS_FREE ? 0 : await placementCost(latitude, longitude) };
}

/**
 * Places one cube for an actor: validate, snap to the grid, spend the spot's price atomically, then insert
 * with a partial unique index guarding the cell. Refunds the credits if the cell was taken. Throws ApiFailure.
 */
export async function placeCube(actor: Actor, body: unknown): Promise<PlaceResponse> {
  const request = parsePlaceRequest(body);
  if (actor.isBanned) throw new ApiFailure(403, "banned", "you are banned");
  const { row, column } = cellFor(request.latitude, request.longitude);
  const key = cellKey(row, column, request.level);
  const center = cellCenter(row, column);
  const cost = await requireCredits(actor.key, center.latitude, center.longitude);
  let inserted: { id: number | string; placed_at: Date }[];
  try {
    inserted = await query(
      `insert into cubes (cell_key, "row", column_index, level, latitude, longitude, color_index, user_id, guest_token, paid_credits)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) on conflict (cell_key) where removed_at is null do nothing returning id, placed_at`,
      [key, row, column, request.level, center.latitude, center.longitude, request.colorIndex, actor.userId, actor.guestToken, cost],
    );
  } catch (error) {
    await refundCredits(actor.key, cost);
    throw error;
  }
  if (!inserted.length) {
    await refundCredits(actor.key, cost);
    throw new ApiFailure(409, "occupied", "that spot is taken");
  }
  const cube: Cube = {
    id: Number(inserted[0].id), row, column, level: request.level, latitude: center.latitude, longitude: center.longitude,
    colorIndex: request.colorIndex, creatorName: actor.displayName, placedAt: new Date(inserted[0].placed_at).toISOString(),
  };
  return { cube, ...(await readCreditBank(actor.key, await currentCreditsPerSecond())) };
}

/**
 * Deletes any live cube (anyone's) for the price of placing at its spot: spends the credits, then soft-deletes it, recording
 * who did it. Refunds and throws 404 "not_found" if the cube is already gone. Throws 400 "invalid" on a bad cubeId.
 * Undo: deleting your own most recently placed cube within UNDO_SECONDS is free and refunds what you paid for it then
 * (not today's price, so a price rise cannot be farmed).
 */
export async function removeCube(actor: Actor, body: unknown): Promise<RemoveResponse> {
  const cubeId = isRecord(body) ? body.cubeId : undefined;
  if (!Number.isInteger(cubeId) || (cubeId as number) <= 0) throw new ApiFailure(400, "invalid", "cubeId must be a positive integer");
  if (actor.isBanned) throw new ApiFailure(403, "banned", "you are banned");
  const found = await query<{ latitude: number; longitude: number; undo_refund: number | null }>(
    `select latitude, longitude,
       case when guest_token::text = $2 and placed_at > now() - make_interval(secs => ${UNDO_SECONDS})
         and not exists (select 1 from cubes later where later.guest_token = cubes.guest_token and later.id > cubes.id)
       then paid_credits end as undo_refund
     from cubes where id = $1 and removed_at is null`,
    [cubeId, actor.guestToken],
  );
  if (!found.length) throw new ApiFailure(404, "not_found", "that cube is already gone");
  const undoRefund = found[0].undo_refund === null ? null : Number(found[0].undo_refund);
  if (undoRefund !== null) {
    const undone = await query("update cubes set removed_at = now(), removed_by = $2 where id = $1 and removed_at is null returning id", [cubeId, actor.key]);
    if (!undone.length) throw new ApiFailure(404, "not_found", "that cube is already gone");
    await refundCredits(actor.key, undoRefund);
    return { cubeId: cubeId as number, refunded: undoRefund, ...(await readCreditBank(actor.key, await currentCreditsPerSecond())) };
  }
  const cost = await requireCredits(actor.key, found[0].latitude, found[0].longitude);
  let removed: unknown[];
  try {
    removed = await query("update cubes set removed_at = now(), removed_by = $2 where id = $1 and removed_at is null returning id", [cubeId, actor.key]);
  } catch (error) {
    await refundCredits(actor.key, cost);
    throw error;
  }
  if (!removed.length) {
    await refundCredits(actor.key, cost); // someone else removed it between the read and the update
    throw new ApiFailure(404, "not_found", "that cube is already gone");
  }
  return { cubeId: cubeId as number, refunded: 0, ...(await readCreditBank(actor.key, await currentCreditsPerSecond())) };
}

/**
 * Handles GET /api/teleport: a random live cube, or the busiest building spot. "Busiest" is the pricing tile with the most
 * distinct builders recently (6 hours, else 7 days), and the answer is its newest cube so the visitor lands on fresh work.
 * ponytail: builders stand in for players (there is no presence tracking); random is a full-table `order by random()`,
 * switch to `tablesample` if cubes grow past ~1M rows.
 */
export async function teleportTarget(search: URLSearchParams): Promise<TeleportResponse> {
  const kind = search.get("kind");
  if (kind !== "random" && kind !== "hotspot") throw new ApiFailure(400, "invalid", "kind must be random or hotspot");
  if (kind === "random") {
    const rows = await query<TeleportResponse>("select latitude, longitude from cubes where removed_at is null order by random() limit 1");
    if (rows.length) return { latitude: Number(rows[0].latitude), longitude: Number(rows[0].longitude) };
  } else {
    for (const hours of [HOURLY_WINDOW_HOURS, DAILY_WINDOW_DAYS * 24]) {
      const rows = await query<TeleportResponse>(
        `select (array_agg(latitude order by placed_at desc))[1] as latitude, (array_agg(longitude order by placed_at desc))[1] as longitude
         from cubes where placed_at > now() - make_interval(hours => $1) and removed_at is null
         group by floor(latitude / $2), floor(longitude / $2)
         order by count(distinct coalesce(user_id::text, guest_token::text)) desc, count(*) desc limit 1`,
        [hours, ACTIVITY_TILE_DEGREES],
      );
      if (rows.length) return { latitude: Number(rows[0].latitude), longitude: Number(rows[0].longitude) };
    }
  }
  throw new ApiFailure(404, "not_found", "nobody has built anything yet");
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

/**
 * Handles GET /api/cubes: live cubes in a small box, only newer than `since` when given, plus recently removed ids, plus
 * (with ghosts=1) live ghost blocks, details only above `ghostsSince` (`viewerKey` marks the viewer's own; null for a visitor without a cookie).
 */
export async function listCubes(search: URLSearchParams, viewerKey: string | null = null): Promise<CubesResponse> {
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
  const ghostsSince = Number(search.get("ghostsSince") ?? 0);
  if (!Number.isInteger(ghostsSince) || ghostsSince < 0) throw new ApiFailure(400, "invalid", "ghostsSince must be a non-negative integer");
  const ghosts = search.get("ghosts") === "1" ? await listGhosts({ south, west, north, east }, viewerKey) : undefined;
  return {
    cubes, latestId, removedIds: removed.map((row) => Number(row.id)),
    ...(ghosts && {
      ghosts: ghosts.filter((ghost) => ghost.id > ghostsSince),
      liveGhosts: ghosts.map((ghost): [number, number] => [ghost.id, Math.round(ghost.ageMilliseconds)]),
    }),
  };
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
