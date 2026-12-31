import { createFileRoute, redirect } from "@tanstack/react-router";

/**
 * The address inside the QR code on the printed stickers, so it must always work.
 * Temporary, so it can point at a later party. Shiny Shokoto's page already moves from
 * the invitation to the photos by itself, and goes home once the event is unpublished.
 */
export const Route = createFileRoute("/hi")({
  server: {
    handlers: {
      GET: () => {
        throw redirect({ to: "/shiny-shokoto", statusCode: 302 });
      },
    },
  },
});
