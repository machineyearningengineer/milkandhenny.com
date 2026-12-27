import { createFileRoute } from "@tanstack/react-router";
import { requestsPage } from "@/features/lineup/requests.server";
export const Route = createFileRoute("/songs")({
  server: {
    handlers: {
      GET: ({ request }) => requestsPage(request),
      POST: ({ request }) => requestsPage(request),
    },
  },
});
