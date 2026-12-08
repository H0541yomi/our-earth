import { handle, readJson, requireActor } from "@/lib/server/http";
import { likeCube } from "@/lib/server/likes";

/** Likes someone else's cube; pays its builder if they are online. */
export async function POST(request: Request) {
  return handle(async () => likeCube(await requireActor(), await readJson(request)));
}
