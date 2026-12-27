import type { GlobalAdminPermissionSet } from "@/features/attendee-operations/types";
import { Effect } from "effect";
import { EventsService } from "@/features/events/events-service.server";
import { TicketsService } from "@/features/tickets/tickets-service.server";
import { runEventsResult } from "@/features/events/events-runtime.server";

export function readAdminEventOperations(slug: string, signal?: AbortSignal) {
  return runEventsResult(
    Effect.gen(function* () {
      const events = yield* EventsService;
      const tickets = yield* TicketsService;
      const event = yield* events.read(slug);
      if (!event) return { event: null, tickets: null };
      return { event, tickets: yield* tickets.forEvent(slug) };
    }),
    signal,
  );
}

type AdminTicketSummary = Effect.Success<ReturnType<(typeof TicketsService.Service)["forEvent"]>>;

/**
 * Only what this person's work needs. A ticket's own id opens that ticket, so someone who is only
 * looking gets its public reference, without the email or the money.
 */
export function adminTicketsFor(
  summary: AdminTicketSummary,
  permissions: GlobalAdminPermissionSet,
) {
  const contact =
    permissions.manageTickets ||
    permissions.executeRefunds ||
    permissions.manageCommunications ||
    permissions.viewSensitiveData;
  const money = permissions.viewFinance || permissions.executeRefunds;
  const publicIds = new Map(summary.tickets.map((ticket) => [ticket.id, ticket.publicId]));
  const { grossMinor, netMinor, ...counts } = summary;
  return {
    ...counts,
    ...(permissions.viewFinance ? { grossMinor, netMinor } : {}),
    checkouts: contact
      ? summary.checkouts
      : summary.checkouts.map((checkout) => ({ ...checkout, email: "" })),
    tickets: summary.tickets.map(({ publicId, email, amountPaidMinor, ...ticket }, index) => ({
      ...ticket,
      id: contact ? ticket.id : (publicId ?? `guest-${index + 1}`),
      broughtBy: contact || !ticket.broughtBy ? ticket.broughtBy : publicIds.get(ticket.broughtBy),
      paid: (amountPaidMinor ?? 0) > 0,
      ...(contact && email ? { email } : {}),
      ...(money && amountPaidMinor !== undefined ? { amountPaidMinor } : {}),
    })),
  };
}
