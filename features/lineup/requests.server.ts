import { getAttendeeSessionForRequest } from "@/features/attendee-access/session.server";
import { getBaseUrlForRequest } from "@/lib/shared/config";
import { failed, readRecord, tooMany } from "@/features/invitation/request.server";
import { songCloud, requestSong, LineupError } from "./lineup.server";
import page from "./songs.html?raw";

export async function requestsPage(request: Request) {
  const session = await getAttendeeSessionForRequest(request);
  const voter = session?.personId && !session.pendingMfa ? session.personId : null;
  const headers = new Headers({
    "Cache-Control": "private, no-store",
    "Referrer-Policy": "no-referrer",
  });
  if (request.method === "POST") {
    if (
      request.headers.get("origin") !== getBaseUrlForRequest(request) ||
      request.headers.get("content-type")?.split(";")[0] !== "application/json"
    )
      return failed(403, "Reopen the song page.");
    if (!voter) return failed(401, "Sign in to request a song.");
    const body = await readRecord(request);
    if (!body) return failed(400, "Check the title and artist.");
    const limit = await tooMany(request, body.id ? "song-vote" : "song-add", body.id ? 300 : 40);
    if (limit) return limit;
    try {
      return Response.json(await requestSong(voter, body), { headers });
    } catch (error) {
      if (error instanceof LineupError) return failed(400, error.message);
      throw error;
    }
  }
  const songs = await songCloud(voter);
  if (new URL(request.url).searchParams.has("tracks")) return Response.json({ songs }, { headers });
  headers.set("Content-Type", "text/html; charset=utf-8");
  return new Response(
    page
      .replace("{{prompt}}", voter ? "" : "Sign in to request. ")
      .replace("{{signedIn}}", String(Boolean(voter)))
      .replaceAll("{{version}}", encodeURIComponent(__BUILD_ID__))
      .replace("{{songs}}", () => JSON.stringify(songs).replaceAll("<", "\\u003c")),
    { headers },
  );
}
