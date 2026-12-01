/** Turn bank: every placement or deletion spends one turn; turns regenerate lazily, one per cooldown, up to MAX_TURNS. */
import { MAX_TURNS } from "../constants";
import { query } from "../db";
import type { TurnBank } from "../types";

// SQL pieces over the stored row (turn_banks.turns, turn_banks.updated_at). $2 = cooldown seconds, $3 = MAX_TURNS.
// A missing row means a full bank. With cooldown <= 0 the bank is always full.
const GAINED = "floor(extract(epoch from now() - turn_banks.updated_at)::double precision / nullif($2::double precision, 0))";
const AVAILABLE = `case when $2::double precision <= 0 then $3::int else least($3::int, turn_banks.turns + ${GAINED}::int) end`;
// Keep fractional progress: advance updated_at by whole turns gained, unless the bank is capped (then restart the clock).
const NEXT_UPDATED_AT = `case when $2::double precision <= 0 or turn_banks.turns + ${GAINED} >= $3::int then now()
  else turn_banks.updated_at + make_interval(secs => ${GAINED} * $2::double precision) end`;

/**
 * Spends one turn for an actor in a single SQL statement, so two concurrent spends with one turn left cannot both win.
 * Returns false when the bank is empty.
 */
export async function spendTurn(actorKey: string, cooldownSeconds: number): Promise<boolean> {
  const rows = await query(
    `insert into turn_banks (actor_key, turns, updated_at) values ($1, $3::int - 1, now())
     on conflict (actor_key) do update set turns = ${AVAILABLE} - 1, updated_at = ${NEXT_UPDATED_AT}
     where ${AVAILABLE} >= 1 returning turns`,
    [actorKey, cooldownSeconds, MAX_TURNS],
  );
  return rows.length > 0;
}

/**
 * Gives back one turn spent on an action that did not happen, never above MAX_TURNS. A missing row is already full.
 * ponytail: adds to the stored count, so lazily earned turns not yet written are untouched (never lost, never double-counted).
 */
export async function refundTurn(actorKey: string): Promise<void> {
  await query("update turn_banks set turns = least($2::int, turns + 1) where actor_key = $1", [actorKey, MAX_TURNS]);
}

/** Reads an actor's current bank: lazily regenerated turns, and when the next turn arrives (null when full or cooldown is 0). */
export async function readTurnBank(actorKey: string, cooldownSeconds: number): Promise<TurnBank> {
  const rows = await query<{ turns: number; updated_at: Date; now: Date }>("select turns, updated_at, now() as now from turn_banks where actor_key = $1", [actorKey]);
  const bank = { maxTurns: MAX_TURNS, cooldownSeconds };
  if (!rows.length || cooldownSeconds <= 0) return { ...bank, turns: MAX_TURNS, nextTurnAt: null };
  const updatedAt = new Date(rows[0].updated_at).getTime();
  const gained = Math.floor((new Date(rows[0].now).getTime() - updatedAt) / (cooldownSeconds * 1000));
  const turns = Math.min(MAX_TURNS, Number(rows[0].turns) + gained);
  const nextTurnAt = turns >= MAX_TURNS ? null : new Date(updatedAt + (gained + 1) * cooldownSeconds * 1000).toISOString();
  return { ...bank, turns, nextTurnAt };
}
