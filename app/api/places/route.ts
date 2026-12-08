import { handle } from "@/lib/server/http";
import { searchPlaces } from "@/lib/server/places";

/** Suggests cities for partly typed text (?q=), for the globe's navigation search. */
export async function GET(request: Request) {
  return handle(async () => searchPlaces(new URL(request.url).searchParams));
}
