import { Effect } from "effect";

import {
  moveMarketingConsent,
  recordMarketingConsent,
} from "@/features/communications/marketing-consent.server";
import {
  MARKETING_PRIVACY_NOTICE_VERSION,
  TICKET_MARKETING_CONSENT_VERSION,
} from "@/features/communications/marketing-consent";
import { EventsService } from "@/features/events/events-service.server";
import { runEventsResult } from "@/features/events/events-runtime.server";
import {
  isPubliclyVisible,
  isUpcoming,
  ticketTypeSalesState,
  type EventRecord,
} from "@/features/events/types";
import { renderPlusOneEmail, renderStandingEmail } from "@/features/invitation/email.server";
import {
  createFixToken,
  isFixTokenFor,
  requestIdFromFixToken,
} from "@/features/invitation/fix-token.server";
import {
  approveLocked,
  changePlusOne,
  markRemoved,
  movePlusOnesToTicket,
  readApproval,
  plusOnesLeft,
  removePlusOne,
  removeUnansweredPlusOne,
  replyForTicket,
  requestByEmail,
  requestById,
  savePlusOne,
  saveReply,
  saveRequest,
  setRequestEmail,
  takeBackTicket,
  markWithdrawn,
  setRequestStatus,
  ticketForReply,
  type InvitationRequest,
} from "@/features/invitation/store.server";
import {
  firstName,
  INVITATION_EVENT_SLUG,
  type InvitationDesign,
  type InvitationSignature,
} from "@/features/invitation/types";
import { sendTicketEmail } from "@/features/tickets/email.server";
import { hashEmail } from "@/features/tickets/qr.server";
import { getTicketByCurrentReference, listTicketsForEmail } from "@/features/tickets/store.server";
import { TicketsService } from "@/features/tickets/tickets-service.server";
import { isValidTicketId, type TicketRecord } from "@/features/tickets/types";
import { hashEmailRecipient } from "@/lib/platform/email-outbox.server";
import { sendEmail } from "@/lib/platform/email.server";
import { log } from "@/lib/platform/logger.server";
import { assessEmailAddress, normaliseEmail } from "@/lib/shared/email-address";

type Failure = { ok: false; status: number; error: string };

const CLOSED: Failure = {
  ok: false,
  status: 409,
  error: "The list is closed. Message me if that's a mistake.",
};

export type InvitationReplyInput = {
  design: InvitationDesign;
  name: string;
  email: string;
  phone?: string;
  instagram?: string;
  marketingOptIn: boolean;
  signature: InvitationSignature;
};

export type InvitationReplyResult =
  | { ok: true; already: false; ticketId: string; emailed: boolean }
  /** Someone with this email is already on the list. Their ticket is never named here. */
  | { ok: true; already: true; emailed: boolean }
  /** They have answered, and somebody has to say yes before there is a ticket. */
  | {
      ok: true;
      waiting: true;
      emailed: boolean;
      /** Only for a new answer, so knowing somebody's email is never enough to change it. */
      check?: { email: string; fix: string };
    }
  | Failure;

const TURNED_DOWN: Failure = {
  ok: false,
  status: 409,
  error: "You're not on the list this time. Reply to my email if that's wrong.",
};

type SendContext = { origin: string; signal: AbortSignal };

async function openEvent(signal: AbortSignal): Promise<EventRecord | null> {
  const loaded = await runEventsResult(
    Effect.gen(function* () {
      return yield* (yield* EventsService).read(INVITATION_EVENT_SLUG);
    }),
    signal,
  );
  if (!loaded.ok) throw new Error(loaded.error);
  const event = loaded.value;
  return event && isPubliclyVisible(event) && event.status !== "cancelled" && isUpcoming(event)
    ? event
    : null;
}

const freeTicket = (event: EventRecord) =>
  event.ticketTypes.find((type) => !type.hidden && type.priceMinor === 0);

async function resendExisting(
  event: EventRecord,
  email: string,
  origin: string,
): Promise<InvitationReplyResult | null> {
  const held = await listTicketsForEmail(event.slug, hashEmail(normaliseEmail(email)));
  if (held.length === 0) return null;
  // One order per email keeps the invitation's own design; the window stops
  // repeated taps from filling someone else's inbox.
  const tickets = held.filter((ticket) => ticket.orderId === held[0].orderId);
  const window = Math.floor(Date.now() / 600_000);
  const sent = await sendTicketEmail({
    event,
    tickets,
    origin,
    idempotencyKey: `tickets:invitation-again:${tickets[0].orderId}:${window}`,
    kind: "ticket-resend",
    source: "self-service",
  });
  return { ok: true, already: true, emailed: sent.queued };
}

/** Puts a guest on the list: ticket, signature for the wall, then the email that shows both. */
export async function answerInvitation(
  input: InvitationReplyInput,
  context: SendContext,
): Promise<InvitationReplyResult> {
  const event = await openEvent(context.signal);
  const ticketType = event && freeTicket(event);
  if (!event || !ticketType) return CLOSED;

  const existing = await resendExisting(event, input.email, context.origin);
  if (existing) return existing;

  const request = await requestByEmail(event.slug, normaliseEmail(input.email));
  if (request?.status === "out") return TURNED_DOWN;
  // The ticket's sales window is the reply-by date. Saying yes to someone can happen after it.
  if (ticketTypeSalesState(event, ticketType, 0).state !== "on-sale") return CLOSED;
  if (await readApproval(event.slug)) return askFirst(event, input, request, context);

  const result = await letIn(event, input, context);
  if (result.ok) {
    if (request) await setRequestStatus(request.id, "in");
    await rememberConsent(input, `invitation:${hashEmail(normaliseEmail(input.email))}`);
  }
  return result;
}

/** Issues the ticket, keeps the signature with it and sends the email that shows both. */
async function letIn(
  event: EventRecord,
  guest: Pick<
    InvitationReplyInput,
    "design" | "name" | "email" | "phone" | "instagram" | "signature"
  >,
  context: SendContext,
): Promise<InvitationReplyResult> {
  const ticketType = freeTicket(event);
  if (!ticketType) return CLOSED;
  const issued = await runEventsResult(
    Effect.gen(function* () {
      return yield* (yield* TicketsService).issue({
        eventSlug: event.slug,
        ticketTypeId: ticketType.id,
        holderName: guest.name,
        email: guest.email,
        quantity: 1,
        kind: "free",
        enforceIdentityAcquisition: true,
        bypassSalesWindow: true,
      });
    }),
    context.signal,
  );
  if (!issued.ok) return { ok: false, status: issued.status, error: issued.error };
  if (!issued.value.ok) {
    if (issued.value.status !== 409) return issued.value;
    // Two taps can race past the first check; the loser is already in too.
    return (await resendExisting(event, guest.email, context.origin)) ?? CLOSED;
  }

  const [ticket] = issued.value.value.tickets;
  try {
    await saveReply({
      ticketId: ticket.id,
      orderId: ticket.orderId,
      eventSlug: event.slug,
      design: guest.design,
      signature: guest.signature,
      phone: guest.phone,
      instagram: guest.instagram,
    });
  } catch (error) {
    // The ticket exists, so they are coming. Losing a signature must not say otherwise.
    log.error("invitation.reply", "Signature could not be saved", { slug: event.slug }, error);
  }
  try {
    // Before the email, which offers a +1 only to somebody who hasn't named one.
    await movePlusOnesToTicket(event.slug, normaliseEmail(guest.email), ticket.id);
  } catch (error) {
    log.error("invitation.reply", "Their +1 stayed with their request", {}, error);
  }
  const sent = await sendTicketEmail({
    event,
    tickets: [ticket],
    origin: context.origin,
    idempotencyKey: `tickets:issued:${ticket.orderId}`,
    kind: "ticket-issued",
    source: "self-service",
  });
  return { ok: true, already: false, ticketId: publicId(ticket), emailed: sent.queued };
}

async function rememberConsent(
  input: Pick<InvitationReplyInput, "email" | "name" | "marketingOptIn">,
  sourceRef: string,
): Promise<boolean> {
  if (!input.marketingOptIn) return false;
  try {
    await recordMarketingConsent({
      email: input.email,
      displayName: input.name,
      source: "ticket_purchase",
      sourceRef,
      consentVersion: TICKET_MARKETING_CONSENT_VERSION,
      privacyVersion: MARKETING_PRIVACY_NOTICE_VERSION,
    });
    return true;
  } catch (error) {
    log.error("marketing.consent", "Invitation consent could not be saved", {}, error);
    return false;
  }
}

/** Takes the answer without a ticket. Answering twice changes nothing and sends nothing. */
async function askFirst(
  event: EventRecord,
  input: InvitationReplyInput,
  existing: InvitationRequest | null,
  context: SendContext,
): Promise<InvitationReplyResult> {
  // They couldn't make it and now they can, so this is a new answer.
  const back = existing?.status === "withdrawn";
  const first = !existing || back;
  const saved =
    (back ? null : existing) ??
    (await saveRequest({ ...input, eventSlug: event.slug, email: normaliseEmail(input.email) }));
  // Null is a second tap that lost the race; the first one is sending the email.
  if (!saved) return { ok: true, waiting: true, emailed: true };
  // A ticket cancelled elsewhere leaves 'in' behind. Asking again puts them back in the queue.
  const again = back || (saved.status === "in" && (await setRequestStatus(saved.id, "waiting")));
  if (first) await rememberConsent(input, `invitation:${saved.id}`);
  const reference = again ? `${saved.id}:${Date.now()}` : saved.id;
  const emailed = await sendStanding(event, saved, "waiting", context, reference);
  const fix = first ? createFixToken(saved) : undefined;
  return { ok: true, waiting: true, emailed, check: fix ? { email: saved.email, fix } : undefined };
}

async function sendStanding(
  event: EventRecord,
  guest: Pick<InvitationRequest, "design" | "name" | "email"> & { id?: string },
  standing: "waiting" | "declined" | "removed" | "returned",
  context: SendContext,
  reference: string,
  replacesRecipient?: string,
): Promise<boolean> {
  const canBring = standing === "waiting" && !!guest.id && (await plusOnesLeft(guest.id)).left > 0;
  const message = renderStandingEmail({
    event,
    ...guest,
    standing,
    canBring,
    origin: context.origin,
  });
  const sent = await sendEmail(
    { channel: "tickets", to: guest.email, ...message },
    {
      idempotencyKey: `invitation:${standing}:${reference}`,
      kind: "invitation",
      source: standing === "waiting" ? "self-service" : "admin",
      context: { eventSlug: event.slug, replacesRecipient },
    },
  );
  return sent.ok;
}

type Decision = { ok: true; emailed: boolean } | Failure;

/** Says yes to someone who is waiting, or changes a no into a yes, theirs only when Abel means to. */
export async function approveRequest(
  id: string,
  context: SendContext,
  expected?: { email: string; name: string },
  afterWithdrawing = false,
): Promise<Decision> {
  const event = await openEvent(context.signal);
  if (!event) return { ok: false, status: 409, error: "The event is not open" };
  return (
    (await approveLocked<Decision>(event.slug, id, async (request) => {
      if (
        expected &&
        (request.status !== "waiting" ||
          request.email !== expected.email ||
          request.name !== expected.name)
      )
        return {
          ok: false,
          status: 409,
          error: "This RSVP changed. Review the refreshed guest list before continuing.",
        };
      if (request.status === "in") return { ok: true, emailed: true };
      if (request.status === "withdrawn" && !afterWithdrawing)
        return {
          ok: false,
          status: 409,
          error: "They've just said they can't make it. Refresh the list.",
        };
      const result = await letIn(
        event,
        {
          ...request,
          phone: request.phone ?? undefined,
          instagram: request.instagram ?? undefined,
        },
        context,
      );
      if (!result.ok) {
        return result === CLOSED
          ? {
              ok: false,
              status: 409,
              error: "There are no tickets left. Raise the quantity first.",
            }
          : result;
      }
      return { ok: true, emailed: result.emailed };
    })) ?? { ok: false, status: 404, error: "They're no longer on the list" }
  );
}

/** Says no to someone who is waiting. */
export async function declineRequest(id: string, context: SendContext): Promise<Decision> {
  const event = await openEvent(context.signal);
  if (!event) return { ok: false, status: 409, error: "The event is not open" };
  const request = await requestById(event.slug, id);
  if (!request || request.status === "in" || request.status === "withdrawn") {
    return { ok: false, status: 404, error: "They're not waiting any more" };
  }
  if (!(await setRequestStatus(request.id, "out"))) return { ok: true, emailed: true };
  const reference = `${request.id}:${Date.now()}`;
  return { ok: true, emailed: await sendStanding(event, request, "declined", context, reference) };
}

/** Changes a mistyped address, and sends anyone still waiting the email they never got. */
export async function correctRequestEmail(
  id: string,
  address: unknown,
  context: SendContext,
  previous?: string,
): Promise<Decision> {
  const event = await openEvent(context.signal);
  if (!event) return { ok: false, status: 409, error: "The event is not open" };
  const { valid, normalized, message } = assessEmailAddress(address);
  if (!valid) return { ok: false, status: 400, error: message ?? "That email doesn't look right" };
  const request = await requestById(event.slug, id);
  if (!request || request.status === "in") {
    return { ok: false, status: 404, error: "They're not waiting any more" };
  }
  if (previous !== undefined && request.email !== previous)
    return { ok: false, status: 409, error: "Their email has changed. Refresh the list." };
  const saved = await setRequestEmail(request.id, normalized, request.email);
  if (!saved) {
    return { ok: false, status: 409, error: "Somebody has already answered with that email" };
  }
  try {
    await moveMarketingConsent({
      from: request.email,
      to: saved.email,
      displayName: saved.name,
      sourceRef: `invitation:${saved.id}`,
    });
  } catch (error) {
    log.error("marketing.consent", "Invitation consent could not be moved", {}, error);
  }
  if (saved.status !== "waiting") return { ok: true, emailed: true };
  const reference = `${saved.id}:${Date.now()}`;
  const replaces = hashEmailRecipient(request.email);
  return {
    ok: true,
    emailed: await sendStanding(event, saved, "waiting", context, reference, replaces),
  };
}

/** A guest who has just answered spots a mistake in their own email. */
export async function fixOwnEmail(
  input: { fix: string; email: unknown },
  context: SendContext,
): Promise<{ ok: true; email: string; fix?: string; emailed: boolean } | Failure> {
  const tooLate: Failure = {
    ok: false,
    status: 409,
    error: "It's too late to change that here. Message me instead.",
  };
  const request = await requestById(INVITATION_EVENT_SLUG, requestIdFromFixToken(input.fix));
  if (request?.status !== "waiting" || !isFixTokenFor(input.fix, request)) return tooLate;
  const { valid, normalized: email, suggestion } = assessEmailAddress(input.email);
  if (!valid) {
    const hint = suggestion ? ` Did you mean ${suggestion}?` : "";
    return { ok: false, status: 400, error: `That email doesn't look right.${hint}` };
  }
  if (email === request.email) {
    return { ok: false, status: 400, error: "That's the one I've already got." };
  }
  const result = await correctRequestEmail(request.id, email, context);
  if (!result.ok) return result.status === 404 ? tooLate : result;
  return {
    ok: true,
    email,
    fix: createFixToken({ id: request.id, email }),
    emailed: result.emailed,
  };
}

/** The same yes from somebody signed in, on their own page. */
export function inviteGuestToNext(guest: { email: string; name: string }): Promise<boolean> {
  return rememberConsent(
    { ...guest, marketingOptIn: true },
    `invitation:${hashEmail(normaliseEmail(guest.email))}`,
  );
}

/** A guest who has just answered asks to hear about the next one, from the last screen. */
export async function inviteToNext(fix: string): Promise<{ ok: true } | Failure> {
  const id = requestIdFromFixToken(fix);
  const tooLate: Failure = {
    ok: false,
    status: 409,
    error: "It's too late to do that here. Message me instead.",
  };
  let guest: { email: string; name: string };
  let sourceRef: string;
  if (isValidTicketId(id)) {
    const ticket = await getTicketByCurrentReference(id);
    if (!ticket?.email || ticket.eventSlug !== INVITATION_EVENT_SLUG || ticket.status !== "valid")
      return tooLate;
    guest = { email: normaliseEmail(ticket.email), name: ticket.holderName };
    sourceRef = `invitation:${hashEmail(guest.email)}`;
  } else {
    const request = await requestById(INVITATION_EVENT_SLUG, id);
    if (!request || request.status === "out") return tooLate;
    guest = request;
    sourceRef = `invitation:${request.id}`;
  }
  if (!isFixTokenFor(fix, { id, email: guest.email })) return tooLate;
  return (await rememberConsent({ ...guest, marketingOptIn: true }, sourceRef))
    ? { ok: true }
    : { ok: false, status: 502, error: "That didn't save. Try again." };
}

/** Cancels a guest's ticket and tells them. They cannot answer their way back on. */
export async function removeGuest(replyId: string, context: SendContext): Promise<Decision> {
  const event = await openEvent(context.signal);
  if (!event) return { ok: false, status: 409, error: "The event is not open" };
  const guest = await ticketForReply(event.slug, replyId);
  if (!guest) return { ok: false, status: 404, error: "They're no longer on the list" };
  const reply = await replyForTicket(guest.ticketId);
  const outcome = await runEventsResult(
    Effect.gen(function* () {
      return yield* (yield* TicketsService).void(guest.ticketId);
    }),
    context.signal,
  );
  if (!outcome.ok) return { ok: false, status: outcome.status, error: outcome.error };
  if (!outcome.value.ok) return outcome.value;
  await markRemoved(event.slug, replyId);
  if (!guest.email) return { ok: true, emailed: false };
  const emailed = await sendStanding(
    event,
    { name: guest.name, email: guest.email, design: reply?.design ?? "letter" },
    "removed",
    context,
    guest.ticketId,
  );
  return { ok: true, emailed };
}

/** Takes the ticket back and lets them wait again. They only hear about it when Abel says so. */
export async function moveToWaiting(
  replyId: string,
  tell: boolean,
  context: SendContext,
): Promise<Decision> {
  const event = await openEvent(context.signal);
  if (!event) return { ok: false, status: 409, error: "The event is not open" };
  const request = await takeBackTicket(event.slug, replyId, "waiting");
  if (!request)
    return { ok: false, status: 409, error: "They're already here, or no longer on the list" };
  if (!tell) return { ok: true, emailed: true };
  const reference = `${request.id}:${Date.now()}`;
  return { ok: true, emailed: await sendStanding(event, request, "returned", context, reference) };
}

/** They told Abel they can't come. Nobody is emailed, and they can answer again. */
export async function markCantMakeIt(
  id: string,
  from: "in" | "waiting" | "out",
  context: SendContext,
): Promise<Decision> {
  const event = await openEvent(context.signal);
  if (!event) return { ok: false, status: 409, error: "The event is not open" };
  const done =
    from === "in"
      ? await takeBackTicket(event.slug, id, "withdrawn")
      : await markWithdrawn(event.slug, id, from);
  return done
    ? { ok: true, emailed: true }
    : { ok: false, status: 409, error: "Their RSVP has changed. Refresh the list." };
}

/** They couldn't make it, now they can, and they've proved the email is theirs. */
export async function answerAgain(
  id: string,
  emails: string[],
  context: SendContext,
): Promise<InvitationReplyResult> {
  const request = await requestById(INVITATION_EVENT_SLUG, id);
  if (request?.status !== "withdrawn" || !emails.includes(request.email))
    return { ok: false, status: 409, error: "Your RSVP has changed. Open it again to continue." };
  return answerInvitation(
    {
      ...request,
      phone: request.phone ?? undefined,
      instagram: request.instagram ?? undefined,
      marketingOptIn: false,
    },
    context,
  );
}

const publicId = (ticket: TicketRecord) => ticket.accessReference ?? ticket.id;

/** Whoever is bringing someone: a guest with a ticket, or one still waiting for a yes. */
export type PlusOneHost = {
  /** The ticket, or the request while they wait. */
  id: string;
  name: string;
  email: string | null;
  design: InvitationDesign;
};

async function ticketHost(reference: string): Promise<PlusOneHost | null> {
  const ticket = await getTicketByCurrentReference(reference);
  if (!ticket || ticket.eventSlug !== INVITATION_EVENT_SLUG || ticket.status !== "valid")
    return null;
  const reply = await replyForTicket(ticket.id);
  return {
    id: ticket.id,
    name: ticket.holderName,
    email: ticket.email ?? null,
    design: reply?.design ?? "letter",
  };
}

/** The browser that has just answered, proved by the same token that corrects its email. */
async function waitingHost(fix: string): Promise<PlusOneHost | null> {
  const request = await requestById(INVITATION_EVENT_SLUG, requestIdFromFixToken(fix));
  return request?.status === "waiting" && isFixTokenFor(fix, request) ? request : null;
}

/** The window lets somebody taken off be asked again, and still stops repeated taps. */
async function sendPlusOne(
  event: EventRecord,
  host: PlusOneHost,
  guest: { name: string; email: string },
  context: SendContext,
): Promise<boolean> {
  const message = renderPlusOneEmail({
    event,
    approval: await readApproval(event.slug),
    design: host.design,
    inviterName: host.name,
    guestName: guest.name,
    origin: context.origin,
  });
  const window = Math.floor(Date.now() / 600_000);
  const sent = await sendEmail(
    { channel: "tickets", to: guest.email, ...message },
    {
      idempotencyKey: `invitation:plus-one:${host.id}:${hashEmail(guest.email)}:${window}`,
      kind: "invitation",
      source: "self-service",
      context: { eventSlug: event.slug },
    },
  );
  return sent.ok;
}

const ANSWERED: Failure = {
  ok: false,
  status: 409,
  error: "They've already answered, so it's theirs to change now.",
};

/** A guest puts their own +1 right. Only a new address is sent an invite. */
export async function changeOwnPlusOne(
  input: {
    host: PlusOneHost;
    previousEmail: string;
    name: string;
    email: string;
    relation?: string;
  },
  context: SendContext,
): Promise<{ ok: true; name: string; emailed: boolean } | Failure> {
  const { host } = input;
  const event = await openEvent(context.signal);
  if (!event) return CLOSED;
  const email = normaliseEmail(input.email);
  if (host.email && normaliseEmail(host.email) === email)
    return { ok: false, status: 400, error: "That's you. Who's coming with you?" };
  const guest = { name: input.name, email, relation: input.relation };
  const old = await changePlusOne(host.id, input.previousEmail, guest);
  if (old === "answered") return ANSWERED;
  if (old === "again") return { ok: false, status: 409, error: "You've already added them." };
  const name = firstName(input.name);
  if (old.email === email) return { ok: true, name, emailed: false };
  if (!(await sendPlusOne(event, host, guest, context))) {
    await changePlusOne(host.id, email, { ...old, relation: old.relation ?? undefined });
    return { ok: false, status: 502, error: "That didn't send. Try again in a minute." };
  }
  return { ok: true, name, emailed: true };
}

/** A guest takes back an invite nobody has answered, and has their +1 again. */
export async function removeOwnPlusOne(hostId: string, email: string) {
  return (await removeUnansweredPlusOne(INVITATION_EVENT_SLUG, email, hostId))
    ? ({ ok: true } as const)
    : ANSWERED;
}

/** Sends one invitation on a guest's behalf. The +1 still answers for themselves. */
export async function invitePlusOne(
  input: {
    /** One of these says who's asking. */
    ticketId?: string;
    fix?: string;
    host?: PlusOneHost;
    name: string;
    email: string;
    relation?: string;
  },
  context: SendContext,
): Promise<{ ok: true; name: string; left: number } | Failure> {
  const event = await openEvent(context.signal);
  if (!event) return CLOSED;
  const host =
    input.host ??
    (input.fix ? await waitingHost(input.fix) : await ticketHost(input.ticketId ?? ""));
  if (!host) {
    const what = input.fix ? "RSVP" : "ticket";
    return { ok: false, status: 404, error: `I can't find your ${what}. Open it from your email.` };
  }
  const email = normaliseEmail(input.email);
  if (host.email && normaliseEmail(host.email) === email) {
    return { ok: false, status: 400, error: "That's you. Who's coming with you?" };
  }
  if ((await plusOnesLeft(host.id)).allowed === 0) {
    return { ok: false, status: 403, error: "You can't bring anyone this time." };
  }
  const saved = await savePlusOne(host.id, {
    name: input.name,
    email,
    relation: input.relation,
  });
  if (saved === "moved") {
    return { ok: false, status: 409, error: "Your RSVP has changed. Open it from your email." };
  }
  if (saved !== "saved") {
    return {
      ok: false,
      status: 409,
      error: saved === "again" ? "You've already added them." : "You've already used your +1.",
    };
  }

  if (!(await sendPlusOne(event, host, { name: input.name, email }, context))) {
    await removePlusOne(host.id, email);
    return { ok: false, status: 502, error: "That didn't send. Try again in a minute." };
  }
  return { ok: true, name: firstName(input.name), left: (await plusOnesLeft(host.id)).left };
}
