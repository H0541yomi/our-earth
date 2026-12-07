"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type P5 from "p5";
import { CUBE_LOAD_RADIUS_METERS, CUBE_POLL_MILLISECONDS, PALETTE, ERASER_INDEX, MAX_BUILD_HEIGHT_CUBES, FEATURES } from "@/lib/constants";
import { cellCenter, cellKey, fromLocalMeters } from "@/lib/grid";
import { ApiRequestError, creditsAt, getJson, messageForError, postJson, shortOfCreditsMessage, type HeldBank } from "@/lib/client/api";
import { clampPitch, LOOK_RADIANS_PER_PIXEL } from "@/lib/client/placement";
import { createWorld, createWorldSketch, mergeForeignGhosts, type GhostBlock, type GhostVisibility } from "@/lib/client/worldSketch";
import type {
  CostResponse, CreditBank, Cube, CubesResponse, GhostResponse, PlaceRequest, PlaceResponse, RemoveGhostRequest, RemoveRequest, RemoveResponse,
  ReportRequest,
} from "@/lib/types";
import { GhostVisibilityMenu, Modal } from "./Hud";
import Minimap from "./Minimap";

export type WorldStart = { latitude: number; longitude: number; heading: number; key: number };

const FULL_REFRESH_MILLISECONDS = 30_000;
/** Moving this far from the last full load triggers another full load, so the loaded box stays around the player. */
const FULL_REFRESH_DISTANCE_METERS = 50;
/** Float precision and the flat-Earth math both degrade with distance, so past this we move the origin to the player. */
const REORIGIN_DISTANCE_METERS = 2000;
/** The shown cube price is re-read after moving this far, or after this long (activity changes prices over time). */
const COST_REFRESH_DISTANCE_METERS = 30;
const COST_REFRESH_MILLISECONDS = 20_000;
/** localStorage key set once the player has closed the controls help, so it only opens by itself on the first visit. */
const HELP_SEEN_KEY = "our-earth:help-seen";
/** localStorage key for the player's ghost visibility choice. */
const GHOST_VISIBILITY_KEY = "our-earth:ghost-visibility";

/** Reads the saved ghost visibility, defaulting to public so players see each other's blueprints. */
function savedGhostVisibility(): GhostVisibility {
  const saved = localStorage.getItem(GHOST_VISIBILITY_KEY);
  return saved === "none" || saved === "private" ? saved : "public";
}
/** Wheel events closer together than this count as one notch, so one notch (or a trackpad flick burst) moves one color. */
const WHEEL_STEP_MILLISECONDS = 90;

type Props = {
  start: WorldStart;
  colorIndex: number;
  displayName: string;
  bank: HeldBank | null;
  onExit: (latitude: number, longitude: number) => void;
  onToast: (message: string) => void;
  onColor: (index: number) => void;
  onBank: (bank: CreditBank) => void;
  onNoCredits: () => void;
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
 * change color, G for free ghost blocks (shared, fade after 15 s; click one outside ghost mode to build it for real), R to report.
 * The top-right ghost menu picks which ghost blocks show (none, private, public). Loads and polls nearby cubes and ghosts, shows a
 * minimap (click it to go back to the globe) and the player's coordinates. Esc frees the mouse so HUD elements can be clicked;
 * the ? button opens the controls help, which also opens by itself on the first visit.
 */
export default function WorldView(props: Props) {
  const { start, colorIndex, displayName, onExit } = props;
  const wrapper = useRef<HTMLDivElement>(null);
  const canvasHost = useRef<HTMLDivElement>(null);
  const sketchRef = useRef<P5 | null>(null);
  const worldRef = useRef(createWorld({ latitude: start.latitude, longitude: start.longitude }, start.heading, savedGhostVisibility()));
  const latest = useRef(props);
  const [locked, setLocked] = useState(false);
  const [ghostMode, setGhostMode] = useState(false);
  const [ghostVisibility, setGhostVisibility] = useState<GhostVisibility>(savedGhostVisibility);
  const [hover, setHover] = useState<Cube | null>(null);
  const [coordinates, setCoordinates] = useState({ latitude: start.latitude, longitude: start.longitude });
  const [cost, setCost] = useState<number | null>(null);
  const [helpOpen, setHelpOpen] = useState(() => !localStorage.getItem(HELP_SEEN_KEY));

  /** Switches which ghost blocks show, applies it to the sketch right away and remembers it. */
  const changeGhostVisibility = useCallback((visibility: GhostVisibility) => {
    localStorage.setItem(GHOST_VISIBILITY_KEY, visibility);
    worldRef.current.ghostVisibility = visibility;
    worldRef.current.ghostsDirty = true;
    setGhostVisibility(visibility);
  }, []);

  /** Closes the controls help and remembers that the player has seen it. */
  const closeHelp = useCallback(() => {
    localStorage.setItem(HELP_SEEN_KEY, "1");
    setHelpOpen(false);
  }, []);

  useEffect(() => {
    latest.current = props;
  });
  useEffect(() => {
    worldRef.current.colorIndex = colorIndex;
  }, [colorIndex]);

  useEffect(() => {
    const world = worldRef.current;
    let cancelled = false;
    let needsFull = true;
    let lastFullAt = 0;
    let lastFullPosition = { east: 0, north: 0 };
    let latestId = 0;
    let busy = false;
    // Price of a cube around the player (null until the first answer), and where/when it was read.
    let cost: number | null = null;
    let costPosition: { east: number; north: number } | null = null;
    let costFetchedAt = 0;
    let costBusy = false;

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
    /**
     * Unlocked: a click on the world (not on a button or HUD element marked data-hud) asks for pointer lock.
     * Locked: right click deletes with any brush; left click deletes with the eraser, otherwise places (a ghost block in ghost mode).
     */
    const onMouseDown = (event: MouseEvent) => {
      if ((event.button !== 0 && event.button !== 2) || (event.target as Element).closest("button, [data-hud]")) return;
      if (!world.locked) {
        if (event.button === 0) sketchRef.current?.requestPointerLock();
      } else if (event.button === 2 || latest.current.colorIndex === ERASER_INDEX) void removeAimed();
      else if (world.ghostMode) void placeGhost();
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
          `/api/cubes?south=${south}&west=${west}&north=${northEdge}&east=${eastEdge}${full ? "" : `&since=${latestId}`}` +
            (world.ghostVisibility === "public" ? "&ghosts=1" : ""),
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
        if (data.ghosts) mergeForeignGhosts(world, data.ghosts, Date.now());
        latestId = data.latestId;
      } catch {
        // ponytail: polling errors are silent; the next tick retries.
      } finally {
        busy = false;
      }
    }
    void poll();
    const pollTimer = setInterval(poll, CUBE_POLL_MILLISECONDS);

    /** Reads the price of a cube at the player's position from the server. ponytail: priced at the player, not the aimed slot (at most 12 m away). */
    async function refreshCost() {
      costBusy = true;
      const origin = world.origin;
      const { east, north } = world.position;
      const point = fromLocalMeters(origin, east, north);
      try {
        const data = await getJson<CostResponse>(`/api/cost?latitude=${point.latitude}&longitude=${point.longitude}`);
        if (cancelled) return;
        cost = data.cost;
        setCost(data.cost);
      } catch {
        // ponytail: silent; retried after COST_REFRESH_MILLISECONDS.
      } finally {
        costPosition = world.origin === origin ? { east, north } : null;
        costFetchedAt = Date.now();
        costBusy = false;
      }
    }

    // Coordinates HUD, re-origin, cube price and whether it is affordable, four times a second.
    const housekeepingTimer = setInterval(() => {
      const { east, north } = world.position;
      if (Math.hypot(east, north) > REORIGIN_DISTANCE_METERS) {
        world.origin = fromLocalMeters(world.origin, east, north);
        world.position = { ...world.position, east: 0, north: 0 };
        world.dirty = true;
        needsFull = true;
        costPosition = null;
      }
      setCoordinates(fromLocalMeters(world.origin, world.position.east, world.position.north));
      const movedAway = !costPosition || Math.hypot(east - costPosition.east, north - costPosition.north) > COST_REFRESH_DISTANCE_METERS;
      if (!costBusy && (movedAway || Date.now() - costFetchedAt > COST_REFRESH_MILLISECONDS)) void refreshCost();
      const current = latest.current.bank;
      world.canAfford = cost === null || !current || creditsAt(current, Date.now()) >= cost;
    }, 250);

    /** Returns true (after a toast) when the balance is known to be below the local price, so the click should not hit the server. */
    function outOfCredits(): boolean {
      const { bank: current, onToast: toast } = latest.current;
      const now = Date.now();
      if (!current || cost === null || creditsAt(current, now) >= cost) return false;
      toast(shortOfCreditsMessage(current, cost, now));
      return true;
    }

    /** Shows the toast for a failed place/remove; on "no_credits" also re-reads the bank and the price, since the local copies were stale. */
    function reportFailure(error: unknown) {
      latest.current.onToast(messageForError(error));
      if (error instanceof ApiRequestError && error.code === "no_credits") {
        latest.current.onNoCredits();
        costFetchedAt = 0;
      }
    }

    /** Places a cube in the aimed slot: validates, inserts optimistically, POSTs, and rolls back with a toast on error. */
    async function placeCube() {
      const { onToast: toast, colorIndex: color, displayName: name } = latest.current;
      const target = world.target;
      if (!target) return;
      if (target.slot.level >= MAX_BUILD_HEIGHT_CUBES) return toast("Height limit reached!");
      if (!target.valid) return toast("Can't place a cube there");
      if (outOfCredits()) return;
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
        costFetchedAt = 0; // this placement counts toward the area's activity, so re-read the price
      } catch (error) {
        world.cubes.delete(temporaryId);
        world.dirty = true;
        reportFailure(error);
      }
    }

    /**
     * Puts a free ghost block in the aimed slot (replacing another player's there), then shares it so public viewers see it.
     * If sharing fails the ghost stays as a private one; if it was removed before sharing answered, the share is withdrawn.
     */
    async function placeGhost() {
      const { onToast: toast, colorIndex: color } = latest.current;
      const target = world.target;
      if (!target) return;
      if (world.ghostVisibility === "none") return toast("Ghost blocks are hidden. Pick Private or Public in the ghost menu");
      if (target.slot.level >= MAX_BUILD_HEIGHT_CUBES) return toast("Height limit reached!");
      if (!target.valid) return toast("Can't place a ghost block there");
      const { row, column, level } = target.slot;
      const key = cellKey(row, column, level);
      if (world.ghosts.get(key)?.mine) return;
      const center = cellCenter(row, column);
      const ghost: GhostBlock = {
        cube: { id: 0, row, column, level, latitude: center.latitude, longitude: center.longitude, colorIndex: color, creatorName: "", placedAt: "" },
        placedAt: Date.now(),
        mine: true,
        serverId: null,
      };
      world.ghosts.set(key, ghost);
      world.ghostsDirty = true;
      try {
        const body: PlaceRequest = { latitude: center.latitude, longitude: center.longitude, level, colorIndex: color };
        const { id } = await postJson<GhostResponse>("/api/ghosts", body);
        ghost.serverId = id;
        if (world.ghosts.get(key) !== ghost) void withdrawGhost(id);
      } catch (error) {
        if (error instanceof ApiRequestError && error.code === "rate_limited") toast("Too many ghost blocks at once. Wait for some to fade");
      }
    }

    /** Removes one of my shared ghosts from the server early. Fire and forget: it expires on its own anyway. */
    async function withdrawGhost(ghostId: number) {
      const body: RemoveGhostRequest = { ghostId };
      await postJson("/api/ghosts/remove", body).catch(() => {});
    }

    /** Right click: removes the aimed ghost block for free, or deletes the aimed real cube for the spot's price (optimistic, rolled back on error). */
    async function removeAimed() {
      const { onToast: toast } = latest.current;
      const cube = world.target?.cube;
      if (!cube) return toast("Aim at a cube to delete it");
      if (cube.id === 0) {
        const key = cellKey(cube.row, cube.column, cube.level);
        const ghost = world.ghosts.get(key);
        if (!ghost?.mine) return toast("That's another player's ghost block. It fades on its own");
        world.ghosts.delete(key);
        world.ghostsDirty = true;
        if (ghost.serverId !== null) void withdrawGhost(ghost.serverId);
        return;
      }
      if (cube.id < 0) return toast("Wait for that cube to finish placing");
      if (outOfCredits()) return;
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
        reportFailure(error);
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
      <Minimap worldRef={worldRef} onClick={backToGlobe} />
      {ghostMode && <div className="panel ghost-badge">Ghost mode</div>}
      <div className="panel world-coordinates" aria-label="Your coordinates and the price of a cube here">
        {coordinates.latitude.toFixed(5)}, {coordinates.longitude.toFixed(5)}
        {cost !== null && <div className="world-cost">{cost.toLocaleString()} credits per cube here</div>}
      </div>
      {!locked && !helpOpen && <div className="panel play-hint">Click to play</div>}
      <GhostVisibilityMenu value={ghostVisibility} onChange={changeGhostVisibility} />
      <button className="panel-button icon-button help-button" data-hud onClick={() => setHelpOpen(true)} aria-label="Controls help" title="Controls">
        ?
      </button>
      {helpOpen && (
        <Modal title="How to play" onClose={closeHelp}>
          <dl className="controls">
            <dt>Mouse</dt><dd>look around</dd>
            <dt>W A S D</dt><dd>move</dd>
            <dt>Space / Shift</dt><dd>fly up / down</dd>
            <dt>Ctrl</dt><dd>hold to fly faster</dd>
            <dt>Left click</dt><dd>place a cube (costs credits{cost !== null ? `: ${cost.toLocaleString()} here` : ""})</dd>
            <dt>Right click</dt><dd>delete a cube (same price)</dd>
            <dt>Eraser brush</dt><dd>left click deletes too</dd>
            <dt>Scroll</dt><dd>change color / eraser</dd>
            <dt>G</dt><dd>ghost mode: free blueprint blocks that fade after 15 s; click one with G off to build it</dd>
            <dt>Ghost menu</dt><dd>top right: None hides all ghost blocks, Private only shows yours, Public shows everyone&apos;s</dd>
            <dt>R</dt><dd>report the cube you aim at</dd>
            <dt>Esc</dt><dd>free the mouse to use the buttons</dd>
            <dt>Minimap</dt><dd>click it to go back to the globe</dd>
          </dl>
          <button className="panel-button" onClick={closeHelp}>Got it</button>
        </Modal>
      )}
    </div>
  );
}
