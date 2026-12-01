"use client";

import dynamic from "next/dynamic";

const Game = dynamic(() => import("./Game"), { ssr: false });

/** Client-only boundary: loads the whole game (MapLibre, p5) without server rendering. */
export default function GameClient() {
  return <Game />;
}
