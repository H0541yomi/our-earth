import { assertAdmin, wipeBox } from "@/lib/server/admin";
import { handle, readJson } from "@/lib/server/http";

/** Admin: soft-deletes all cubes in a box. */
export async function POST(request: Request) {
  return handle(async () => {
    assertAdmin(request);
    return wipeBox(await readJson(request));
  });
}
