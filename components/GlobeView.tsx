"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type P5 from "p5";
import * as maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { ApiRequestError, getJson, messageForError } from "@/lib/client/api";
import { drawCellTops, simplifyMapStyle, MAP_STYLE_URL } from "@/lib/client/mapTops";
import { saveGlobe, savedGlobe } from "@/lib/client/savedView";
import { fromLocalMeters } from "@/lib/grid";
import type { CellTop, Place, PlacesResponse, TeleportResponse, TopsResponse } from "@/lib/types";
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
/** Typing pauses this long before place suggestions are fetched, so one word sends one request, not one per key. */
const SUGGEST_DELAY_MILLISECONDS = 250;
const MAX_SUGGESTIONS = 8;
/** Public MapTiler key, locked to the site's origins in the MapTiler dashboard. Without one, search uses only our town list. */
const MAPTILER_KEY = process.env.NEXT_PUBLIC_MAPTILER_KEY;
/** Past this MapTiler's answer is dropped and our own town list is used. */
const MAPTILER_TIMEOUT_MILLISECONDS = 3000;
/** After MapTiler fails (down, or the month's quota is used up), typing skips it for this long so every keystroke is not slowed. */
const MAPTILER_RETRY_MILLISECONDS = 60_000;
/** Date.now() before which MapTiler is skipped; set when it fails. Shared by every search box on the page. */
let mapTilerSkippedUntil = 0;

/** MapTiler leaves landmarks (poi) out unless asked, and asking for any type means listing all of them. */
const MAPTILER_TYPES = "country,region,subregion,county,municipality,municipal_district,locality,neighbourhood,place,postal_code,address,road,poi";

type MapTilerFeature = { text: string; place_name: string; center: [number, number] };

/** Asks MapTiler's geocoder (search-as-you-type) for landmarks, streets and towns matching partly typed text. */
async function mapTilerPlaces(text: string, signal: AbortSignal): Promise<Place[]> {
  const response = await fetch(
    `https://api.maptiler.com/geocoding/${encodeURIComponent(text)}.json?key=${MAPTILER_KEY}&autocomplete=true&limit=${MAX_SUGGESTIONS}&types=${MAPTILER_TYPES}`,
    { signal: AbortSignal.any([signal, AbortSignal.timeout(MAPTILER_TIMEOUT_MILLISECONDS)]) },
  );
  if (!response.ok) throw new Error(`MapTiler answered ${response.status}`);
  const { features } = (await response.json()) as { features: MapTilerFeature[] };
  return features.map(({ text: name, place_name: fullName, center }) => ({
    name,
    detail: fullName.startsWith(name) ? fullName.slice(name.length).replace(/^,\s*/, "") : fullName,
    latitude: center[1],
    longitude: center[0],
  }));
}

/**
 * Returns suggestions for partly typed text: MapTiler's (landmarks, streets, towns) when it answers in time with any,
 * otherwise our own town list's (/api/places, always up). `fromMapTiler` says whose they are, for the credit line.
 * Null when a newer query cancelled this one.
 */
async function suggestPlaces(text: string, signal: AbortSignal): Promise<{ places: Place[]; fromMapTiler: boolean } | null> {
  if (MAPTILER_KEY && Date.now() >= mapTilerSkippedUntil) {
    const found = await mapTilerPlaces(text, signal).catch(() => null);
    if (signal.aborted) return null;
    if (found?.length) return { places: found, fromMapTiler: true };
    if (!found) mapTilerSkippedUntil = Date.now() + MAPTILER_RETRY_MILLISECONDS;
  }
  const fallback = await getJson<PlacesResponse>(`/api/places?q=${encodeURIComponent(text)}`).then((data) => data.places, () => []);
  return signal.aborted ? null : { places: fallback, fromMapTiler: false };
}

/** Zooming out stops once the globe's diameter is this share of the map's shorter side. */
const MIN_GLOBE_DIAMETER_SHARE = 0.57;

/**
 * Returns the min zoom at which the globe's diameter is MIN_GLOBE_DIAMETER_SHARE of the map's shorter side. MapLibre draws
 * the globe with radius worldSize / 2π / cos(center latitude), worldSize = 512 · 2^zoom, and already shifts its min zoom by
 * the same latitude term, so the value here is the equator one and holds at every latitude.
 */
function minimumZoom(map: maplibregl.Map): number {
  const container = map.getContainer();
  const radiusPixels = (Math.min(container.clientWidth, container.clientHeight) * MIN_GLOBE_DIAMETER_SHARE) / 2;
  return Math.log2((radiusPixels * 2 * Math.PI) / 512);
}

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
 * a place (suggestions appear while typing; pick one with the mouse or the arrow keys and Enter) and fly the globe there.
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
  const [query, setQuery] = useState("");
  const [places, setPlaces] = useState<Place[]>([]);
  /** True when the suggestions came from MapTiler, whose data needs a credit line. */
  const [fromMapTiler, setFromMapTiler] = useState(false);
  /** Which suggestion the arrow keys have highlighted (-1 = none: Enter takes the first). */
  const [highlighted, setHighlighted] = useState(-1);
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

  // Place suggestions for the search text, fetched after typing pauses; a newer query cancels the older one.
  useEffect(() => {
    const text = query.trim();
    if (text.length < 2) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      const found = await suggestPlaces(text, controller.signal);
      if (!found) return;
      setPlaces(found.places);
      setFromMapTiler(found.fromMapTiler);
      setHighlighted(-1);
    }, SUGGEST_DELAY_MILLISECONDS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query]);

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
    const saved = savedGlobe(); // a reload reopens the globe where it was left
    const map = new maplibregl.Map({
      container: mapContainer.current!,
      style: MAP_STYLE_URL,
      center: saved ? [saved.longitude, saved.latitude] : [-71.06, 42.36],
      zoom: saved?.zoom ?? 1.6,
      attributionControl: { compact: false },
    });
    mapRef.current = map;
    // Dev server only: exposes the map as window.ourEarthMap so a capture script can steer it frame by frame (promo footage).
    if (process.env.NODE_ENV === "development") (window as unknown as { ourEarthMap: unknown }).ourEarthMap = map;
    /** Keeps the zoom-out limit matched to the window size, so the globe never shrinks past one on-screen size. */
    const capZoomOut = () => {
      const limit = minimumZoom(map);
      if (Number.isFinite(limit) && Math.abs(limit - map.getMinZoom()) > 0.01) map.setMinZoom(limit); // skip a zero-size container
    };
    capZoomOut();
    map.on("resize", capZoomOut);
    map.on("moveend", () => {
      const { lat, lng } = map.getCenter();
      saveGlobe({ latitude: lat, longitude: lng, zoom: map.getZoom() });
    });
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

  /** Updates the search text; clearing it (or a single letter) also clears the suggestions. */
  function changeQuery(value: string) {
    setQuery(value);
    if (value.trim().length < 2) setPlaces([]);
  }

  /** Closes navigation and flies the globe to a picked place. */
  function goToPlace(place: Place) {
    setNavigationOpen(false);
    setQuery("");
    setPlaces([]);
    mapRef.current?.flyTo({ center: [place.longitude, place.latitude], zoom: CLOSE_ZOOM, duration: prefersReducedMotion() ? 0 : 2500 });
  }

  /** Arrow keys move the highlight through the suggestions (wrapping); Enter goes to the highlighted one, or the first. */
  function onSearchKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (places.length === 0) return;
      const step = event.key === "ArrowDown" ? 1 : -1;
      setHighlighted((index) => (index < 0 ? (step > 0 ? 0 : places.length - 1) : (index + step + places.length) % places.length));
    } else if (event.key === "Enter") {
      event.preventDefault();
      const place = places[Math.max(0, highlighted)];
      if (place) goToPlace(place);
      else if (query.trim()) void searchOnce(query.trim());
    }
  }

  /**
   * With no suggestions to pick, looks the text up once on OpenStreetMap Nominatim (one lookup per Enter, which its
   * usage policy allows, unlike search-as-you-type) and goes there.
   */
  async function searchOnce(text: string) {
    try {
      const response = await fetch(`https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(text)}`);
      const [match] = (await response.json()) as { lat: string; lon: string; name?: string }[];
      if (!match) return onToast("Place not found");
      goToPlace({ name: match.name ?? text, detail: "", latitude: Number(match.lat), longitude: Number(match.lon) });
    } catch {
      onToast("Search is not answering. Try again");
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
          <div className="place-search">
            <input
              value={query}
              onChange={(event) => changeQuery(event.target.value)}
              onKeyDown={onSearchKeyDown}
              placeholder="Search a place"
              aria-label="Search a place"
              role="combobox"
              aria-expanded={places.length > 0}
              aria-controls="place-suggestions"
              aria-activedescendant={highlighted >= 0 ? `place-${highlighted}` : undefined}
              autoComplete="off"
              autoFocus
            />
            {places.length > 0 && (
              <ul id="place-suggestions" className="place-suggestions" role="listbox" aria-label="Places">
                {places.map((place, index) => (
                  <li
                    key={`${place.latitude},${place.longitude},${index}`}
                    id={`place-${index}`}
                    role="option"
                    aria-selected={index === highlighted}
                    className={index === highlighted ? "highlighted" : undefined}
                    onMouseEnter={() => setHighlighted(index)}
                    onClick={() => goToPlace(place)}
                  >
                    <strong>{place.name}</strong>
                    {place.detail && <span className="muted">{place.detail}</span>}
                  </li>
                ))}
              </ul>
            )}
            {places.length > 0 && fromMapTiler && (
              <small className="muted place-credit">
                <a href="https://www.maptiler.com/copyright/" target="_blank" rel="noreferrer">© MapTiler</a>{" "}
                <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OpenStreetMap contributors</a>
              </small>
            )}
          </div>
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
