import { removeCube } from "@/lib/server/cubes";
import { handle, readJson, requireActor } from "@/lib/server/http";

/** Deletes one cube (anyone's) for the caller at the cost of one turn. */
export async function POST(request: Request) {
  return handle(async () => removeCube(await requireActor(), await readJson(request)));
}
