/** Shared plumbing for route handlers: typed failures, JSON in/out, and query-parameter parsing. */
import { unstable_rethrow } from "next/navigation";
import type { ApiError, ApiErrorCode } from "../types";
import { getActor, type Actor } from "../session";

/** A failure that maps to an HTTP error response; thrown anywhere in server code and turned into JSON by handle(). */
export class ApiFailure extends Error {
  constructor(
    public status: number,
    public code: ApiErrorCode,
    message: string,
    public nextAt?: string, // becomes nextTurnAt for "no_turns", nextAllowedAt otherwise
  ) {
    super(message);
  }
}

/** Runs a route body and converts its result to JSON, ApiFailure to an ApiError response, and anything else to a 500. */
export async function handle(run: () => Promise<unknown>): Promise<Response> {
  try {
    return Response.json(await run());
  } catch (error) {
    unstable_rethrow(error); // let Next see its own prerender/dynamic bail-out signals
    if (error instanceof ApiFailure) {
      const body: ApiError = { error: error.message, code: error.code };
      if (error.code === "no_turns") body.nextTurnAt = error.nextAt;
      else body.nextAllowedAt = error.nextAt;
      return Response.json(body, { status: error.status });
    }
    console.error(error);
    return Response.json({ error: "internal error", code: "internal" } satisfies ApiError, { status: 500 });
  }
}

/** Reads a request's JSON body, returning null when it is missing or malformed so validators can reject it. */
export async function readJson(request: Request): Promise<unknown> {
  return request.json().catch(() => null);
}

/** Narrows an unknown JSON value to a plain object. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Reads one required finite-number query parameter, or throws a 400 "invalid". */
export function numberParam(search: URLSearchParams, name: string): number {
  const text = search.get(name);
  const value = text === null || text.trim() === "" ? NaN : Number(text);
  if (!Number.isFinite(value)) throw new ApiFailure(400, "invalid", `${name} must be a number`);
  return value;
}

/** Returns the caller's Actor or throws 401 when they have no guest cookie or session yet (they must call GET /api/me first). */
export async function requireActor(): Promise<Actor> {
  const actor = await getActor();
  if (!actor) throw new ApiFailure(401, "unauthorized", "call GET /api/me first");
  return actor;
}
