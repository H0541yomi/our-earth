import { listEvents } from "@/lib/server/events";
import { handle } from "@/lib/server/http";

/** Returns active and upcoming events, the current cooldown, and Territory Wars standings. */
export async function GET() {
  return handle(listEvents);
}
