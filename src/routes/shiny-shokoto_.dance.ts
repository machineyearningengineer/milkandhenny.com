import { createFileRoute } from "@tanstack/react-router";

import { danceDocument } from "@/features/invitation/document.server";

/** Framed by a guest's own page, which is the only page allowed to. */
export const Route = createFileRoute("/shiny-shokoto_/dance")({
  server: { handlers: { GET: ({ request }) => danceDocument(request) } },
});
