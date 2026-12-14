"use client";

import { useRef, useState, type PointerEvent, type RefObject } from "react";
import { clampPitch, LOOK_RADIANS_PER_PIXEL } from "@/lib/client/placement";
import type { World } from "@/lib/client/worldSketch";

/** What a tap or a touch button asks the world to do with the aimed block. */
export type TouchAction = "place" | "delete" | "ghost" | "kudos";
type Brush = "place" | "delete" | "ghost";

/** Dragging a thumb turns the view this many radians per pixel: faster than the mouse, since a phone screen is small. */
const TOUCH_LOOK_RADIANS_PER_PIXEL = LOOK_RADIANS_PER_PIXEL * 2;
/** A touch shorter than this and moving less than TAP_PIXELS counts as a tap on the crosshair block. */
const TAP_MILLISECONDS = 300;
const TAP_PIXELS = 10;

const BRUSHES: { value: Brush; label: string }[] = [
  { value: "place", label: "Place" },
  { value: "delete", label: "Delete" },
  { value: "ghost", label: "Ghost" },
];

/** Tells whether the main pointer is a finger, so the world uses touch controls instead of pointer lock. */
export function isTouchDevice(): boolean {
  return window.matchMedia("(pointer: coarse)").matches;
}

/**
 * Mobile controls for the first-person world, in the style of mobile Minecraft: a left joystick moves relative to the view,
 * dragging anywhere else looks around, and a tap acts on the crosshair block with the chosen brush (place, delete or ghost).
 * Right-side buttons fly up and down while held, toggle sprint, and give kudos. The Ghost brush is the same state as the G key.
 */
export default function TouchControls({
  worldRef,
  ghostMode,
  onGhostMode,
  onAction,
}: {
  worldRef: RefObject<World>;
  ghostMode: boolean;
  onGhostMode: (on: boolean) => void;
  onAction: (action: TouchAction) => void;
}) {
  const [brush, setBrush] = useState<"place" | "delete">("place");
  const [sprint, setSprint] = useState(false);
  const knob = useRef<HTMLDivElement>(null);
  const looks = useRef(new Map<number, { x: number; y: number; startX: number; startY: number; startTime: number }>());
  const activeBrush: Brush = ghostMode ? "ghost" : brush;

  /** Starts tracking a look finger; also blurs any focused HUD control so menus opened by a tap close again. */
  function lookStart(event: PointerEvent<HTMLDivElement>) {
    event.currentTarget.setPointerCapture(event.pointerId);
    (document.activeElement as HTMLElement | null)?.blur?.();
    const { clientX: x, clientY: y } = event;
    looks.current.set(event.pointerId, { x, y, startX: x, startY: y, startTime: event.timeStamp });
  }

  /** Turns the view by how far the finger moved since its last event. */
  function lookMove(event: PointerEvent<HTMLDivElement>) {
    const look = looks.current.get(event.pointerId);
    if (!look) return;
    const world = worldRef.current;
    world.yaw += (event.clientX - look.x) * TOUCH_LOOK_RADIANS_PER_PIXEL;
    world.pitch = clampPitch(world.pitch - (event.clientY - look.y) * TOUCH_LOOK_RADIANS_PER_PIXEL);
    look.x = event.clientX;
    look.y = event.clientY;
  }

  /** Ends a look finger; a short, still touch is a tap, which applies the brush to the crosshair block. */
  function lookEnd(event: PointerEvent<HTMLDivElement>) {
    const look = looks.current.get(event.pointerId);
    looks.current.delete(event.pointerId);
    if (!look || event.type !== "pointerup") return;
    const still = Math.hypot(event.clientX - look.startX, event.clientY - look.startY) < TAP_PIXELS;
    if (still && event.timeStamp - look.startTime < TAP_MILLISECONDS) onAction(activeBrush);
  }

  /** Points the joystick at the finger: tilt is the offset from the base center over the base radius, capped at 1. */
  function stickMove(event: PointerEvent<HTMLDivElement>) {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const base = event.currentTarget.getBoundingClientRect();
    const radius = base.width / 2;
    let right = event.clientX - (base.left + radius);
    let down = event.clientY - (base.top + radius);
    const scale = Math.min(1, radius / (Math.hypot(right, down) || 1));
    right *= scale;
    down *= scale;
    worldRef.current.stick = { right: right / radius, forward: -down / radius };
    if (knob.current) knob.current.style.transform = `translate(${right}px, ${down}px)`;
  }

  /** Recenters the joystick and stops moving when the finger lifts. */
  function stickEnd() {
    worldRef.current.stick = { right: 0, forward: 0 };
    if (knob.current) knob.current.style.transform = "";
  }

  /** Fly up/down buttons hold their data-key (the same key the keyboard would hold) while pressed. */
  function holdStart(event: PointerEvent<HTMLButtonElement>) {
    event.currentTarget.setPointerCapture(event.pointerId);
    worldRef.current.keys.add(event.currentTarget.dataset.key!);
  }

  /** Releases a fly button's key. */
  function holdEnd(event: PointerEvent<HTMLButtonElement>) {
    worldRef.current.keys.delete(event.currentTarget.dataset.key!);
  }

  /** Picks a brush; the Ghost brush switches ghost mode on, any other switches it off. */
  function chooseBrush(value: Brush) {
    onGhostMode(value === "ghost");
    if (value === "ghost") return;
    setBrush(value);
    worldRef.current.deleteBrush = value === "delete"; // kept through Ghost, which the sketch checks first
  }

  /** Turns sprint on or off for the joystick and the fly buttons. */
  function toggleSprint() {
    worldRef.current.sprint = !sprint;
    setSprint(!sprint);
  }

  return (
    <>
      <div className="touch-look" onPointerDown={lookStart} onPointerMove={lookMove} onPointerUp={lookEnd} onPointerCancel={lookEnd} />
      <div
        className="joystick"
        aria-label="Move"
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          stickMove(event);
        }}
        onPointerMove={stickMove}
        onPointerUp={stickEnd}
        onPointerCancel={stickEnd}
      >
        <div ref={knob} className="joystick-knob" />
      </div>
      <div className="touch-pad">
        {BRUSHES.map((option) => (
          <button
            key={option.value}
            className={`panel-button touch-button${activeBrush === option.value ? " on" : ""}`}
            aria-pressed={activeBrush === option.value}
            onClick={() => chooseBrush(option.value)}
          >
            {option.label}
          </button>
        ))}
        <button className="panel-button touch-button" onClick={() => onAction("kudos")} aria-label="Give kudos to the aimed cube">
          ♥
        </button>
        <button className={`panel-button touch-button${sprint ? " on" : ""}`} aria-pressed={sprint} onClick={toggleSprint}>
          Sprint
        </button>
        <button className="panel-button touch-button fly-up" aria-label="Fly up" data-key="Space" onPointerDown={holdStart} onPointerUp={holdEnd} onPointerCancel={holdEnd}>▲</button>
        <button className="panel-button touch-button fly-down" aria-label="Fly down" data-key="ShiftLeft" onPointerDown={holdStart} onPointerUp={holdEnd} onPointerCancel={holdEnd}>▼</button>
      </div>
    </>
  );
}

/** The touch version of the controls list in the help dialog. */
export function TouchHelp() {
  return (
    <dl className="controls">
      <dt>Left stick</dt><dd>move</dd>
      <dt>Drag the screen</dt><dd>look around</dd>
      <dt>Tap</dt><dd>use the brush on the block under the crosshair</dd>
      <dt>Place / Delete / Ghost</dt><dd>brush: build a cube, delete a cube or your ghost block, or place a free ghost block</dd>
      <dt>▲ / ▼</dt><dd>hold to fly up / down</dd>
      <dt>Sprint</dt><dd>fly faster (tap again to stop)</dd>
      <dt>♥</dt><dd>give the aimed cube kudos</dd>
      <dt>Colors</dt><dd>swipe the color bar, tap a color</dd>
    </dl>
  );
}
