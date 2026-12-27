import { getAttendeeSessionForRequest } from "@/features/attendee-access/session.server";
import { attendeeSignInHref } from "@/features/attendee-access/types";
import { managePath, type RsvpEvent } from "./types";
import { managedInvitation } from "@/features/event-operations/manage-invitation.server";
import { invitationIsOpen } from "./takeover.server";
import { cancelledDocument, noRsvpDocument, youDocument } from "./you.server";

/** `?manage=1` is You, `&edit=1` opens it at their details, and `&play=1` plays their invitation. */
export async function invitationPage(
  request: Request,
  event: RsvpEvent,
  render: (
    request: Request,
    managed?: NonNullable<Awaited<ReturnType<typeof managedInvitation>>>,
  ) => Promise<Response | null>,
) {
  const cancelled = await cancelledDocument(request);
  if (cancelled) return cancelled;
  const params = new URL(request.url).searchParams;
  if (params.get("manage") === "1") {
    const session = await getAttendeeSessionForRequest(request);
    const signin = attendeeSignInHref(managePath(event));
    if (!session?.personId || session.pendingMfa)
      return new Response(null, {
        status: 302,
        headers: { Location: signin, "Cache-Control": "private, no-store" },
      });
    const inside = params.has("play");
    if (!inside) {
      const you = await youDocument(request);
      if (you) return you;
    }
    if (!(await invitationIsOpen(event.slug))) return null;
    const managed = await managedInvitation(session.personId, params.get("entry"), event);
    if (!managed)
      // Once checked in there is no invitation to go back into, so their page is all there is.
      return (inside && (await youDocument(request))) || noRsvpDocument(request, session.personId);
    const page = await render(request, managed);
    if (page) return page;
    return new Response("This invitation is closed.", { status: 404 });
  }
  return (await youDocument(request)) ?? render(request);
}
