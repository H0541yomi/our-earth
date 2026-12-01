/** Moderation: user reports, and password-protected admin actions (wipe a box, ban, create events, list reports). */
import { createHash, timingSafeEqual } from "node:crypto";
import { query } from "../db";
import type { Actor } from "../session";
import type { ReportRequest } from "../types";
import { ApiFailure, isRecord } from "./http";

/** Stores a user report about a cube or chat message; throws 400 "invalid" on a bad body. */
export async function createReport(actor: Actor, body: unknown): Promise<{ ok: true }> {
  const { targetType, targetId, reason } = (isRecord(body) ? body : {}) as Partial<ReportRequest>;
  if ((targetType !== "cube" && targetType !== "chat") || !Number.isInteger(targetId) || (targetId as number) < 1 || typeof reason !== "string" || !reason.trim() || reason.length > 500) {
    throw new ApiFailure(400, "invalid", "targetType (cube|chat), targetId, and reason (1-500 chars) required");
  }
  await query("insert into reports (actor_key, target_type, target_id, reason) values ($1, $2, $3, $4)", [actor.key, targetType, targetId, reason.trim()]);
  return { ok: true };
}

/** Rejects the request unless x-admin-password matches ADMIN_PASSWORD; 503 when the env var is unset so admin is off by default. */
export function assertAdmin(request: Request): void {
  const expected = process.env.ADMIN_PASSWORD;
  if (!expected) throw new ApiFailure(503, "unauthorized", "admin is not configured");
  const digest = (text: string) => createHash("sha256").update(text).digest();
  if (!timingSafeEqual(digest(request.headers.get("x-admin-password") ?? ""), digest(expected))) throw new ApiFailure(401, "unauthorized", "bad admin password");
}

/** Soft-deletes every live cube inside a box and returns how many were removed. */
export async function wipeBox(body: unknown): Promise<{ removed: number }> {
  const box = isRecord(body) ? [body.south, body.west, body.north, body.east] : [];
  if (!box.every((value) => typeof value === "number" && Number.isFinite(value))) throw new ApiFailure(400, "invalid", "south, west, north, east required");
  const rows = await query(
    "update cubes set removed_at = now() where removed_at is null and latitude between $1 and $3 and longitude between $2 and $4 returning id",
    box,
  );
  return { removed: rows.length };
}

/** Bans a user by username, a guest by token, or the creator of a cube by cube id. Throws 400 when nothing matches. */
export async function ban(body: unknown): Promise<{ ok: true }> {
  const input = isRecord(body) ? body : {};
  let rows: unknown[] = [];
  if (typeof input.username === "string") {
    rows = await query("update users set is_banned = true where username = $1 returning id", [input.username.trim().toLowerCase()]);
  } else if (typeof input.guestToken === "string") {
    // ponytail: a malformed uuid makes Postgres throw, which surfaces as a 500 rather than a 400. Admin-only.
    rows = await query("update guests set is_banned = true where token = $1 returning token", [input.guestToken]);
  } else if (Number.isInteger(input.cubeId)) {
    const [cube] = await query<{ user_id: string | null; guest_token: string | null }>("select user_id, guest_token from cubes where id = $1", [input.cubeId]);
    if (cube?.user_id) rows = await query("update users set is_banned = true where id = $1 returning id", [cube.user_id]);
    else if (cube?.guest_token) rows = await query("update guests set is_banned = true where token = $1 returning token", [cube.guest_token]);
  }
  if (!rows.length) throw new ApiFailure(400, "invalid", "provide an existing username, guestToken, or cubeId");
  return { ok: true };
}

/** Lists open reports, newest first. */
export async function listOpenReports(): Promise<{ reports: unknown[] }> {
  const rows = await query<{ id: number | string; actor_key: string; target_type: string; target_id: number | string; reason: string; created_at: Date; status: string }>(
    "select * from reports where status = 'open' order by id desc limit 200",
  );
  return {
    reports: rows.map((row) => ({
      id: Number(row.id), actorKey: row.actor_key, targetType: row.target_type, targetId: Number(row.target_id),
      reason: row.reason, createdAt: new Date(row.created_at).toISOString(), status: row.status,
    })),
  };
}
