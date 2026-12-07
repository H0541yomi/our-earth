import { priceAt } from "@/lib/server/cubes";
import { handle } from "@/lib/server/http";

/** Returns what one cube costs at ?latitude=&longitude= right now, so the world view can show the price. */
export async function GET(request: Request) {
  return handle(() => priceAt(new URL(request.url).searchParams));
}
