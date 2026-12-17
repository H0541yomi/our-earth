"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type P5 from "p5";
import { availableColorIndices } from "@/lib/colors";
import { CUBE_LOAD_RADIUS_METERS, CUBE_POLL_MILLISECONDS, MAX_BUILD_HEIGHT_CUBES, MAX_CUBES_PER_RESPONSE, FEATURES, LIKES_PER_DAY, UNDO_SECONDS } from "@/lib/constants";
import { cellCenter, cellKey, fromLocalMeters } from "@/lib/grid";
import { ApiRequestError, creditsAt, getJson, messageForError, postJson, type HeldBank } from "@/lib/client/api";
import { clampPitch, LOOK_RADIANS_PER_PIXEL, type Slot } from "@/lib/client/placement";
import { forgetWorld, saveWorld } from "@/lib/client/savedView";
import {
  createWorld, createWorldSketch, mergeForeignGhosts, refreshConnectedGhosts, type GhostBlock, type GhostVisibility,
} from "@/lib/client/worldSketch";
import type {
  CostResponse, CreditBank, Cube, CubesResponse, GhostResponse, LikeRequest, LikeResponse, PlaceRequest, PlaceResponse, RefreshGhostsRequest, RemoveGhostRequest,
  RemoveRequest, RemoveResponse, ReportRequest,
} from "@/lib/types";
import { GhostVisibilityMenu, Modal } from "./Hud";
import Minimap from "./Minimap";
import TouchControls, { isTouchDevice, TouchHelp, type TouchAction } from "./TouchControls";

/** Where to enter the world. `up` (eye height, meters) and `pitch` (radians) are set when restoring a saved spot after a reload. */
export type WorldStart = { latitude: number; longitude: number; heading: number; key: number; up?: number; pitch?: number };

const FULL_REFRESH_MILLISECONDS = 30_000;
/** Ghosts are fetched on every this-many-th cube poll (every 4.5 s): a full list can be thousands of ghosts, and they last 20 minutes. */
const GHOST_POLL_EVERY = 3;
/** Moving this far from the last full load triggers another full load, so the loaded box stays around the player. */
const FULL_REFRESH_DISTANCE_METERS = 50;
/** Float precision and the flat-Earth math both degrade with distance, so past this we move the origin to the player. */
const REORIGIN_DISTANCE_METERS = 2000;
/** The shown cube price is re-read after moving this far, or after this long (activity changes prices over time). */
const COST_REFRESH_DISTANCE_METERS = 30;
const COST_REFRESH_MILLISECONDS = 20_000;
/**
 * Restarting my ghosts in a structure I build onto walks the whole structure (~30 ms and up to 10k ids sent at 10k ghosts),
 * so it runs at most this often; slots placed in between are walked together on the next run. Ghosts live 20 minutes.
 */
const STRUCTURE_REFRESH_MILLISECONDS = 30_000;
/** localStorage key for the player's ghost visibility choice. */
const GHOST_VISIBILITY_KEY = "our-earth:ghost-visibility";

/** Creates the World for an entry point, restoring eye height and pitch when the entry is a saved spot. */
function worldFor(start: WorldStart) {
  const world = createWorld({ latitude: start.latitude, longitude: start.longitude }, start.heading, savedGhostVisibility());
  if (start.up !== undefined) world.position = { ...world.position, up: start.up };
  if (start.pitch !== undefined) world.pitch = clampPitch(start.pitch);
  return world;
}

/** Reads the saved ghost visibility, defaulting to public so players see each other's blueprints. */
function savedGhostVisibility(): GhostVisibility {
  const saved = localStorage.getItem(GHOST_VISIBILITY_KEY);
  return saved === "none" || saved === "private" ? saved : "public";
}
/** Color scrolling: the first wheel event after this long a pause always moves one color (a single mouse notch). */
const WHEEL_IDLE_MILLISECONDS = 250;
/** While scrolling continues, another step needs this much scroll (in pixels) and at least this long since the last step. */
const WHEEL_PIXELS_PER_STEP = 150;
const WHEEL_STEP_MILLISECONDS = 200;
/** Pixels per wheel "line" or "page", for browsers (Firefox) that report wheel deltas in those units. */
const WHEEL_LINE_PIXELS = 40;
const WHEEL_PAGE_PIXELS = 800;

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
  /** Called whenever an action is refused for lack of credits, so the balance can shake. */
  onShortOfCredits: () => void;
};

/** Returns true while the player is typing in a field, so game keys must be ignored. */
function isTyping(): boolean {
  const element = document.activeElement;
  const inField = element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || (element as HTMLElement | null)?.isContentEditable;
  return Boolean(inField);
}

/**
 * Full-screen first-person p5 WEBGL world for placing cubes. Click to lock the mouse, fly with
 * WASD/Space/Shift (Ctrl to sprint), aim with the center crosshair, left click to place, right click to delete, wheel or arrow keys to
 * change color, G for free ghost blocks (shared, fade after 20 min unless you keep building onto their structure, or when their builder goes offline; click one outside
 * ghost mode to build it for real), E to give someone's cube kudos (pays its builder if online), R to report.
 * The top-right ghost menu picks which ghost blocks show (none, private, public). Loads and polls nearby cubes and ghosts, shows a
 * minimap (click it to go back to the globe) and the player's coordinates. Esc frees the mouse so HUD elements can be clicked;
 * the ? button opens the controls help. On touch devices TouchControls
 * (joystick, drag to look, tap with a brush) replaces pointer lock, the mouse and the keys.
 */
export default function WorldView(props: Props) {
  const { start, colorIndex, displayName, onExit } = props;
  const wrapper = useRef<HTMLDivElement>(null);
  const canvasHost = useRef<HTMLDivElement>(null);
  const sketchRef = useRef<P5 | null>(null);
  const worldRef = useRef(worldFor(start));
  // Dev server only: exposes the world as window.ourEarthWorld so a capture script can steer the camera frame by frame (promo footage).
  useEffect(() => {
    if (process.env.NODE_ENV === "development") (window as unknown as { ourEarthWorld: unknown }).ourEarthWorld = worldRef.current;
  }, []);
  const latest = useRef(props);
  // Touch devices have no pointer lock: the world counts as locked (playing) from the start.
  const [touch] = useState(isTouchDevice);
  const [locked, setLocked] = useState(touch);
  const [ghostMode, setGhostMode] = useState(false);
  const [ghostVisibility, setGhostVisibility] = useState<GhostVisibility>(savedGhostVisibility);
  const [hover, setHover] = useState<Cube | null>(null);
  const [coordinates, setCoordinates] = useState({ latitude: start.latitude, longitude: start.longitude });
  const [cost, setCost] = useState<number | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  // Blocks fetched so far while a fresh load pages through a busy area (null when no such load is running).
  const [loadingBlocks, setLoadingBlocks] = useState<number | null>(null);
  /** Runs a touch tap or button action; set by the world effect, where the place/delete/ghost/kudos functions live. */
  const touchActionRef = useRef<(action: TouchAction) => void>(() => {});

  /** Turns ghost mode on or off from the touch brush, the same state the G key toggles. */
  const changeGhostMode = useCallback((on: boolean) => {
    worldRef.current.ghostMode = on;
    setGhostMode(on);
  }, []);

  /** Switches which ghost blocks show, applies it to the sketch right away and remembers it. */
  const changeGhostVisibility = useCallback((visibility: GhostVisibility) => {
    localStorage.setItem(GHOST_VISIBILITY_KEY, visibility);
    worldRef.current.ghostVisibility = visibility;
    worldRef.current.ghostsDirty = true;
    setGhostVisibility(visibility);
  }, []);

  /** Deletes all of my ghost blocks, here and on the server, so other players stop seeing them too. */
  const clearMyGhosts = useCallback(async () => {
    const world = worldRef.current;
    /** Drops my ghosts from the local map; returns how many went. */
    const dropMine = () => {
      let count = 0;
      for (const [key, ghost] of world.ghosts) {
        if (!ghost.mine) continue;
        world.ghosts.delete(key);
        count += 1;
      }
      if (count) world.ghostsDirty = true;
      return count;
    };
    const count = dropMine();
    if (!count) return latest.current.onToast("You have no ghost blocks");
    const body: RemoveGhostRequest = { all: true };
    await postJson("/api/ghosts/remove", body).catch(() => latest.current.onToast("Clearing ghost blocks failed. Try again"));
    // A poll that was in flight during the delete can bring them back once; drop those too.
    // ponytail: a ghost placement still in flight lands after the delete and stays until it expires.
    dropMine();
  }, []);

  /** Closes the controls help. */
  const closeHelp = useCallback(() => setHelpOpen(false), []);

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
    let pollCount = 0;
    let latestGhostId = 0;
    let ghostsFullAt = 0;
    // Price of a cube around the player (null until the first answer), and where/when it was read.
    let cost: number | null = null;
    let costPosition: { east: number; north: number } | null = null;
    let costFetchedAt = 0;
    let costBusy = false;
    // My most recent placement (id and local time), so deleting it within UNDO_SECONDS skips the local "not enough credits" check.
    let lastPlaced: { id: number; at: number } | null = null;
    // Slots I placed since the last structure refresh, its timer, and when it last ran (see STRUCTURE_REFRESH_MILLISECONDS).
    let pendingRefreshSlots: Slot[] = [];
    let structureRefreshTimer: ReturnType<typeof setTimeout> | null = null;
    let lastStructureRefreshAt = 0;

    world.onHover = setHover;
    const touchDevice = isTouchDevice();
    if (touchDevice) world.locked = true;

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

    /** Selects the next (+1) or previous (-1) color, wrapping around: the fixed palette, then this week's limited colors. */
    const stepColor = (direction: number) => {
      const colors = availableColorIndices(Date.now());
      const position = Math.max(0, colors.indexOf(latest.current.colorIndex));
      latest.current.onColor(colors[(position + direction + colors.length) % colors.length]);
    };
    // Keyboard: WASD/Space/Shift are held keys the sketch reads each frame; R reports the aimed cube.
    /** Records a held key (unless typing); G toggles ghost mode, and E (kudos), R (report), Space and the arrow keys (change color) work while locked. */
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
      if (event.code === "KeyE" && !event.repeat) void likeAimedCube();
      if (event.code.startsWith("Arrow")) {
        event.preventDefault(); // keep the page from scrolling
        if (!event.repeat) stepColor(event.code === "ArrowDown" || event.code === "ArrowRight" ? 1 : -1);
      }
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
     * Unlocked: a click anywhere on screen that is not part of the HUD (a button, field, link, panel, or data-hud element) asks
     * for pointer lock. Listened for on the window, so clicks anywhere count, not only those inside the 3D view's element.
     * Locked: right click deletes; left click places (a ghost block in ghost mode).
     */
    const onMouseDown = (event: MouseEvent) => {
      if ((event.button !== 0 && event.button !== 2) || (event.target as Element).closest("button, input, a, .panel, [data-hud]")) return;
      if (!world.locked) {
        if (event.button === 0) sketchRef.current?.requestPointerLock();
      } else if (event.button === 2) void removeAimed();
      else if (world.ghostMode) void placeGhost();
      else void placeCube();
    };
    /** Stops the browser menu so right click can delete. */
    const onContextMenu = (event: MouseEvent) => event.preventDefault();
    let lastWheelAt = 0;
    let lastWheelStepAt = 0;
    let wheelPixels = 0;
    /**
     * Moves the selected color (up is next, down is previous, wrapping around): one step for the first wheel event after
     * a pause, then one per WHEEL_PIXELS_PER_STEP of further scrolling, at most every WHEEL_STEP_MILLISECONDS, so a long
     * spin or a trackpad swipe does not race through the palette.
     */
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      if (event.deltaY === 0) return;
      const now = performance.now();
      const pixels = event.deltaY * (event.deltaMode === 1 ? WHEEL_LINE_PIXELS : event.deltaMode === 2 ? WHEEL_PAGE_PIXELS : 1);
      const fresh = now - lastWheelAt > WHEEL_IDLE_MILLISECONDS;
      lastWheelAt = now;
      if (fresh || Math.sign(pixels) !== Math.sign(wheelPixels)) wheelPixels = 0; // a new gesture, or the direction flipped
      wheelPixels += pixels;
      const ready = fresh || (Math.abs(wheelPixels) >= WHEEL_PIXELS_PER_STEP && now - lastWheelStepAt >= WHEEL_STEP_MILLISECONDS);
      if (!ready) return;
      lastWheelStepAt = now;
      wheelPixels = 0;
      stepColor(-Math.sign(pixels));
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    // Touch taps fire compatibility mouse events, which must not place cubes or jerk the view: touch has its own controls.
    if (!touchDevice) window.addEventListener("mousemove", onMouseMove);
    document.addEventListener("pointerlockchange", onLockChange);
    const wrapperElement = wrapper.current;
    if (!touchDevice) window.addEventListener("mousedown", onMouseDown);
    touchActionRef.current = (action) => void { place: placeCube, delete: removeAimed, ghost: placeGhost, kudos: likeAimedCube }[action]();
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
      const withGhosts = world.ghostVisibility !== "none" && pollCount++ % GHOST_POLL_EVERY === 0;
      // ponytail: ghost details are re-sent in full every 30 s / on a cube full refresh, which also heals any ghost a delta missed.
      const fullGhosts = full || Date.now() - ghostsFullAt > FULL_REFRESH_MILLISECONDS;
      // A fresh load (first one, or after re-origin) that needs more than one page shows the loading screen; the 30 s
      // refreshes page quietly because the old cubes stay on screen meanwhile.
      let showsLoading = false;
      const freshLoad = needsFull;
      try {
        const boxUrl = `/api/cubes?south=${south}&west=${west}&north=${northEdge}&east=${eastEdge}`;
        const data = await getJson<CubesResponse>(
          boxUrl + (full ? "" : `&since=${latestId}`) +
            (withGhosts ? `&ghosts=1${fullGhosts ? "" : `&ghostsSince=${latestGhostId}`}` : ""),
        );
        // The server caps each response, so a full load fetches every page before it replaces the cubes; otherwise a
        // busy box loses its newest cubes on each full refresh and they pop back in on the next delta.
        showsLoading = freshLoad && full && data.cubes.length >= MAX_CUBES_PER_RESPONSE;
        if (showsLoading) setLoadingBlocks(data.cubes.length);
        for (let page = data; full && page.cubes.length >= MAX_CUBES_PER_RESPONSE; ) {
          page = await getJson<CubesResponse>(`${boxUrl}&since=${data.latestId}`);
          data.cubes.push(...page.cubes);
          data.latestId = page.latestId;
          if (showsLoading && !cancelled) setLoadingBlocks(data.cubes.length);
        }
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
        if (data.ghosts && data.liveGhosts) {
          mergeForeignGhosts(world, data.liveGhosts, data.ghosts, Date.now());
          for (const [id] of data.liveGhosts) latestGhostId = Math.max(latestGhostId, id);
          if (fullGhosts) ghostsFullAt = Date.now();
        }
        latestId = data.latestId;
      } catch {
        // ponytail: polling errors are silent; the next tick retries.
      } finally {
        busy = false;
        // Hidden two frames later, so it stays up through the frame that builds the meshes for the new cubes.
        if (showsLoading && !cancelled) requestAnimationFrame(() => requestAnimationFrame(() => setLoadingBlocks(null)));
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
      const here = fromLocalMeters(world.origin, world.position.east, world.position.north);
      setCoordinates(here);
      saveWorld({ ...here, up: world.position.up, heading: (world.yaw * 180) / Math.PI, pitch: world.pitch });
      const movedAway = !costPosition || Math.hypot(east - costPosition.east, north - costPosition.north) > COST_REFRESH_DISTANCE_METERS;
      if (!costBusy && (movedAway || Date.now() - costFetchedAt > COST_REFRESH_MILLISECONDS)) void refreshCost();
      const current = latest.current.bank;
      world.canAfford = cost === null || !current || creditsAt(current, Date.now()) >= cost;
    }, 250);

    /** Toasts "Not enough credits! (balance/price)" (just the first part while either is unknown) and shakes the balance. */
    function showShortOfCredits() {
      const { bank: current, onToast: toast, onShortOfCredits } = latest.current;
      const amounts = current && cost !== null ? ` (${Math.floor(creditsAt(current, Date.now())).toLocaleString()}/${cost.toLocaleString()})` : "";
      toast(`Not enough credits!${amounts}`);
      onShortOfCredits();
    }

    /** Returns true (after showShortOfCredits) when the balance is known to be below the local price, so the click should not hit the server. */
    function outOfCredits(): boolean {
      const current = latest.current.bank;
      if (!current || cost === null || creditsAt(current, Date.now()) >= cost) return false;
      showShortOfCredits();
      return true;
    }

    /** Shows the toast for a failed place/remove; on "no_credits" also re-reads the bank and the price, since the local copies were stale. */
    function reportFailure(error: unknown) {
      if (!(error instanceof ApiRequestError && error.code === "no_credits")) return latest.current.onToast(messageForError(error));
      showShortOfCredits();
      latest.current.onNoCredits();
      costFetchedAt = 0;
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
        lastPlaced = { id: response.cube.id, at: Date.now() };
        latest.current.onBank(response);
        costFetchedAt = 0; // this placement counts toward the area's activity, so re-read the price
        refreshStructure(target.slot);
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
      const { onToast: toast, colorIndex: color, displayName: name } = latest.current;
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
        cube: { id: 0, row, column, level, latitude: center.latitude, longitude: center.longitude, colorIndex: color, creatorName: name, placedAt: "" },
        placedAt: Date.now(),
        mine: true,
        serverId: null,
      };
      world.ghosts.set(key, ghost);
      world.ghostsDirty = true;
      refreshStructure(target.slot);
      try {
        const body: PlaceRequest = { latitude: center.latitude, longitude: center.longitude, level, colorIndex: color };
        const { id } = await postJson<GhostResponse>("/api/ghosts", body);
        ghost.serverId = id;
        if (world.ghosts.get(key) !== ghost) void withdrawGhost(id);
      } catch (error) {
        if (error instanceof ApiRequestError && error.code === "rate_limited") toast("Too many ghost blocks at once. Wait for some to fade");
      }
    }

    /**
     * Queues a restart of my ghosts in the structure touching a block I just placed. Runs right away if the last run was
     * STRUCTURE_REFRESH_MILLISECONDS ago, otherwise once that much time has passed, together with every slot queued meanwhile.
     */
    function refreshStructure(slot: Slot) {
      pendingRefreshSlots.push(slot);
      if (structureRefreshTimer) return;
      structureRefreshTimer = setTimeout(flushStructureRefresh, Math.max(0, lastStructureRefreshAt + STRUCTURE_REFRESH_MILLISECONDS - Date.now()));
    }

    /** Restarts my ghosts in every structure touching the queued slots: locally now, and on the server (fire and forget). */
    function flushStructureRefresh() {
      structureRefreshTimer = null;
      lastStructureRefreshAt = Date.now();
      const ghostIds = refreshConnectedGhosts(world, pendingRefreshSlots, Date.now());
      pendingRefreshSlots = [];
      if (ghostIds.length === 0) return;
      const body: RefreshGhostsRequest = { ghostIds };
      void postJson("/api/ghosts/refresh", body).catch(() => {});
    }

    /** Removes one of my shared ghosts from the server early. Fire and forget: it expires on its own anyway. */
    async function withdrawGhost(ghostId: number) {
      const body: RemoveGhostRequest = { ghostId };
      await postJson("/api/ghosts/remove", body).catch(() => {});
    }

    /**
     * Right click: removes the aimed ghost block for free, or deletes the aimed real cube for the spot's price (optimistic, rolled
     * back on error). Deleting my latest cube within UNDO_SECONDS is an undo: free, and refunds what I paid for it.
     */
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
      const isUndo = lastPlaced?.id === cube.id && Date.now() - lastPlaced.at < UNDO_SECONDS * 1000; // the server has the final say
      if (!isUndo && outOfCredits()) return;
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

    /** Gives the cube under the crosshair kudos (someone else's, once) and says how many credits its builder got and how many kudos are left today. */
    async function likeAimedCube() {
      const { onToast: toast, displayName: name } = latest.current;
      const cube = world.target?.cube;
      if (!cube || cube.id === 0) return;
      if (cube.id < 0) return toast("Wait for that cube to finish placing");
      if (cube.creatorName === name) return toast("You can't give your own cube kudos");
      try {
        const body: LikeRequest = { cubeId: cube.id };
        const { creditsAwarded, usedToday } = await postJson<LikeResponse>("/api/cubes/like", body);
        toast(`Gave ${cube.creatorName} ${creditsAwarded.toLocaleString()} credits (${usedToday}/${LIKES_PER_DAY})`);
      } catch (error) {
        const ownMessage = error instanceof ApiRequestError && ["conflict", "invalid", "rate_limited"].includes(error.code);
        toast(ownMessage ? (error as ApiRequestError).message : messageForError(error));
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
      if (structureRefreshTimer) clearTimeout(structureRefreshTimer);
      forgetWorld(); // leaving the world (not reloading, which skips cleanup): the next load opens on the globe
      resizeObserver.disconnect();
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("mousemove", onMouseMove);
      document.removeEventListener("pointerlockchange", onLockChange);
      window.removeEventListener("mousedown", onMouseDown);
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
      {touch && <TouchControls worldRef={worldRef} ghostMode={ghostMode} aimingAtCube={hover !== null && hover.id > 0} onGhostMode={changeGhostMode} onAction={(action) => touchActionRef.current(action)} />}
      {locked && <div className="crosshair" aria-hidden="true" />}
      {locked && hover && (hover.id !== 0 || FEATURES.names) && (
        <div className="panel crosshair-tip">
          {FEATURES.names && <strong>{hover.creatorName}</strong>}
          {hover.id !== 0 && <span>{new Date(hover.placedAt).toLocaleString()}</span>}
          {reportable && <span className="muted">E - kudos</span>}
          {reportable && <span className="muted">R - report</span>}
        </div>
      )}
      <Minimap worldRef={worldRef} onClick={backToGlobe} />
      {ghostMode && <div className="panel ghost-badge">Ghost mode</div>}
      <div className="panel world-coordinates" aria-label="Your coordinates and the price of a cube here">
        {coordinates.latitude.toFixed(5)}, {coordinates.longitude.toFixed(5)}
        {!!cost && <div className="world-cost">{cost.toLocaleString()} credits per cube here</div>}
      </div>
      {!locked && !helpOpen && loadingBlocks === null && <div className="panel play-hint">Click to play</div>}
      {loadingBlocks !== null && (
        <div className="loading-screen" role="status">
          <div className="panel loading-panel">
            <span className="loading-spinner" aria-hidden="true" />
            Loading blocks… {loadingBlocks.toLocaleString()}
          </div>
        </div>
      )}
      <GhostVisibilityMenu value={ghostVisibility} onChange={changeGhostVisibility} onClearMine={clearMyGhosts} />
      <button className="panel-button icon-button help-button" data-hud onClick={() => setHelpOpen(true)} aria-label="Controls help" title="Controls">
        ?
      </button>
      {helpOpen && (
        <Modal title="How to play" onClose={closeHelp}>
          {touch && <TouchHelp />}
          <dl className="controls" hidden={touch}>
            <dt>W A S D</dt><dd>move</dd>
            <dt>Space / Shift</dt><dd>fly up / down</dd>
            <dt>Ctrl</dt><dd>fly faster</dd>
            <dt>Left click</dt><dd>place</dd>
            <dt>Right click</dt><dd>delete</dd>
            <dt>Scroll / ↑↓←→</dt><dd>change color</dd>
            <dt>G</dt><dd>ghost block mode</dd>
            <dt>E</dt><dd>give kudos</dd>
            <dt>R</dt><dd>report a cube</dd>
            <dt>Esc</dt><dd>free the mouse</dd>
          </dl>
          <button className="panel-button" onClick={closeHelp}>Got it</button>
        </Modal>
      )}
      {/* Building is landscape-only on touch: in portrait, CSS shows this over the whole world (globals.css). */}
      {touch && (
        <div className="rotate-notice">
          <svg viewBox="0 0 24 24" width="48" height="48" aria-hidden="true">
            <rect x="7" y="3" width="10" height="18" rx="2" fill="none" stroke="currentColor" strokeWidth="1.5" />
            <path d="M3 14a9 9 0 0 0 6 7M21 10a9 9 0 0 0-6-7" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
          <strong>Rotate your phone</strong>
          <span className="muted">Building works in landscape.</span>
          <button className="panel-button" onClick={backToGlobe}>Back to globe</button>
        </div>
      )}
    </div>
  );
}
