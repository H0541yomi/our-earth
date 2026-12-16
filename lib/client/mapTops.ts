/**
 * Shared by the globe overlay and the world minimap: the map style, the hidden POI layers, and the
 * drawing of one colored square per grid cell (its highest cube) on a transparent p5 2D canvas over a MapLibre map.
 */
import type P5 from "p5";
import type { LngLatBounds, Map as MapLibreMap } from "maplibre-gl";
import { colorHex } from "../colors";
import { CUBE_SIDE_METERS } from "../constants";
import { fromLocalMeters } from "../grid";
import type { CellTop } from "../types";

/** OpenFreeMap "liberty": a free, keyless, Google-Maps-like vector style (OpenStreetMap data). */
export const MAP_STYLE_URL = "https://tiles.openfreemap.org/styles/liberty";

/** Smallest on-screen size, in CSS pixels, for a cell top so far-away cubes stay visible. */
const MIN_TOP_PIXELS = 3;

/**
 * Simplifies the liberty style on style load for both maps: hides the busy POI layers (benches, bins, cafés; only
 * rank-1 landmarks and transit stay) and the 3D building extrusions (the flat building fill stays).
 */
export function simplifyMapStyle(map: MapLibreMap) {
  for (const layerId of ["poi_r20", "poi_r7", "building-3d"]) if (map.getLayer(layerId)) map.setLayoutProperty(layerId, "visibility", "none");
}

/** Keeps the highest cube of each grid cell (optionally only cells inside a map box), so every stack is drawn once from above. */
export function topsFromCubes(cubes: Iterable<CellTop>, bounds?: LngLatBounds): CellTop[] {
  const highest = new Map<string, CellTop>();
  for (const cube of cubes) {
    if (bounds && !bounds.contains([cube.longitude, cube.latitude])) continue;
    const key = `${cube.row}:${cube.column}`;
    const current = highest.get(key);
    if (!current || cube.level > current.level) highest.set(key, cube);
  }
  return [...highest.values()];
}

/**
 * Draws the top face of each cell's highest cube, seen from above (the map is top-down, so height is not drawn).
 * Every corner is projected through the map, so the squares stick to the ground while it pans or zooms.
 */
export function drawCellTops(p: P5 | P5.Graphics, map: MapLibreMap, tops: CellTop[]) {
  const half = CUBE_SIDE_METERS / 2;
  p.stroke(0, 0, 0, 90);
  p.strokeWeight(0.5);
  for (const top of tops) {
    const center = { latitude: top.latitude, longitude: top.longitude };
    const corners = [[-half, -half], [half, -half], [half, half], [-half, half]].map(([east, north]) => {
      const corner = fromLocalMeters(center, east, north);
      return map.project([corner.longitude, corner.latitude]);
    });
    const xs = corners.map((corner) => corner.x);
    const ys = corners.map((corner) => corner.y);
    p.fill(colorHex(top.colorIndex));
    if (Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) < MIN_TOP_PIXELS) {
      // Too small to read as a square from this zoom: a fixed-size dot keeps the build visible.
      const centerX = (Math.max(...xs) + Math.min(...xs)) / 2;
      const centerY = (Math.max(...ys) + Math.min(...ys)) / 2;
      p.square(centerX - MIN_TOP_PIXELS / 2, centerY - MIN_TOP_PIXELS / 2, MIN_TOP_PIXELS);
    } else {
      p.quad(corners[0].x, corners[0].y, corners[1].x, corners[1].y, corners[2].x, corners[2].y, corners[3].x, corners[3].y);
    }
  }
  p.noStroke();
}
