import { createFileRoute } from "@tanstack/react-router";

import { inviteToNext } from "@/features/event-operations/invitation-reply.server";
import { failed, readRecord, tooMany } from "@/features/invitation/request.server";
import { apiErrorFromRequest } from "@/lib/platform/api-error";

async function handlePOST(request: Request) {
  const limited = await tooMany(request, "next", 100);
  if (limited) return limited;

  const body = await readRecord(request);
  try {
    const result = await inviteToNext(typeof body?.fix === "string" ? body.fix : "");
    return result.ok
      ? Response.json({ saved: true }, { headers: { "Cache-Control": "private, no-store" } })
      : failed(result.status, result.error);
  } catch (error) {
    return apiErrorFromRequest(
      request,
      "invitation.next",
      "That didn't go through. Try again.",
      error,
    );
  }
}

export const Route = createFileRoute("/api/invitation/next")({
  server: { handlers: { POST: ({ request }) => handlePOST(request) } },
});
