"use client";

import { useEffect, useRef, useState, type PointerEvent, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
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

/** Brush buttons, shown as icons inside the palette: a solid cube, a trash can, and a dashed (ghost) cube. */
const BRUSHES: { value: Brush; label: string; icon: ReactNode }[] = [
  { value: "place", label: "Place brush", icon: <rect x="5" y="5" width="14" height="14" rx="2" fill="currentColor" /> },
  {
    value: "delete",
    label: "Delete brush",
    icon: <path d="M4 7h16M10 4h4M6 7l1 13h10l1-13M10 11v6M14 11v6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />,
  },
  { value: "ghost", label: "Ghost brush", icon: <rect x="5" y="5" width="14" height="14" rx="2" fill="none" stroke="currentColor" strokeWidth="2" strokeDasharray="3 2.5" /> },
];

/** Tells whether the main pointer is a finger, so the world uses touch controls instead of pointer lock. */
export function isTouchDevice(): boolean {
  return window.matchMedia("(pointer: coarse)").matches;
}

/**
 * Mobile controls for the first-person world, in the style of mobile Minecraft: a left joystick moves relative to the view,
 * dragging anywhere else looks around, and a tap acts on the crosshair block with the chosen brush (place, delete or ghost).
 * The joystick flies along the view, so looking up or down and pushing forward climbs or dives. The brush icons render
 * into the palette's brush slot; right-side buttons toggle sprint and give kudos. The Ghost brush is the same state as the G key.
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
  // The palette (rendered by Game in the same commit) holds an empty slot the brush icons portal into.
  const [brushSlot, setBrushSlot] = useState<Element | null>(null);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- the slot only exists in the DOM after this commit
  useEffect(() => setBrushSlot(document.querySelector(".brush-slot")), []);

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

  /** Picks a brush; the Ghost brush switches ghost mode on, any other switches it off. */
  function chooseBrush(value: Brush) {
    onGhostMode(value === "ghost");
    if (value === "ghost") return;
    setBrush(value);
    worldRef.current.deleteBrush = value === "delete"; // kept through Ghost, which the sketch checks first
  }

  /** Turns sprint on or off for the joystick. */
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
      {brushSlot &&
        createPortal(
          BRUSHES.map((option) => (
            <button
              key={option.value}
              className={`brush${activeBrush === option.value ? " on" : ""}`}
              aria-label={option.label}
              aria-pressed={activeBrush === option.value}
              onClick={() => chooseBrush(option.value)}
            >
              <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">{option.icon}</svg>
            </button>
          )),
          brushSlot,
        )}
      <div className="touch-pad">
        <button className="panel-button touch-button" onClick={() => onAction("kudos")} aria-label="Give kudos to the aimed cube">
          <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M7 10v12M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z" />
          </svg>
        </button>
        <button className={`panel-button touch-button${sprint ? " on" : ""}`} aria-pressed={sprint} onClick={toggleSprint} aria-label="Sprint">
          <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="currentColor">
            <path d="M13 19V5l9 7zM2 19V5l9 7z" />
          </svg>
        </button>
      </div>
    </>
  );
}

/** The touch version of the controls list in the help dialog. */
export function TouchHelp() {
  return (
    <dl className="controls">
      <dt>Left stick</dt><dd>move where you look: look up or down to fly up or down</dd>
      <dt>Drag the screen</dt><dd>look around</dd>
      <dt>Tap</dt><dd>use the brush on the block under the crosshair</dd>
      <dt>Brush icons</dt><dd>left of the colors: build a cube, delete a cube or your ghost block, or place a free ghost block</dd>
      <dt>⏩</dt><dd>sprint: fly faster (tap again to stop)</dd>
      <dt>👍</dt><dd>give the aimed cube kudos</dd>
      <dt>Colors</dt><dd>swipe the color bar, tap a color</dd>
    </dl>
  );
}
