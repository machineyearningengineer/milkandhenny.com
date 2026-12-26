import { createFileRoute, redirect } from "@tanstack/react-router";

import { getAttendeeSessionForRequest } from "@/features/attendee-access/session.server";
import { attendeeSignInHref } from "@/features/attendee-access/types";
import { MANAGE_PATH } from "@/features/invitation/types";
import {
  managedInvitation,
  manageRequest,
} from "@/features/event-operations/manage-invitation.server";
import { invitationDocument } from "@/features/invitation/document.server";

/** The invitation at its own address, whether or not it has taken over the homepage. */
export const Route = createFileRoute("/shiny-shokoto")({
  server: {
    handlers: {
      POST: ({ request }) => manageRequest(request),
      GET: async ({ request }) => {
        const params = new URL(request.url).searchParams;
        if (params.get("manage") === "1") {
          const session = await getAttendeeSessionForRequest(request);
          const signin = attendeeSignInHref(MANAGE_PATH);
          if (!session?.personId || session.pendingMfa)
            return new Response(null, {
              status: 302,
              headers: { Location: signin, "Cache-Control": "private, no-store" },
            });
          const managed = await managedInvitation(session.personId, params.get("entry"));
          if (!managed)
            return new Response(
              `<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><title>My RSVP</title><main style="margin:15% auto;padding:24px;max-width:28rem;font:18px/1.5 system-ui"><h1>No active RSVP</h1><p>Use the email you gave for Shiny Shokoto. If you’ve already checked in, editing is closed.</p><a href="${signin}">Try another email</a> · <a href="/shiny-shokoto">Back to the invitation</a></main></html>`,
              {
                headers: {
                  "Content-Type": "text/html;charset=utf-8",
                  "Cache-Control": "private, no-store",
                },
              },
            );
          const page = await invitationDocument(request, managed);
          if (page) return page;
          throw redirect({ to: "/", statusCode: 302 });
        }
        const invitation = await invitationDocument(request);
        if (!invitation) throw redirect({ to: "/", statusCode: 302 });
        return invitation;
      },
    },
  },
});
