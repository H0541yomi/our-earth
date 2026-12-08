/** The Me payload for the anonymous player, and changing their name. */
import { query } from "../db";
import type { Actor } from "../session";
import type { Me } from "../types";
import { maskProfanity } from "./chat";
import { creditsPerSecondFor, readCreditBank } from "./credits";
import { currentCooldownSeconds } from "./events";
import { ApiFailure, isRecord } from "./http";

/** Names are 3-20 letters, digits, spaces, dots, dashes or underscores. */
const NAME_PATTERN = /^[\p{L}\p{N} ._-]{3,20}$/u;

/** Builds the GET /api/me payload for an actor: their anonymous name and credit bank (balance, cap, earn rate). */
export async function buildMe(actor: Actor): Promise<Me> {
  return {
    displayName: actor.displayName,
    ...(await readCreditBank(actor.key, creditsPerSecondFor(await currentCooldownSeconds()))),
  };
}

/**
 * Sets the caller's display name (POST /api/me { displayName }). Every cube they ever placed shows the new name, since
 * cubes look the name up. Throws 400 "invalid" for a name outside NAME_PATTERN or one the profanity mask would change.
 */
export async function setDisplayName(actor: Actor, body: unknown): Promise<Me> {
  const raw = isRecord(body) && typeof body.displayName === "string" ? body.displayName : "";
  const displayName = raw.trim().replace(/\s+/g, " ");
  if (!NAME_PATTERN.test(displayName)) throw new ApiFailure(400, "invalid", "Names are 3-20 letters, numbers, spaces, . _ or -");
  if (maskProfanity(displayName) !== displayName) throw new ApiFailure(400, "invalid", "Pick a different name");
  if (!actor.guestToken) throw new ApiFailure(401, "unauthorized", "no player cookie");
  await query("update guests set display_name = $2, name_chosen = true where token = $1", [actor.guestToken, displayName]);
  return buildMe({ ...actor, displayName });
}
