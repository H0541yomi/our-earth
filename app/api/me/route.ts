import { buildMe, setDisplayName } from "@/lib/server/auth";
import { handle, readJson, requireActor } from "@/lib/server/http";
import { getActor } from "@/lib/session";

/** Returns who the caller is and their credit bank; issues the guest cookie on first visit. */
export async function GET() {
  return handle(async () => buildMe((await getActor(true))!));
}

/** Changes the caller's display name; responds with the updated Me. */
export async function POST(request: Request) {
  return handle(async () => setDisplayName(await requireActor(), await readJson(request)));
}
