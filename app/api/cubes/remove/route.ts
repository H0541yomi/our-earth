import { removeCube } from "@/lib/server/cubes";
import { handle, readJson, requireActor } from "@/lib/server/http";

/** Deletes one cube (anyone's) for the caller for the price of placing at its spot. */
export async function POST(request: Request) {
  return handle(async () => removeCube(await requireActor(), await readJson(request)));
}
