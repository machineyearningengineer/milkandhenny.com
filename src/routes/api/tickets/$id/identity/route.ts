import { createFileRoute } from "@tanstack/react-router";

import {
  claimTicketForPerson,
  releaseOwnTicketClaim,
} from "@/features/attendee-access/access.server";
import {
  getAttendeeSession,
  ticketAccessForReference,
} from "@/features/attendee-access/session.server";
import { getTicketByCurrentReference } from "@/features/tickets/store.server";
import { apiErrorFromRequest } from "@/lib/platform/api-error";

async function handlePOST(request: Request, ticketId: string): Promise<Response> {
  try {
    const session = await getAttendeeSession();
    if (!session?.personId || !session.verifiedEmailHash)
      return Response.json({ error: "Verify your email first" }, { status: 401 });
    const access = await ticketAccessForReference(ticketId);
    if (!access)
      return Response.json({ error: "Open this ticket from its latest link" }, { status: 403 });
    const result = await claimTicketForPerson({
      personId: session.personId,
      verifiedEmailHash: session.verifiedEmailHash,
      ticketId: access.ticketId,
      permittedParticipantId: access.participantId,
    });
    return result.ok
      ? Response.json(result.value)
      : Response.json({ error: result.error }, { status: result.status });
  } catch (error) {
    return apiErrorFromRequest(
      request,
      "attendee-access.ticket.claim",
      "The ticket could not be claimed",
      error,
    );
  }
}

async function handleDELETE(request: Request, ticketId: string): Promise<Response> {
  try {
    const session = await getAttendeeSession();
    if (!session?.personId) return Response.json({ error: "Sign in first" }, { status: 401 });
    const ticket = await getTicketByCurrentReference(ticketId);
    if (!ticket) return Response.json({ error: "Ticket not found" }, { status: 404 });
    const result = await releaseOwnTicketClaim({ personId: session.personId, ticketId: ticket.id });
    return result.ok
      ? Response.json(result.value)
      : Response.json({ error: result.error }, { status: result.status });
  } catch (error) {
    return apiErrorFromRequest(
      request,
      "attendee-access.ticket.release",
      "The ticket claim could not be changed",
      error,
    );
  }
}

export const Route = createFileRoute("/api/tickets/$id/identity")({
  server: {
    handlers: {
      POST: ({ request, params }) => handlePOST(request, params.id),
      DELETE: ({ request, params }) => handleDELETE(request, params.id),
    },
  },
});

export { handleDELETE as DELETE, handlePOST as POST };
