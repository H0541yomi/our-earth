/**
 * Pure math for the first-person world: yaw/pitch camera, movement, ray vs ground/box, hit face to
 * grid slot. Local space is meters with east/north/up axes and the origin at the world's entry
 * coordinates, so everything here is testable without a browser.
 */
import { CUBE_SIDE_METERS } from "../constants";
import { cellCenter, cellFor, fromLocalMeters, toLocalMeters, type LatLng } from "../grid";
import type { Cube } from "../types";

/** Eye height above the ground, in meters (1.7 cubes, so one cube never hides the horizon). The player can fly up but never below this. */
export const EYE_HEIGHT_METERS = 1.7 * CUBE_SIDE_METERS;
/** How far from the eye, in meters, the crosshair can reach to place or inspect a cube (6 cubes). */
export const REACH_METERS = 6 * CUBE_SIDE_METERS;
/** Flight speed in meters per second (8 cubes per second). */
export const MOVE_SPEED_METERS_PER_SECOND = 8 * CUBE_SIDE_METERS;

/** Holding Ctrl multiplies flight speed by this. */
export const SPRINT_MULTIPLIER = 3;
/** Mouse look sensitivity in radians per pixel of pointer-lock movement. */
export const LOOK_RADIANS_PER_PIXEL = 0.0022;

/** Pitch limit that keeps the camera basis from collapsing straight up or down. */
const MAX_PITCH_RADIANS = (85 * Math.PI) / 180;

export type Vector = { east: number; north: number; up: number };
export type Ray = { origin: Vector; direction: Vector };
export type Slot = { row: number; column: number; level: number };
export type Box = { cube: Cube; min: Vector; max: Vector };
export type Aim = { slot: Slot; cube: Cube | null; distance: number };
/** Movement intent per axis, each -1..1: right/left, forward/back, up/down. Keys give -1, 0 or 1; a joystick tilt in between moves slower. */
export type MoveInput = { right: number; forward: number; up: number };

/** Returns a + b * factor. Used to walk along a direction. */
function addScaled(a: Vector, b: Vector, factor: number): Vector {
  return { east: a.east + b.east * factor, north: a.north + b.north * factor, up: a.up + b.up * factor };
}

/** Limits a pitch (radians, up positive) to just short of straight up or down. */
export function clampPitch(pitch: number): number {
  return Math.max(-MAX_PITCH_RADIANS, Math.min(MAX_PITCH_RADIANS, pitch));
}

/** Returns the unit look direction for a yaw (radians clockwise from north) and pitch (radians, up positive). */
export function forwardFromYawPitch(yaw: number, pitch: number): Vector {
  const clamped = clampPitch(pitch);
  return {
    east: Math.sin(yaw) * Math.cos(clamped),
    north: Math.cos(yaw) * Math.cos(clamped),
    up: Math.sin(clamped),
  };
}

/** Returns the ray from the eye straight through the center crosshair. */
export function rayFromCamera(eye: Vector, yaw: number, pitch: number): Ray {
  return { origin: eye, direction: forwardFromYawPitch(yaw, pitch) };
}

/**
 * Moves the eye for one frame of creative-mode flight: horizontal input is relative to yaw (pitch is
 * ignored), diagonals are not faster, and the result is scaled by dt so speed does not depend on
 * frame rate. The eye never drops below EYE_HEIGHT_METERS. ponytail: no collision with cubes, so the
 * player flies through them; add a swept-box test against `Box[]` here if that ever matters.
 */
export function stepPosition(position: Vector, yaw: number, input: MoveInput, dtSeconds: number): Vector {
  const length = Math.max(1, Math.hypot(input.right, input.forward)); // diagonals are not faster; a partial tilt stays slow
  const forward = input.forward / length;
  const right = input.right / length;
  const distance = MOVE_SPEED_METERS_PER_SECOND * dtSeconds;
  return {
    east: position.east + (Math.sin(yaw) * forward + Math.cos(yaw) * right) * distance,
    north: position.north + (Math.cos(yaw) * forward - Math.sin(yaw) * right) * distance,
    up: Math.max(EYE_HEIGHT_METERS, position.up + input.up * distance),
  };
}

/** Returns where a ray meets the horizontal plane at a given height (the ground by default), or null if it never does ahead. */
export function intersectRayPlane(ray: Ray, planeHeight = 0): { distance: number; point: Vector } | null {
  if (Math.abs(ray.direction.up) < 1e-9) return null;
  const distance = (planeHeight - ray.origin.up) / ray.direction.up;
  if (distance <= 0) return null;
  return { distance, point: addScaled(ray.origin, ray.direction, distance) };
}

/** Returns the nearest entry point of a ray into an axis-aligned box, plus the outward normal of the face it entered, or null. */
export function intersectRayBox(ray: Ray, min: Vector, max: Vector): { distance: number; normal: Vector } | null {
  let near = -Infinity;
  let far = Infinity;
  let normal: Vector = { east: 0, north: 0, up: 0 };
  for (const axis of ["east", "north", "up"] as const) {
    const direction = ray.direction[axis];
    const origin = ray.origin[axis];
    if (Math.abs(direction) < 1e-12) {
      if (origin < min[axis] || origin > max[axis]) return null;
      continue;
    }
    const first = (min[axis] - origin) / direction;
    const second = (max[axis] - origin) / direction;
    const entry = Math.min(first, second);
    if (entry > near) {
      near = entry;
      normal = { east: 0, north: 0, up: 0, [axis]: direction > 0 ? -1 : 1 };
    }
    far = Math.min(far, Math.max(first, second));
  }
  if (near > far || near < 0) return null;
  return { distance: near, normal };
}

/** Returns the local-meters center of a slot (cell center on the ground plus half a cube per level). */
export function slotCenter(origin: LatLng, slot: Slot): Vector {
  const { east, north } = toLocalMeters(origin, cellCenter(slot.row, slot.column));
  return { east, north, up: slot.level * CUBE_SIDE_METERS + CUBE_SIDE_METERS / 2 };
}

/** Returns the axis-aligned bounding box of a cube in local meters. */
export function boxForCube(origin: LatLng, cube: Cube): Box {
  const center = slotCenter(origin, cube);
  const half = CUBE_SIDE_METERS / 2;
  return {
    cube,
    min: { east: center.east - half, north: center.north - half, up: center.up - half },
    max: { east: center.east + half, north: center.north + half, up: center.up + half },
  };
}

/** Returns the slot on the ground under a local ground point (level 0). */
export function slotFromGroundPoint(origin: LatLng, point: Vector): Slot {
  const { latitude, longitude } = fromLocalMeters(origin, point.east, point.north);
  const cell = cellFor(latitude, longitude);
  return { row: cell.row, column: cell.column, level: 0 };
}

/** Returns the slot next to a cube on the side of the face that was hit (normal points out of the cube). */
export function slotFromBoxFace(origin: LatLng, cube: Slot, normal: Vector): Slot {
  if (normal.up !== 0) return { row: cube.row, column: cube.column, level: cube.level + normal.up };
  const center = slotCenter(origin, cube);
  const { latitude, longitude } = fromLocalMeters(
    origin,
    center.east + normal.east * CUBE_SIDE_METERS,
    center.north + normal.north * CUBE_SIDE_METERS,
  );
  const cell = cellFor(latitude, longitude);
  return { row: cell.row, column: cell.column, level: cube.level };
}

/**
 * Works out what the crosshair ray points at within reach: the slot next to the nearest hit cube
 * (its hit face allows stacking and side placement), else the ground slot at level 0. Returns null
 * when nothing is in reach (sky, or too far).
 * Pass `boxesInReach(index, eye)` rather than every loaded box: a full scan of 15k boxes cost ~1 ms a frame.
 */
export function aimAt(origin: LatLng, ray: Ray, boxes: Box[]): Aim | null {
  let nearest: { cube: Cube; distance: number; normal: Vector } | null = null;
  for (const box of boxes) {
    const hit = intersectRayBox(ray, box.min, box.max);
    if (hit && hit.distance <= REACH_METERS && (!nearest || hit.distance < nearest.distance)) {
      nearest = { cube: box.cube, distance: hit.distance, normal: hit.normal };
    }
  }
  const ground = intersectRayPlane(ray);
  if (nearest && (!ground || nearest.distance < ground.distance)) {
    return { slot: slotFromBoxFace(origin, nearest.cube, nearest.normal), cube: nearest.cube, distance: nearest.distance };
  }
  if (ground && ground.distance <= REACH_METERS) {
    return { slot: slotFromGroundPoint(origin, ground.point), cube: null, distance: ground.distance };
  }
  return null;
}

/** Boxes are bucketed into square columns this wide (meters), so aiming only tests the buckets around the eye. */
const AIM_BUCKET_METERS = 8;
/** Boxes bucketed by "east,north" column; see indexBoxes. */
export type BoxIndex = Map<string, Box[]>;

/** Groups boxes into AIM_BUCKET_METERS columns by their center, so boxesInReach can skip everything far from the eye. */
export function indexBoxes(boxes: Box[]): BoxIndex {
  const index: BoxIndex = new Map();
  for (const box of boxes) {
    const key = `${Math.floor((box.min.east + box.max.east) / 2 / AIM_BUCKET_METERS)},${Math.floor((box.min.north + box.max.north) / 2 / AIM_BUCKET_METERS)}`;
    const bucket = index.get(key);
    if (bucket) bucket.push(box);
    else index.set(key, [box]);
  }
  return index;
}

/** Returns the indexed boxes whose bucket lies within REACH_METERS (plus a cube) of the eye horizontally; the rest cannot be aimed at. */
export function boxesInReach(index: BoxIndex, eye: Vector): Box[] {
  const span = Math.ceil((REACH_METERS + CUBE_SIDE_METERS) / AIM_BUCKET_METERS);
  const eastBucket = Math.floor(eye.east / AIM_BUCKET_METERS);
  const northBucket = Math.floor(eye.north / AIM_BUCKET_METERS);
  const found: Box[] = [];
  for (let east = eastBucket - span; east <= eastBucket + span; east += 1) {
    for (let north = northBucket - span; north <= northBucket + span; north += 1) {
      const bucket = index.get(`${east},${north}`);
      if (bucket) for (const box of bucket) found.push(box);
    }
  }
  return found;
}

/** Converts local ENU meters to p5 WEBGL space (x east, y down, z toward the viewer): facing north, east is on the right. */
export function toRenderSpace(vector: Vector): [number, number, number] {
  return [vector.east, -vector.up, -vector.north];
}
