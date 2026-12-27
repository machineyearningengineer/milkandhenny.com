import { createFileRoute } from "@tanstack/react-router";

import { invitePlusOne } from "@/features/event-operations/invitation-reply.server";
import {
  cleanName,
  failed,
  readRecord,
  readRelation,
  tooMany,
} from "@/features/invitation/request.server";
import { apiErrorFromRequest } from "@/lib/platform/api-error";
import { getBaseUrlForRequest } from "@/lib/shared/config";
import { assessEmailAddress } from "@/lib/shared/email-address";

async function handlePOST(request: Request) {
  const limited = await tooMany(request, "plus-one", 60);
  if (limited) return limited;

  const body = await readRecord(request);
  const name = cleanName(body?.name);
  if (!name) return failed(400, "What's their name?");
  const email = assessEmailAddress(body?.email);
  if (!email.valid) return failed(400, "That email doesn't look right.");

  try {
    const result = await invitePlusOne(
      {
        ticketId: typeof body?.ticket === "string" ? body.ticket : "",
        fix: typeof body?.fix === "string" ? body.fix : undefined,
        name,
        email: email.normalized,
        relation: readRelation(body?.relation),
      },
      { origin: getBaseUrlForRequest(request), signal: request.signal },
    );
    return result.ok
      ? Response.json(
          { name: result.name, left: result.left },
          { headers: { "Cache-Control": "private, no-store" } },
        )
      : failed(result.status, result.error);
  } catch (error) {
    return apiErrorFromRequest(
      request,
      "invitation.plus-one",
      "That didn't send. Try again.",
      error,
    );
  }
}

export const Route = createFileRoute("/api/invitation/plus-one")({
  server: { handlers: { POST: ({ request }) => handlePOST(request) } },
});
