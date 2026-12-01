/** Thin fetch helpers for the Our Earth API: JSON in/out, errors normalised to ApiRequestError, and user-facing error text. */
import { CHAT_MAX_LENGTH } from "../constants";
import type { ApiError, ApiErrorCode } from "../types";

/** An API (or network) failure carrying the contract's error code so callers can pick a toast. */
export class ApiRequestError extends Error {
  code: ApiErrorCode | "network";
  /** Arrives with "no_turns": when the next turn is earned. */
  nextTurnAt?: string;
  /** Arrives with chat "rate_limited": when the player may post again. */
  nextAllowedAt?: string;

  /** Stores the server message plus the machine-readable code and the optional retry times. */
  constructor(message: string, code: ApiErrorCode | "network", nextTurnAt?: string, nextAllowedAt?: string) {
    super(message);
    this.code = code;
    this.nextTurnAt = nextTurnAt;
    this.nextAllowedAt = nextAllowedAt;
  }
}

/** Sends a request and parses the JSON body, throwing ApiRequestError on a non-2xx status or network failure. */
async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, init);
  } catch {
    throw new ApiRequestError("Network error", "network");
  }
  const data = (await response.json().catch(() => null)) as (T & Partial<ApiError>) | null;
  if (!response.ok) {
    throw new ApiRequestError(data?.error ?? response.statusText, data?.code ?? "invalid", data?.nextTurnAt, data?.nextAllowedAt);
  }
  return data as T;
}

/** GETs a JSON endpoint. */
export function getJson<T>(path: string): Promise<T> {
  return request<T>(path, { cache: "no-store" });
}

/** POSTs a JSON body and returns the JSON response. */
export function postJson<T>(path: string, body: unknown = {}): Promise<T> {
  return request<T>(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

/** Returns whole seconds from now until an ISO time, at least 1, or null when there is no time. */
function secondsUntil(isoTime: string | undefined): number | null {
  return isoTime ? Math.max(1, Math.ceil((Date.parse(isoTime) - Date.now()) / 1000)) : null;
}

/** Turns any thrown value into the short sentence shown in a toast; the switch covers every ApiErrorCode. */
export function messageForError(error: unknown): string {
  if (!(error instanceof ApiRequestError)) return "Something went wrong";
  switch (error.code) {
    case "no_turns": {
      const seconds = secondsUntil(error.nextTurnAt);
      return seconds ? `Out of turns \u2014 next in ${seconds}s` : "Out of turns";
    }
    case "not_found":
      return "That cube is already gone";
    case "occupied":
      return "That spot is already taken";
    case "unsupported":
      return "You can't build there";
    case "too_high":
      return "Height limit reached!";
    case "banned":
      return "You are banned from placing";
    case "rate_limited": {
      const seconds = secondsUntil(error.nextAllowedAt);
      return seconds ? `Slow down \u2014 try again in ${seconds}s` : "Slow down: too many requests";
    }
    case "unauthorized":
      return "Log in to do that";
    case "conflict":
      return "Someone changed that first. Try again";
    case "internal":
      return "Server error. Try again";
    case "network":
      return "Network error";
    case "invalid":
      return error.message || `Invalid input (chat max ${CHAT_MAX_LENGTH} chars)`;
  }
}
