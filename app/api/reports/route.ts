import { createReport } from "@/lib/server/admin";
import { handle, readJson, requireActor } from "@/lib/server/http";

/** Files a report about a cube or chat message. */
export async function POST(request: Request) {
  return handle(async () => createReport(await requireActor(), await readJson(request)));
}
