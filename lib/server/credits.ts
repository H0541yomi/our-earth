/**
 * Credit bank: credits accrue continuously up to MAX_CREDITS; placing or deleting a cube spends that spot's cost. Likes
 * can push a balance past MAX_CREDITS: it then stays there (accrual pauses) until spending brings it back under.
 */
import { BASE_PLACE_COST, MAX_CREDITS } from "../constants";
import { query } from "../db";
import type { CreditBank } from "../types";

/** Earn rate reported when the seconds-per-base-cost knob is 0 (dev): spends are free and the bank always reads full. */
const INSTANT_CREDITS_PER_SECOND = 1e9;

// Balance over the stored row (credit_banks.credits, credit_banks.updated_at). $2 = credits per second, $3 = MAX_CREDITS.
// Accrual stops at the cap but never pulls an overflowed balance down to it.
const AVAILABLE = `greatest(credit_banks.credits, least($3::double precision,
  credit_banks.credits + extract(epoch from now() - credit_banks.updated_at)::double precision * $2::double precision))`;

/** Converts "seconds to earn one base-cost cube" (the cooldown knob and Rush Hour rule) into credits per second. */
export function creditsPerSecondFor(secondsPerBaseCost: number): number {
  return secondsPerBaseCost > 0 ? BASE_PLACE_COST / secondsPerBaseCost : INSTANT_CREDITS_PER_SECOND;
}

/**
 * Spends `cost` credits for an actor in a single SQL statement, so two concurrent spends cannot overdraw the bank.
 * A missing row means a full bank. Returns false when the balance is below the cost.
 */
export async function spendCredits(actorKey: string, cost: number, creditsPerSecond: number): Promise<boolean> {
  if (creditsPerSecond >= INSTANT_CREDITS_PER_SECOND) return true;
  const rows = await query(
    `insert into credit_banks (actor_key, credits, updated_at) values ($1, $3::double precision - $4::double precision, now())
     on conflict (actor_key) do update set credits = ${AVAILABLE} - $4::double precision, updated_at = now()
     where ${AVAILABLE} >= $4::double precision returning credits`,
    [actorKey, creditsPerSecond, MAX_CREDITS, cost],
  );
  return rows.length > 0;
}

/**
 * Gives back credits spent moments ago on an action that did not happen. The spend just reset the row to the live
 * balance, so adding the amount back restores the balance exactly (overflow included).
 */
export async function refundCredits(actorKey: string, amount: number): Promise<void> {
  await query("update credit_banks set credits = credits + $2::double precision where actor_key = $1", [actorKey, amount]);
}

/** Adds credits on top of an actor's live balance, past MAX_CREDITS if need be (likes). A missing row means a full bank. */
export async function awardCredits(actorKey: string, amount: number, creditsPerSecond: number): Promise<void> {
  if (creditsPerSecond >= INSTANT_CREDITS_PER_SECOND) return;
  await query(
    `insert into credit_banks (actor_key, credits, updated_at) values ($1, $3::double precision + $4::double precision, now())
     on conflict (actor_key) do update set credits = ${AVAILABLE} + $4::double precision, updated_at = now()`,
    [actorKey, creditsPerSecond, MAX_CREDITS, amount],
  );
}

/** Reads an actor's current balance (stored credits plus what accrued since), for the API. */
export async function readCreditBank(actorKey: string, creditsPerSecond: number): Promise<CreditBank> {
  if (creditsPerSecond >= INSTANT_CREDITS_PER_SECOND) return { credits: MAX_CREDITS, maxCredits: MAX_CREDITS, creditsPerSecond };
  const rows = await query<{ credits: number }>(`select ${AVAILABLE} as credits from credit_banks where actor_key = $1`, [
    actorKey, creditsPerSecond, MAX_CREDITS,
  ]);
  return { credits: rows.length ? Number(rows[0].credits) : MAX_CREDITS, maxCredits: MAX_CREDITS, creditsPerSecond };
}
