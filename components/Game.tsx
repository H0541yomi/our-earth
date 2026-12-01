"use client";

import { useCallback, useEffect, useState } from "react";
import { EVENTS_POLL_MILLISECONDS, FEATURES } from "@/lib/constants";
import { getJson } from "@/lib/client/api";
import type { EventsResponse, LandmarkRules, Me, TurnBank } from "@/lib/types";
import GlobeView, { type FlyTarget } from "./GlobeView";
import { AccountChip, ChatPanel, EventBanner, Palette, Toasts } from "./Hud";
import WorldView, { type WorldStart } from "./WorldView";

/**
 * Root of the game screen. Owns identity, events, toasts and the globe/world mode, and wires the
 * globe's coordinate pick and the landmark Teleport button to the world, and the world's exit back to the globe.
 */
export default function Game() {
  const [me, setMe] = useState<Me | null>(null);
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

  useEffect(() => {
    getJson<Me>("/api/me").then(setMe, () => toast("Could not reach the server"));
  }, [toast]);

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

  /** Keeps the turn bank from a place/remove response on the player. */
  const updateBank = useCallback(
    (bank: TurnBank) =>
      setMe((previous) => previous && {
        ...previous,
        turns: bank.turns,
        maxTurns: bank.maxTurns,
        nextTurnAt: bank.nextTurnAt,
        cooldownSeconds: bank.cooldownSeconds,
      }),
    [],
  );

  /** Records an empty bank after a "no_turns" error, with the server's next-turn time when it sent one. */
  const markNoTurns = useCallback(
    (nextTurnAt?: string) =>
      setMe((previous) => previous && { ...previous, turns: 0, nextTurnAt: nextTurnAt ?? previous.nextTurnAt }),
    [],
  );

  // When the next turn is due, ask the server for the new bank.
  const nextTurnAt = me?.nextTurnAt ?? null;
  useEffect(() => {
    if (!nextTurnAt) return;
    const delay = Math.max(Date.parse(nextTurnAt) - Date.now(), 0) + 300;
    const timer = setTimeout(() => getJson<Me>("/api/me").then(setMe, () => {}), delay);
    return () => clearTimeout(timer);
  }, [nextTurnAt]);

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
          onNoTurns={markNoTurns}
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
