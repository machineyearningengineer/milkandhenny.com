import { createHash } from "node:crypto";
import { reserveRateLimit } from "@/lib/platform/rate-limit.server";
import { getAttendeeSessionForRequest } from "@/features/attendee-access/session.server";
import { getBaseUrlForRequest } from "@/lib/shared/config";
import { INVITATION_PATH, MANAGE_PATH } from "@/features/invitation/types";
import { failed, readRecord } from "@/features/invitation/request.server";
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
    // People on the same venue Wi-Fi must not consume each other's allowance.
    const limit = await reserveRateLimit({
      name: body.id ? "lineup:vote" : "lineup:add",
      identity: voter,
      limit: body.id ? 300 : 40,
      windowSeconds: 3600,
    });
    if (!limit.allowed) return failed(429, "Too many tries. Give it an hour.");
    try {
      return Response.json(await requestSong(voter, body), { headers });
    } catch (error) {
      if (error instanceof LineupError) return failed(400, error.message);
      throw error;
    }
  }
  const songs = await songCloud(voter);
  if (new URL(request.url).searchParams.has("tracks")) {
    // Include the caller's own picks in the validator, never in a shared response.
    const json = JSON.stringify({ songs });
    const tag = '"' + createHash("sha256").update(json).digest("base64url") + '"';
    headers.set("ETag", tag);
    if (request.headers.get("if-none-match") === tag)
      return new Response(null, { status: 304, headers });
    headers.set("Content-Type", "application/json");
    return new Response(json, { headers });
  }
  headers.set("Content-Type", "text/html; charset=utf-8");
  return new Response(
    page
      .replace("{{prompt}}", voter ? "" : "Sign in to request. ")
      // Signed in, they have an RSVP to go back to. Anybody else came for the party.
      .replace("{{back}}", voter ? MANAGE_PATH : INVITATION_PATH)
      .replace("{{backTo}}", voter ? "my RSVP" : "Shiny Shokoto")
      .replace("{{signedIn}}", String(Boolean(voter)))
      .replaceAll("{{version}}", encodeURIComponent(__BUILD_ID__))
      .replace("{{songs}}", () => JSON.stringify(songs).replaceAll("<", "\\u003c")),
    { headers },
  );
}
