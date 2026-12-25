import { createFileRoute } from "@tanstack/react-router";

import { requireAdminStepUp, requireAuth } from "@/features/auth/auth.server";
import {
  closeWall,
  readAdminView,
  rotateWallToken,
  setReplyHidden,
  setTakeover,
} from "@/features/invitation/store.server";
import { forgetTakeover, invitationIsOpen } from "@/features/invitation/takeover.server";
import { INVITATION_EVENT_SLUG } from "@/features/invitation/types";
import { apiErrorFromRequest } from "@/lib/platform/api-error";

/** The invitation's controls: who answered, the wall's address, and the homepage switch. */
async function handleGET(request: Request, slug: string) {
  const authErr = await requireAuth(request, "admin");
  if (authErr) return authErr;
  if (slug !== INVITATION_EVENT_SLUG) {
    return Response.json({ error: "This event has no invitation" }, { status: 404 });
  }
  try {
    return Response.json(await readAdminView(slug));
  } catch (error) {
    return apiErrorFromRequest(
      request,
      "events.admin.invitation",
      "Failed to load the invitation",
      error,
    );
  }
}

async function handlePOST(request: Request, slug: string) {
  const authErr = await requireAdminStepUp(request);
  if (authErr) return authErr;
  if (slug !== INVITATION_EVENT_SLUG) {
    return Response.json({ error: "This event has no invitation" }, { status: 404 });
  }
  try {
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    switch (body?.action) {
      case "takeover":
        if (typeof body.on !== "boolean") break;
        if (body.on && !(await invitationIsOpen())) {
          return Response.json({ error: "Publish the event first" }, { status: 409 });
        }
        await setTakeover(slug, body.on);
        forgetTakeover();
        return Response.json(await readAdminView(slug));
      case "open-wall":
        await rotateWallToken(slug);
        return Response.json(await readAdminView(slug));
      case "close-wall":
        await closeWall(slug);
        return Response.json(await readAdminView(slug));
      case "hide":
        if (typeof body.id !== "string" || typeof body.hidden !== "boolean") break;
        if (!(await setReplyHidden(slug, body.id, body.hidden))) {
          return Response.json({ error: "Signature not found" }, { status: 404 });
        }
        return Response.json(await readAdminView(slug));
    }
    return Response.json({ error: "Invalid request body" }, { status: 400 });
  } catch (error) {
    return apiErrorFromRequest(
      request,
      "events.admin.invitation",
      "Failed to change the invitation",
      error,
    );
  }
}

export const Route = createFileRoute("/api/admin/events/$slug/invitation")({
  server: {
    handlers: {
      GET: ({ request, params }) => handleGET(request, params.slug),
      POST: ({ request, params }) => handlePOST(request, params.slug),
    },
  },
});
