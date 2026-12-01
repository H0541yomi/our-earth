import { listTops } from "@/lib/server/cubes";
import { handle } from "@/lib/server/http";

/** Returns the highest cube of each grid cell in a small box, for the zoomed-in map. */
export async function GET(request: Request) {
  return handle(() => listTops(new URL(request.url).searchParams));
}
