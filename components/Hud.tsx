"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { CHAT_MAX_LENGTH, CHAT_POLL_MILLISECONDS, PALETTE, ERASER_INDEX } from "@/lib/constants";
import { creditsAt, getJson, messageForError, postJson, type HeldBank } from "@/lib/client/api";
import type {
  ChatMessage,
  ChatResponse,
  EventsResponse,
  GameEvent,
  LandmarkRules,
  Me,
  ReportRequest,
} from "@/lib/types";

/** Returns Date.now() refreshed on an interval, so countdowns re-render live. */
function useNow(intervalMilliseconds: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMilliseconds);
    return () => clearInterval(timer);
  }, [intervalMilliseconds]);
  return now;
}

/** Formats a number of milliseconds as m:ss (or h:mm:ss, or Nd Nh for long waits). */
function formatCountdown(milliseconds: number): string {
  const total = Math.max(0, Math.ceil(milliseconds / 1000));
  const days = Math.floor(total / 86_400);
  const hours = Math.floor((total % 86_400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (days > 0) return `${days}d ${hours}h`;
  const padded = `${minutes}`.padStart(hours > 0 ? 2 : 1, "0") + ":" + `${seconds}`.padStart(2, "0");
  return hours > 0 ? `${hours}:${padded}` : padded;
}

/** Shows transient messages stacked at the top of the screen. Purely presentational. */
export function Toasts({ toasts }: { toasts: { id: number; message: string }[] }) {
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((toast) => (
        <div key={toast.id} className="panel toast">{toast.message}</div>
      ))}
    </div>
  );
}

/** Top-right chip showing the player's anonymous name (there are no accounts). */
export function AccountChip({ me }: { me: Me | null }) {
  return (
    <div className="panel account">
      <span className="account-name">{me ? me.displayName : "..."}</span>
    </div>
  );
}

/**
 * Centered dialog over a dimmed backdrop, shared by the world's controls help and the globe's navigation. It closes on
 * Esc, on a backdrop click, or with its close button. The backdrop is marked data-hud so the world never grabs the mouse through it.
 */
export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    /** Closes the dialog when Esc is pressed. */
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);
  return (
    <div className="modal-backdrop" data-hud onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="panel modal" role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-header">
          <h2>{title}</h2>
          <button className="icon-button" onClick={onClose} aria-label="Close">
            <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
              <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            </svg>
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

/** A gold coin: the credits icon next to the balance. */
function CoinIcon() {
  return (
    <svg className="coin" viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
      <circle cx="12" cy="12" r="10" fill="#f2c94c" stroke="#b7862a" strokeWidth="1.5" />
      <circle cx="12" cy="12" r="6.5" fill="none" stroke="#b7862a" strokeWidth="1.2" />
      <path d="M14.2 9.6a3 3 0 1 0 0 4.8" fill="none" stroke="#8a611a" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

/** Bottom-center 16-color palette with the credit balance ("4,230 / 6,000") and a coin icon on the left; the balance ticks up live. */
export function Palette({
  colorIndex,
  onColor,
  bank,
}: {
  colorIndex: number;
  onColor: (index: number) => void;
  bank: HeldBank | null;
}) {
  const now = useNow(200);
  const credits = bank ? Math.floor(creditsAt(bank, now)) : 0;
  return (
    <div className="panel palette">
      <div
        className="turns"
        aria-label={bank ? `${credits} of ${bank.maxCredits} credits` : "Loading credits"}
      >
        <CoinIcon />
        <span className="turns-count">
          <strong>{bank ? credits.toLocaleString() : "-"}</strong> / {bank ? bank.maxCredits.toLocaleString() : "-"}
        </span>
      </div>
      <div className="swatches">
        {PALETTE.map((color, index) => (
          <button
            key={color}
            className={`swatch${index === colorIndex ? " selected" : ""}`}
            style={{ background: color }}
            onClick={() => onColor(index)}
            aria-label={`Color ${index + 1}`}
            aria-pressed={index === colorIndex}
          />
        ))}
        <button
          className={`swatch eraser${colorIndex === ERASER_INDEX ? " selected" : ""}`}
          onClick={() => onColor(ERASER_INDEX)}
          aria-label="Eraser: left click deletes a cube (costs credits)"
          aria-pressed={colorIndex === ERASER_INDEX}
          title="Eraser"
        >
          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
            <path d="M16.2 3.4a2 2 0 0 1 2.8 0l1.6 1.6a2 2 0 0 1 0 2.8L11 17.4H6.6L3.4 14.2a2 2 0 0 1 0-2.8Z" fill="#ff8fb1" />
            <path d="M8.2 9.4l6.4 6.4M6.6 17.4H20" stroke="#fff" strokeWidth="1.8" strokeLinecap="round" fill="none" />
          </svg>
        </button>
      </div>
    </div>
  );
}

/**
 * Right-side collapsible global chat: polls while open, sends messages, lets players report one,
 * and surfaces rate-limit errors as toasts.
 */
export function ChatPanel({ onToast, isOwnName }: { onToast: (message: string) => void; isOwnName: (name: string) => boolean }) {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const lastId = useRef(0);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    /** Fetches the newest messages (or the last 50 on first load) and appends the new ones. */
    async function poll() {
      try {
        const data = await getJson<ChatResponse>(lastId.current ? `/api/chat?since=${lastId.current}` : "/api/chat");
        if (cancelled || data.messages.length === 0) return;
        lastId.current = Math.max(lastId.current, ...data.messages.map((message) => message.id));
        setMessages((previous) => {
          const known = new Set(previous.map((message) => message.id));
          return [...previous, ...data.messages.filter((message) => !known.has(message.id))].slice(-200);
        });
      } catch {
        // ponytail: chat poll errors are silent; the next tick retries.
      }
    }
    void poll();
    const timer = setInterval(poll, CHAT_POLL_MILLISECONDS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [open]);

  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [messages, open]);

  /** Sends the draft message; on failure keeps the text and shows a toast (429 → "Slow down"). */
  async function send(event: React.FormEvent) {
    event.preventDefault();
    const body = draft.trim();
    if (!body) return;
    try {
      const message = await postJson<ChatMessage>("/api/chat", { body });
      setDraft("");
      lastId.current = Math.max(lastId.current, message.id);
      setMessages((previous) => (previous.some((existing) => existing.id === message.id) ? previous : [...previous, message]));
    } catch (error) {
      onToast(messageForError(error));
    }
  }

  /** Reports one chat message after asking for a reason. */
  async function report(message: ChatMessage) {
    // ponytail: window.prompt for the reason; swap for a small dialog if it feels crude.
    const reason = window.prompt("Why are you reporting this message?", "inappropriate");
    if (!reason) return;
    try {
      const body: ReportRequest = { targetType: "chat", targetId: message.id, reason };
      await postJson("/api/reports", body);
      onToast("Report sent");
    } catch (error) {
      onToast(messageForError(error));
    }
  }

  return (
    <aside className={`panel chat${open ? " open" : ""}`}>
      <button className="chat-toggle" onClick={() => setOpen((value) => !value)} aria-expanded={open}>
        {open ? "Hide chat" : "Chat"}
      </button>
      {open && (
        <>
          <div className="chat-list" ref={list}>
            {messages.map((message) => (
              <div key={message.id} className="chat-message">
                <strong className={message.isGuest ? "guest" : ""}>{message.displayName}</strong> {message.body}
                {!isOwnName(message.displayName) && (
                  <button className="link-button small" onClick={() => report(message)}>report</button>
                )}
              </div>
            ))}
          </div>
          <form className="chat-form" onSubmit={send}>
            <input value={draft} onChange={(event) => setDraft(event.target.value)} maxLength={CHAT_MAX_LENGTH} placeholder="Say something" aria-label="Chat message" />
          </form>
        </>
      )}
    </aside>
  );
}

/**
 * Right-side event cards: live Rush Hour countdown (and the next upcoming one), Territory Wars with a
 * leaderboard popover, and Landmark of the Week with a Teleport button. Each card has a × that hides it for this session.
 */
export function EventBanner({
  events,
  onTeleport,
}: {
  events: EventsResponse | null;
  onTeleport: (landmark: LandmarkRules) => void;
}) {
  const now = useNow(1000);
  const [leaderboardOpen, setLeaderboardOpen] = useState(false);
  const [dismissed, setDismissed] = useState<string[]>([]); // per page session: dismissed cards come back on the next visit
  if (!events) return null;

  /** Hides one event card until the page is reloaded. */
  function dismiss(eventId: string) {
    setDismissed((previous) => [...previous, eventId]);
  }
  /** The × button every card ends with. */
  const closeButton = (eventId: string) => (
    <button className="chip-close" onClick={() => dismiss(eventId)} aria-label="Dismiss this event">×</button>
  );

  const live = events.events.filter((event) => Date.parse(event.startsAt) <= now && now < Date.parse(event.endsAt));
  const upcomingRush = events.events
    .filter((event) => event.type === "rush_hour" && Date.parse(event.startsAt) > now)
    .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt))[0];
  const shown: GameEvent[] = [...live, ...(upcomingRush ? [upcomingRush] : [])].filter((event) => !dismissed.includes(event.id));
  if (shown.length === 0) return null;

  return (
    <div className="banner">
      {shown.map((event) => {
        const isLive = live.includes(event);
        if (event.type === "rush_hour") {
          return (
            <div key={event.id} className={`panel chip${isLive ? " hot" : ""}`}>
              <strong>Rush Hour</strong>
              {isLive
                ? <span>cooldown {event.rules.cooldownSeconds}s, ends in {formatCountdown(Date.parse(event.endsAt) - now)}</span>
                : <span>starts in {formatCountdown(Date.parse(event.startsAt) - now)}</span>}
              {closeButton(event.id)}
            </div>
          );
        }
        if (event.type === "territory_wars") {
          const entries = events.leaderboards.find((board) => board.eventId === event.id)?.entries ?? [];
          return (
            <div key={event.id} className="panel chip popover-anchor">
              <strong>Territory Wars</strong>
              <span>{event.rules.name}, ends in {formatCountdown(Date.parse(event.endsAt) - now)}</span>
              <button className="link-button" onClick={() => setLeaderboardOpen((value) => !value)} aria-expanded={leaderboardOpen}>Leaderboard</button>
              {closeButton(event.id)}
              {leaderboardOpen && (
                <div className="panel popover">
                  {entries.length === 0 && <span className="muted">No cubes yet</span>}
                  {entries.slice(0, 10).map((entry, index) => (
                    <div key={entry.displayName} className="leader-row">
                      <span>{index + 1}. {entry.displayName}</span>
                      <span>{entry.cubes}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        }
        return (
          <div key={event.id} className="panel chip">
            <strong>Landmark of the Week</strong>
            <span>{event.rules.name}</span>
            <button className="panel-button on small" onClick={() => onTeleport(event.rules)}>Teleport</button>
            {closeButton(event.id)}
          </div>
        );
      })}
    </div>
  );
}
