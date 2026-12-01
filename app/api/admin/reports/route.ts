import { assertAdmin, listOpenReports } from "@/lib/server/admin";
import { handle } from "@/lib/server/http";

/** Admin: lists open reports. */
export async function GET(request: Request) {
  return handle(async () => {
    assertAdmin(request);
    return listOpenReports();
  });
}
