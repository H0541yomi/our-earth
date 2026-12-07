/** Thin fetch helpers for the Our Earth API: JSON in/out, errors normalised to ApiRequestError, and user-facing error text. */
import { CHAT_MAX_LENGTH } from "../constants";
import type { ApiError, ApiErrorCode, CreditBank } from "../types";

/** An API (or network) failure carrying the contract's error code so callers can pick a toast. */
export class ApiRequestError extends Error {
  code: ApiErrorCode | "network";
  /** Arrives with chat "rate_limited": when the player may post again. */
  nextAllowedAt?: string;

  /** Stores the server message plus the machine-readable code and the optional retry time. */
  constructor(message: string, code: ApiErrorCode | "network", nextAllowedAt?: string) {
    super(message);
    this.code = code;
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
    throw new ApiRequestError(data?.error ?? response.statusText, data?.code ?? "invalid", data?.nextAllowedAt);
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
    case "no_credits":
      return "Not enough credits for this spot";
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

/** A credit bank as the client holds it: the server's numbers plus when they arrived (Date.now()), so the balance can tick up locally. */
export type HeldBank = CreditBank & { receivedAt: number };

/** Returns the balance a held bank has at time `now` (milliseconds), counting credits earned since it arrived. */
export function creditsAt(bank: HeldBank, now: number): number {
  return Math.min(bank.maxCredits, bank.credits + ((now - bank.receivedAt) / 1000) * bank.creditsPerSecond);
}

/** Returns the "not enough credits" toast for a price: how many are missing and how long until they are earned. */
export function shortOfCreditsMessage(bank: HeldBank, cost: number, now: number): string {
  const missing = cost - creditsAt(bank, now);
  const seconds = Math.ceil(missing / bank.creditsPerSecond);
  return `Need ${Math.ceil(missing).toLocaleString()} more credits \u2014 ready in ${seconds >= 60 ? `${Math.ceil(seconds / 60)} min` : `${seconds}s`}`;
}
