/**
 * Likes, shown to players as "kudos": one per player per cube and LIKES_PER_DAY per player per New York day; a like pays
 * the builder, if they are online, LIKE_REWARD_MULTIPLIER × the spot's current price.
 */
import { LIKE_REWARD_MULTIPLIER, LIKE_SAME_NETWORK_CHECK, LIKES_PER_DAY, ONLINE_SECONDS } from "../constants";
import { query } from "../db";
import type { Actor } from "../session";
import type { LikeResponse } from "../types";
import { awardCredits, creditsPerSecondFor } from "./credits";
import { currentCooldownSeconds } from "./events";
import { ApiFailure, isRecord } from "./http";
import { placementCost } from "./pricing";

/**
 * Likes a live cube for an actor. Refuses your own cube (400 "invalid"), a second like (409 "conflict"), a like past
 * today's LIKES_PER_DAY (429 "rate_limited"), a missing cube (404) and banned players (403). The reward is priced at the moment of the like, so it follows the area's price over time.
 * With LIKE_SAME_NETWORK_CHECK on, a like from the builder's last-seen network counts but pays nothing (creditsAwarded 0).
 */
export async function likeCube(actor: Actor, body: unknown): Promise<LikeResponse> {
  const cubeId = isRecord(body) ? body.cubeId : undefined;
  if (!Number.isInteger(cubeId) || (cubeId as number) <= 0) throw new ApiFailure(400, "invalid", "cubeId must be a positive integer");
  if (actor.isBanned) throw new ApiFailure(403, "banned", "you are banned");
  const found = await query<{ latitude: number; longitude: number; builder_key: string | null; online: boolean; builder_network: string | null }>(
    `select c.latitude, c.longitude, 'g:' || c.guest_token::text as builder_key, g.network as builder_network,
       coalesce(g.last_seen_at > now() - make_interval(secs => ${ONLINE_SECONDS}), false) as online
     from cubes c left join guests g on g.token = c.guest_token where c.id = $1 and c.removed_at is null`,
    [cubeId],
  );
  if (!found.length) throw new ApiFailure(404, "not_found", "that cube is already gone");
  const { latitude, longitude, builder_key: builderKey, online } = found[0];
  if (builderKey === actor.key) throw new ApiFailure(400, "invalid", "You can't give your own cube kudos");
  const already = await query("select 1 from cube_likes where cube_id = $1 and actor_key = $2", [cubeId, actor.key]);
  if (already.length) throw new ApiFailure(409, "conflict", "You already gave this cube kudos");
  // ponytail: count-then-insert in one statement; two simultaneous likes can overshoot the daily cap by one.
  const todayStart = "(date_trunc('day', now() at time zone 'America/New_York') at time zone 'America/New_York')";
  const inserted = await query(
    `insert into cube_likes (cube_id, actor_key) select $1, $2
     where (select count(*) from cube_likes where actor_key = $2 and created_at >= ${todayStart}) < $3
     on conflict do nothing returning cube_id`,
    [cubeId, actor.key, LIKES_PER_DAY],
  );
  if (!inserted.length) throw new ApiFailure(429, "rate_limited", `You've used all ${LIKES_PER_DAY} kudos for today`);
  const used = await query<{ count: number }>(
    `select count(*)::int as count from cube_likes where actor_key = $1 and created_at >= ${todayStart}`,
    [actor.key],
  );
  const usedToday = Math.min(LIKES_PER_DAY, Number(used[0].count));
  const sameNetwork = actor.network !== null && actor.network === found[0].builder_network;
  if (!online || !builderKey) return { creditsAwarded: 0, builderOnline: false, usedToday };
  if (LIKE_SAME_NETWORK_CHECK && sameNetwork) return { creditsAwarded: 0, builderOnline: true, usedToday };
  const creditsAwarded = LIKE_REWARD_MULTIPLIER * (await placementCost(latitude, longitude));
  await awardCredits(builderKey, creditsAwarded, creditsPerSecondFor(await currentCooldownSeconds()));
  return { creditsAwarded, builderOnline: true, usedToday };
}
