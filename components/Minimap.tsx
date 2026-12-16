"use client";

import { useEffect, useRef, type RefObject } from "react";
import type P5 from "p5";
import * as maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { fromLocalMeters } from "@/lib/grid";
import { drawCellTops, simplifyMapStyle, MAP_STYLE_URL, topsFromCubes } from "@/lib/client/mapTops";
import type { World } from "@/lib/client/worldSketch";
import type { CellTop } from "@/lib/types";

// GlobeView (always mounted next to the world) already points MapLibre at its worker file.

/** Web Mercator meters per 512 px tile at zoom 0 at the equator (MapLibre's tile size). */
const EQUATOR_METERS_PER_TILE_PIXEL = 40_075_016.686 / 512;

/** How far the minimap shows each way from the player: close enough that single cubes still read as squares. */
const MINIMAP_RADIUS_METERS = 200;

/** Returns the zoom at which the minimap's shorter side spans MINIMAP_RADIUS_METERS each way. Depends on latitude because Mercator stretches. */
function zoomForRenderDistance(latitude: number, sidePixels: number): number {
  const metersPerPixel = (2 * MINIMAP_RADIUS_METERS) / Math.max(sidePixels, 1);
  return Math.log2((EQUATOR_METERS_PER_TILE_PIXEL * Math.cos((latitude * Math.PI) / 180)) / metersPerPixel);
}
const RECENTER_MILLISECONDS = 100;

/**
 * Small top-left map for the world: a north-up, non-pannable MapLibre map that follows the player 10 times a second,
 * with the world's loaded cube tops and a player arrow drawn over it on a transparent p5 2D canvas. Clicking it calls
 * onClick (back to the globe); clicks on MapLibre's own attribution control are left alone.
 */
export default function Minimap({ worldRef, onClick }: { worldRef: RefObject<World>; onClick: () => void }) {
  const mapHost = useRef<HTMLDivElement>(null);
  const overlayHost = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const world = worldRef.current;
    let cancelled = false;
    let sketch: P5 | undefined;
    let tops: CellTop[] = [];
    let allTops: CellTop[] = [];
    let topsOf: unknown = null; // the world.boxes array allTops was made from; the sketch replaces it whenever cubes change
    let layer: P5.Graphics | null = null;
    let layerStale = true;
    /** Where the player stands, as latitude/longitude. */
    const standing = () => fromLocalMeters(world.origin, world.position.east, world.position.north);
    const start = standing();
    /** The minimap's shorter side in CSS pixels. */
    const sidePixels = () => Math.min(mapHost.current?.clientWidth ?? 200, mapHost.current?.clientHeight ?? 200);
    const map = new maplibregl.Map({
      container: mapHost.current!,
      style: MAP_STYLE_URL,
      center: [start.longitude, start.latitude],
      zoom: zoomForRenderDistance(start.latitude, sidePixels()),
      interactive: false,
      attributionControl: { compact: true },
    });
    map.on("style.load", () => simplifyMapStyle(map));
    // The compact attribution starts expanded and would cover the small map; collapse it (the "i" button still opens it).
    map.on("load", () => map.getContainer().querySelector(".maplibregl-ctrl-attrib")?.classList.remove("maplibregl-compact-show"));

    // Recenter on the player and refresh the tops from the world's own cubes (optimistic changes included; ghost blocks are not).
    const timer = setInterval(() => {
      const here = standing();
      map.jumpTo({ center: [here.longitude, here.latitude], zoom: zoomForRenderDistance(here.latitude, sidePixels()) });
      if (topsOf !== world.boxes) {
        allTops = topsFromCubes(world.cubes.values());
        topsOf = world.boxes;
      }
      tops = topsFromCubes(allTops, map.getBounds());
      layerStale = true;
    }, RECENTER_MILLISECONDS);

    (async () => {
      const { default: P5Class } = await import("p5");
      if (cancelled || !overlayHost.current) return;
      const host = overlayHost.current;
      sketch = new P5Class((p: P5) => {
        p.setup = () => {
          p.createCanvas(host.clientWidth, host.clientHeight);
          p.frameRate(30);
        };
        p.draw = () => {
          // The tops only move when the map recenters, so they are drawn once per recenter into a layer, not every frame.
          if (!layer || layer.width !== p.width || layer.height !== p.height) layer = p.createGraphics(p.width, p.height);
          if (layerStale) {
            layer.clear();
            drawCellTops(layer, map, tops);
            layerStale = false;
          }
          p.clear();
          p.image(layer, 0, 0);
          // Player arrow at the center; yaw is clockwise from north and the map is north-up, so it is a plain clockwise rotation.
          p.push();
          p.translate(p.width / 2, p.height / 2);
          p.rotate(world.yaw);
          p.fill(229, 0, 0);
          p.stroke(255);
          p.strokeWeight(1.5);
          p.beginShape();
          p.vertex(0, -10);
          p.vertex(7, 8);
          p.vertex(0, 4);
          p.vertex(-7, 8);
          p.endShape(p.CLOSE);
          p.pop();
        };
      }, host);
    })().catch(() => {});

    return () => {
      cancelled = true;
      clearInterval(timer);
      sketch?.remove();
      map.remove();
    };
  }, [worldRef]);

  return (
    <div
      className="minimap"
      data-hud
      role="button"
      tabIndex={0}
      aria-label="Back to globe"
      title="Back to globe"
      onClick={(event) => !(event.target as Element).closest(".maplibregl-ctrl") && onClick()}
      onKeyDown={(event) => (event.key === "Enter" || event.key === " ") && onClick()}
    >
      <div ref={mapHost} style={{ width: "100%", height: "100%" }} />
      <div ref={overlayHost} className="fill overlay" />
    </div>
  );
}
