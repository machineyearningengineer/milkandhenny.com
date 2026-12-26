import { createServerFn } from "@tanstack/react-start";

import {
  getAttendeeSession,
  ticketAccessForReference,
} from "@/features/attendee-access/session.server";
import { claimTicketForPerson } from "./access.server";

export const claimTicketIdentityFn = createServerFn({ method: "POST" })
  .validator((data: { ticketId: string }) => data)
  .handler(async ({ data }) => {
    const session = await getAttendeeSession();
    if (!session?.personId || !session.verifiedEmailHash) {
      return { ok: false as const, status: 401, error: "Verify your email first" };
    }
    const access = await ticketAccessForReference(data.ticketId);
    if (!access) {
      return {
        ok: false as const,
        status: 403,
        error: "Open this ticket from its latest link",
      };
    }
    return claimTicketForPerson({
      personId: session.personId,
      verifiedEmailHash: session.verifiedEmailHash,
      ticketId: access.ticketId,
      permittedParticipantId: access.participantId,
    });
  });
