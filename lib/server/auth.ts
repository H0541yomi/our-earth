/** The Me payload for the anonymous player. */
import type { Actor } from "../session";
import type { Me } from "../types";
import { creditsPerSecondFor, readCreditBank } from "./credits";
import { currentCooldownSeconds } from "./events";

/** Builds the GET /api/me payload for an actor: their anonymous name and credit bank (balance, cap, earn rate). */
export async function buildMe(actor: Actor): Promise<Me> {
  return {
    displayName: actor.displayName,
    ...(await readCreditBank(actor.key, creditsPerSecondFor(await currentCooldownSeconds()))),
  };
}
