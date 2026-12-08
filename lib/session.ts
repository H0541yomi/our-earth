/**
 * Identity: who is calling. There are no logins: every browser gets a random cookie token and a "Guest123456" name it can change.
 * The Actor key ("g:<token>") ties the turn bank and chat limits to it. ("u:<id>" keys and userId are legacy from accounts.)
 */
import { createHash, randomUUID } from "node:crypto";
import { cookies, headers } from "next/headers";
import { ONLINE_SECONDS } from "./constants";
import { query } from "./db";

export const GUEST_COOKIE = "gp_guest";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type Actor = {
  key: string;
  displayName: string;
  isGuest: boolean;
  userId: string | null;
  guestToken: string | null;
  isBanned: boolean;
  /** Hash of the network this request came from (see networkOf), or null when unknown. */
  network: string | null;
};

/**
 * Turns a client IP (or an x-forwarded-for list) into a salted hash naming its network: the whole IPv4 address (a router
 * shares one for every device behind it), or the first four groups of an IPv6 address (the /64 one home network shares).
 * ponytail: IPv6 written with "::" inside the first four groups groups wrongly; expand addresses if that ever matters.
 */
export function networkOf(address: string | null): string | null {
  const ip = address?.split(",")[0].trim();
  if (!ip) return null;
  const network = ip.includes(":") ? ip.toLowerCase().split(":").slice(0, 4).join(":") : ip;
  return createHash("sha256").update(`${process.env.AUTH_SECRET ?? "our-earth"}|${network}`).digest("hex").slice(0, 32);
}

/** Makes the default name for a new player: "Guest" and six random digits, like "Guest482913". Names are not unique. */
export function guestName(): string {
  return `Guest${100000 + Math.floor(Math.random() * 900000)}`;
}

/** Presence is written at most this often per player, so busy polling does not turn into a write per request. */
const SEEN_REFRESH_SECONDS = 30;

/**
 * Returns the player for a token, creating the guests row with a guest name on first sight, and records that they are
 * online and on which network. A player coming back after being offline loses their old ghost blocks.
 */
export async function ensureGuest(token: string, network: string | null = null): Promise<Actor> {
  const select = () =>
    query<{ display_name: string; is_banned: boolean; stale: boolean; was_offline: boolean }>(
      `select display_name, is_banned,
         last_seen_at is null or last_seen_at < now() - make_interval(secs => ${SEEN_REFRESH_SECONDS}) as stale,
         coalesce(last_seen_at < now() - make_interval(secs => ${ONLINE_SECONDS}), false) as was_offline
       from guests where token = $1`,
      [token],
    );
  let rows = await select();
  if (!rows.length) {
    await query("insert into guests (token, display_name) values ($1, $2) on conflict (token) do nothing", [token, guestName()]);
    rows = await select();
  }
  // Back after being offline: their ghost blocks went away when they left, so delete them for good.
  if (rows[0].was_offline) await query("delete from ghosts where actor_key = $1", [`g:${token}`]);
  if (rows[0].stale) await query("update guests set last_seen_at = now(), network = coalesce($2, network) where token = $1", [token, network]);
  return { key: `g:${token}`, displayName: rows[0].display_name, isGuest: true, userId: null, guestToken: token, isBanned: rows[0].is_banned, network };
}

/** Returns the guest token from the cookie if it is a well-formed uuid, otherwise null. */
export async function readGuestToken(): Promise<string | null> {
  const token = (await cookies()).get(GUEST_COOKIE)?.value;
  return token && UUID_PATTERN.test(token) ? token : null;
}

/**
 * Resolves the caller from the anonymous player cookie. With createGuest, a missing cookie is
 * issued here (only GET /api/me does this); otherwise returns null when the caller has no identity yet.
 */
export async function getActor(createGuest = false): Promise<Actor | null> {
  const store = await cookies();
  let token = await readGuestToken();
  if (!token) {
    if (!createGuest) return null;
    token = randomUUID();
    store.set(GUEST_COOKIE, token, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: 60 * 60 * 24 * 365 });
  }
  const forwarded = await headers();
  return ensureGuest(token, networkOf(forwarded.get("x-forwarded-for") ?? forwarded.get("x-real-ip")));
}
