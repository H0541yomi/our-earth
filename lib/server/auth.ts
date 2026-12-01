/** The Me payload for the anonymous player. */
import type { Actor } from "../session";
import type { Me } from "../types";
import { currentCooldownSeconds } from "./events";
import { readTurnBank } from "./turns";

/** Builds the GET /api/me payload for an actor: their anonymous name and turn bank (turns, max, next turn, cooldown). */
export async function buildMe(actor: Actor): Promise<Me> {
  return {
    displayName: actor.displayName,
    ...(await readTurnBank(actor.key, await currentCooldownSeconds())),
  };
}
