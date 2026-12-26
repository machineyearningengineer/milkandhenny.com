import { createFileRoute, redirect } from "@tanstack/react-router";

import { shinyInvitation } from "@/features/invitation/types";
import { invitationPage } from "@/features/invitation/manage-page.server";
import { manageRequest } from "@/features/event-operations/manage-invitation.server";
import { invitationDocument } from "@/features/invitation/document.server";

/** The invitation at its own address, whether or not it has taken over the homepage. */
export const Route = createFileRoute("/shiny-shokoto")({
  server: {
    handlers: {
      POST: ({ request }) => manageRequest(request, shinyInvitation),
      GET: async ({ request }) => {
        const invitation = await invitationPage(request, shinyInvitation, invitationDocument);
        if (!invitation) throw redirect({ to: "/", statusCode: 302 });
        return invitation;
      },
    },
  },
});
