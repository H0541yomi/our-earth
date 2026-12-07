"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type P5 from "p5";
import * as maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { ApiRequestError, getJson, messageForError } from "@/lib/client/api";
import { drawCellTops, simplifyMapStyle, MAP_STYLE_URL } from "@/lib/client/mapTops";
import { fromLocalMeters } from "@/lib/grid";
import type { CellTop, TeleportResponse, TopsResponse } from "@/lib/types";
import { Modal } from "./Hud";

// The bundler cannot follow MapLibre's worker import, so the worker is copied to /public by the postinstall script.
maplibregl.setWorkerUrl("/maplibre-gl-worker.mjs");

/** Zoom at or above which the avatar chip / "Enter here" appear and the map shows cube-stack tops. */
const ENTER_ZOOM = 14.5;
const REFRESH_MILLISECONDS = 10_000;
/** Largest box side the tops endpoint accepts (matches the server cap). */
const TOPS_MAX_SPAN_DEGREES = 0.05;
/** Zoom used when flying to a search result or back from the world. */
const CLOSE_ZOOM = 17.5;
/** Teleports land this many meters south of the target, facing north, so the player starts looking at the cubes instead of inside them. */
const TELEPORT_STANDOFF_METERS = 12;

/** Returns true if the user asked the OS for reduced motion. */
function prefersReducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** A request to fly the globe camera somewhere; `key` changes on every request so repeating a place still flies. */
export type FlyTarget = { latitude: number; longitude: number; key: number };

type Props = {
  active: boolean;
  flyTarget: FlyTarget | null;
  onDropAvatar: (latitude: number, longitude: number) => void;
  onToast: (message: string) => void;
};

/**
 * The globe screen: a MapLibre map in globe projection with a light, Google-Maps-like OpenStreetMap style
 * (no keys), a transparent p5 overlay that shows the top cube of every grid cell once zoomed in, a drag-to-enter pin, and
 * a map button that opens navigation: teleport into the world at a random cube or the busiest building spot, or search
 * a place on Nominatim and fly the globe there.
 */
export default function GlobeView({ active, flyTarget, onDropAvatar, onToast }: Props) {
  const mapContainer = useRef<HTMLDivElement>(null);
  const overlayContainer = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const activeRef = useRef(active);
  const topsRef = useRef<CellTop[] | null>(null);
  const toastRef = useRef(onToast);
  const [canDrop, setCanDrop] = useState(false);
  const [dragPoint, setDragPoint] = useState<{ x: number; y: number } | null>(null);
  const searchingRef = useRef(false);
  const [query, setQuery] = useState("");
  const [navigationOpen, setNavigationOpen] = useState(false);
  const [teleporting, setTeleporting] = useState(false);
  const closeNavigation = useCallback(() => setNavigationOpen(false), []);

  useEffect(() => {
    toastRef.current = onToast;
  }, [onToast]);

  useEffect(() => {
    activeRef.current = active;
    if (active) mapRef.current?.resize();
  }, [active]);

  // Fly to a requested place (the world's "Back to globe"); if the map is not ready yet the request is dropped.
  useEffect(() => {
    if (!flyTarget || !mapRef.current) return;
    mapRef.current.flyTo({
      center: [flyTarget.longitude, flyTarget.latitude],
      zoom: CLOSE_ZOOM,
      duration: prefersReducedMotion() ? 0 : 1600,
    });
  }, [flyTarget]);

  useEffect(() => {
    let cancelled = false;
    let sketch: P5 | undefined;
    const map = new maplibregl.Map({
      container: mapContainer.current!,
      style: MAP_STYLE_URL,
      center: [-71.06, 42.36],
      zoom: 1.6,
      attributionControl: { compact: false },
    });
    mapRef.current = map;
    map.on("style.load", () => {
      map.setProjection({ type: "globe" });
      simplifyMapStyle(map);
    });

    /** Fetches the highest cube of each cell around the view center when zoomed in; zoomed out there is nothing to show. Failures keep old data. */
    async function refresh() {
      if (map.getZoom() < ENTER_ZOOM) {
        topsRef.current = null;
        return;
      }
      // The box is the view clamped around its center to the server cap.
      const bounds = map.getBounds();
      const center = map.getCenter();
      const half = TOPS_MAX_SPAN_DEGREES / 2;
      const south = Math.max(bounds.getSouth(), center.lat - half);
      const north = Math.min(bounds.getNorth(), center.lat + half);
      const west = Math.max(bounds.getWest(), center.lng - half);
      const east = Math.min(bounds.getEast(), center.lng + half);
      try {
        const data = await getJson<TopsResponse>(`/api/tops?south=${south}&west=${west}&north=${north}&east=${east}`);
        if (!cancelled) topsRef.current = data.tops;
      } catch {
        // ponytail: the overlay is decoration, so a failed fetch is silent; the timer retries.
      }
    }
    map.on("moveend", refresh);
    map.on("move", () => setCanDrop(map.getZoom() >= ENTER_ZOOM));
    map.on("load", refresh);
    const refreshTimer = setInterval(refresh, REFRESH_MILLISECONDS);

    (async () => {
      const { default: P5Class } = await import("p5");
      if (cancelled || !overlayContainer.current) return;
      // p5 overlay: everything is projected through the map each frame so it sticks to the ground while panning.
      sketch = new P5Class((p: P5) => {
        p.setup = () => {
          p.createCanvas(overlayContainer.current!.clientWidth, overlayContainer.current!.clientHeight);
          p.frameRate(30);
          p.noStroke();
        };
        p.draw = () => {
          p.clear();
          if (!activeRef.current) return;
          const tops = topsRef.current;
          if (tops && map.getZoom() >= ENTER_ZOOM) drawCellTops(p, map, tops);
        };
      }, overlayContainer.current);
    })().catch(() => toastRef.current("Map overlay failed to load"));

    const resizeObserver = new ResizeObserver(() => {
      const container = overlayContainer.current;
      if (container && sketch) sketch.resizeCanvas(container.clientWidth, container.clientHeight);
    });
    resizeObserver.observe(overlayContainer.current!);

    return () => {
      cancelled = true;
      clearInterval(refreshTimer);
      resizeObserver.disconnect();
      sketch?.remove();
      map.remove();
      mapRef.current = null;
    };
  }, []);

  /** Asks the server for a random cube or the current hotspot and enters the world just south of it, facing it. */
  async function teleport(kind: "random" | "hotspot") {
    if (teleporting) return;
    setTeleporting(true);
    try {
      const target = await getJson<TeleportResponse>(`/api/teleport?kind=${kind}`);
      const standing = fromLocalMeters(target, 0, -TELEPORT_STANDOFF_METERS);
      setNavigationOpen(false);
      onDropAvatar(standing.latitude, standing.longitude);
    } catch (error) {
      onToast(error instanceof ApiRequestError && error.code === "not_found" ? "Nobody has built anything yet" : messageForError(error));
    } finally {
      setTeleporting(false);
    }
  }

  /** Looks the search text up on OpenStreetMap Nominatim and flies there. Runs only on submit, never as autocomplete (usage policy). */
  async function search(event: React.FormEvent) {
    event.preventDefault();
    const map = mapRef.current;
    if (!map || !query.trim() || searchingRef.current) return;
    searchingRef.current = true;
    try {
      const response = await fetch(`https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(query.trim())}`);
      const [match] = (await response.json()) as { lat: string; lon: string }[];
      if (!match) throw new Error("not found");
      setNavigationOpen(false);
      map.flyTo({ center: [Number(match.lon), Number(match.lat)], zoom: CLOSE_ZOOM, duration: prefersReducedMotion() ? 0 : 2500 });
    } catch {
      onToast("Place not found");
    } finally {
      searchingRef.current = false;
    }
  }

  /** Reports the map point under a window position as lat/lng. Any point counts, ocean included. */
  function dropAt(clientX: number, clientY: number) {
    const map = mapRef.current;
    if (!map) return;
    const rectangle = map.getCanvas().getBoundingClientRect();
    if (clientX < rectangle.left || clientX > rectangle.right || clientY < rectangle.top || clientY > rectangle.bottom) {
      return onToast("Drop the avatar on the map");
    }
    const point = map.unproject([clientX - rectangle.left, clientY - rectangle.top]);
    onDropAvatar(point.lat, point.lng);
  }

  /** Starts dragging the pin: a floating pin follows the pointer with its tip exactly on it, and on release enters the world at the tip. */
  function startDrag(event: React.PointerEvent<HTMLDivElement>) {
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    setDragPoint({ x: event.clientX, y: event.clientY });
    /** Moves the pin tip with the pointer. */
    const move = (moveEvent: PointerEvent) => setDragPoint({ x: moveEvent.clientX, y: moveEvent.clientY });
    /** Ends the drag and attempts a drop. */
    const end = (endEvent: PointerEvent) => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", end);
      target.removeEventListener("pointercancel", end);
      setDragPoint(null);
      if (endEvent.type === "pointerup") dropAt(endEvent.clientX, endEvent.clientY);
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", end);
    target.addEventListener("pointercancel", end);
  }

  return (
    <div className="fill">
      <div className="fill">
        {/* MapLibre forces position: relative on its container, so it sizes to a full-size child instead of using .fill directly. */}
        <div ref={mapContainer} style={{ width: "100%", height: "100%" }} />
      </div>
      <div ref={overlayContainer} className="fill overlay" />
      {active && (
        <button className="panel-button icon-button navigation-button" onClick={() => setNavigationOpen(true)} aria-label="Navigate" title="Navigate">
          <MapIcon />
        </button>
      )}
      {active && navigationOpen && (
        <Modal title="Go somewhere" onClose={closeNavigation}>
          <div className="navigation-options">
            <button className="panel-button" disabled={teleporting} onClick={() => teleport("random")}>
              <strong>Random spot</strong>
              <span className="muted">Teleport to somewhere people have built</span>
            </button>
            <button className="panel-button" disabled={teleporting} onClick={() => teleport("hotspot")}>
              <strong>Hotspot</strong>
              <span className="muted">Teleport to where the most players are building</span>
            </button>
          </div>
          <form onSubmit={search}>
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search a place and press Enter"
              aria-label="Search a place"
              autoFocus
            />
          </form>
        </Modal>
      )}
      {active && canDrop && (
        <div className="enter-dock">
          <div
            className={`avatar-chip${dragPoint ? " dragging" : ""}`}
            onPointerDown={startDrag}
            role="button"
            aria-label="Drag the pin onto the map to enter the world at that spot"
          >
            <MapPin />
            <span>Drag to enter</span>
          </div>
        </div>
      )}
      {dragPoint && (
        // The pin's tip (bottom center) sits exactly on the pointer, which is the point dropAt uses.
        <div className="drag-pin" style={{ left: dragPoint.x, top: dragPoint.y }} aria-hidden="true">
          <MapPin />
        </div>
      )}
    </div>
  );
}

/** A folded-map icon for the navigation button. */
function MapIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
      <path
        d="M3 6.5l6-2.5 6 2.5 6-2.5v13.5l-6 2.5-6-2.5-6 2.5Z M9 4v13.5 M15 6.5V20"
        fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round"
      />
    </svg>
  );
}

/** A map-pin icon (tip at the bottom center) used on the drag chip and as the floating pin while dragging. */
function MapPin() {
  return (
    <svg className="map-pin" viewBox="0 0 24 34" width="24" height="34" aria-hidden="true">
      <path d="M12 33C12 33 2 20.5 2 12a10 10 0 0 1 20 0c0 8.5-10 21-10 21Z" fill="var(--accent)" stroke="#fff" strokeWidth="2" />
      <circle cx="12" cy="12" r="4" fill="#fff" />
    </svg>
  );
}
