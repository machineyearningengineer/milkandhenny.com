import { createFileRoute, redirect } from "@tanstack/react-router";

import { invitationDocument } from "@/features/invitation/document.server";

/** The invitation at its own address, whether or not it has taken over the homepage. */
export const Route = createFileRoute("/shiny-shokoto")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const invitation = await invitationDocument(request);
        if (!invitation) throw redirect({ to: "/", statusCode: 302 });
        return invitation;
      },
    },
  },
});
