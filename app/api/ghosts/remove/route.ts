import { removeGhost } from "@/lib/server/ghosts";
import { handle, readJson, requireActor } from "@/lib/server/http";

/** Removes one of the caller's own ghost blocks before it expires. */
export async function POST(request: Request) {
  return handle(async () => removeGhost(await requireActor(), await readJson(request)));
}
