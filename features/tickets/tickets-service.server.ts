import { Context, Layer } from "effect";

import { eventsOperation } from "@/features/events/events-operation.server";
import * as engine from "./tickets.server";
import type { IssueTicketsInput, RedeemInput } from "./tickets.server";

/**
 * Tickets service.
 *
 * Redemption gets a tighter timeout than everything else: at a door, a scan
 * that fails fast can be retried in a second, while a scan that hangs holds
 * up the queue and invites staff to wave people through unchecked.
 */
export class TicketsService extends Context.Service<
  TicketsService,
  {
    readonly issue: typeof issue;
    readonly redeem: typeof redeem;
    readonly unredeem: typeof unredeem;
    readonly undoDoorCheckIn: typeof undoDoorCheckIn;
    readonly void: typeof voidTicket;
    readonly manifest: typeof manifest;
    readonly forEvent: typeof forEvent;
    readonly parties: typeof parties;
    readonly holderNames: typeof holderNames;
    readonly lookupByEmail: typeof lookupByEmail;
    readonly read: typeof read;
    readonly order: typeof order;
  }
>()("TicketsService") {
  static readonly layer = Layer.succeed(this, {
    issue,
    redeem,
    unredeem,
    undoDoorCheckIn,
    void: voidTicket,
    manifest,
    forEvent,
    parties,
    holderNames,
    lookupByEmail,
    read,
    order,
  });
}

function issue(input: IssueTicketsInput) {
  return eventsOperation(
    { domain: "tickets", operation: "issue", kind: "mutation", timeoutMs: 12_000 },
    () => engine.issueTickets(input),
  );
}

function redeem(input: RedeemInput) {
  return eventsOperation(
    { domain: "tickets", operation: "redeem", kind: "mutation", timeoutMs: 4_000 },
    () => engine.redeemTicket(input),
  );
}

function unredeem(ticketId: string) {
  return eventsOperation(
    { domain: "tickets", operation: "unredeem", kind: "mutation", timeoutMs: 4_000 },
    () => engine.unredeemTicket(ticketId),
  );
}

function undoDoorCheckIn(ticketId: string, eventSlug: string, pairedId?: string) {
  return eventsOperation(
    { domain: "tickets", operation: "undo-door-check-in", kind: "mutation", timeoutMs: 4_000 },
    () => engine.undoDoorCheckIn(ticketId, eventSlug, pairedId),
  );
}

function voidTicket(ticketId: string, status?: "void" | "refunded") {
  return eventsOperation({ domain: "tickets", operation: "void", kind: "mutation" }, () =>
    engine.voidTicket(ticketId, status),
  );
}

function manifest(eventSlug: string) {
  return eventsOperation({ domain: "tickets", operation: "manifest", timeoutMs: 15_000 }, () =>
    engine.buildDoorManifest(eventSlug),
  );
}

function forEvent(eventSlug: string) {
  return eventsOperation({ domain: "tickets", operation: "for_event", timeoutMs: 15_000 }, () =>
    engine.getEventTickets(eventSlug),
  );
}

function parties(eventSlug: string) {
  return eventsOperation({ domain: "tickets", operation: "parties", timeoutMs: 15_000 }, () =>
    engine.getDoorParties(eventSlug),
  );
}

function holderNames(eventSlug: string) {
  return eventsOperation({ domain: "tickets", operation: "holder_names", timeoutMs: 15_000 }, () =>
    engine.getTicketHolderNames(eventSlug),
  );
}

function lookupByEmail(eventSlug: string, email: string) {
  return eventsOperation({ domain: "tickets", operation: "lookup_by_email" }, () =>
    engine.lookupTicketsByEmail(eventSlug, email),
  );
}

function read(ticketId: string) {
  return eventsOperation({ domain: "tickets", operation: "read" }, () =>
    engine.getTicket(ticketId),
  );
}

function order(orderId: string) {
  return eventsOperation({ domain: "tickets", operation: "order" }, () =>
    engine.getTicketOrder(orderId),
  );
}
