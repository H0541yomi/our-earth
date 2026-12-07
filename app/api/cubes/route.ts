import { listCubes, placeCube } from "@/lib/server/cubes";
import { handle, readJson, requireActor } from "@/lib/server/http";
import { getActor } from "@/lib/session";

/** Returns live cubes in a small map box (optionally only those newer than `since`, optionally with other players' ghosts). */
export async function GET(request: Request) {
  return handle(async () => {
    const search = new URL(request.url).searchParams;
    // Only ghost lists need to know who is asking (to leave out their own), so skip the session lookup otherwise.
    const viewerKey = search.get("ghosts") === "1" ? ((await getActor())?.key ?? null) : null;
    return listCubes(search, viewerKey);
  });
}

/** Places one cube for the caller. */
export async function POST(request: Request) {
  return handle(async () => placeCube(await requireActor(), await readJson(request)));
}
