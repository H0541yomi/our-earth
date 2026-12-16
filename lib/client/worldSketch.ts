/**
 * The p5 WEBGL sketch for the first-person world: sky dome, fogged ground with a one-cube grid, every cube
 * batched into one geometry, fading ghost blocks, and the placement preview. It reads and moves a shared mutable `World`
 * every frame, so the React component only mutates data and never touches p5 drawing.
 */
import type P5 from "p5";
import { colorHex } from "../colors";
import { CUBE_SIDE_METERS, GHOST_LIFETIME_SECONDS, MAX_BUILD_HEIGHT_CUBES } from "../constants";
import { cellCenter, cellFor, cellKey, ROWS_PER_BAND, toLocalMeters, type LatLng } from "../grid";
import type { Cube, Ghost } from "../types";
import {
  aimAt,
  boxesInReach,
  boxForCube,
  EYE_HEIGHT_METERS,
  rayFromCamera,
  slotCenter,
  stepPosition,
  toRenderSpace,
  indexBoxes,
  type Box,
  type BoxIndex,
  type Slot,
  type Vector,
  SPRINT_MULTIPLIER,
} from "./placement";

export type Target = { slot: Slot; cube: Cube | null; valid: boolean };

/** Which ghost blocks the player sees (and can aim at): none, only their own, or everyone's. */
export type GhostVisibility = "none" | "private" | "public";

/**
 * One ghost block. `cube` is a Cube with id 0 (so aiming code can tell ghosts apart); `placedAt` is local Date.now()
 * milliseconds; `serverId` is the shared row id (null until the share request answers, or if sharing failed).
 */
export type GhostBlock = { cube: Cube; placedAt: number; mine: boolean; serverId: number | null };

/** Mutable state shared between the React component and the sketch. Position is the eye, in local meters from `origin`. */
export type World = {
  origin: LatLng;
  position: Vector;
  /** Radians clockwise from north. */
  yaw: number;
  /** Radians, up positive. */
  pitch: number;
  cubes: Map<number, Cube>;
  /** Set to true whenever cubes or origin change; the sketch then rebuilds its derived data. */
  dirty: boolean;
  /** True while playing (pointer locked, or always on touch devices): only then does the sketch move the player. */
  locked: boolean;
  /** KeyboardEvent.code values currently held down. */
  keys: Set<string>;
  /** Touch joystick tilt, each -1..1 (right, forward); zero when no thumb is on it. */
  stick: { right: number; forward: number };
  /** Set while the touch joystick is pushed near its edge: moves SPRINT_MULTIPLIER times faster, like holding Ctrl. */
  sprint: boolean;
  /** Touch Delete brush: a tap deletes, so only the red outline of the aimed cube is drawn, not the placement preview. */
  deleteBrush: boolean;
  colorIndex: number;
  /** False when the balance is known to be below the local cube price: the placement preview turns gray. */
  canAfford: boolean;
  /**
   * G toggles it: left click then places free, client-only ghost blocks (stacked on each other's faces) instead of real
   * cubes. With it off, aiming at a ghost targets the ghost's own slot, so a click builds the blueprint for real.
   */
  ghostMode: boolean;
  /** Ghost blocks (mine and, in public mode, other players'), keyed by cellKey. Each expires GHOST_LIFETIME_SECONDS after placedAt. */
  ghosts: Map<string, GhostBlock>;
  ghostVisibility: GhostVisibility;
  /** Set to true when ghosts or the visibility change; the sketch then rebuilds the visible ghost boxes and aim boxes. */
  ghostsDirty: boolean;
  /** What the crosshair is aiming at, refreshed every frame. */
  target: Target | null;
  /** What the crosshair last reported hovering: "c<id>" for a real cube, "g<cellKey>" for a ghost, null for nothing. */
  hoverKey: string | null;
  onHover: (cube: Cube | null) => void;
  /** Derived from cubes + origin when dirty. */
  boxes: Box[];
  /** Real boxes plus visible ghost boxes, bucketed by area: what the crosshair ray tests against. */
  aimIndex: BoxIndex;
  /** Visible ghosts with their boxes, drawn one by one each frame so each can fade on its own. */
  ghostBoxes: { box: Box; ghost: GhostBlock }[];
  occupied: Set<string>;
  /** Local-meter position of one grid line crossing, so the drawn grid lines sit on cell edges. */
  gridAnchor: { east: number; north: number };
};

/** Creates an empty World that starts at the entry coordinates, eye at standing height, looking along `headingDegrees`. */
export function createWorld(origin: LatLng, headingDegrees: number, ghostVisibility: GhostVisibility = "public"): World {
  return {
    origin,
    position: { east: 0, north: 0, up: EYE_HEIGHT_METERS },
    yaw: (headingDegrees * Math.PI) / 180,
    pitch: 0,
    cubes: new Map(),
    dirty: true,
    locked: false,
    keys: new Set(),
    stick: { right: 0, forward: 0 },
    sprint: false,
    deleteBrush: false,
    colorIndex: 5,
    canAfford: true,
    ghostMode: false,
    ghosts: new Map(),
    ghostVisibility,
    ghostsDirty: false,
    target: null,
    hoverKey: null,
    onHover: () => {},
    boxes: [],
    aimIndex: new Map(),
    ghostBoxes: [],
    occupied: new Set(),
    gridAnchor: { east: 0, north: 0 },
  };
}

const VERTICAL_FOV_RADIANS = (75 * Math.PI) / 180;
const NEAR_METERS = 0.2;
const FAR_METERS = 1200;
const SKY_RADIUS_METERS = 900;
/** Big enough that its edge is lost in the fog. */
const GROUND_SIZE_METERS = 2400;
/** Grid lines are drawn this far (each way) around the player; their own, nearer fog hides the cut-off. */
const GRID_HALF_EXTENT_METERS = 96;
const GRID_LINE_WIDTH_METERS = 0.02 * CUBE_SIDE_METERS;
/** Distance at which fog covers about 63% (exponential squared falloff). */
const FOG_DISTANCE_METERS = 300;
/** The ground grid fades out much sooner than cubes, so its edge at GRID_HALF_EXTENT_METERS never shows. */
const GRID_FOG_DISTANCE_METERS = 100;
/** Cube edge lines, drawn by the cube shader (not p5 strokes), in screen pixels on each side of an edge. */
const EDGE_HALF_WIDTH_PIXELS = 0.75;

// Colors as 0-255 triples. The fog color equals the sky at the horizon so the ground melts into it.
const HORIZON_COLOR = [232, 238, 245] as const;
const ZENITH_COLOR = [150, 190, 238] as const;
const GROUND_COLOR = [228, 232, 236] as const;
const GRID_COLOR = [150, 160, 172] as const;
const EDGE_COLOR = [20, 20, 24] as const;
const GHOST_EDGE_COLOR = [170, 235, 255] as const;
/** Ghost fill opacity (0-255) while fresh; the fill fades linearly to nothing over the last GHOST_FADE_SECONDS (the outline does not). */
const GHOST_FILL_ALPHA = 85;
const GHOST_FADE_SECONDS = 5;
/** Ghost outlines are bars this thick (meters, 3% of a cube side), so they thicken up close like the cube itself. */
const GHOST_EDGE_METERS = 0.06;
/** Ghost meshes are built per cube of this many slots a side, so placing one ghost rebuilds at most this³ ghosts, not all. */
const GHOST_CHUNK_CELLS = 4;
/**
 * Real cube meshes are built per cube of this many slots a side, so a placement (or a poll that brings new cubes) rebuilds
 * only the chunks it touched: rebuilding one mesh of ~4k cubes froze the game for ~400 ms every time a block landed.
 * Not smaller: p5 keeps GPU buffers for at most 1000 geometries, and past that it rebuilds every chunk's edges each frame
 * (8-slot chunks hit that in a 65k-cube city: ~0.2 fps). ponytail: a build big enough for 1000 16-slot chunks in the
 * load radius thrashes again; merge chunks or raise p5's cache if that happens.
 */
const CUBE_CHUNK_CELLS = 16;

/** Returns the chunk key of a slot for chunks `size` slots a side. */
function chunkKeyOf(slot: { row: number; column: number; level: number }, size: number): string {
  return `${Math.floor(slot.row / size)},${Math.floor(slot.column / size)},${Math.floor(slot.level / size)}`;
}
const GHOST_LIFETIME_MILLISECONDS = GHOST_LIFETIME_SECONDS * 1000;

/** Returns a color index's red, green and blue channels (0-255). */
function paletteRgb(colorIndex: number): [number, number, number] {
  const hex = colorHex(colorIndex);
  return [1, 3, 5].map((start) => parseInt(hex.slice(start, start + 2), 16)) as [number, number, number];
}

/** Returns true if the player's ghost visibility setting shows this ghost. */
export function isGhostVisible(visibility: GhostVisibility, ghost: GhostBlock): boolean {
  return visibility === "public" || (visibility === "private" && ghost.mine);
}

/** Returns how opaque a ghost is at time `now` (1 when fresh, falling to 0 at the end of its life). */
export function ghostOpacity(ghost: GhostBlock, now: number): number {
  const remainingSeconds = (GHOST_LIFETIME_MILLISECONDS - (now - ghost.placedAt)) / 1000;
  return Math.min(1, Math.max(0, remainingSeconds / GHOST_FADE_SECONDS));
}

/** The 26 neighbors of a slot: blocks that touch at all (face, edge or just a corner) count as one connected structure. */
const NEIGHBOR_STEPS = [-1, 0, 1].flatMap((rowStep) =>
  [-1, 0, 1].flatMap((columnStep) => [-1, 0, 1].map((levelStep) => [rowStep, columnStep, levelStep] as const)),
).filter((step) => step.some((part) => part !== 0));

/**
 * Restarts the lifetime of my ghosts in the structures blocks I placed at `slots` belong to: everything connected
 * to them through my own ghosts and real cubes. Other players' ghosts neither restart nor link pieces together.
 * Returns the server ids of the restarted ghosts so the server can restart them too. One call walks each structure once,
 * however many of the slots are in it (a 10k-ghost walk takes ~30 ms, so callers batch slots instead of walking per click).
 */
export function refreshConnectedGhosts(world: World, slots: Slot[], now: number): number[] {
  const seen = new Set(slots.map((slot) => cellKey(slot.row, slot.column, slot.level)));
  const pending: Slot[] = [...slots];
  const serverIds: number[] = [];
  for (let current = pending.pop(); current; current = pending.pop()) {
    for (const [rowStep, columnStep, levelStep] of NEIGHBOR_STEPS) {
      const next = { row: current.row + rowStep, column: current.column + columnStep, level: current.level + levelStep };
      const key = cellKey(next.row, next.column, next.level);
      if (seen.has(key)) continue;
      const ghost = world.ghosts.get(key);
      if (!ghost?.mine && !world.occupied.has(key)) continue;
      seen.add(key);
      pending.push(next);
      if (!ghost?.mine) continue;
      ghost.placedAt = now;
      world.ghostsDirty = true; // a restarted ghost that was fading goes back into the batched mesh
      if (ghost.serverId !== null) serverIds.push(ghost.serverId);
    }
  }
  return serverIds;
}

/**
 * Brings ghosts in line with the server's list for the loaded box: adds new ones (the player's own too, so a reload gets
 * them back), updates the age of known ones (their owner may have restarted them), drops other players' ones that are
 * gone (expired, removed, or their builder went offline), and skips slots a real cube fills. The player's own local
 * ghosts are never dropped here; they expire locally.
 */
export function mergeForeignGhosts(world: World, liveGhosts: [number, number][], newGhosts: Ghost[], now: number) {
  const ages = new Map(liveGhosts);
  for (const [key, entry] of world.ghosts) {
    const age = entry.serverId === null ? undefined : ages.get(entry.serverId);
    if (age === undefined) {
      if (!entry.mine) {
        world.ghosts.delete(key);
        world.ghostsDirty = true;
      }
      continue;
    }
    const placedAt = now - age;
    if (Math.abs(placedAt - entry.placedAt) > 1000) world.ghostsDirty = true; // restarted by its owner: rebatch
    entry.placedAt = placedAt;
  }
  for (const ghost of newGhosts) {
    const key = cellKey(ghost.row, ghost.column, ghost.level);
    if (world.ghosts.has(key) || world.occupied.has(key)) continue;
    world.ghosts.set(key, {
      cube: {
        id: 0, row: ghost.row, column: ghost.column, level: ghost.level, latitude: ghost.latitude, longitude: ghost.longitude,
        colorIndex: ghost.colorIndex, creatorName: ghost.creatorName, placedAt: "",
      },
      placedAt: now - ghost.ageMilliseconds,
      mine: ghost.mine,
      serverId: ghost.id,
    });
    world.ghostsDirty = true;
  }
}

/** Deletes ghosts whose lifetime is over; marks the ghost boxes for a rebuild when any went. */
function expireGhosts(world: World, now: number) {
  for (const [key, ghost] of world.ghosts) {
    if (now - ghost.placedAt >= GHOST_LIFETIME_MILLISECONDS) {
      world.ghosts.delete(key);
      world.ghostsDirty = true;
    }
  }
}

/**
 * Returns the fog hooks for p5's built-in shaders: a varying with the horizontal distance from the eye (height is ignored,
 * so looking down from above is not fogged) and a mix toward the horizon color. `eye` gives the eye's render-space [x, z].
 */
function fogHooks(vertexType: "Vertex" | "StrokeVertex", eye: () => [number, number], distance = FOG_DISTANCE_METERS) {
  return {
    uniforms: { "vec2 uFogEye": eye },
    vertexDeclarations: "out float vFogDistance;",
    fragmentDeclarations: "in float vFogDistance;",
    [`${vertexType} getWorldInputs`]: `(${vertexType} inputs) { vFogDistance = length(inputs.position.xz - uFogEye); return inputs; }`,
    "vec4 getFinalColor": `(vec4 color, vec2 texCoord) { ${fogGlsl(distance)} return color; }`,
  };
}

/** GLSL that mixes `color` toward the horizon color by the fog at vFogDistance. */
function fogGlsl(distance: number): string {
  const [red, green, blue] = HORIZON_COLOR.map((channel) => (channel / 255).toFixed(4));
  return `color.rgb = mix(color.rgb, vec3(${red}, ${green}, ${blue}), 1.0 - exp(-pow(vFogDistance / ${distance.toFixed(1)}, 2.0)));`;
}

/**
 * The fog hooks plus cube edges: each box face's texture coordinates run 0..1, so a pixel within EDGE_HALF_WIDTH_PIXELS
 * of a face's border (measured with screen-space derivatives) takes the edge color. Drawing edges here instead of as p5
 * strokes keeps the cube meshes to plain triangles: stroke geometry was most of the build time and of each frame.
 */
function cubeHooks(eye: () => [number, number]) {
  const [red, green, blue] = EDGE_COLOR.map((channel) => (channel / 255).toFixed(4));
  return {
    ...fogHooks("Vertex", eye),
    "vec4 getFinalColor": `(vec4 color, vec2 texCoord) {
      vec2 border = min(texCoord, 1.0 - texCoord);
      vec2 width = min(fwidth(texCoord) * ${EDGE_HALF_WIDTH_PIXELS.toFixed(2)}, vec2(0.2));
      vec2 inside = smoothstep(width * 0.5, width * 1.5, border);
      color.rgb = mix(vec3(${red}, ${green}, ${blue}), color.rgb, min(inside.x, inside.y));
      ${fogGlsl(FOG_DISTANCE_METERS)}
      return color;
    }`,
  };
}

/** Rebuilds the per-cube boxes, occupied-slot set and grid anchor from the current cubes and origin; drops ghosts a real cube now occupies. */
function rebuildDerived(world: World) {
  world.boxes = [];
  world.occupied = new Set();
  for (const cube of world.cubes.values()) {
    world.occupied.add(cellKey(cube.row, cube.column, cube.level));
    world.boxes.push(boxForCube(world.origin, cube));
  }
  for (const key of world.ghosts.keys()) {
    if (world.occupied.has(key)) {
      world.ghosts.delete(key);
      world.ghostsDirty = true;
    }
  }
  const entryCell = cellFor(world.origin.latitude, world.origin.longitude);
  const { east, north } = toLocalMeters(world.origin, cellCenter(entryCell.row, entryCell.column));
  world.gridAnchor = { east: east + CUBE_SIDE_METERS / 2, north: north + CUBE_SIDE_METERS / 2 };
}

/** Returns true if a slot may be filled: inside the build height and free of real cubes (cubes may float; ghosts do not block). */
function isSlotValid(world: World, slot: Slot): boolean {
  if (slot.level < 0 || slot.level >= MAX_BUILD_HEIGHT_CUBES) return false;
  return !world.occupied.has(cellKey(slot.row, slot.column, slot.level));
}

/** Returns the p5 sketch function for a World. Pass to `new p5(sketch, container)`. */
export function createWorldSketch(world: World, container: HTMLElement) {
  return (p: P5) => {
    let skyGeometry: P5.Geometry;
    let gridGeometry: P5.Geometry;
    let fillShader: P5.Shader;
    let cubeShader: P5.Shader;
    let gridShader: P5.Shader;
    let strokeShader: P5.Shader;
    /**
     * Ghost meshes per GHOST_CHUNK_CELLS³ chunk of slots, keyed by chunk. `signature` lists the chunk's ghosts, so a change
     * rebuilds only the chunks it touched. `fills` holds the ghosts that were not fading at build time; the rest are drawn
     * one by one as they fade.
     */
    let ghostChunks = new Map<string, { signature: string; outlines: P5.Geometry; fills: P5.Geometry | null }>();
    let ghostChunksOrigin = world.origin;
    let batchedGhosts = new Set<GhostBlock>();
    /** Date.now() at which the first batched ghost starts to fade, so the meshes must be rebuilt without it. */
    let batchedUntil = Infinity;
    /** Each ghost's box, kept between rebuilds (boxes depend only on the ghost's slot and the origin) so a placement does not recompute 10k. */
    let ghostBoxCache = new WeakMap<GhostBlock, Box>();
    let ghostBoxCacheOrigin = world.origin;
    /** Real cube meshes per CUBE_CHUNK_CELLS³ chunk; `signature` lists the chunk's cubes so only changed chunks are rebuilt. */
    let cubeChunks = new Map<string, { signature: string; geometry: P5.Geometry }>();
    let cubeChunksOrigin = world.origin;

    /** Builds the sky dome once: horizon color at and below the horizon, fading to the zenith color overhead. */
    function buildSky() {
      const elevationsDegrees = [-30, 0, 6, 15, 30, 50, 70, 90];
      const segments = 32;
      skyGeometry = p.buildGeometry(() => {
        p.noStroke();
        for (let ring = 0; ring < elevationsDegrees.length - 1; ring++) {
          p.beginShape(p.TRIANGLE_STRIP);
          for (let segment = 0; segment <= segments; segment++) {
            const azimuth = (segment / segments) * 2 * Math.PI;
            for (const elevationDegrees of [elevationsDegrees[ring], elevationsDegrees[ring + 1]]) {
              const elevation = (elevationDegrees * Math.PI) / 180;
              const blend = Math.pow(Math.max(0, elevationDegrees) / 90, 0.7);
              p.fill(
                HORIZON_COLOR[0] + (ZENITH_COLOR[0] - HORIZON_COLOR[0]) * blend,
                HORIZON_COLOR[1] + (ZENITH_COLOR[1] - HORIZON_COLOR[1]) * blend,
                HORIZON_COLOR[2] + (ZENITH_COLOR[2] - HORIZON_COLOR[2]) * blend,
              );
              p.vertex(
                SKY_RADIUS_METERS * Math.cos(elevation) * Math.sin(azimuth),
                -SKY_RADIUS_METERS * Math.sin(elevation),
                -SKY_RADIUS_METERS * Math.cos(elevation) * Math.cos(azimuth),
              );
            }
          }
          p.endShape();
        }
      });
    }

    /**
     * Builds the one-cube grid once, centered on the origin; draw translates it by whole cubes to follow the player.
     * ponytail: lines are thin flat boxes, not p5 strokes, because stroke segments that cross the camera plane
     * render as fat bars; the cost is that they thin out with distance instead of staying 1 px wide.
     */
    function buildGrid() {
      gridGeometry = p.buildGeometry(() => {
        p.noStroke();
        p.fill(GRID_COLOR[0], GRID_COLOR[1], GRID_COLOR[2]);
        const length = GRID_HALF_EXTENT_METERS * 2;
        for (let offset = -GRID_HALF_EXTENT_METERS; offset <= GRID_HALF_EXTENT_METERS; offset += CUBE_SIDE_METERS) {
          // Render space is y down: the ground sits at y = +0.02 and the ribbons 1 cm above it.
          p.push();
          p.translate(offset, -0.01, 0);
          p.box(GRID_LINE_WIDTH_METERS, 0.001, length);
          p.pop();
          p.push();
          p.translate(0, -0.01, offset);
          p.box(length, 0.001, GRID_LINE_WIDTH_METERS);
          p.pop();
        }
      });
    }

    /** Updates the batched cube meshes (palette fill + dark edges), one per chunk, rebuilding only chunks whose cubes changed. */
    function rebuildCubes() {
      if (cubeChunksOrigin !== world.origin) {
        // Boxes are relative to the origin, so a recenter moves every cube.
        for (const chunk of cubeChunks.values()) p.freeGeometry(chunk.geometry);
        cubeChunks = new Map();
        cubeChunksOrigin = world.origin;
      }
      const groups = new Map<string, Box[]>();
      for (const box of world.boxes) {
        const chunkKey = chunkKeyOf(box.cube, CUBE_CHUNK_CELLS);
        const group = groups.get(chunkKey);
        if (group) group.push(box);
        else groups.set(chunkKey, [box]);
      }
      const nextChunks: typeof cubeChunks = new Map();
      for (const [chunkKey, boxes] of groups) {
        const signature = boxes.map(({ cube }) => `${cellKey(cube.row, cube.column, cube.level)}/${cube.colorIndex}`).join(" "); // not ids: an optimistic cube keeps its mesh
        const known = cubeChunks.get(chunkKey);
        nextChunks.set(chunkKey, known?.signature === signature ? known : { signature, geometry: buildCubeMesh(boxes) });
      }
      for (const [chunkKey, chunk] of cubeChunks) if (nextChunks.get(chunkKey) !== chunk) p.freeGeometry(chunk.geometry);
      cubeChunks = nextChunks;
    }

    /**
     * Builds one mesh of the cubes' visible faces in their palette colors (cubeShader draws the dark edges). A face that
     * touches another cube of the same chunk can never be seen, so it is left out: in hollow buildings that drops about
     * two thirds of the triangles. Faces against a neighbor in another chunk are kept, so a change there never opens a hole.
     */
    function buildCubeMesh(boxes: Box[]): P5.Geometry {
      const here = new Set(boxes.map(({ cube }) => cellKey(cube.row, cube.column, cube.level)));
      const half = CUBE_SIDE_METERS / 2;
      return p.buildGeometry(() => {
        p.noStroke();
        for (const { cube, min, max } of boxes) {
          const { row, column, level } = cube;
          const has = (r: number, c: number, l: number) => here.has(cellKey(r, c, l));
          // Rows only line up with their neighbors inside a band (columns shift at band edges).
          const sameBand = (r: number) => Math.floor(r / ROWS_PER_BAND) === Math.floor(row / ROWS_PER_BAND);
          const [x, y, z] = toRenderSpace({ east: (min.east + max.east) / 2, north: (min.north + max.north) / 2, up: (min.up + max.up) / 2 });
          p.fill(colorHex(cube.colorIndex));
          // [hidden by a neighbor, offset in render space (x east, y down, z south), rotation that turns a plane's +z normal outward]
          const faces: [boolean, [number, number, number], [number, number]][] = [
            [has(row, column + 1, level), [half, 0, 0], [0, Math.PI / 2]],
            [has(row, column - 1, level), [-half, 0, 0], [0, -Math.PI / 2]],
            [has(row, column, level + 1), [0, -half, 0], [Math.PI / 2, 0]],
            [has(row, column, level - 1), [0, half, 0], [-Math.PI / 2, 0]],
            [sameBand(row + 1) && has(row + 1, column, level), [0, 0, -half], [0, Math.PI]],
            [sameBand(row - 1) && has(row - 1, column, level), [0, 0, half], [0, 0]],
          ];
          for (const [hidden, [dx, dy, dz], [rotateX, rotateY]] of faces) {
            if (hidden) continue;
            p.push();
            p.translate(x + dx, y + dy, z + dz);
            if (rotateY) p.rotateY(rotateY);
            if (rotateX) p.rotateX(rotateX);
            p.plane(CUBE_SIDE_METERS, CUBE_SIDE_METERS);
            p.pop();
          }
        }
      });
    }

    /** Rebuilds the visible ghost boxes and the combined aim boxes (real cubes plus the ghosts the visibility setting shows). */
    function rebuildGhosts() {
      if (ghostBoxCacheOrigin !== world.origin) {
        ghostBoxCache = new WeakMap();
        ghostBoxCacheOrigin = world.origin;
      }
      world.ghostBoxes = [];
      for (const ghost of world.ghosts.values()) {
        if (!isGhostVisible(world.ghostVisibility, ghost)) continue;
        let box = ghostBoxCache.get(ghost);
        if (!box) {
          box = boxForCube(world.origin, ghost.cube);
          ghostBoxCache.set(ghost, box);
        }
        world.ghostBoxes.push({ box, ghost });
      }
      world.aimIndex = indexBoxes(world.boxes.concat(world.ghostBoxes.map(({ box }) => box)));
      rebuildGhostMeshes(Date.now());
    }

    /**
     * Updates the batched ghost meshes: per chunk, every visible ghost's 12 edges as thin bars in its color (bars, not p5
     * strokes, which are a fixed pixel width, so the outline keeps its thickness relative to the cube at any distance), and
     * the translucent fills of the ghosts that are not fading yet. Only chunks whose ghosts changed are rebuilt, because
     * p5's buildGeometry costs ~13 boxes per ghost and rebuilding every ghost on each placement stuttered.
     */
    function rebuildGhostMeshes(now: number) {
      if (ghostChunksOrigin !== world.origin) {
        // Boxes are relative to the origin, so a recenter moves every ghost.
        freeGhostChunks();
        ghostChunksOrigin = world.origin;
      }
      const fadeStart = (ghost: GhostBlock) => ghost.placedAt + GHOST_LIFETIME_MILLISECONDS - GHOST_FADE_SECONDS * 1000;
      batchedGhosts = new Set();
      batchedUntil = Infinity;
      const groups = new Map<string, World["ghostBoxes"]>();
      for (const entry of world.ghostBoxes) {
        const start = fadeStart(entry.ghost);
        if (start > now) {
          batchedGhosts.add(entry.ghost);
          batchedUntil = Math.min(batchedUntil, start);
        }
        const { row, column, level } = entry.ghost.cube;
        const chunkKey = chunkKeyOf({ row, column, level }, GHOST_CHUNK_CELLS);
        const group = groups.get(chunkKey);
        if (group) group.push(entry);
        else groups.set(chunkKey, [entry]);
      }
      const nextChunks: typeof ghostChunks = new Map();
      for (const [chunkKey, entries] of groups) {
        const signature = entries
          .map(({ ghost }) => `${cellKey(ghost.cube.row, ghost.cube.column, ghost.cube.level)}/${ghost.cube.colorIndex}/${batchedGhosts.has(ghost) ? 1 : 0}`)
          .join(" ");
        const known = ghostChunks.get(chunkKey);
        if (known?.signature === signature) {
          nextChunks.set(chunkKey, known);
          continue;
        }
        const steady = entries.filter(({ ghost }) => batchedGhosts.has(ghost));
        nextChunks.set(chunkKey, { signature, outlines: buildGhostOutlines(entries), fills: steady.length > 0 ? buildGhostFills(steady) : null });
      }
      for (const [chunkKey, chunk] of ghostChunks) if (nextChunks.get(chunkKey) !== chunk) freeGhostChunk(chunk);
      ghostChunks = nextChunks;
    }

    /** Frees every ghost chunk mesh (GPU buffers included). */
    function freeGhostChunks() {
      for (const chunk of ghostChunks.values()) freeGhostChunk(chunk);
      ghostChunks = new Map();
    }

    /** Frees one ghost chunk's meshes. */
    function freeGhostChunk(chunk: { outlines: P5.Geometry; fills: P5.Geometry | null }) {
      p.freeGeometry(chunk.outlines);
      if (chunk.fills) p.freeGeometry(chunk.fills);
    }

    /** Builds one mesh of translucent fills for some ghosts. */
    function buildGhostFills(entries: World["ghostBoxes"]): P5.Geometry {
      return p.buildGeometry(() => {
        p.noStroke();
        for (const { box, ghost } of entries) {
          const [red, green, blue] = paletteRgb(ghost.cube.colorIndex);
          p.push();
          p.translate(...boxCenter(box));
          p.fill(red, green, blue, GHOST_FILL_ALPHA);
          p.box(CUBE_SIDE_METERS);
          p.pop();
        }
      });
    }

    /** Builds one mesh of solid outline bars (12 per cube, in the ghost's color) for some ghosts. */
    function buildGhostOutlines(entries: World["ghostBoxes"]): P5.Geometry {
      const half = CUBE_SIDE_METERS / 2;
      const length = CUBE_SIDE_METERS + GHOST_EDGE_METERS; // overlap at the corners so they look closed
      return p.buildGeometry(() => {
        p.noStroke();
        for (const { box, ghost } of entries) {
          p.fill(colorHex(ghost.cube.colorIndex));
          const center = boxCenter(box);
          // For each axis, four bars run along it at the (±half, ±half) corners of the other two axes.
          for (let axis = 0; axis < 3; axis += 1) {
            for (const first of [-half, half]) {
              for (const second of [-half, half]) {
                const offset = [0, 0, 0];
                const size = [GHOST_EDGE_METERS, GHOST_EDGE_METERS, GHOST_EDGE_METERS];
                offset[(axis + 1) % 3] = first;
                offset[(axis + 2) % 3] = second;
                size[axis] = length;
                p.push();
                p.translate(center[0] + offset[0], center[1] + offset[1], center[2] + offset[2]);
                p.box(size[0], size[1], size[2]);
                p.pop();
              }
            }
          }
        }
      });
    }

    /** Returns a box's center in render space. */
    function boxCenter(box: Box): [number, number, number] {
      return toRenderSpace({ east: (box.min.east + box.max.east) / 2, north: (box.min.north + box.max.north) / 2, up: (box.min.up + box.max.up) / 2 });
    }

    /**
     * Draws the ghost outlines (solid), the batched fills, and then, one by one, the fills of ghosts in their last
     * GHOST_FADE_SECONDS at their fading opacity. Asks for a rebuild once another batched ghost starts to fade.
     */
    function drawGhosts(now: number) {
      if (now >= batchedUntil) world.ghostsDirty = true;
      // All outlines before any translucent fill, so a fill never hides another chunk's outline behind it.
      for (const chunk of ghostChunks.values()) p.model(chunk.outlines);
      for (const chunk of ghostChunks.values()) if (chunk.fills) p.model(chunk.fills);
      p.noStroke();
      for (const { box, ghost } of world.ghostBoxes) {
        if (batchedGhosts.has(ghost)) continue;
        const [red, green, blue] = paletteRgb(ghost.cube.colorIndex);
        p.push();
        p.translate(...boxCenter(box));
        p.fill(red, green, blue, GHOST_FILL_ALPHA * ghostOpacity(ghost, now));
        p.box(CUBE_SIDE_METERS);
        p.pop();
      }
    }

    /** Applies held keys and the touch joystick (which follows the view pitch, so it also flies up and down) to the player for this frame, scaled by frame time. Does nothing unless the world is locked (playing). */
    function movePlayer() {
      if (!world.locked) return;
      const held = (code: string) => (world.keys.has(code) ? 1 : 0);
      const sprinting = world.sprint || world.keys.has("ControlLeft") || world.keys.has("ControlRight");
      // Cap the frame time so a stalled tab does not teleport the player; Ctrl sprints by scaling time.
      const dtSeconds = Math.min(p.deltaTime / 1000, 0.1) * (sprinting ? SPRINT_MULTIPLIER : 1);
      world.position = stepPosition(
        world.position,
        world.yaw,
        {
          right: held("KeyD") - held("KeyA") + world.stick.right,
          // The joystick flies along the view (look up and push forward to rise), since touch has no up/down buttons.
          forward: held("KeyW") - held("KeyS") + world.stick.forward * Math.cos(world.pitch),
          up: held("Space") - held("ShiftLeft") - held("ShiftRight") + world.stick.forward * Math.sin(world.pitch),
        },
        dtSeconds,
      );
    }

    /** Aims the crosshair ray, stores the target on the world and reports hover changes. */
    function updateTarget() {
      const aim = aimAt(world.origin, rayFromCamera(world.position, world.yaw, world.pitch), boxesInReach(world.aimIndex, world.position));
      // Outside ghost mode a ghost is a blueprint: aim at its own slot (ghosts do not make a slot invalid) to build it.
      const ghost = aim?.cube?.id === 0 && !world.ghostMode ? aim.cube : null;
      const slot = ghost ? { row: ghost.row, column: ghost.column, level: ghost.level } : aim?.slot;
      world.target = aim && slot ? { slot, cube: aim.cube, valid: isSlotValid(world, slot) } : null;
      const hovered = aim?.cube ?? null;
      const hoverKey = !hovered ? null : hovered.id !== 0 ? `c${hovered.id}` : `g${cellKey(hovered.row, hovered.column, hovered.level)}`;
      if (hoverKey !== world.hoverKey) {
        world.hoverKey = hoverKey;
        world.onHover(hovered);
      }
    }

    p.setup = () => {
      p.pixelDensity(Math.min(window.devicePixelRatio || 1, 2));
      p.createCanvas(container.clientWidth, container.clientHeight, p.WEBGL);
      p.linePerspective(false); // line width in screen pixels, not meters
      const fogEye = (): [number, number] => {
        const [x, , z] = toRenderSpace(world.position);
        return [x, z];
      };
      fillShader = p.baseMaterialShader().modify(fogHooks("Vertex", fogEye));
      cubeShader = p.baseMaterialShader().modify(cubeHooks(fogEye));
      gridShader = p.baseMaterialShader().modify(fogHooks("Vertex", fogEye, GRID_FOG_DISTANCE_METERS));
      strokeShader = p.baseStrokeShader().modify(fogHooks("StrokeVertex", fogEye));
      buildSky();
      buildGrid();
    };

    p.draw = () => {
      if (p.width === 0 || p.height === 0) return;
      movePlayer();
      if (world.dirty) {
        rebuildDerived(world);
        rebuildCubes();
        world.dirty = false;
        world.ghostsDirty = true; // aimIndex holds the real boxes too
      }
      const now = Date.now();
      expireGhosts(world, now);
      if (world.ghostsDirty) {
        rebuildGhosts();
        world.ghostsDirty = false;
      }
      updateTarget();

      const eye = toRenderSpace(world.position);
      const lookAt = toRenderSpace({
        east: world.position.east + Math.sin(world.yaw) * Math.cos(world.pitch),
        north: world.position.north + Math.cos(world.yaw) * Math.cos(world.pitch),
        up: world.position.up + Math.sin(world.pitch),
      });
      p.perspective(VERTICAL_FOV_RADIANS, p.width / p.height, NEAR_METERS, FAR_METERS);
      p.camera(eye[0], eye[1], eye[2], lookAt[0], lookAt[1], lookAt[2], 0, 1, 0);
      p.background(HORIZON_COLOR[0], HORIZON_COLOR[1], HORIZON_COLOR[2]);

      // Sky: unlit, built-in shaders, centered on the eye so it never gets closer.
      p.resetShader();
      p.push();
      p.translate(eye[0], eye[1], eye[2]);
      p.model(skyGeometry);
      p.pop();

      // Everything else: lit, with distance fog from the modified built-in shaders.
      p.ambientLight(150);
      p.directionalLight(110, 110, 110, -0.4, 0.8, -0.3);
      p.shader(fillShader);
      p.strokeShader(strokeShader);

      p.push();
      p.translate(eye[0], 0.02, eye[2]);
      p.rotateX(p.HALF_PI);
      p.noStroke();
      p.fill(GROUND_COLOR[0], GROUND_COLOR[1], GROUND_COLOR[2]);
      p.plane(GROUND_SIZE_METERS, GROUND_SIZE_METERS);
      p.pop();

      const anchor = world.gridAnchor;
      const snappedEast = anchor.east + CUBE_SIDE_METERS * Math.round((world.position.east - anchor.east) / CUBE_SIDE_METERS);
      const snappedNorth = anchor.north + CUBE_SIDE_METERS * Math.round((world.position.north - anchor.north) / CUBE_SIDE_METERS);
      p.shader(gridShader);
      p.push();
      p.translate(snappedEast, 0.02, -snappedNorth);
      p.model(gridGeometry);
      p.pop();

      p.shader(cubeShader);
      for (const chunk of cubeChunks.values()) p.model(chunk.geometry);
      p.shader(fillShader);

      drawGhosts(now);

      // Placement preview: translucent fill; white wireframe (cyan in ghost mode); gray when the slot is invalid or unaffordable.
      // A red outline (cyan for a ghost block) marks the cube a right click would delete.
      const target = world.target;
      if (target) {
        const ready = target.valid && (world.ghostMode || world.canAfford);
        const [x, y, z] = toRenderSpace(slotCenter(world.origin, target.slot));
        p.resetShader();
        p.noLights();
        if (target.cube) {
          const [cubeX, cubeY, cubeZ] = toRenderSpace(slotCenter(world.origin, target.cube));
          p.push();
          p.translate(cubeX, cubeY, cubeZ);
          p.noFill();
          if (target.cube.id === 0) p.stroke(GHOST_EDGE_COLOR[0], GHOST_EDGE_COLOR[1], GHOST_EDGE_COLOR[2]);
          else p.stroke(255, 40, 40);
          p.strokeWeight(4);
          p.box(CUBE_SIDE_METERS * 1.03);
          p.pop();
        }
        if (world.deleteBrush && !world.ghostMode) return;
        p.push();
        p.translate(x, y, z);
        if (ready) {
          p.fill(`${colorHex(world.colorIndex)}70`);
          if (world.ghostMode) p.stroke(GHOST_EDGE_COLOR[0], GHOST_EDGE_COLOR[1], GHOST_EDGE_COLOR[2]);
          else p.stroke(255, 255, 255);
        } else {
          p.fill(120, 120, 120, 90);
          p.stroke(150, 150, 150);
        }
        p.strokeWeight(2.5);
        p.box(CUBE_SIDE_METERS);
        p.pop();
      }
    };
  };
}
