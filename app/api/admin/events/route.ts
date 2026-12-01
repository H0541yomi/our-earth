import { assertAdmin } from "@/lib/server/admin";
import { createEvent } from "@/lib/server/events";
import { handle, readJson } from "@/lib/server/http";

/** Admin: creates an event. */
export async function POST(request: Request) {
  return handle(async () => {
    assertAdmin(request);
    return createEvent(await readJson(request));
  });
}
