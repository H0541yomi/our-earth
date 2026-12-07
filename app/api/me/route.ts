import { buildMe } from "@/lib/server/auth";
import { handle } from "@/lib/server/http";
import { getActor } from "@/lib/session";

/** Returns who the caller is and their credit bank; issues the guest cookie on first visit. */
export async function GET() {
  return handle(async () => buildMe((await getActor(true))!));
}
