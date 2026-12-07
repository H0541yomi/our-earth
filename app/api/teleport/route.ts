import { teleportTarget } from "@/lib/server/cubes";
import { handle } from "@/lib/server/http";

/** Returns a place to teleport to: ?kind=random (any live cube) or ?kind=hotspot (where the most players are building). */
export async function GET(request: Request) {
  return handle(() => teleportTarget(new URL(request.url).searchParams));
}
