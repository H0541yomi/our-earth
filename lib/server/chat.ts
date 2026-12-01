/** Global chat: reading recent messages and posting with trimming, length limit, profanity mask, and per-actor rate limit. */
import { CHAT_MAX_LENGTH, CHAT_MIN_INTERVAL_SECONDS_GUEST, CHAT_MIN_INTERVAL_SECONDS_USER } from "../constants";
import { query } from "../db";
import type { Actor } from "../session";
import type { ChatMessage, ChatResponse } from "../types";
import { ApiFailure, isRecord } from "./http";

const PROFANITY = /fuck|shit|bitch|cunt|nigger|faggot|asshole/gi;
const CHAT_PAGE_SIZE = 50;

type ChatRow = { id: number | string; display_name: string; is_guest: boolean; body: string; created_at: Date };

type Claim = { ok: true; nextAllowedAt: string; previous: Date | null } | { ok: false; nextAllowedAt: string };

/**
 * Atomically reserves an actor's next action slot (used for the chat rate limit). One upsert that only
 * succeeds when the old slot has passed, so two concurrent calls can never both win. Returns the old value for rollback.
 */
async function claimCooldown(actorKey: string, seconds: number): Promise<Claim> {
  const before = await query<{ next_allowed_at: Date }>("select next_allowed_at from cooldowns where actor_key = $1", [actorKey]);
  const claimed = await query<{ next_allowed_at: Date }>(
    `insert into cooldowns (actor_key, next_allowed_at) values ($1, now() + make_interval(secs => $2::double precision))
     on conflict (actor_key) do update set next_allowed_at = excluded.next_allowed_at
     where cooldowns.next_allowed_at <= now() returning next_allowed_at`,
    [actorKey, seconds],
  );
  if (claimed.length) return { ok: true, nextAllowedAt: new Date(claimed[0].next_allowed_at).toISOString(), previous: before[0]?.next_allowed_at ?? null };
  const current = await query<{ next_allowed_at: Date }>("select next_allowed_at from cooldowns where actor_key = $1", [actorKey]);
  return { ok: false, nextAllowedAt: new Date(current[0].next_allowed_at).toISOString() };
}

/** Puts a claimed cooldown back to its previous value (or removes it) when the action it paid for did not happen. */
async function releaseCooldown(actorKey: string, previous: Date | null): Promise<void> {
  if (previous) await query("update cooldowns set next_allowed_at = $2 where actor_key = $1", [actorKey, previous]);
  else await query("delete from cooldowns where actor_key = $1", [actorKey]);
}

/** Replaces each word in a tiny blocklist with asterisks of the same length. ponytail: substring match, no leetspeak handling. */
export function maskProfanity(text: string): string {
  return text.replace(PROFANITY, (match) => "*".repeat(match.length));
}

/** Converts a database chat row to the API shape. */
function toMessage(row: ChatRow): ChatMessage {
  return { id: Number(row.id), displayName: row.display_name, isGuest: row.is_guest, body: row.body, createdAt: new Date(row.created_at).toISOString() };
}

/** Handles GET /api/chat: the last 50 messages, or up to 50 messages newer than `since`, oldest first. */
export async function listChat(search: URLSearchParams): Promise<ChatResponse> {
  const sinceText = search.get("since");
  const columns = "id, display_name, is_guest, body, created_at";
  if (sinceText === null) {
    const rows = await query<ChatRow>(
      `select * from (select ${columns} from chat_messages where removed_at is null order by id desc limit ${CHAT_PAGE_SIZE}) latest order by id`,
    );
    return { messages: rows.map(toMessage) };
  }
  const since = Number(sinceText);
  if (!Number.isInteger(since) || since < 0) throw new ApiFailure(400, "invalid", "since must be a non-negative integer");
  const rows = await query<ChatRow>(`select ${columns} from chat_messages where removed_at is null and id > $1 order by id limit ${CHAT_PAGE_SIZE}`, [since]);
  return { messages: rows.map(toMessage) };
}

/** Handles POST /api/chat: validates and masks the text, claims the actor's chat slot, then stores the message. */
export async function postChat(actor: Actor, body: unknown): Promise<ChatMessage> {
  const text = isRecord(body) && typeof body.body === "string" ? body.body.trim() : "";
  if (text.length < 1 || text.length > CHAT_MAX_LENGTH) throw new ApiFailure(400, "invalid", `message must be 1-${CHAT_MAX_LENGTH} characters`);
  if (actor.isBanned) throw new ApiFailure(403, "banned", "you are banned");
  const chatKey = `chat:${actor.key}`;
  const claim = await claimCooldown(chatKey, actor.isGuest ? CHAT_MIN_INTERVAL_SECONDS_GUEST : CHAT_MIN_INTERVAL_SECONDS_USER);
  if (!claim.ok) throw new ApiFailure(429, "rate_limited", "slow down", claim.nextAllowedAt);
  try {
    const rows = await query<ChatRow>(
      "insert into chat_messages (actor_key, display_name, is_guest, body) values ($1, $2, $3, $4) returning id, display_name, is_guest, body, created_at",
      [actor.key, actor.displayName, actor.isGuest, maskProfanity(text)],
    );
    return toMessage(rows[0]);
  } catch (error) {
    await releaseCooldown(chatKey, claim.previous);
    throw error;
  }
}
