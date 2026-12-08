"use client";

import { useCallback, useEffect, useState } from "react";
import { EVENTS_POLL_MILLISECONDS, FEATURES } from "@/lib/constants";
import { getJson, messageForError, postJson, type HeldBank } from "@/lib/client/api";
import { savedWorld } from "@/lib/client/savedView";
import type { CreditBank, EventsResponse, LandmarkRules, Me } from "@/lib/types";
import GlobeView, { type FlyTarget } from "./GlobeView";
import { ChatPanel, EventBanner, Palette, ProfileButton, Toasts } from "./Hud";
import WorldView, { type WorldStart } from "./WorldView";

const MAX_TOASTS = 3;

/**
 * Root of the game screen. Owns identity, events, toasts and the globe/world mode, and wires the
 * globe's coordinate pick and the landmark Teleport button to the world, and the world's exit back to the globe.
 */
export default function Game() {
  const [me, setMe] = useState<(Me & HeldBank) | null>(null);
  const [events, setEvents] = useState<EventsResponse | null>(null);
  // A reload while in the world puts the player back where they stood.
  const [worldStart, setWorldStart] = useState<WorldStart | null>(() => {
    const spot = savedWorld();
    return spot && { ...spot, key: Date.now() };
  });
  const [flyTarget, setFlyTarget] = useState<FlyTarget | null>(null);
  const [colorIndex, setColorIndex] = useState(5);
  const [toasts, setToasts] = useState<{ id: number; message: string }[]>([]);
  /** Bumped on every "not enough credits"; the palette restarts its red shake whenever it changes. */
  const [shortOfCredits, setShortOfCredits] = useState(0);
  /** Counts entries into the world; the event banner is keyed on it, so cards dismissed with × come back on every entry. */
  const [worldEntries, setWorldEntries] = useState(0);

  /** Shows a message for a few seconds; at most MAX_TOASTS stay on screen, the oldest going first. */
  const toast = useCallback((message: string) => {
    const id = Date.now() + Math.random();
    setToasts((previous) => [...previous, { id, message }].slice(-MAX_TOASTS));
    setTimeout(() => setToasts((previous) => previous.filter((entry) => entry.id !== id)), 3500);
  }, []);

  /** Fetches who I am and my credit bank, stamping when it arrived so the balance can tick up locally. */
  const loadMe = useCallback(() => getJson<Me>("/api/me").then((data) => setMe({ ...data, receivedAt: Date.now() })), []);

  // Re-read me every minute: it keeps the player counted as online (so kudos pay them) and picks up credits from kudos.
  useEffect(() => {
    loadMe().catch(() => toast("Could not reach the server"));
    const timer = setInterval(() => void loadMe().catch(() => {}), 60_000);
    return () => clearInterval(timer);
  }, [loadMe, toast]);

  useEffect(() => {
    if (!FEATURES.events && !FEATURES.landmarks) return;
    /** Loads active/upcoming events and the current cooldown. */
    const load = () => getJson<EventsResponse>("/api/events").then(setEvents, () => {});
    void load();
    const timer = setInterval(load, EVENTS_POLL_MILLISECONDS);
    return () => clearInterval(timer);
  }, []);

  /** Enters the world at a point, facing a compass heading in degrees. */
  const enterWorld = useCallback((latitude: number, longitude: number, heading: number) => {
    setWorldStart({ latitude, longitude, heading, key: Date.now() });
    setWorldEntries((count) => count + 1);
  }, []);

  /** Leaves the world and flies the globe to where the player was standing. */
  const exitWorld = useCallback((latitude: number, longitude: number) => {
    setWorldStart(null);
    setFlyTarget({ latitude, longitude, key: Date.now() });
  }, []);

  /** Keeps the credit bank from a place/remove response on the player. */
  const updateBank = useCallback(
    (bank: CreditBank) =>
      setMe((previous) => previous && {
        ...previous,
        credits: bank.credits,
        maxCredits: bank.maxCredits,
        creditsPerSecond: bank.creditsPerSecond,
        receivedAt: Date.now(),
      }),
    [],
  );

  /** Saves a new display name; returns false (after a toast) when the server refuses it. */
  const saveName = useCallback(
    async (displayName: string) => {
      try {
        const data = await postJson<Me>("/api/me", { displayName });
        setMe({ ...data, receivedAt: Date.now() });
        toast(`You are now ${data.displayName}`);
        return true;
      } catch (error) {
        toast(messageForError(error));
        return false;
      }
    },
    [toast],
  );

  /** After a "no_credits" error the local balance was wrong (say a Rush Hour ended), so re-read it from the server. */
  const refreshBank = useCallback(() => void loadMe().catch(() => {}), [loadMe]);

  return (
    <main className="fill" data-mode={worldStart ? "world" : "globe"}>
      <GlobeView
        active={!worldStart}
        flyTarget={flyTarget}
        onToast={toast}
        onDropAvatar={(latitude, longitude) => enterWorld(latitude, longitude, 0)}
      />
      {worldStart && (
        <WorldView
          key={worldStart.key}
          start={worldStart}
          colorIndex={colorIndex}
          displayName={me?.displayName ?? ""}
          bank={me}
          onExit={exitWorld}
          onToast={toast}
          onColor={setColorIndex}
          onBank={updateBank}
          onNoCredits={refreshBank}
          onShortOfCredits={() => setShortOfCredits((count) => count + 1)}
        />
      )}
      {FEATURES.names && <ProfileButton me={me} onSave={saveName} />}
      {(FEATURES.events || FEATURES.landmarks) && (
        <EventBanner
          key={worldEntries}
          events={FEATURES.events || !events ? events : { ...events, events: events.events.filter((event) => event.type === "landmark_of_the_week") }}
          onTeleport={(landmark: LandmarkRules) => enterWorld(landmark.latitude, landmark.longitude, landmark.heading)}
        />
      )}
      {FEATURES.chat && <ChatPanel onToast={toast} isOwnName={(name) => name === me?.displayName} />}
      {worldStart !== null && <Palette colorIndex={colorIndex} onColor={setColorIndex} bank={me} shortOfCredits={shortOfCredits} />}
      <Toasts toasts={toasts} />
    </main>
  );
}
