import { refreshGhosts } from "@/lib/server/ghosts";
import { handle, readJson, requireActor } from "@/lib/server/http";

/** Restarts the lifetime of the caller's own ghost blocks in a structure they just built onto. */
export async function POST(request: Request) {
  return handle(async () => refreshGhosts(await requireActor(), await readJson(request)));
}
