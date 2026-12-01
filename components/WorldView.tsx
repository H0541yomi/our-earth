"use client";

import { useEffect, useRef, useState } from "react";
import type P5 from "p5";
import { CUBE_LOAD_RADIUS_METERS, CUBE_POLL_MILLISECONDS, PALETTE, ERASER_INDEX, MAX_BUILD_HEIGHT_CUBES, FEATURES } from "@/lib/constants";
import { cellCenter, cellKey, fromLocalMeters } from "@/lib/grid";
import { ApiRequestError, getJson, messageForError, postJson } from "@/lib/client/api";
import { clampPitch, LOOK_RADIANS_PER_PIXEL } from "@/lib/client/placement";
import { createWorld, createWorldSketch } from "@/lib/client/worldSketch";
import type { Cube, CubesResponse, PlaceRequest, PlaceResponse, RemoveRequest, RemoveResponse, ReportRequest, TurnBank } from "@/lib/types";
import Minimap from "./Minimap";

export type WorldStart = { latitude: number; longitude: number; heading: number; key: number };

const FULL_REFRESH_MILLISECONDS = 30_000;
/** Moving this far from the last full load triggers another full load, so the loaded box stays around the player. */
const FULL_REFRESH_DISTANCE_METERS = 50;
/** Float precision and the flat-Earth math both degrade with distance, so past this we move the origin to the player. */
const REORIGIN_DISTANCE_METERS = 2000;
/** Wheel events closer together than this count as one notch, so one notch (or a trackpad flick burst) moves one color. */
const WHEEL_STEP_MILLISECONDS = 90;

type Props = {
  start: WorldStart;
  colorIndex: number;
  displayName: string;
  bank: TurnBank | null;
  onExit: (latitude: number, longitude: number) => void;
  onToast: (message: string) => void;
  onColor: (index: number) => void;
  onBank: (bank: TurnBank) => void;
  onNoTurns: (nextTurnAt?: string) => void;
};

/** Returns true while the player is typing in a field, so game keys must be ignored. */
function isTyping(): boolean {
  const element = document.activeElement;
  const inField = element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || (element as HTMLElement | null)?.isContentEditable;
  return Boolean(inField);
}

/**
 * Full-screen first-person p5 WEBGL world for placing cubes. Click to lock the mouse, fly with
 * WASD/Space/Shift (Ctrl to sprint), aim with the center crosshair, left click to place, right click to delete, wheel to
 * change color, G for free client-only ghost blocks, R to report. Loads and polls nearby cubes, shows a
 * minimap and the player's coordinates; Esc brings up a menu with a way back to the globe.
 */
export default function WorldView(props: Props) {
  const { start, colorIndex, displayName, bank, onExit } = props;
  const wrapper = useRef<HTMLDivElement>(null);
  const canvasHost = useRef<HTMLDivElement>(null);
  const sketchRef = useRef<P5 | null>(null);
  const worldRef = useRef(createWorld({ latitude: start.latitude, longitude: start.longitude }, start.heading));
  const latest = useRef(props);
  const [locked, setLocked] = useState(false);
  const [ghostMode, setGhostMode] = useState(false);
  const [hover, setHover] = useState<Cube | null>(null);
  const [coordinates, setCoordinates] = useState({ latitude: start.latitude, longitude: start.longitude });

  useEffect(() => {
    latest.current = props;
  });
  useEffect(() => {
    worldRef.current.colorIndex = colorIndex;
    worldRef.current.hasTurns = bank ? bank.turns > 0 : true;
  }, [colorIndex, bank]);

  useEffect(() => {
    const world = worldRef.current;
    let cancelled = false;
    let needsFull = true;
    let lastFullAt = 0;
    let lastFullPosition = { east: 0, north: 0 };
    let latestId = 0;
    let busy = false;

    world.onHover = setHover;

    (async () => {
      const { default: P5Class } = await import("p5");
      if (cancelled || !canvasHost.current) return;
      sketchRef.current = new P5Class(createWorldSketch(world, canvasHost.current), canvasHost.current);
    })().catch(() => latest.current.onToast("The world failed to load"));
    const host = canvasHost.current;
    const resizeObserver = new ResizeObserver(() => {
      if (host) sketchRef.current?.resizeCanvas(host.clientWidth, host.clientHeight);
    });
    if (host) resizeObserver.observe(host);

    // Keyboard: WASD/Space/Shift are held keys the sketch reads each frame; R reports the aimed cube.
    /** Records a held key (unless typing); G toggles ghost mode, and R and Space work while locked. */
    const onKeyDown = (event: KeyboardEvent) => {
      if (isTyping()) {
        world.keys.clear();
        return;
      }
      world.keys.add(event.code);
      if (event.code === "KeyG" && !event.repeat) {
        world.ghostMode = !world.ghostMode;
        setGhostMode(world.ghostMode);
      }
      if (!world.locked) return;
      if (event.code === "Space") event.preventDefault();
      if (event.code === "KeyR" && !event.repeat) void reportAimedCube();
    };
    /** Forgets a released key. */
    const onKeyUp = (event: KeyboardEvent) => world.keys.delete(event.code);
    /** Forgets every key when the window loses focus, so nothing keeps flying after alt-tab. */
    const onBlur = () => world.keys.clear();
    /** While locked, turns pointer movement into yaw and pitch. Native movementX/Y keeps every event, unlike per-frame p5 movedX. */
    const onMouseMove = (event: MouseEvent) => {
      if (!world.locked) return;
      world.yaw += event.movementX * LOOK_RADIANS_PER_PIXEL;
      world.pitch = clampPitch(world.pitch - event.movementY * LOOK_RADIANS_PER_PIXEL);
    };
    /** Mirrors the browser's pointer lock state into the world and the overlay; Esc arrives here too. */
    const onLockChange = () => {
      const isLocked = document.pointerLockElement !== null;
      world.locked = isLocked;
      setLocked(isLocked);
      if (isLocked) (document.activeElement as HTMLElement | null)?.blur?.(); // so Space cannot press a focused button
      else world.keys.clear();
    };
    /** Unlocked: a click on the canvas asks for pointer lock. Locked: right click deletes with any brush; left click deletes with the eraser, otherwise places (a ghost block in ghost mode). */
    const onMouseDown = (event: MouseEvent) => {
      if ((event.button !== 0 && event.button !== 2) || (event.target as Element).closest("button")) return;
      if (!world.locked) {
        if (event.button === 0) sketchRef.current?.requestPointerLock();
      } else if (event.button === 2 || latest.current.colorIndex === ERASER_INDEX) void removeAimed();
      else if (world.ghostMode) placeGhost();
      else void placeCube();
    };
    /** Stops the browser menu so right click can delete. */
    const onContextMenu = (event: MouseEvent) => event.preventDefault();
    let lastWheelStepAt = 0;
    /** Moves the selected brush (16 colors, then the eraser) one step per wheel notch (down is next, up is previous), wrapping around. */
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const now = performance.now();
      if (event.deltaY === 0 || now - lastWheelStepAt < WHEEL_STEP_MILLISECONDS) return;
      lastWheelStepAt = now;
      // ponytail: a trackpad flick steps about every 90 ms until it ends; add delta accumulation if that feels too fast.
      const brushCount = PALETTE.length + 1; // the eraser is the last brush
      latest.current.onColor((latest.current.colorIndex + Math.sign(event.deltaY) + brushCount) % brushCount);
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    window.addEventListener("mousemove", onMouseMove);
    document.addEventListener("pointerlockchange", onLockChange);
    const wrapperElement = wrapper.current;
    wrapperElement?.addEventListener("mousedown", onMouseDown);
    wrapperElement?.addEventListener("contextmenu", onContextMenu);
    wrapperElement?.addEventListener("wheel", onWheel, { passive: false });

    // Cube polling: `since` deltas every tick; full refresh every 30 s and after moving 50 m.
    /** Fetches cubes in a box around the player and merges them into the world. */
    async function poll() {
      if (busy || cancelled) return;
      busy = true;
      const origin = world.origin;
      const { east, north } = world.position;
      const full =
        needsFull ||
        Date.now() - lastFullAt > FULL_REFRESH_MILLISECONDS ||
        Math.hypot(east - lastFullPosition.east, north - lastFullPosition.north) > FULL_REFRESH_DISTANCE_METERS;
      const south = fromLocalMeters(origin, east, north - CUBE_LOAD_RADIUS_METERS).latitude;
      const northEdge = fromLocalMeters(origin, east, north + CUBE_LOAD_RADIUS_METERS).latitude;
      const west = fromLocalMeters(origin, east - CUBE_LOAD_RADIUS_METERS, north).longitude;
      const eastEdge = fromLocalMeters(origin, east + CUBE_LOAD_RADIUS_METERS, north).longitude;
      try {
        const data = await getJson<CubesResponse>(
          `/api/cubes?south=${south}&west=${west}&north=${northEdge}&east=${eastEdge}${full ? "" : `&since=${latestId}`}`,
        );
        if (cancelled || world.origin !== origin) return; // origin moved mid-request; next tick refetches
        if (full) {
          for (const id of [...world.cubes.keys()]) if (id > 0) world.cubes.delete(id); // keep optimistic ones
          needsFull = false;
          lastFullAt = Date.now();
          lastFullPosition = { east, north };
          world.dirty = true;
        }
        for (const id of data.removedIds) world.cubes.delete(id);
        for (const cube of data.cubes) world.cubes.set(cube.id, cube);
        if (data.cubes.length > 0 || data.removedIds.length > 0) world.dirty = true;
        latestId = data.latestId;
      } catch {
        // ponytail: polling errors are silent; the next tick retries.
      } finally {
        busy = false;
      }
    }
    void poll();
    const pollTimer = setInterval(poll, CUBE_POLL_MILLISECONDS);

    // Coordinates HUD and re-origin, four times a second.
    const housekeepingTimer = setInterval(() => {
      const { east, north } = world.position;
      if (Math.hypot(east, north) > REORIGIN_DISTANCE_METERS) {
        world.origin = fromLocalMeters(world.origin, east, north);
        world.position = { ...world.position, east: 0, north: 0 };
        world.dirty = true;
        needsFull = true;
      }
      setCoordinates(fromLocalMeters(world.origin, world.position.east, world.position.north));
    }, 250);

    /** Returns true (after a toast) when the bank is known to be empty, so the click should not hit the server. */
    function outOfTurns(): boolean {
      const { bank: current, onToast: toast } = latest.current;
      if (!current || current.turns > 0) return false;
      toast(messageForError(new ApiRequestError("", "no_turns", current.nextTurnAt ?? undefined)));
      return true;
    }

    /** Places a cube in the aimed slot: validates, inserts optimistically, POSTs, and rolls back with a toast on error. */
    async function placeCube() {
      const { onToast: toast, colorIndex: color, displayName: name } = latest.current;
      const target = world.target;
      if (!target) return;
      if (target.slot.level >= MAX_BUILD_HEIGHT_CUBES) return toast("Height limit reached!");
      if (!target.valid) return toast("Can't place a cube there");
      if (outOfTurns()) return;
      const { row, column, level } = target.slot;
      const center = cellCenter(row, column);
      const temporaryId = -Date.now();
      world.cubes.set(temporaryId, {
        id: temporaryId, row, column, level, latitude: center.latitude, longitude: center.longitude,
        colorIndex: color, creatorName: name, placedAt: new Date().toISOString(),
      });
      world.dirty = true; // also drops a ghost block that sat in this slot
      try {
        const body: PlaceRequest = { latitude: center.latitude, longitude: center.longitude, level, colorIndex: color };
        const response = await postJson<PlaceResponse>("/api/cubes", body);
        world.cubes.delete(temporaryId);
        world.cubes.set(response.cube.id, response.cube);
        world.dirty = true;
        latest.current.onBank(response);
      } catch (error) {
        world.cubes.delete(temporaryId);
        world.dirty = true;
        toast(messageForError(error));
        if (error instanceof ApiRequestError && error.code === "no_turns") latest.current.onNoTurns(error.nextTurnAt);
      }
    }

    /** Puts a free, client-only ghost block in the aimed slot (never sent to the server). */
    function placeGhost() {
      const target = world.target;
      if (!target) return;
      if (target.slot.level >= MAX_BUILD_HEIGHT_CUBES) return latest.current.onToast("Height limit reached!");
      if (!target.valid) return latest.current.onToast("Can't place a ghost block there");
      const { row, column, level } = target.slot;
      const key = cellKey(row, column, level);
      if (world.ghosts.has(key)) return;
      const center = cellCenter(row, column);
      world.ghosts.set(key, {
        id: 0, row, column, level, latitude: center.latitude, longitude: center.longitude,
        colorIndex: latest.current.colorIndex, creatorName: "", placedAt: "",
      });
      world.ghostsDirty = true;
    }

    /** Right click: removes the aimed ghost block for free, or deletes the aimed real cube for 1 turn (optimistic, rolled back on error). */
    async function removeAimed() {
      const { onToast: toast } = latest.current;
      const cube = world.target?.cube;
      if (!cube) return toast("Aim at a cube to delete it");
      if (cube.id === 0) {
        world.ghosts.delete(cellKey(cube.row, cube.column, cube.level));
        world.ghostsDirty = true;
        return;
      }
      if (cube.id < 0) return toast("Wait for that cube to finish placing");
      if (outOfTurns()) return;
      world.cubes.delete(cube.id);
      world.dirty = true;
      try {
        const body: RemoveRequest = { cubeId: cube.id };
        const response = await postJson<RemoveResponse>("/api/cubes/remove", body);
        latest.current.onBank(response);
      } catch (error) {
        // Already gone on the server (not_found) stays removed; any other failure puts the cube back.
        if (!(error instanceof ApiRequestError && error.code === "not_found")) {
          world.cubes.set(cube.id, cube);
          world.dirty = true;
        }
        toast(messageForError(error));
        if (error instanceof ApiRequestError && error.code === "no_turns") latest.current.onNoTurns(error.nextTurnAt);
      }
    }

    /** Reports the cube under the crosshair to moderators. ponytail: fixed reason and no confirm step; add a prompt if reports get abused. */
    async function reportAimedCube() {
      const { onToast: toast, displayName: name } = latest.current;
      const cube = world.target?.cube;
      if (!cube || cube.id === 0) return;
      if (cube.id < 0) return toast("Wait for that cube to finish placing");
      if (cube.creatorName === name) return toast("That is your own cube");
      try {
        const body: ReportRequest = { targetType: "cube", targetId: cube.id, reason: "inappropriate" };
        await postJson("/api/reports", body);
        toast(FEATURES.names ? `Reported ${cube.creatorName}'s cube` : "Reported cube");
      } catch (error) {
        toast(messageForError(error));
      }
    }

    return () => {
      cancelled = true;
      clearInterval(pollTimer);
      clearInterval(housekeepingTimer);
      resizeObserver.disconnect();
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("mousemove", onMouseMove);
      document.removeEventListener("pointerlockchange", onLockChange);
      wrapperElement?.removeEventListener("mousedown", onMouseDown);
      wrapperElement?.removeEventListener("contextmenu", onContextMenu);
      wrapperElement?.removeEventListener("wheel", onWheel);
      if (document.pointerLockElement) document.exitPointerLock();
      world.locked = false;
      world.onHover = () => {};
      sketchRef.current?.remove();
      sketchRef.current = null;
    };
  }, []);

  /** Leaves the world and asks the globe to fly to the player's current coordinates. */
  function backToGlobe() {
    const world = worldRef.current;
    const { latitude, longitude } = fromLocalMeters(world.origin, world.position.east, world.position.north);
    onExit(latitude, longitude);
  }

  const reportable = hover !== null && hover.id > 0 && hover.creatorName !== displayName;
  return (
    <div className="world" ref={wrapper} data-locked={locked}>
      <div ref={canvasHost} className="fill" />
      {locked && <div className="crosshair" aria-hidden="true" />}
      {locked && hover && (
        <div className="panel crosshair-tip">
          {FEATURES.names && <strong>{hover.creatorName}</strong>}
          <span>{new Date(hover.placedAt).toLocaleString()}</span>
          {reportable && <span className="muted">R to report</span>}
        </div>
      )}
      <Minimap worldRef={worldRef} />
      {ghostMode && <div className="panel ghost-badge">Ghost mode</div>}
      <div className="panel world-coordinates" aria-label="Your coordinates">
        {coordinates.latitude.toFixed(5)}, {coordinates.longitude.toFixed(5)}
      </div>
      {!locked && (
        <div className="world-overlay">
          <div className="panel world-menu">
            <h2>Click to play</h2>
            <dl className="controls">
              <dt>Mouse</dt><dd>look around</dd>
              <dt>W A S D</dt><dd>move</dd>
              <dt>Space / Shift</dt><dd>fly up / down</dd>
              <dt>Ctrl</dt><dd>hold to fly faster</dd>
              <dt>Left click</dt><dd>place a cube (1 turn)</dd>
              <dt>Right click</dt><dd>delete a cube (1 turn)</dd>
              <dt>Eraser brush</dt><dd>left click deletes too</dd>
              <dt>Scroll</dt><dd>change color / eraser</dd>
              <dt>G</dt><dd>ghost mode (free, only you see them)</dd>
              <dt>R</dt><dd>report the cube you aim at</dd>
              <dt>Esc</dt><dd>release the mouse</dd>
            </dl>
            <p className="muted">{coordinates.latitude.toFixed(5)}, {coordinates.longitude.toFixed(5)}</p>
            <button className="panel-button" onClick={backToGlobe}>Back to globe</button>
          </div>
        </div>
      )}
    </div>
  );
}
