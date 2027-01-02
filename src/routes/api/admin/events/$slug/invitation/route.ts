import { createFileRoute } from "@tanstack/react-router";

import {
  editGuestContact,
  editInvitee,
} from "@/features/event-operations/manage-invitation.server";
import { requireAdminStepUp, requireAuth } from "@/features/auth/auth.server";
import {
  approveRequest,
  correctRequestEmail,
  declineRequest,
  markCantMakeIt,
  moveToWaiting,
  removeGuest,
} from "@/features/event-operations/invitation-reply.server";
import {
  closeWall,
  readAdminView,
  removeUnansweredPlusOne,
  rotateWallToken,
  setApproval,
  setNoteHidden,
  setNotes,
  setPlusOnes,
  setReplyHidden,
  setTakeover,
  setWords,
} from "@/features/invitation/store.server";
import { forgetTakeover, invitationIsOpen } from "@/features/invitation/takeover.server";
import {
  invitationStepUp,
  INVITATION_EVENT_SLUG,
  MAX_PLUS_ONES,
  MAX_WALL_LINE,
  MAX_WALL_WORDS,
} from "@/features/invitation/types";
import { apiErrorFromRequest } from "@/lib/platform/api-error";
import { getBaseUrlForRequest } from "@/lib/shared/config";

/** The invitation's controls: who gets in, what the wall shows, and the homepage switch. */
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
  // The check may need to read the body again, so this reads a copy.
  const body = (await request
    .clone()
    .json()
    .catch(() => null)) as Record<string, unknown> | null;
  const authErr = await requireAdminStepUp(request, invitationStepUp(body?.action));
  if (authErr) return authErr;
  if (slug !== INVITATION_EVENT_SLUG) {
    return Response.json({ error: "This event has no invitation" }, { status: 404 });
  }
  try {
    switch (body?.action) {
      case "takeover":
        if (typeof body.on !== "boolean") break;
        if (body.on && !(await invitationIsOpen())) {
          return Response.json({ error: "Publish the event first" }, { status: 409 });
        }
        await setTakeover(slug, body.on);
        forgetTakeover();
        return Response.json(await readAdminView(slug));
      case "approval":
        if (typeof body.on !== "boolean") break;
        await setApproval(slug, body.on);
        return Response.json(await readAdminView(slug));
      // A batch reuses the locked decision per person, then fetches the full list just once.
      case "approve-selected": {
        if (
          typeof body.id !== "string" ||
          typeof body.name !== "string" ||
          typeof body.email !== "string"
        )
          break;
        const outcome = await approveRequest(
          body.id,
          { origin: getBaseUrlForRequest(request), signal: request.signal },
          { email: body.email, name: body.name },
        );
        return Response.json(outcome, { status: outcome.ok ? 200 : outcome.status });
      }
      case "approve": {
        if (typeof body.id !== "string") break;
        const outcome = await approveRequest(
          body.id,
          { origin: getBaseUrlForRequest(request), signal: request.signal },
          undefined,
          body.state === "withdrawn",
        );
        if (!outcome.ok) return Response.json({ error: outcome.error }, { status: outcome.status });
        return Response.json({ ...(await readAdminView(slug)), emailed: outcome.emailed });
      }
      case "decline":
      case "remove": {
        if (typeof body.id !== "string") break;
        const decide = { decline: declineRequest, remove: removeGuest };
        const outcome = await decide[body.action](body.id, {
          origin: getBaseUrlForRequest(request),
          signal: request.signal,
        });
        if (!outcome.ok) return Response.json({ error: outcome.error }, { status: outcome.status });
        return Response.json({ ...(await readAdminView(slug)), emailed: outcome.emailed });
      }
      case "back-to-waiting": {
        if (typeof body.id !== "string" || typeof body.tell !== "boolean") break;
        const outcome = await moveToWaiting(body.id, body.tell, {
          origin: getBaseUrlForRequest(request),
          signal: request.signal,
        });
        if (!outcome.ok) return Response.json({ error: outcome.error }, { status: outcome.status });
        return Response.json({ ...(await readAdminView(slug)), emailed: outcome.emailed });
      }
      case "cant-make-it": {
        const { id, state } = body;
        if (typeof id !== "string") break;
        if (state !== "in" && state !== "waiting" && state !== "out") break;
        const outcome = await markCantMakeIt(id, state, {
          origin: getBaseUrlForRequest(request),
          signal: request.signal,
        });
        if (!outcome.ok) return Response.json({ error: outcome.error }, { status: outcome.status });
        return Response.json(await readAdminView(slug));
      }
      case "edit-invitee":
      case "edit-contact": {
        const error =
          body.action === "edit-invitee"
            ? await editInvitee(slug, body, request)
            : await editGuestContact(slug, body);
        return error ?? Response.json(await readAdminView(slug));
      }
      case "correct-email": {
        if (typeof body.id !== "string") break;
        const outcome = await correctRequestEmail(
          body.id,
          body.email,
          {
            origin: getBaseUrlForRequest(request),
            signal: request.signal,
          },
          typeof body.previous === "string" ? body.previous : undefined,
        );
        if (!outcome.ok) return Response.json({ error: outcome.error }, { status: outcome.status });
        return Response.json({ ...(await readAdminView(slug)), emailed: outcome.emailed });
      }
      case "free-plus-one":
        if (typeof body.email !== "string") break;
        if (!(await removeUnansweredPlusOne(slug, body.email))) {
          return Response.json({ error: "They've already answered" }, { status: 409 });
        }
        return Response.json(await readAdminView(slug));
      case "plus-ones": {
        const { id, count } = body;
        if (typeof id !== "string" || !Number.isInteger(count)) break;
        if ((count as number) < 0 || (count as number) > MAX_PLUS_ONES) break;
        if (!(await setPlusOnes(slug, id, count as number))) {
          return Response.json({ error: "They're no longer on the list" }, { status: 404 });
        }
        return Response.json(await readAdminView(slug));
      }
      case "words": {
        if (!Array.isArray(body.words)) break;
        const words = body.words
          .filter((line): line is string => typeof line === "string")
          .map((line) => line.replace(/\s+/g, " ").trim())
          .filter(Boolean);
        if (words.length > MAX_WALL_WORDS || words.some((line) => line.length > MAX_WALL_LINE)) {
          return Response.json(
            { error: `Up to ${MAX_WALL_WORDS} lines, ${MAX_WALL_LINE} letters each` },
            { status: 400 },
          );
        }
        await setWords(slug, words);
        return Response.json(await readAdminView(slug));
      }
      case "notes":
        if (typeof body.on !== "boolean") break;
        await setNotes(slug, body.on);
        return Response.json(await readAdminView(slug));
      case "hide-note":
        if (typeof body.id !== "string" || typeof body.hidden !== "boolean") break;
        if (!(await setNoteHidden(slug, body.id, body.hidden))) {
          return Response.json({ error: "Note not found" }, { status: 404 });
        }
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
