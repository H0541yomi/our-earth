import { assertAdmin, ban } from "@/lib/server/admin";
import { handle, readJson } from "@/lib/server/http";

/** Admin: bans a user, guest, or a cube's creator. */
export async function POST(request: Request) {
  return handle(async () => {
    assertAdmin(request);
    return ban(await readJson(request));
  });
}
