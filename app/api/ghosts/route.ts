import { placeGhost } from "@/lib/server/ghosts";
import { handle, readJson, requireActor } from "@/lib/server/http";

/** Shares one free ghost block for the caller; it expires after GHOST_LIFETIME_SECONDS. */
export async function POST(request: Request) {
  return handle(async () => placeGhost(await requireActor(), await readJson(request)));
}
