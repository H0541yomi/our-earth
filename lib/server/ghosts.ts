/** Ghost blocks: free blueprint blocks shared with other players for GHOST_LIFETIME_SECONDS, then gone. */
import { GHOST_LIFETIME_SECONDS, MAX_LIVE_GHOSTS_PER_PLAYER } from "../constants";
import { query } from "../db";
import { cellCenter, cellFor } from "../grid";
import type { Actor } from "../session";
import type { Ghost, GhostResponse } from "../types";
import { parsePlaceRequest } from "./cubes";
import { ApiFailure, isRecord } from "./http";

const MAX_GHOSTS_PER_RESPONSE = 2000;
/** Ghost rows older than this are deleted on the next insert; only the last GHOST_LIFETIME_SECONDS are ever read. */
const SWEEP_AFTER_SECONDS = 60;

/**
 * Shares one ghost block for an actor: validate like a cube, snap to the grid, insert unless the actor already has
 * MAX_LIVE_GHOSTS_PER_PLAYER live ghosts (429 "rate_limited"). Also sweeps long-expired rows. Throws ApiFailure.
 */
export async function placeGhost(actor: Actor, body: unknown): Promise<GhostResponse> {
  const request = parsePlaceRequest(body);
  if (actor.isBanned) throw new ApiFailure(403, "banned", "you are banned");
  const { row, column } = cellFor(request.latitude, request.longitude);
  const center = cellCenter(row, column);
  await query(`delete from ghosts where created_at < now() - make_interval(secs => ${SWEEP_AFTER_SECONDS})`);
  // ponytail: count-then-insert in one statement; two concurrent inserts can overshoot the cap by one, which is harmless.
  const rows = await query<{ id: number | string }>(
    `insert into ghosts (actor_key, "row", column_index, level, latitude, longitude, color_index)
     select $1, $2, $3, $4, $5, $6, $7
     where (select count(*) from ghosts where actor_key = $1 and created_at > now() - make_interval(secs => ${GHOST_LIFETIME_SECONDS})) < $8
     returning id`,
    [actor.key, row, column, request.level, center.latitude, center.longitude, request.colorIndex, MAX_LIVE_GHOSTS_PER_PLAYER],
  );
  if (!rows.length) throw new ApiFailure(429, "rate_limited", "too many ghost blocks at once");
  return { id: Number(rows[0].id) };
}

/** Removes one of the actor's own ghosts early, so public viewers see it go. Someone else's or an expired ghost is a no-op. */
export async function removeGhost(actor: Actor, body: unknown): Promise<{ ok: true }> {
  const ghostId = isRecord(body) ? body.ghostId : undefined;
  if (!Number.isInteger(ghostId) || (ghostId as number) <= 0) throw new ApiFailure(400, "invalid", "ghostId must be a positive integer");
  await query("delete from ghosts where id = $1 and actor_key = $2", [ghostId, actor.key]);
  return { ok: true };
}

/** Returns live ghosts inside a box, leaving out the viewer's own (the viewer already has those locally). */
export async function listGhosts(box: { south: number; west: number; north: number; east: number }, viewerKey: string | null): Promise<Ghost[]> {
  const rows = await query<{
    id: number | string; row: number | string; column_index: number | string; level: number; latitude: number; longitude: number;
    color_index: number; age_milliseconds: number;
  }>(
    `select id, "row", column_index, level, latitude, longitude, color_index,
       extract(epoch from now() - created_at)::double precision * 1000 as age_milliseconds
     from ghosts where created_at > now() - make_interval(secs => ${GHOST_LIFETIME_SECONDS})
       and latitude between $1 and $3 and longitude between $2 and $4 and actor_key is distinct from $5
     order by id limit ${MAX_GHOSTS_PER_RESPONSE}`,
    [box.south, box.west, box.north, box.east, viewerKey],
  );
  return rows.map((row) => ({
    id: Number(row.id), row: Number(row.row), column: Number(row.column_index), level: Number(row.level),
    latitude: Number(row.latitude), longitude: Number(row.longitude), colorIndex: Number(row.color_index),
    ageMilliseconds: Number(row.age_milliseconds),
  }));
}
