/**
 * Identity: who is calling. There are no logins: every browser gets a random cookie token and an anonymous name.
 * The Actor key ("g:<token>") ties the turn bank and chat limits to it. ("u:<id>" keys and userId are legacy from accounts.)
 */
import { randomUUID } from "node:crypto";
import { cookies } from "next/headers";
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
};

const ADJECTIVES = ["Brave", "Bright", "Calm", "Clever", "Cosmic", "Swift", "Lucky", "Quiet", "Sunny", "Wild", "Witty", "Bold", "Merry", "Misty", "Rusty", "Silver"];
const ANIMALS = ["Otter", "Falcon", "Panda", "Fox", "Koala", "Lynx", "Heron", "Badger", "Gecko", "Moose", "Owl", "Puffin", "Tiger", "Walrus", "Yak", "Zebra"];

/** Makes a random anonymous name like "SwiftOtter42" for a new player; names are not unique. */
export function anonymousName(): string {
  const pick = (words: string[]) => words[Math.floor(Math.random() * words.length)];
  return `${pick(ADJECTIVES)}${pick(ANIMALS)}${Math.floor(Math.random() * 100)}`;
}

/** Returns the player for a token, creating the guests row with an anonymous name on first sight (old "guest-xxxx" names get one too). */
export async function ensureGuest(token: string): Promise<Actor> {
  const select = () => query<{ display_name: string; is_banned: boolean }>("select display_name, is_banned from guests where token = $1", [token]);
  let rows = await select();
  if (!rows.length) {
    await query("insert into guests (token, display_name) values ($1, $2) on conflict (token) do nothing", [token, anonymousName()]);
    rows = await select();
  }
  if (rows[0].display_name.startsWith("guest-")) {
    rows = await query<{ display_name: string; is_banned: boolean }>("update guests set display_name = $2 where token = $1 returning display_name, is_banned", [token, anonymousName()]);
  }
  return { key: `g:${token}`, displayName: rows[0].display_name, isGuest: true, userId: null, guestToken: token, isBanned: rows[0].is_banned };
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
  return ensureGuest(token);
}
