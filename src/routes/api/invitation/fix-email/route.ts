import { createFileRoute } from "@tanstack/react-router";

import { fixOwnEmail } from "@/features/event-operations/invitation-reply.server";
import { failed, readRecord, tooMany } from "@/features/invitation/request.server";
import { apiErrorFromRequest } from "@/lib/platform/api-error";
import { getBaseUrlForRequest } from "@/lib/shared/config";

async function handlePOST(request: Request) {
  const limited = await tooMany(request, "fix-email", 20);
  if (limited) return limited;

  const body = await readRecord(request);
  try {
    const result = await fixOwnEmail(
      { fix: typeof body?.fix === "string" ? body.fix : "", email: body?.email },
      { origin: getBaseUrlForRequest(request), signal: request.signal },
    );
    return result.ok
      ? Response.json(
          { email: result.email, fix: result.fix, emailed: result.emailed },
          { headers: { "Cache-Control": "private, no-store" } },
        )
      : failed(result.status, result.error);
  } catch (error) {
    return apiErrorFromRequest(
      request,
      "invitation.fix-email",
      "That didn't go through. Try again.",
      error,
    );
  }
}

export const Route = createFileRoute("/api/invitation/fix-email")({
  server: { handlers: { POST: ({ request }) => handlePOST(request) } },
});
