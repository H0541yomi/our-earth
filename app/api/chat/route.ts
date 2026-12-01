import { listChat, postChat } from "@/lib/server/chat";
import { handle, readJson, requireActor } from "@/lib/server/http";

/** Returns the last 50 chat messages, or those after `since`. */
export async function GET(request: Request) {
  return handle(() => listChat(new URL(request.url).searchParams));
}

/** Posts a chat message as the caller. */
export async function POST(request: Request) {
  return handle(async () => postChat(await requireActor(), await readJson(request)));
}
