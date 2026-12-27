import { createFileRoute } from "@tanstack/react-router";

import { failed, readRecord } from "@/features/invitation/request.server";
import {
  eventForWall,
  listWall,
  readWallExtras,
  setNoteHidden,
  setReplyHidden,
} from "@/features/invitation/store.server";
import { apiErrorFromRequest } from "@/lib/platform/api-error";
import { buildAppUrl } from "@/lib/shared/app-url";
import { getBaseUrlForRequest } from "@/lib/shared/config";
import { qrArtSvg } from "@/lib/shared/qr-art";

/** The token in the address is the credential. It shows first names, signatures and notes, nothing else. */
async function handleGET(request: Request, token: string) {
  const wantsCode = new URL(request.url).searchParams.has("code");
  try {
    const eventSlug = await eventForWall(token);
    if (!eventSlug) return failed(404, "This wall link has been turned off.");
    const { words, notes, noteToken } = await readWallExtras(eventSlug);
    if (wantsCode) {
      if (!noteToken) return failed(404, "Notes are closed.");
      const url = buildAppUrl(getBaseUrlForRequest(request), `/note/${noteToken}`);
      return new Response(qrArtSvg(url, { size: 900, round: true }), {
        headers: { "Cache-Control": "private, no-store", "Content-Type": "image/svg+xml" },
      });
    }
    return Response.json(
      { signatures: await listWall(eventSlug), words, notes, code: noteToken?.slice(-6) },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    return apiErrorFromRequest(request, "invitation.wall", "Could not load the wall", error);
  }
}

async function handlePOST(request: Request, token: string) {
  try {
    const eventSlug = await eventForWall(token);
    if (!eventSlug) return failed(404, "This wall link has been turned off.");
    const body = await readRecord(request);
    const hidden =
      typeof body?.id === "string" &&
      typeof body.hidden === "boolean" &&
      (await (body.kind === "note" ? setNoteHidden : setReplyHidden)(
        eventSlug,
        body.id,
        body.hidden,
      ));
    return hidden ? Response.json({ ok: true }) : failed(400, "That isn't on the wall.");
  } catch (error) {
    return apiErrorFromRequest(request, "invitation.wall", "Could not change the wall", error);
  }
}

export const Route = createFileRoute("/api/invitation/wall/$token")({
  server: {
    handlers: {
      GET: ({ request, params }) => handleGET(request, params.token),
      POST: ({ request, params }) => handlePOST(request, params.token),
    },
  },
});
