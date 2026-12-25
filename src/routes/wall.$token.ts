import { createFileRoute } from "@tanstack/react-router";

import { wallDocument } from "@/features/invitation/document.server";

/** The signature wall for the screen at the party. Its data call checks the token. */
export const Route = createFileRoute("/wall/$token")({
  server: { handlers: { GET: () => wallDocument() } },
});
