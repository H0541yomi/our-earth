/** Self-check for lib/client/placement.ts. Run: pnpm exec tsx lib/client/placement.check.ts */
import assert from "node:assert/strict";
import { CUBE_SIDE_METERS } from "../constants";
import { cellFor } from "../grid";
import type { Cube } from "../types";
import {
  aimAt,
  boxForCube,
  clampPitch,
  EYE_HEIGHT_METERS,
  forwardFromYawPitch,
  intersectRayBox,
  intersectRayPlane,
  MOVE_SPEED_METERS_PER_SECOND,
  rayFromCamera,
  REACH_METERS,
  slotCenter,
  slotFromBoxFace,
  slotFromGroundPoint,
  stepPosition,
  toRenderSpace,
  type Vector,
} from "./placement";

/** Asserts two numbers are within a tolerance. */
function close(actual: number, expected: number, message: string, tolerance = 1e-6) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${message}: got ${actual}, expected ${expected}`);
}

const origin = { latitude: 42.36, longitude: -71.06 };

// Yaw is clockwise from north; pitch positive looks up and is clamped short of vertical.
close(forwardFromYawPitch(0, 0).north, 1, "north forward");
close(forwardFromYawPitch(Math.PI / 2, 0).east, 1, "east forward");
close(forwardFromYawPitch(0, Math.PI / 4).up, Math.SQRT1_2, "pitch up");
assert.ok(clampPitch(10) < Math.PI / 2 && clampPitch(-10) > -Math.PI / 2, "pitch clamped");
close(Math.hypot(...Object.values(forwardFromYawPitch(1, 2))), 1, "forward is unit length");

// Movement: forward follows yaw, strafe is 90 degrees clockwise, diagonals are not faster, dt scales distance.
const start: Vector = { east: 0, north: 0, up: EYE_HEIGHT_METERS };
const ahead = stepPosition(start, 0, { right: 0, forward: 1, up: 0 }, 1);
close(ahead.north, MOVE_SPEED_METERS_PER_SECOND, "forward north");
close(stepPosition(start, Math.PI / 2, { right: 0, forward: 1, up: 0 }, 1).east, MOVE_SPEED_METERS_PER_SECOND, "forward east");
close(stepPosition(start, 0, { right: 1, forward: 0, up: 0 }, 1).east, MOVE_SPEED_METERS_PER_SECOND, "strafe right");
const diagonal = stepPosition(start, 0, { right: 1, forward: 1, up: 0 }, 1);
close(Math.hypot(diagonal.east, diagonal.north), MOVE_SPEED_METERS_PER_SECOND, "diagonal speed");
close(stepPosition(start, 0, { right: 0, forward: 0.5, up: 0 }, 1).north, MOVE_SPEED_METERS_PER_SECOND / 2, "half joystick tilt");
let stepped = start;
for (let frame = 0; frame < 60; frame++) stepped = stepPosition(stepped, 0.3, { right: 0, forward: 1, up: 0 }, 1 / 60);
const single = stepPosition(start, 0.3, { right: 0, forward: 1, up: 0 }, 1);
close(stepped.east, single.east, "frame-rate independent east");
close(stepped.north, single.north, "frame-rate independent north");

// Eye height never goes below the floor; flying up works.
assert.equal(stepPosition(start, 0, { right: 0, forward: 0, up: -1 }, 5).up, EYE_HEIGHT_METERS);
close(stepPosition(start, 0, { right: 0, forward: 0, up: 1 }, 1).up, EYE_HEIGHT_METERS + MOVE_SPEED_METERS_PER_SECOND, "fly up");

// A ray 45 degrees down from eye height hits the ground exactly that far ahead; a level ray never does.
const down = intersectRayPlane(rayFromCamera(start, 0, -Math.PI / 4));
assert.ok(down);
close(down.point.north, EYE_HEIGHT_METERS, "ground hit north");
close(down.point.east, 0, "ground hit east");
assert.equal(intersectRayPlane(rayFromCamera(start, 0, 0)), null, "level ray never hits ground");

// Box in front: hit the south face (normal points back at us).
const box = intersectRayBox(
  { origin: { east: 0, north: 0, up: 0.5 }, direction: { east: 0, north: 1, up: 0 } },
  { east: -0.5, north: 4.5, up: 0 },
  { east: 0.5, north: 5.5, up: 1 },
);
assert.ok(box);
close(box.distance, 4.5, "box distance");
assert.deepEqual(box.normal, { east: 0, north: -1, up: 0 });
assert.equal(
  intersectRayBox(
    { origin: { east: 0, north: 0, up: 0.5 }, direction: { east: 1, north: 0, up: 0 } },
    { east: -0.5, north: 4.5, up: 0 },
    { east: 0.5, north: 5.5, up: 1 },
  ),
  null,
  "ray misses box",
);

// Face to slot: top stacks, side moves exactly one cube in that direction.
const cell = cellFor(origin.latitude, origin.longitude);
const cube = { row: cell.row + 5, column: cell.column, level: 2 };
assert.deepEqual(slotFromBoxFace(origin, cube, { east: 0, north: 0, up: 1 }), { ...cube, level: 3 });
const cubeCenter = slotCenter(origin, cube);
for (const normal of [
  { east: 1, north: 0, up: 0 },
  { east: -1, north: 0, up: 0 },
  { east: 0, north: 1, up: 0 },
  { east: 0, north: -1, up: 0 },
]) {
  const slot = slotFromBoxFace(origin, cube, normal);
  const slotMiddle = slotCenter(origin, slot);
  // Rows are staggered, so the sideways axis may be off by up to half a cell.
  close(slotMiddle.east - cubeCenter.east, normal.east * CUBE_SIDE_METERS, "side east", 0.5);
  close(slotMiddle.north - cubeCenter.north, normal.north * CUBE_SIDE_METERS, "side north", 0.5);
  assert.equal(slot.level, cube.level);
}

// Ground point snaps to the cell that contains it.
const groundSlot = slotFromGroundPoint(origin, { east: 3, north: 4, up: 0 });
const groundCenter = slotCenter(origin, groundSlot);
assert.ok(Math.hypot(groundCenter.east - 3, groundCenter.north - 4) <= CUBE_SIDE_METERS);
assert.equal(groundSlot.level, 0);

// aimAt: looking down hits the ground slot; a cube in the way gives the slot on its hit face; out of reach gives null.
const eye: Vector = { east: 0, north: 0, up: EYE_HEIGHT_METERS };
const groundAim = aimAt(origin, rayFromCamera(eye, 0, -Math.PI / 4), []);
assert.ok(groundAim && groundAim.cube === null && groundAim.slot.level === 0, "ground aim");
assert.equal(aimAt(origin, rayFromCamera(eye, 0, 0), []), null, "sky is not a target");
assert.equal(aimAt(origin, rayFromCamera(eye, 0, -Math.atan(EYE_HEIGHT_METERS / (REACH_METERS + 2))), []), null, "ground beyond reach");

const wall: Cube = {
  id: 7, row: cell.row, column: cell.column, level: 1, latitude: 0, longitude: 0, colorIndex: 0, creatorName: "x", placedAt: "",
};
const wallCenter = slotCenter(origin, wall);
const toWall = Math.atan2(wallCenter.east, wallCenter.north); // yaw that points at the cube
const boxes = [boxForCube(origin, wall)];
const standing: Vector = {
  east: wallCenter.east - Math.sin(toWall) * 2 * CUBE_SIDE_METERS,
  north: wallCenter.north - Math.cos(toWall) * 2 * CUBE_SIDE_METERS,
  up: (wall.level + 0.5) * CUBE_SIDE_METERS,
};
const wallAim = aimAt(origin, rayFromCamera(standing, toWall, 0), boxes);
assert.ok(wallAim && wallAim.cube === wall, "ray hits the cube");
close(wallAim.distance, 1.5 * CUBE_SIDE_METERS, "distance to cube face", 0.5); // yaw is not axis aligned, so the face is hit slightly off-center
assert.equal(wallAim.slot.level, wall.level, "side face keeps the level");
assert.notDeepEqual({ row: wallAim.slot.row, column: wallAim.slot.column }, { row: wall.row, column: wall.column }, "side face is the neighbouring cell");
const topAim = aimAt(origin, rayFromCamera({ ...wallCenter, up: (wall.level + 3) * CUBE_SIDE_METERS }, 0, -Math.PI / 2 + 0.001), boxes);
assert.ok(topAim?.cube === wall && topAim.slot.level === wall.level + 1, "top face stacks");
const farStanding: Vector = { ...standing, east: standing.east - Math.sin(toWall) * REACH_METERS, north: standing.north - Math.cos(toWall) * REACH_METERS };
assert.equal(aimAt(origin, rayFromCamera(farStanding, toWall, 0), boxes), null, "cube beyond reach");

// Render space flips handedness labels only: east stays x, up becomes -y, north becomes -z.
assert.deepEqual(toRenderSpace({ east: 1, north: 2, up: 3 }), [1, -3, -2]);

console.log("placement.check: ok");
