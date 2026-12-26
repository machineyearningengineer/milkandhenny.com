import { escapeEmailHtml as escapeHtml } from "@/lib/shared/email-design";
import { getAttendeeSessionForRequest } from "@/features/attendee-access/session.server";
import { attendeeSignInHref } from "@/features/attendee-access/types";
import { managePath, type RsvpEvent } from "./types";
import { managedInvitation } from "@/features/event-operations/manage-invitation.server";
import { invitationIsOpen } from "./takeover.server";
import { youDocument } from "./you.server";

/** `?manage=1` is You. `&edit=1` opens their details over the invitation, `&play=1` just plays it. */
export async function invitationPage(
  request: Request,
  event: RsvpEvent,
  render: (
    request: Request,
    managed?: NonNullable<Awaited<ReturnType<typeof managedInvitation>>>,
  ) => Promise<Response | null>,
) {
  const params = new URL(request.url).searchParams;
  if (params.get("manage") === "1") {
    const session = await getAttendeeSessionForRequest(request);
    const signin = attendeeSignInHref(managePath(event));
    if (!session?.personId || session.pendingMfa)
      return new Response(null, {
        status: 302,
        headers: { Location: signin, "Cache-Control": "private, no-store" },
      });
    const inside = params.has("edit") || params.has("play");
    if (!inside) {
      const you = await youDocument(request);
      if (you) return you;
    }
    if (!(await invitationIsOpen(event.slug))) return null;
    const managed = await managedInvitation(session.personId, params.get("entry"), event);
    if (!managed)
      return new Response(
        `<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><title>My RSVP</title><main style="margin:15% auto;padding:24px;max-width:28rem;font:18px/1.5 system-ui"><h1>No active RSVP</h1><p>Use the email you gave for ${escapeHtml(event.title)}. If you’ve already checked in, editing is closed.</p><a href="${signin}">Try another email</a> · <a href="${escapeHtml(event.path)}">Back to the invitation</a></main></html>`,
        {
          headers: {
            "Content-Type": "text/html;charset=utf-8",
            "Cache-Control": "private, no-store",
          },
        },
      );
    const page = await render(request, managed);
    if (page) return page;
    return new Response("This invitation is closed.", { status: 404 });
  }
  return (await youDocument(request)) ?? render(request);
}
