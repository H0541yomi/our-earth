"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { colorHex, weekEndsAt, weeklyColorIndices } from "@/lib/colors";
import { CHAT_MAX_LENGTH, CHAT_POLL_MILLISECONDS, PALETTE } from "@/lib/constants";
import { creditsAt, getJson, messageForError, postJson, type HeldBank } from "@/lib/client/api";
import type { GhostVisibility } from "@/lib/client/worldSketch";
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

/** Top-right person button (globe and world): opens a dialog to change the player's name, which defaults to Guest + 6 digits. */
export function ProfileButton({ me, onSave }: { me: Me | null; onSave: (displayName: string) => Promise<boolean> }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const close = useCallback(() => setOpen(false), []);

  /** Saves the typed name and closes the dialog once the server accepts it (the caller toasts any error). */
  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    const saved = await onSave(draft);
    setSaving(false);
    if (saved) setOpen(false);
  }

  return (
    <>
      <button
        className="panel-button icon-button profile-button"
        data-hud
        onClick={() => {
          setDraft(me?.displayName ?? "");
          setOpen(true);
        }}
        aria-label="Profile: change your name"
        title={me?.displayName ?? "Profile"}
      >
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
          <circle cx="12" cy="8.5" r="3.8" />
          <path d="M4.5 20c1.2-3.6 4-5.5 7.5-5.5s6.3 1.9 7.5 5.5" />
        </svg>
      </button>
      {open && (
        <Modal title="Your name" onClose={close}>
          <form className="profile-form" onSubmit={save}>
            <input value={draft} onChange={(event) => setDraft(event.target.value)} maxLength={20} aria-label="Your name" autoFocus />
            <button className="panel-button" disabled={saving}>Save</button>
          </form>
        </Modal>
      )}
    </>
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

const GHOST_PATH = "M5 20V10a7 7 0 0 1 14 0v10l-2.3-1.6L14.3 20 12 18.4 9.7 20l-2.4-1.6Z";

/** A ghost outline for a visibility mode: crossed out for none, one ghost for private, two for public. */
function GhostIcon({ visibility }: { visibility: GhostVisibility }) {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round">
      {visibility === "public" && <path d={GHOST_PATH} transform="translate(4 -2) scale(0.8)" opacity="0.55" />}
      <path d={GHOST_PATH} transform={visibility === "public" ? "translate(-1 3) scale(0.85)" : undefined} />
      <circle cx="9.5" cy="10.5" r="1" fill="currentColor" stroke="none" transform={visibility === "public" ? "translate(-1 3) scale(0.85)" : undefined} />
      <circle cx="14.5" cy="10.5" r="1" fill="currentColor" stroke="none" transform={visibility === "public" ? "translate(-1 3) scale(0.85)" : undefined} />
      {visibility === "none" && <path d="M3.5 3.5l17 17" strokeLinecap="round" />}
    </svg>
  );
}

const GHOST_VISIBILITY_OPTIONS: { value: GhostVisibility; label: string; description: string }[] = [
  { value: "none", label: "None", description: "Hide all ghost blocks" },
  { value: "private", label: "Private", description: "Only show your ghost blocks" },
  { value: "public", label: "Public", description: "Show all ghost blocks" },
];

/**
 * Top-right ghost visibility switch for the world: an icon of the current mode that expands on hover (or keyboard focus)
 * into the three modes with their descriptions, then a divider and a button that clears the player's own ghost blocks.
 * Marked data-hud so clicking it never grabs the mouse for the world.
 */
export function GhostVisibilityMenu({ value, onChange, onClearMine }: {
  value: GhostVisibility;
  onChange: (visibility: GhostVisibility) => void;
  onClearMine: () => void;
}) {
  const current = GHOST_VISIBILITY_OPTIONS.find((option) => option.value === value)!;
  return (
    <div className="ghost-menu" data-hud>
      {/* Focus on tap opens the options on touch screens (iOS does not focus tapped buttons, and there is no hover). */}
      <button className="panel-button icon-button" aria-label={`Ghost blocks: ${current.label}`} title={`Ghost blocks: ${current.label}`} onClick={(event) => event.currentTarget.focus()}>
        <GhostIcon visibility={value} />
      </button>
      <div className="ghost-menu-options">
        <div className="panel ghost-menu-list" role="group" aria-label="Ghost block visibility">
          {GHOST_VISIBILITY_OPTIONS.map((option) => (
            <button
              key={option.value}
              className={`ghost-option${option.value === value ? " selected" : ""}`}
              aria-pressed={option.value === value}
              onClick={() => onChange(option.value)}
            >
              <GhostIcon visibility={option.value} />
              <span>
                <strong>{option.label}</strong>
                <span className="muted">{option.description}</span>
              </span>
            </button>
          ))}
          <hr className="ghost-menu-divider" />
          <button className="ghost-option" onClick={onClearMine}>
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
              <path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />
            </svg>
            <span>
              <strong>Clear mine</strong>
              <span className="muted">Delete all your ghost blocks</span>
            </span>
          </button>
        </div>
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

/**
 * Bottom-center palette (the fixed 16 colors plus this week's 3 limited colors, labeled with the time left) with the credit
 * balance ("4,230 / 6,000") and a coin icon on the left; the balance ticks up live. On touch, the brush icons portal into its brush slot.
 * Each time `shortOfCredits` changes, the balance number flashes red and shakes.
 */
export function Palette({
  colorIndex,
  onColor,
  bank,
  shortOfCredits,
}: {
  colorIndex: number;
  onColor: (index: number) => void;
  bank: HeldBank | null;
  shortOfCredits: number;
}) {
  const now = useNow(200);
  const credits = bank ? Math.floor(creditsAt(bank, now)) : 0;
  const weekly = weeklyColorIndices(now);
  const isSelectable = colorIndex < PALETTE.length || weekly.includes(colorIndex);
  // A limited color from a week that just ended can no longer be placed: fall back to red.
  useEffect(() => {
    if (!isSelectable) onColor(5);
  }, [isSelectable, onColor]);
  const swatch = (index: number, label: string, className = "") => (
    <button
      key={index}
      className={`swatch${className}${index === colorIndex ? " selected" : ""}`}
      style={{ background: colorHex(index) }}
      onClick={() => onColor(index)}
      aria-label={label}
      aria-pressed={index === colorIndex}
    />
  );
  return (
    <div className="panel palette">
      <div
        className="turns"
        aria-label={bank ? `${credits} of ${bank.maxCredits} credits` : "Loading credits"}
      >
        <CoinIcon />
        <span className="turns-count">
          {/* A new key remounts the number, which restarts the shake animation. */}
          <strong key={shortOfCredits} className={shortOfCredits > 0 ? "short" : undefined}>{bank ? credits.toLocaleString() : "-"}</strong> / {bank ? bank.maxCredits.toLocaleString() : "-"}
        </span>
      </div>
      {/* Touch brush icons portal in here; empty (hidden) on desktop. */}
      <div className="brush-slot" />
      {/* One sideways-scrolling row on touch; display: contents (no box) on desktop. */}
      <div className="color-row">
        <div className="swatches">{PALETTE.map((_, index) => swatch(index, `Color ${index + 1}`))}</div>
        <div className="limited-colors" title="Limited-time colors: three new ones every Monday (UTC). Blocks keep their color after the week ends.">
          <span className="limited-label">
            Limited time
            <span className="muted">{formatCountdown(weekEndsAt(now) - now)} left</span>
          </span>
          <div className="limited-swatches">{weekly.map((index, slot) => swatch(index, `Limited color ${slot + 1}`, " limited"))}</div>
        </div>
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
 * leaderboard popover, and the day's half-price landmark with a Teleport button. Each card has a × that hides it for this session.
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
            <strong>Half price</strong>
            <span>at {event.rules.name}, ends in {formatCountdown(Date.parse(event.endsAt) - now)}</span>
            <button className="panel-button on small" onClick={() => onTeleport(event.rules)}>Teleport</button>
            {closeButton(event.id)}
          </div>
        );
      })}
    </div>
  );
}
