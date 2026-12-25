import { createFileRoute } from "@tanstack/react-router";

import { noteDocument } from "@/features/invitation/document.server";

/** Opened from the QR code on the wall: one line of text for the screen. */
export const Route = createFileRoute("/note/$token")({
  server: { handlers: { GET: ({ params }) => noteDocument(params.token) } },
});
