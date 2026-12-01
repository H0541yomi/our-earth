import { listCubes, placeCube } from "@/lib/server/cubes";
import { handle, readJson, requireActor } from "@/lib/server/http";

/** Returns live cubes in a small map box (optionally only those newer than `since`). */
export async function GET(request: Request) {
  return handle(() => listCubes(new URL(request.url).searchParams));
}

/** Places one cube for the caller. */
export async function POST(request: Request) {
  return handle(async () => placeCube(await requireActor(), await readJson(request)));
}
