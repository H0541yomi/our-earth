"use client";

import { useCallback, useEffect, useState } from "react";
import { EVENTS_POLL_MILLISECONDS, FEATURES } from "@/lib/constants";
import { getJson, type HeldBank } from "@/lib/client/api";
import type { CreditBank, EventsResponse, LandmarkRules, Me } from "@/lib/types";
import GlobeView, { type FlyTarget } from "./GlobeView";
import { AccountChip, ChatPanel, EventBanner, Palette, Toasts } from "./Hud";
import WorldView, { type WorldStart } from "./WorldView";

/**
 * Root of the game screen. Owns identity, events, toasts and the globe/world mode, and wires the
 * globe's coordinate pick and the landmark Teleport button to the world, and the world's exit back to the globe.
 */
export default function Game() {
  const [me, setMe] = useState<(Me & HeldBank) | null>(null);
  const [events, setEvents] = useState<EventsResponse | null>(null);
  const [worldStart, setWorldStart] = useState<WorldStart | null>(null);
  const [flyTarget, setFlyTarget] = useState<FlyTarget | null>(null);
  const [colorIndex, setColorIndex] = useState(5);
  const [toasts, setToasts] = useState<{ id: number; message: string }[]>([]);

  /** Shows a message for a few seconds. */
  const toast = useCallback((message: string) => {
    const id = Date.now() + Math.random();
    setToasts((previous) => [...previous, { id, message }]);
    setTimeout(() => setToasts((previous) => previous.filter((entry) => entry.id !== id)), 3500);
  }, []);

  /** Fetches who I am and my credit bank, stamping when it arrived so the balance can tick up locally. */
  const loadMe = useCallback(() => getJson<Me>("/api/me").then((data) => setMe({ ...data, receivedAt: Date.now() })), []);

  useEffect(() => {
    loadMe().catch(() => toast("Could not reach the server"));
  }, [loadMe, toast]);

  useEffect(() => {
    if (!FEATURES.events) return;
    /** Loads active/upcoming events and the current cooldown. */
    const load = () => getJson<EventsResponse>("/api/events").then(setEvents, () => {});
    void load();
    const timer = setInterval(load, EVENTS_POLL_MILLISECONDS);
    return () => clearInterval(timer);
  }, []);

  /** Enters the world at a point, facing a compass heading in degrees. */
  const enterWorld = useCallback((latitude: number, longitude: number, heading: number) => {
    setWorldStart({ latitude, longitude, heading, key: Date.now() });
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
        />
      )}
      {FEATURES.names && <AccountChip me={me} />}
      {FEATURES.events && (
        <EventBanner
          events={events}
          onTeleport={(landmark: LandmarkRules) => enterWorld(landmark.latitude, landmark.longitude, landmark.heading)}
        />
      )}
      {FEATURES.chat && <ChatPanel onToast={toast} isOwnName={(name) => name === me?.displayName} />}
      {worldStart !== null && <Palette colorIndex={colorIndex} onColor={setColorIndex} bank={me} />}
      <Toasts toasts={toasts} />
    </main>
  );
}
