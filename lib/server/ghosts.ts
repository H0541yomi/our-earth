/**
 * Ghost blocks: free blueprint blocks shared with other players for GHOST_LIFETIME_SECONDS, then gone. A row's created_at
 * is when its lifetime last (re)started: placing it, or its owner building onto the same structure.
 */
import { GHOST_LIFETIME_SECONDS, MAX_LIVE_GHOSTS_PER_PLAYER, ONLINE_SECONDS } from "../constants";
import { query } from "../db";
import { cellCenter, cellFor } from "../grid";
import type { Actor } from "../session";
import type { Ghost, GhostResponse } from "../types";
import { parsePlaceRequest } from "./cubes";
import { ApiFailure, isRecord } from "./http";

/** Twice MAX_LIVE_GHOSTS_PER_PLAYER, so one player's full structure always fits with room for others'. */
const MAX_GHOSTS_PER_RESPONSE = 2 * MAX_LIVE_GHOSTS_PER_PLAYER;
/** Ghost rows older than this are deleted on the next insert; only the last GHOST_LIFETIME_SECONDS are ever read. */
const SWEEP_AFTER_SECONDS = GHOST_LIFETIME_SECONDS + 60;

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

/**
 * Removes one of the actor's own ghosts early (`{ ghostId }`), or all of them (`{ all: true }`), so public viewers see
 * them go. Someone else's or an expired ghost is a no-op.
 */
export async function removeGhost(actor: Actor, body: unknown): Promise<{ ok: true }> {
  if (isRecord(body) && body.all === true) {
    await query("delete from ghosts where actor_key = $1", [actor.key]);
    return { ok: true };
  }
  const ghostId = isRecord(body) ? body.ghostId : undefined;
  if (!Number.isInteger(ghostId) || (ghostId as number) <= 0) throw new ApiFailure(400, "invalid", "ghostId must be a positive integer");
  await query("delete from ghosts where id = $1 and actor_key = $2", [ghostId, actor.key]);
  return { ok: true };
}

/**
 * Restarts the lifetime of some of the actor's live ghosts (the client found them in the structure it just built onto).
 * Ids that are someone else's, expired or unknown are skipped, so a player can only keep their own ghosts alive. Throws ApiFailure.
 */
export async function refreshGhosts(actor: Actor, body: unknown): Promise<{ ok: true }> {
  const ghostIds = isRecord(body) ? body.ghostIds : undefined;
  const valid = Array.isArray(ghostIds) && ghostIds.length <= MAX_LIVE_GHOSTS_PER_PLAYER && ghostIds.every((id) => Number.isInteger(id) && id > 0);
  if (!valid) throw new ApiFailure(400, "invalid", `ghostIds must be at most ${MAX_LIVE_GHOSTS_PER_PLAYER} positive integers`);
  await query(
    `update ghosts set created_at = now()
     where actor_key = $1 and id = any($2::bigint[]) and created_at > now() - make_interval(secs => ${GHOST_LIFETIME_SECONDS})`,
    [actor.key, ghostIds],
  );
  return { ok: true };
}

/**
 * Returns live ghosts inside a box with their builder's name and whether they are the viewer's own. Ghosts of builders
 * who are offline are left out (and deleted when that builder comes back, see ensureGuest).
 */
export async function listGhosts(box: { south: number; west: number; north: number; east: number }, viewerKey: string | null): Promise<Ghost[]> {
  const rows = await query<{
    id: number | string; row: number | string; column_index: number | string; level: number; latitude: number; longitude: number;
    color_index: number; age_milliseconds: number; creator_name: string | null; mine: boolean;
  }>(
    `select gh.id, gh."row", gh.column_index, gh.level, gh.latitude, gh.longitude, gh.color_index,
       extract(epoch from now() - gh.created_at)::double precision * 1000 as age_milliseconds, g.display_name as creator_name,
       gh.actor_key is not distinct from $5 as mine
     from ghosts gh join guests g on gh.actor_key = 'g:' || g.token::text
     where gh.created_at > now() - make_interval(secs => ${GHOST_LIFETIME_SECONDS})
       and g.last_seen_at > now() - make_interval(secs => ${ONLINE_SECONDS})
       and gh.latitude between $1 and $3 and gh.longitude between $2 and $4
     order by gh.id limit ${MAX_GHOSTS_PER_RESPONSE}`,
    [box.south, box.west, box.north, box.east, viewerKey],
  );
  return rows.map((row) => ({
    id: Number(row.id), row: Number(row.row), column: Number(row.column_index), level: Number(row.level),
    latitude: Number(row.latitude), longitude: Number(row.longitude), colorIndex: Number(row.color_index),
    ageMilliseconds: Number(row.age_milliseconds), creatorName: row.creator_name ?? "Guest", mine: Boolean(row.mine),
  }));
}
