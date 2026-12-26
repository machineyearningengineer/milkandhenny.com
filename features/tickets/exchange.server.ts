import { randomBytes } from "node:crypto";
import type { PoolClient } from "pg";

import { getEvent } from "@/features/events/store.server";
import { formatMoney, ticketTypeSalesState, type TicketType } from "@/features/events/types";
import { buildTicketUrl } from "@/features/events/routes";
import { log } from "@/lib/platform/logger.server";
import { query, queryOne, transaction } from "@/lib/platform/postgres.server";
import {
  createCheckoutSession,
  expireCheckoutSession,
  listPaymentRefunds,
  refundPayment,
  retrievePaymentBalance,
  retrieveSession,
} from "@/lib/platform/payment-provider-context.server";
import { isPaymentsConfigured } from "@/lib/platform/stripe.server";
import { sendTicketExchangeEmail, sendTicketExchangePaymentEmail } from "./email.server";
import type {
  ManagedExchangeTicket,
  TicketExchangeManagement,
  TicketExchangeStatus,
} from "./exchange-types";
import { getCheckoutMinimumMinor, isCheckoutTotalSupported } from "./payment-limits";
import {
  countCheckoutHolds,
  countExchangeHolds,
  getTicketCapacitySnapshot,
} from "./capacity.server";
import { listTicketsForOrder } from "./store.server";
import type { TicketOpResult } from "./tickets.server";
import { isValidTicketId } from "./types";

type ExchangeRow = {
  id: string;
  event_slug: string;
  order_id: string;
  ticket_id: string;
  from_ticket_type_id: string;
  to_ticket_type_id: string;
  actor_type: "purchaser" | "admin";
  status: TicketExchangeStatus;
  amount_delta_minor: number;
  currency: string;
  checkout_ref: string | null;
  payment_ref: string | null;
  dispute_ref: string | null;
  error_message: string | null;
  created_at: Date;
  completed_at: Date | null;
};

type LockedTicket = {
  id: string;
  event_slug: string;
  order_id: string;
  ticket_type_id: string;
  holder_name: string;
  email: string | null;
  email_hash: string | null;
  parent_ticket_id: string | null;
  payment_ref: string | null;
  amount_paid_minor: number | null;
  currency: string | null;
  status: string;
  redeemed_at: Date | null;
};

export type BeginTicketExchangeResult = TicketOpResult<
  | { state: "completed"; exchangeId: string; emailQueued: boolean; message: string }
  | { state: "refund_pending"; exchangeId: string; message: string }
  | { state: "checkout"; exchangeId: string; url: string }
>;

export type ExchangeOutcome =
  | { state: "unknown" }
  | { state: "pending"; message: string }
  | { state: "failed"; message: string }
  | { state: "refunded"; message: string }
  | { state: "complete"; message: string; ticketId: string };

type RefundAllocation = { paymentIntentId: string; amountMinor: number };

function exchangeId(): string {
  return `tex_${randomBytes(18).toString("base64url")}`;
}

function exchangeCloseAt(event: { doorsAt?: string; startsAt: string }): string {
  return event.doorsAt ?? event.startsAt;
}

function activeStatus(status: string): boolean {
  return ["processing", "awaiting_payment", "refund_pending"].includes(status);
}

async function verifyManager(managerTicketId: string, ticketId: string) {
  if (!isValidTicketId(managerTicketId) || !isValidTicketId(ticketId)) return null;
  return queryOne<LockedTicket>(
    `select target.id, target.event_slug, target.order_id, target.ticket_type_id,
            target.holder_name, target.email, target.parent_ticket_id, target.payment_ref,
            target.email_hash,
            target.amount_paid_minor, target.currency, target.status, target.redeemed_at
       from tickets manager
       join tickets target on target.order_id = manager.order_id
      where (manager.access_reference = $1
             or (manager.access_reference is null and manager.id = $1))
        and manager.parent_ticket_id is null
        and (target.id = $2 or target.access_reference = $2)`,
    [managerTicketId, ticketId],
  );
}

function selfServiceTypes(types: TicketType[]): TicketType[] {
  return types.filter((type) => !type.hidden);
}

export async function getTicketExchangeManagement(input: {
  managerTicketId: string;
}): Promise<TicketOpResult<TicketExchangeManagement>> {
  if (!isValidTicketId(input.managerTicketId)) {
    return { ok: false, status: 400, error: "That ticket reference doesn't look right" };
  }
  const manager = await verifyManager(input.managerTicketId, input.managerTicketId);
  if (!manager) return { ok: false, status: 403, error: "This link cannot manage that order" };

  const [event, tickets, capacity, exchanges] = await Promise.all([
    getEvent(manager.event_slug),
    listTicketsForOrder(manager.order_id),
    getTicketCapacitySnapshot(manager.event_slug),
    query<ExchangeRow>(
      `select * from ticket_exchanges
        where order_id = $1 and status in ('processing', 'awaiting_payment', 'refund_pending')
        order by created_at desc`,
      [manager.order_id],
    ),
  ]);
  if (!event) return { ok: false, status: 404, error: "Event not found" };

  const types = new Map(event.ticketTypes.map((type) => [type.id, type]));
  const active = new Map(exchanges.map((exchange) => [exchange.ticket_id, exchange]));
  const orderTickets: ManagedExchangeTicket[] = tickets.map((ticket) => {
    const type = types.get(ticket.ticketTypeId);
    const exchange = active.get(ticket.id);
    const target = exchange ? types.get(exchange.to_ticket_type_id) : undefined;
    return {
      id: ticket.id,
      holderName: ticket.holderName,
      ticketTypeId: ticket.ticketTypeId,
      ticketTypeName: type?.name ?? "Ticket",
      amountPaidMinor: ticket.amountPaidMinor ?? type?.priceMinor ?? 0,
      currency: ticket.currency ?? type?.currency ?? "GBP",
      status: ticket.status,
      redeemed: Boolean(ticket.redeemedAt),
      activeExchange: exchange
        ? {
            id: exchange.id,
            status: exchange.status,
            toTicketTypeName: target?.name ?? "Ticket",
            amountDeltaMinor: exchange.amount_delta_minor,
            errorMessage: exchange.error_message ?? undefined,
          }
        : undefined,
    };
  });
  const exchangeSalesEvent =
    event.status === "sold-out" ? { ...event, status: "published" as const } : event;
  const options = selfServiceTypes(event.ticketTypes).map((type) => {
    const occupied =
      (capacity.sold[type.id] ?? 0) +
      (capacity.checkoutReserved[type.id] ?? 0) +
      (capacity.exchangeReserved[type.id] ?? 0);
    const sales = ticketTypeSalesState(exchangeSalesEvent, type, occupied);
    const available = sales.state === "on-sale" && occupied < type.quantity;
    return {
      id: type.id,
      name: type.name,
      priceMinor: type.priceMinor,
      currency: type.currency,
      available,
      ...(!available
        ? {
            unavailableReason:
              sales.state === "sold-out" || occupied >= type.quantity
                ? ("sold-out" as const)
                : ("not-on-sale" as const),
          }
        : {}),
    };
  });

  return {
    ok: true,
    value: {
      orderId: manager.order_id,
      tickets: orderTickets,
      options,
      exchangesCloseAt: exchangeCloseAt(event),
    },
  };
}

async function reserveExchange(input: {
  managerTicketId?: string;
  ticketId: string;
  targetTicketTypeId: string;
  actorType: "purchaser" | "admin";
}): Promise<TicketOpResult<{ exchange: ExchangeRow; ticket: LockedTicket; target: TicketType }>> {
  const event = await transaction(async (client) => {
    const ticketResult = await client.query<LockedTicket>(
      input.actorType === "purchaser"
        ? `select target.id, target.event_slug, target.order_id, target.ticket_type_id,
                  target.holder_name, target.email, target.parent_ticket_id, target.payment_ref,
                  target.email_hash,
                  target.amount_paid_minor, target.currency, target.status, target.redeemed_at
             from tickets manager
             join tickets target on target.order_id = manager.order_id
            where (manager.access_reference = $1
                   or (manager.access_reference is null and manager.id = $1))
              and manager.parent_ticket_id is null
              and (target.id = $2 or target.access_reference = $2)
            for update of target`
        : `select id, event_slug, order_id, ticket_type_id, holder_name, email, email_hash,
                  parent_ticket_id, payment_ref, amount_paid_minor, currency, status, redeemed_at
             from tickets where id = $2 for update`,
      [input.managerTicketId ?? input.ticketId, input.ticketId],
    );
    const ticket = ticketResult.rows[0];
    if (!ticket) return { error: "This link cannot manage that ticket", status: 403 } as const;
    if (ticket.status !== "valid") {
      return { error: "Only a valid ticket can be changed", status: 409 } as const;
    }
    if (ticket.redeemed_at) {
      return { error: "This ticket has already been checked in", status: 409 } as const;
    }
    if (ticket.ticket_type_id === input.targetTicketTypeId) {
      return { error: "That ticket already has this type", status: 409 } as const;
    }

    const eventResult = await client.query<{
      doors_at: Date | null;
      starts_at: Date;
      status: string;
    }>(`select doors_at, starts_at, status from events where slug = $1 for update`, [
      ticket.event_slug,
    ]);
    const eventRow = eventResult.rows[0];
    if (!eventRow) return { error: "Event not found", status: 404 } as const;
    if (Date.now() >= (eventRow.doors_at ?? eventRow.starts_at).getTime()) {
      return { error: "Ticket changes close when doors open", status: 409 } as const;
    }
    if (input.actorType === "purchaser" && eventRow.status === "cancelled") {
      return { error: "Tickets for a cancelled event cannot be changed", status: 409 } as const;
    }

    const typeResult = await client.query<{
      id: string;
      name: string;
      description: string | null;
      price_minor: number;
      currency: string;
      quantity: number;
      per_person_limit: number;
      sales_start: Date | null;
      sales_end: Date | null;
      hidden: boolean;
    }>(
      `select id, name, description, price_minor, currency, quantity,
              per_person_limit, sales_start, sales_end, hidden
         from ticket_types where event_slug = $1 and id = $2 for update`,
      [ticket.event_slug, input.targetTicketTypeId],
    );
    const row = typeResult.rows[0];
    if (!row || (input.actorType === "purchaser" && row.hidden)) {
      return { error: "That ticket type is not available", status: 404 } as const;
    }
    const now = Date.now();
    if (
      input.actorType === "purchaser" &&
      ((row.sales_start && row.sales_start.getTime() > now) ||
        (row.sales_end && row.sales_end.getTime() <= now))
    ) {
      return { error: "That ticket type is not on sale right now", status: 409 } as const;
    }
    const currentCurrency = ticket.currency ?? row.currency;
    if (row.currency.toLowerCase() !== currentCurrency.toLowerCase()) {
      return {
        error: "Ticket types with different currencies cannot be exchanged",
        status: 409,
      } as const;
    }

    const countResult = await client.query<{ sold: string }>(
      `select count(*)::text as sold from tickets
        where event_slug = $1 and ticket_type_id = $2 and status = 'valid'`,
      [ticket.event_slug, row.id],
    );
    const sold = Number(countResult.rows[0]?.sold ?? 0);
    const checkoutReserved = await countCheckoutHolds(client, {
      eventSlug: ticket.event_slug,
      ticketTypeId: row.id,
    });
    const exchangeReserved = await countExchangeHolds(client, {
      eventSlug: ticket.event_slug,
      ticketTypeId: row.id,
    });
    if (sold + checkoutReserved + exchangeReserved >= row.quantity) {
      return { error: `${row.name} is sold out`, status: 409 } as const;
    }
    const heldResult = await client.query<{ held: string }>(
      input.actorType === "purchaser" && ticket.email_hash
        ? `select count(*)::text as held from tickets
            where event_slug = $1 and ticket_type_id = $2
              and email_hash = $3 and status = 'valid'`
        : `select count(*)::text as held from tickets
            where event_slug = $1 and ticket_type_id = $2
              and order_id = $3 and status = 'valid'`,
      [ticket.event_slug, row.id, ticket.email_hash ?? ticket.order_id],
    );
    const checkoutPersonHeld = ticket.email_hash
      ? await countCheckoutHolds(client, {
          eventSlug: ticket.event_slug,
          ticketTypeId: row.id,
          emailHash: ticket.email_hash,
        })
      : 0;
    const exchangePersonHeld = await countExchangeHolds(client, {
      eventSlug: ticket.event_slug,
      ticketTypeId: row.id,
      ...(ticket.email_hash ? { emailHash: ticket.email_hash } : { orderId: ticket.order_id }),
    });
    if (
      Number(heldResult.rows[0]?.held ?? 0) + checkoutPersonHeld + exchangePersonHeld + 1 >
      row.per_person_limit
    ) {
      return {
        error: `Limit of ${row.per_person_limit} per ${input.actorType === "purchaser" ? "person" : "order"} for ${row.name}`,
        status: 409,
      } as const;
    }

    const id = exchangeId();
    const amountDelta = row.price_minor - (ticket.amount_paid_minor ?? 0);
    const inserted = await client.query<ExchangeRow>(
      `insert into ticket_exchanges (
         id, event_slug, order_id, ticket_id, from_ticket_type_id, to_ticket_type_id,
         actor_type, status, amount_delta_minor, currency
       ) values ($1,$2,$3,$4,$5,$6,$7,'processing',$8,$9)
       returning *`,
      [
        id,
        ticket.event_slug,
        ticket.order_id,
        ticket.id,
        ticket.ticket_type_id,
        row.id,
        input.actorType,
        amountDelta,
        row.currency,
      ],
    );
    const target: TicketType = {
      id: row.id,
      name: row.name,
      description: row.description ?? undefined,
      priceMinor: row.price_minor,
      currency: row.currency,
      quantity: row.quantity,
      perPersonLimit: row.per_person_limit,
      salesStart: row.sales_start?.toISOString(),
      salesEnd: row.sales_end?.toISOString(),
      hidden: row.hidden,
    };
    return { exchange: inserted.rows[0], ticket, target } as const;
  });

  if (
    "error" in event &&
    typeof event.error === "string" &&
    "status" in event &&
    typeof event.status === "number"
  ) {
    return { ok: false, status: event.status, error: event.error };
  }
  return { ok: true, value: event };
}

const canCompleteExchange = (
  ticket: { status: string; ticket_type_id: string } | undefined,
  exchange: ExchangeRow,
) => ticket?.status === "valid" && ticket.ticket_type_id === exchange.from_ticket_type_id;

async function completeExchange(client: PoolClient, exchange: ExchangeRow): Promise<void> {
  const updated = await client.query(
    `update tickets
        set ticket_type_id = $2, amount_paid_minor = coalesce(amount_paid_minor, 0) + $3
      where id = $1 and ticket_type_id = $4 and status = 'valid'`,
    [
      exchange.ticket_id,
      exchange.to_ticket_type_id,
      exchange.amount_delta_minor,
      exchange.from_ticket_type_id,
    ],
  );
  if (updated.rowCount === 0) {
    throw new Error("Ticket changed while its exchange was completing");
  }
  await client.query(
    `update ticket_exchanges
        set status = 'completed', completed_at = now(), updated_at = now()
      where id = $1`,
    [exchange.id],
  );
}

/** Saved as the change's error, so a repeated delivery reports it again. */
const DOWNGRADE_REVIEW =
  "The price difference was refunded, but this ticket could no longer be changed. Message us and we'll check it.";

const DOWNGRADE_PART_PAID =
  "Part of the refund succeeded, but Stripe could not finish it. Message us and we'll complete it.";

/**
 * Apply a downgrade whose refund has been paid. The ticket may have been
 * refunded, cancelled or changed since, and then the change is left for a
 * person. Returns whether the change is complete.
 */
async function completeRefundedDowngrade(
  client: PoolClient,
  exchange: ExchangeRow,
): Promise<boolean> {
  const { rows: tickets } = await client.query<{ status: string; ticket_type_id: string }>(
    `select status, ticket_type_id from tickets where id = $1 for update`,
    [exchange.ticket_id],
  );
  // Read again under the ticket lock: another delivery may have finished it.
  const { rows: current } = await client.query<ExchangeRow>(
    `select * from ticket_exchanges where id = $1`,
    [exchange.id],
  );
  if (current[0]?.status === "completed") return true;
  if (current[0]?.error_message === DOWNGRADE_REVIEW) return false;
  if (canCompleteExchange(tickets[0], exchange)) {
    await completeExchange(client, exchange);
    return true;
  }
  await client.query(
    `update ticket_exchanges
        set status = 'failed', error_message = $2, updated_at = now()
      where id = $1`,
    [exchange.id, DOWNGRADE_REVIEW],
  );
  return false;
}

/**
 * Nothing sends the rest of a refund once one part has gone out and another has
 * not, so leave that change for a person instead of waiting on it. Returns
 * whether it was left.
 */
async function reviewPartPaidDowngrade(
  client: PoolClient,
  exchange: ExchangeRow,
): Promise<boolean> {
  const updated = await client.query(
    `update ticket_exchanges
        set status = 'failed', error_message = $2, updated_at = now()
      where id = $1 and status <> 'completed'
        and exists (select 1 from ticket_exchange_refunds
                     where exchange_id = $1 and status in ('pending', 'succeeded'))
        and exists (select 1 from ticket_exchange_refunds
                     where exchange_id = $1 and status not in ('pending', 'succeeded'))`,
    [exchange.id, DOWNGRADE_PART_PAID],
  );
  return Boolean(updated.rowCount);
}

/** A part Stripe accepted and then failed has its own case from the webhook. */
async function reportPartPaidDowngrade(exchange: ExchangeRow): Promise<void> {
  const unsent = await query<{ payment_ref: string; amount_minor: number }>(
    `select payment_ref, amount_minor from ticket_exchange_refunds
      where exchange_id = $1 and status not in ('pending', 'succeeded') and refund_ref is null
      order by payment_ref`,
    [exchange.id],
  );
  if (unsent.length === 0) return;
  const parts = unsent.map(
    (part) => `${formatMoney(part.amount_minor, exchange.currency)} from ${part.payment_ref}`,
  );
  await reportDowngradeReview(
    exchange,
    `Only part of the price difference was refunded, and the ticket was not changed. Not confirmed as sent: ${parts.join(", ")}. It will not be sent automatically. Check what the buyer received before sending anything.`,
  );
}

async function reportDowngradeReview(
  exchange: ExchangeRow,
  body = "A price difference was refunded after this ticket had been refunded, cancelled or changed. Check what the buyer received.",
): Promise<void> {
  const { emitDomainEvent } = await import("@/features/attendee-operations/notifications.server");
  await emitDomainEvent({
    kind: "refund.failed",
    deduplicationKey: `ticket-exchange:${exchange.id}:review`,
    actorType: "system",
    eventSlug: exchange.event_slug,
    entityRefs: { ticketId: exchange.ticket_id, ticketExchangeId: exchange.id },
    severity: "critical",
    admin: {
      title: "Ticket change needs review",
      body,
      deepLink: `/admin?view=operations&ticket=${encodeURIComponent(exchange.ticket_id)}`,
      category: "refund-failed",
      createCase: true,
    },
  });
}

async function sendConfirmation(exchange: ExchangeRow, origin: string): Promise<boolean> {
  const [event, tickets] = await Promise.all([
    getEvent(exchange.event_slug),
    listTicketsForOrder(exchange.order_id),
  ]);
  if (!origin) log.warn("tickets.exchange", "Change email skipped: no site address is set");
  if (!event || !origin || tickets.length === 0) return false;
  const changed = tickets.find((ticket) => ticket.id === exchange.ticket_id);
  const from = event.ticketTypes.find((type) => type.id === exchange.from_ticket_type_id);
  const to = event.ticketTypes.find((type) => type.id === exchange.to_ticket_type_id);
  if (!changed || !from || !to) return false;
  const manager = tickets.find((ticket) => !ticket.parentTicketId) ?? tickets[0];
  const result = await sendTicketExchangeEmail({
    event,
    tickets,
    changedTicket: changed,
    fromType: from,
    toType: to,
    amountDeltaMinor: exchange.amount_delta_minor,
    managerUrl: buildTicketUrl(origin, manager.id),
    exchangeId: exchange.id,
    source: exchange.actor_type === "admin" ? "admin" : "self-service",
  });
  return result.queued;
}

async function allocateExchangeRefunds(
  exchange: ExchangeRow,
  originalPaymentRef: string | null,
): Promise<TicketOpResult<RefundAllocation[]>> {
  const upgradePayments = await query<{ payment_ref: string }>(
    `select payment_ref from ticket_exchanges
      where order_id = $1 and status = 'completed'
        and amount_delta_minor > 0 and payment_ref is not null
      order by completed_at desc, created_at desc`,
    [exchange.order_id],
  );
  const paymentRefs = [
    ...new Set([
      ...upgradePayments.map((row) => row.payment_ref),
      ...(originalPaymentRef ? [originalPaymentRef] : []),
    ]),
  ];
  let remaining = Math.abs(exchange.amount_delta_minor);
  const allocations: RefundAllocation[] = [];
  for (const paymentIntentId of paymentRefs) {
    if (remaining === 0) break;
    const balance = await retrievePaymentBalance(paymentIntentId);
    if (!balance) {
      return { ok: false, status: 502, error: "Could not verify the refundable balance" };
    }
    const amountMinor = Math.min(remaining, balance.remainingMinor);
    if (amountMinor === 0) continue;
    allocations.push({ paymentIntentId, amountMinor });
    remaining -= amountMinor;
  }
  if (remaining > 0) {
    return {
      ok: false,
      status: 409,
      error: "The refundable payment balance is lower than this ticket's price difference",
    };
  }
  await transaction(async (client) => {
    for (const allocation of allocations) {
      await client.query(
        `insert into ticket_exchange_refunds
           (exchange_id, payment_ref, amount_minor, status)
         values ($1,$2,$3,'processing')`,
        [exchange.id, allocation.paymentIntentId, allocation.amountMinor],
      );
    }
  });
  return { ok: true, value: allocations };
}

/**
 * A downgrade we recorded as failed may have been refunded without the reply
 * reaching us. Finish that change instead of sending the money again. Returns
 * the change it settled, or null when there was none or it was left for a
 * person. A new downgrade passes its own id, and is cancelled in favour of the
 * earlier one.
 */
export async function settleEarlierDowngrade(
  ticketId: string,
  origin: string,
  replacedId: string | null = null,
): Promise<TicketOpResult<ExchangeRow | null>> {
  const unanswered = await query<{ exchange_id: string; payment_ref: string }>(
    `select refund.exchange_id, refund.payment_ref
       from ticket_exchange_refunds refund
       join ticket_exchanges earlier on earlier.id = refund.exchange_id
      where earlier.ticket_id = $1 and earlier.status = 'failed'
        and (refund.status = 'pending' or (refund.status = 'failed' and refund.refund_ref is null))
        and not exists (
          select 1 from ticket_exchanges active
           where active.ticket_id = $1 and active.id is distinct from $2
             and active.status in ('processing', 'awaiting_payment', 'refund_pending'))
      order by earlier.created_at`,
    [ticketId, replacedId],
  );
  for (const { exchange_id: earlierId, payment_ref: paymentRef } of unanswered) {
    const refunds = await listPaymentRefunds(paymentRef).catch(() => null);
    if (!refunds)
      return { ok: false, status: 502, error: "Could not verify the refundable balance" };
    const sent = refunds.find(
      (refund) =>
        refund.metadata.ticketExchangeId === earlierId &&
        refund.status !== "failed" &&
        refund.status !== "canceled",
    );
    if (!sent) continue;
    const otherPartUnsent = await queryOne(
      `select 1 from ticket_exchange_refunds
        where exchange_id = $1 and payment_ref <> $2 and status not in ('pending', 'succeeded')
        limit 1`,
      [earlierId, paymentRef],
    );
    if (otherPartUnsent) {
      // It cannot finish, so record this part and leave the change for a person.
      await completePendingExchangeRefund(sent.id, sent.status, origin, earlierId, paymentRef);
      continue;
    }
    const reopened = await transaction(async (client) => {
      await client.query(
        `update ticket_exchanges set status = 'cancelled', updated_at = now() where id = $1`,
        [replacedId],
      );
      return client.query(
        `update ticket_exchanges
            set status = 'refund_pending', error_message = null, updated_at = now()
          where id = $1 and status = 'failed' and error_message is distinct from $2`,
        [earlierId, DOWNGRADE_REVIEW],
      );
    });
    // Nothing to reopen means the webhook settled it while we were asking.
    if (reopened.rowCount)
      await completePendingExchangeRefund(sent.id, sent.status, origin, earlierId, paymentRef);
    return {
      ok: true,
      value: await queryOne<ExchangeRow>(`select * from ticket_exchanges where id = $1`, [
        earlierId,
      ]),
    };
  }
  return { ok: true, value: null };
}

/** Answer a new downgrade with the earlier one it turned out to repeat. */
async function resumeEarlierDowngrade(
  exchange: ExchangeRow,
  origin: string,
): Promise<BeginTicketExchangeResult | null> {
  let settled = await settleEarlierDowngrade(exchange.ticket_id, origin, exchange.id);
  if (settled.ok && !settled.value) {
    // Sending the whole difference again would repeat the part already paid.
    const partPaid = await queryOne(
      `select 1 from ticket_exchanges earlier
        where earlier.ticket_id = $1 and earlier.status = 'failed'
          and earlier.from_ticket_type_id = $2
          and exists (select 1 from ticket_exchange_refunds
                       where exchange_id = earlier.id and status in ('pending', 'succeeded'))
          and exists (select 1 from ticket_exchange_refunds
                       where exchange_id = earlier.id and status not in ('pending', 'succeeded'))
        limit 1`,
      [exchange.ticket_id, exchange.from_ticket_type_id],
    );
    if (partPaid) settled = { ok: false, status: 409, error: DOWNGRADE_PART_PAID };
  }
  if (!settled.ok) {
    await query(
      `update ticket_exchanges set status = 'failed', error_message = $2, updated_at = now() where id = $1`,
      [exchange.id, settled.error],
    );
    return settled;
  }
  const earlier = settled.value;
  if (!earlier) return null;
  if (earlier.status === "completed") {
    return {
      ok: true,
      value: {
        state: "completed",
        exchangeId: earlier.id,
        emailQueued: await sendConfirmation(earlier, origin),
        message: "Your earlier ticket change went through.",
      },
    };
  }
  if (earlier.status === "failed")
    return { ok: false, status: 409, error: earlier.error_message ?? DOWNGRADE_REVIEW };
  return {
    ok: true,
    value: {
      state: "refund_pending",
      exchangeId: earlier.id,
      message:
        "Your earlier ticket change will complete as soon as Stripe confirms the partial refund.",
    },
  };
}

export async function beginTicketExchange(input: {
  managerTicketId?: string;
  ticketId: string;
  targetTicketTypeId: string;
  actorType: "purchaser" | "admin";
  origin: string;
}): Promise<BeginTicketExchangeResult> {
  if (!isPaymentsConfigured()) {
    return { ok: false, status: 503, error: "Payments are not configured" };
  }
  const reserved = await reserveExchange(input);
  if (!reserved.ok) return reserved;
  const { exchange, ticket, target } = reserved.value;

  if (exchange.amount_delta_minor === 0) {
    await transaction((client) => completeExchange(client, exchange));
    const emailQueued = await sendConfirmation(exchange, input.origin);
    return {
      ok: true,
      value: {
        state: "completed",
        exchangeId: exchange.id,
        emailQueued,
        message: `${ticket.holder_name}'s ticket is now ${target.name}.`,
      },
    };
  }

  if (exchange.amount_delta_minor < 0) {
    const earlier = await resumeEarlierDowngrade(exchange, input.origin);
    if (earlier) return earlier;
    const allocated = await allocateExchangeRefunds(exchange, ticket.payment_ref);
    if (!allocated.ok) {
      await query(
        `update ticket_exchanges set status = 'failed', error_message = $2, updated_at = now() where id = $1`,
        [exchange.id, allocated.error],
      );
      return allocated;
    }
    let pending = false;
    for (const allocation of allocated.value) {
      const refund = await refundPayment({
        paymentIntentId: allocation.paymentIntentId,
        amountMinor: allocation.amountMinor,
        reference: `exchange:${exchange.id}:${allocation.paymentIntentId}`,
        metadata: {
          ticketExchangeId: exchange.id,
          ticketExchangePaymentRef: allocation.paymentIntentId,
          refundPurpose: "ticket_exchange",
        },
      });
      const paid = refund.ok && refund.status !== "failed" && refund.status !== "canceled";
      const message = refund.ok ? "Stripe could not process the partial refund" : refund.error;
      const standing = await transaction(async (client) => {
        // The webhook may already have settled this refund, and then its
        // result stands over a lost or failed response.
        await client.query(
          `update ticket_exchange_refunds
              set status = $3, refund_ref = coalesce($4, refund_ref), updated_at = now()
            where exchange_id = $1 and payment_ref = $2 and status = 'processing'`,
          [
            exchange.id,
            allocation.paymentIntentId,
            !paid ? "failed" : refund.status === "succeeded" ? "succeeded" : "pending",
            refund.ok ? refund.refundId : null,
          ],
        );
        const { rows } = await client.query<{ status: string }>(
          `select status from ticket_exchange_refunds where exchange_id = $1 and payment_ref = $2`,
          [exchange.id, allocation.paymentIntentId],
        );
        if (rows[0]?.status === "failed") {
          if (await reviewPartPaidDowngrade(client, exchange)) return "part-paid";
          await client.query(
            `update ticket_exchanges
                set status = 'failed', error_message = $2, updated_at = now()
              where id = $1`,
            [exchange.id, message],
          );
        }
        return rows[0]?.status;
      });
      if (standing === "failed") return { ok: false, status: 502, error: message };
      if (standing === "part-paid") {
        await reportPartPaidDowngrade(exchange);
        return { ok: false, status: 502, error: DOWNGRADE_PART_PAID };
      }
      pending ||= standing !== "succeeded";
    }
    // An earlier part can fail while a later one is being sent. Holding the
    // ticket means a webhook sees either every part or the waiting change.
    const partPaid = await transaction(async (client) => {
      await client.query(`select 1 from tickets where id = $1 for update`, [exchange.ticket_id]);
      if (pending) {
        await client.query(
          `update ticket_exchanges set status = 'refund_pending', updated_at = now()
            where id = $1 and status = 'processing'`,
          [exchange.id],
        );
      }
      return reviewPartPaidDowngrade(client, exchange);
    });
    if (partPaid) {
      await reportPartPaidDowngrade(exchange);
      return { ok: false, status: 502, error: DOWNGRADE_PART_PAID };
    }
    if (pending) {
      return {
        ok: true,
        value: {
          state: "refund_pending",
          exchangeId: exchange.id,
          message: "The change will complete as soon as Stripe confirms the partial refund.",
        },
      };
    }
    if (!(await transaction((client) => completeRefundedDowngrade(client, exchange)))) {
      await reportDowngradeReview(exchange);
      return { ok: false, status: 409, error: DOWNGRADE_REVIEW };
    }
    const emailQueued = await sendConfirmation(exchange, input.origin);
    return {
      ok: true,
      value: {
        state: "completed",
        exchangeId: exchange.id,
        emailQueued,
        message: `${ticket.holder_name}'s ticket is now ${target.name}. ${formatMoney(
          Math.abs(exchange.amount_delta_minor),
          exchange.currency,
        )} is going back to the original payment method.`,
      },
    };
  }

  if (!isCheckoutTotalSupported(exchange.amount_delta_minor, 1, exchange.currency)) {
    const minimum = getCheckoutMinimumMinor(exchange.currency);
    await query(
      `update ticket_exchanges set status = 'cancelled', updated_at = now() where id = $1`,
      [exchange.id],
    );
    return {
      ok: false,
      status: 409,
      error: minimum
        ? `The price difference must be at least ${formatMoney(minimum, exchange.currency)}`
        : "That price difference is too low for online payment",
    };
  }

  let session: { id: string; url: string };
  if (!ticket.email) {
    await query(
      `update ticket_exchanges set status = 'cancelled', updated_at = now() where id = $1`,
      [exchange.id],
    );
    return { ok: false, status: 409, error: "Add an email address before creating a payment link" };
  }
  try {
    session = await createCheckoutSession({
      eventTitle: (await getEvent(exchange.event_slug))?.title ?? "Ticket change",
      ticketTypeName: `change to ${target.name}`,
      priceMinor: exchange.amount_delta_minor,
      currency: exchange.currency,
      quantity: 1,
      email: ticket.email ?? "",
      successUrl: `${buildTicketUrl(input.origin, input.managerTicketId ?? ticket.id)}?exchange=${exchange.id}&session={CHECKOUT_SESSION_ID}`,
      cancelUrl: `${buildTicketUrl(input.origin, input.managerTicketId ?? ticket.id)}?exchange=cancelled`,
      metadata: {
        checkoutReference: exchange.id,
        checkoutPurpose: "ticket_exchange",
        ticketExchangeId: exchange.id,
        ticketId: ticket.id,
        orderId: ticket.order_id,
      },
      reference: exchange.id,
    });
  } catch (error) {
    log.error(
      "tickets.exchange",
      "Could not create exchange checkout",
      { exchangeId: exchange.id },
      error,
    );
    await query(
      `update ticket_exchanges set status = 'failed', error_message = $2, updated_at = now() where id = $1`,
      [exchange.id, "Could not start checkout"],
    );
    return { ok: false, status: 502, error: "Could not start checkout. Try again." };
  }
  await query(
    `update ticket_exchanges
        set status = 'awaiting_payment', checkout_ref = $2, updated_at = now()
      where id = $1`,
    [exchange.id, session.id],
  );
  const event = await getEvent(exchange.event_slug);
  if (event) {
    await sendTicketExchangePaymentEmail({
      event,
      ticket: {
        id: ticket.id,
        holderName: ticket.holder_name,
        email: ticket.email ?? undefined,
      },
      targetType: target,
      amountMinor: exchange.amount_delta_minor,
      checkoutUrl: session.url,
      exchangeId: exchange.id,
      source: exchange.actor_type === "admin" ? "admin" : "self-service",
    });
  }
  return { ok: true, value: { state: "checkout", exchangeId: exchange.id, url: session.url } };
}

export async function fulfilTicketExchangeCheckout(
  sessionId: string,
  origin: string,
): Promise<ExchangeOutcome | null> {
  const exchange = await queryOne<ExchangeRow>(
    `select * from ticket_exchanges where checkout_ref = $1`,
    [sessionId],
  );
  if (!exchange) return null;
  if (exchange.status === "completed") {
    return { state: "complete", message: "Ticket changed.", ticketId: exchange.ticket_id };
  }
  // A closed change can still turn out to be paid. That money goes back below.
  const closed = exchange.status === "cancelled" || exchange.status === "expired";
  if (exchange.status !== "awaiting_payment" && !closed) {
    return activeStatus(exchange.status)
      ? { state: "pending", message: "Your ticket change is still processing." }
      : {
          state: "failed",
          message: exchange.error_message ?? "This ticket change could not be completed.",
        };
  }
  const session = await retrieveSession(sessionId);
  if (!session?.paid)
    return closed
      ? {
          state: "failed",
          message: exchange.error_message ?? "This ticket change could not be completed.",
        }
      : { state: "pending", message: "Waiting for Stripe to confirm payment." };
  if (
    session.amountMinor !== exchange.amount_delta_minor ||
    session.currency?.toLowerCase() !== exchange.currency.toLowerCase() ||
    session.metadata.ticketExchangeId !== exchange.id ||
    !session.paymentIntentId
  ) {
    await query(
      `update ticket_exchanges set status = 'failed', error_message = $2, updated_at = now() where id = $1`,
      [exchange.id, "Paid checkout did not match the exchange"],
    );
    return { state: "failed", message: "The payment did not match this ticket change." };
  }

  const claimed = await transaction(async (client) => {
    // Cancelling the event takes this lock too, so the change either completes
    // before the cancellation refunds the order or does not happen at all. The
    // ticket comes first, in the same order as a new change reserves them.
    const ticket = await client.query<{ status: string; ticket_type_id: string }>(
      `select status, ticket_type_id from tickets where id = $1 for update`,
      [exchange.ticket_id],
    );
    const changeable = canCompleteExchange(ticket.rows[0], exchange);
    const event = await client.query<{ status: string }>(
      `select status from events where slug = $1 for update`,
      [exchange.event_slug],
    );
    const eventCancelled = event.rows[0]?.status === "cancelled";
    if (closed || eventCancelled || !changeable) {
      const reason = eventCancelled
        ? "This event was cancelled"
        : !changeable
          ? "This ticket was refunded, cancelled or changed before the payment arrived"
          : "This ticket change had already closed";
      const unused = await client.query<{ error_message: string }>(
        `update ticket_exchanges
            set status = 'cancelled', payment_ref = $2, error_message = $3, updated_at = now()
          where id = $1 and status in ('awaiting_payment', 'cancelled', 'expired')
          returning error_message`,
        [
          exchange.id,
          session.paymentIntentId,
          `${reason}, so your ticket was not changed. Your payment is on its way back to you.`,
        ],
      );
      return unused.rows[0] ? { refund: unused.rows[0].error_message } : false;
    }
    const result = await client.query<ExchangeRow>(
      `update ticket_exchanges
          set status = 'processing', payment_ref = $2, updated_at = now()
        where id = $1 and status = 'awaiting_payment'
        returning *`,
      [exchange.id, session.paymentIntentId],
    );
    const row = result.rows[0];
    if (!row) return false;
    await completeExchange(client, row);
    return true;
  });
  if (typeof claimed === "object") {
    if (session.amountRefundedMinor >= exchange.amount_delta_minor)
      return { state: "refunded", message: claimed.refund };
    const refund = await refundPayment({
      paymentIntentId: session.paymentIntentId,
      reference: `exchange-unused:${exchange.id}`,
      metadata: { ticketExchangeId: exchange.id, refundPurpose: "ticket_exchange_unused" },
    });
    // Throwing makes Stripe deliver the payment again until the refund is made.
    if (!refund.ok) throw new Error(`Unused upgrade payment was not refunded: ${refund.error}`);
    if (refund.status === "failed" || refund.status === "canceled")
      throw new Error("Unused upgrade payment was not refunded");
    return { state: "refunded", message: claimed.refund };
  }
  if (claimed)
    await sendConfirmation({ ...exchange, payment_ref: session.paymentIntentId }, origin);
  return {
    state: "complete",
    message: "Payment confirmed — the ticket has been changed.",
    ticketId: exchange.ticket_id,
  };
}

export async function expireTicketExchangeCheckout(sessionId: string): Promise<boolean> {
  const result = await query(
    `update ticket_exchanges
        set status = 'expired', updated_at = now()
      where checkout_ref = $1 and status = 'awaiting_payment'
      returning id`,
    [sessionId],
  );
  return result.length > 0;
}

export async function resolveTicketExchangeOutcome(input: {
  exchangeId: string;
  sessionId?: string;
  origin: string;
}): Promise<ExchangeOutcome> {
  if (!/^tex_[A-Za-z0-9_-]{16,64}$/.test(input.exchangeId)) return { state: "unknown" };
  if (input.sessionId) {
    const fulfilled = await fulfilTicketExchangeCheckout(input.sessionId, input.origin);
    if (fulfilled) return fulfilled;
  }
  const exchange = await queryOne<ExchangeRow>(`select * from ticket_exchanges where id = $1`, [
    input.exchangeId,
  ]);
  if (!exchange) return { state: "unknown" };
  if (exchange.status === "completed") {
    return { state: "complete", message: "Ticket changed.", ticketId: exchange.ticket_id };
  }
  if (activeStatus(exchange.status)) {
    return {
      state: "pending",
      message: exchange.error_message ?? "Your ticket change is still processing.",
    };
  }
  return {
    state: "failed",
    message: exchange.error_message ?? "This ticket change was not completed.",
  };
}

export async function completePendingExchangeRefund(
  refundId: string,
  status: string | null,
  origin: string,
  exchangeId?: string,
  paymentIntentId?: string,
): Promise<boolean> {
  const allocation = await queryOne<{ exchange_id: string; payment_ref: string }>(
    `select exchange_id, payment_ref from ticket_exchange_refunds
      where refund_ref = $1
         or ($2::text is not null and $3::text is not null
             and exchange_id = $2 and payment_ref = $3)`,
    [refundId, exchangeId ?? null, paymentIntentId ?? null],
  );
  if (!allocation) return false;
  const exchange = await queryOne<ExchangeRow>(`select * from ticket_exchanges where id = $1`, [
    allocation.exchange_id,
  ]);
  if (!exchange) return false;

  const normalizedStatus =
    status === "succeeded"
      ? "succeeded"
      : status === "failed" || status === "canceled"
        ? "failed"
        : "pending";
  const outcome = await transaction(async (client) => {
    // Same order as a new change: the ticket, then the change.
    await client.query(`select 1 from tickets where id = $1 for update`, [exchange.ticket_id]);
    await client.query(
      `update ticket_exchange_refunds
          set refund_ref = $3, status = $4, updated_at = now()
        where exchange_id = $1 and payment_ref = $2`,
      [exchange.id, allocation.payment_ref, refundId, normalizedStatus],
    );
    // While the change is processing, its own request is still sending the parts.
    const { rows: current } = await client.query<{ status: string }>(
      `select status from ticket_exchanges where id = $1`,
      [exchange.id],
    );
    if (current[0]?.status !== "processing" && (await reviewPartPaidDowngrade(client, exchange)))
      return "part-paid";
    if (normalizedStatus === "failed") {
      await client.query(
        `update ticket_exchanges
            set status = 'failed', error_message = 'The partial refund failed', updated_at = now()
          where id = $1 and status <> 'completed'
            and not exists (select 1 from ticket_exchange_refunds
                             where exchange_id = $1 and status in ('pending', 'succeeded'))`,
        [exchange.id],
      );
      return "open";
    }
    const remaining = await client.query<{ pending: string }>(
      `select count(*)::text as pending from ticket_exchange_refunds
        where exchange_id = $1 and status <> 'succeeded'`,
      [exchange.id],
    );
    if (Number(remaining.rows[0]?.pending ?? 0) > 0) return "open";
    return (await completeRefundedDowngrade(client, exchange)) ? "completed" : "review";
  });
  if (outcome === "completed") await sendConfirmation(exchange, origin);
  if (outcome === "review") await reportDowngradeReview(exchange);
  if (outcome === "part-paid") await reportPartPaidDowngrade(exchange);
  return true;
}

export async function findExchangeByPayment(paymentIntentId: string): Promise<ExchangeRow | null> {
  return queryOne<ExchangeRow>(`select * from ticket_exchanges where payment_ref = $1`, [
    paymentIntentId,
  ]);
}

async function setExchangeTicketValidity(input: {
  exchange: ExchangeRow;
  status: "valid" | "void";
  reference: string | null;
}): Promise<void> {
  await transaction(async (client) => {
    const changed = await client.query(
      `update tickets
          set status = $2, refund_ref = $3
        where id = $1 and status = $4`,
      [
        input.exchange.ticket_id,
        input.status,
        input.reference,
        input.status === "void" ? "valid" : "void",
      ],
    );
    // A ticket refunded another way keeps its own status, and so does its guest.
    if (!changed.rowCount) return;
    await client.query(
      `update event_participants set status = $2, updated_at = now()
        where ticket_id = $1`,
      [input.exchange.ticket_id, input.status === "valid" ? "active" : "void"],
    );
  });
}

/** A provider-side refund of an upgrade cannot leave the upgraded QR valid. */
export async function voidExchangePaymentRefund(
  paymentIntentId: string,
  reference: string,
): Promise<boolean> {
  const exchange = await findExchangeByPayment(paymentIntentId);
  if (!exchange || exchange.status !== "completed") return false;
  await setExchangeTicketValidity({ exchange, status: "void", reference });
  await query(
    `update ticket_exchanges
        set error_message = 'The upgrade payment was refunded outside the ticket exchange flow',
            updated_at = now()
      where id = $1`,
    [exchange.id],
  );
  return true;
}

export async function voidExchangePaymentDispute(
  paymentIntentId: string,
  disputeId: string,
): Promise<boolean> {
  const exchange = await findExchangeByPayment(paymentIntentId);
  if (!exchange || exchange.status !== "completed") return false;
  await setExchangeTicketValidity({ exchange, status: "void", reference: disputeId });
  await query(`update ticket_exchanges set dispute_ref = $2, updated_at = now() where id = $1`, [
    exchange.id,
    disputeId,
  ]);
  return true;
}

export async function restoreExchangePaymentDispute(
  paymentIntentId: string,
  disputeId: string,
): Promise<boolean> {
  const exchange = await queryOne<ExchangeRow>(
    `select * from ticket_exchanges where payment_ref = $1 and dispute_ref = $2`,
    [paymentIntentId, disputeId],
  );
  if (!exchange) return false;
  await setExchangeTicketValidity({ exchange, status: "valid", reference: null });
  await query(`update ticket_exchanges set dispute_ref = null, updated_at = now() where id = $1`, [
    exchange.id,
  ]);
  return true;
}

/** Additional Stripe payments collected when tickets were upgraded. */
export async function listOrderExchangePayments(
  orderId: string,
): Promise<Array<{ exchangeId: string; paymentIntentId: string }>> {
  const rows = await query<{ id: string; payment_ref: string }>(
    `select id, payment_ref from ticket_exchanges
      where order_id = $1 and status = 'completed'
        and amount_delta_minor > 0 and payment_ref is not null
      order by completed_at desc, created_at desc`,
    [orderId],
  );
  return rows.map((row) => ({ exchangeId: row.id, paymentIntentId: row.payment_ref }));
}

/** Stop an unpaid upgrade before its order is refunded. */
export async function cancelAwaitingOrderExchanges(orderId: string): Promise<TicketOpResult<void>> {
  const active = await query<ExchangeRow>(
    `select * from ticket_exchanges
      where order_id = $1 and status in ('processing', 'awaiting_payment', 'refund_pending')
      order by created_at`,
    [orderId],
  );
  if (active.some((exchange) => exchange.status !== "awaiting_payment")) {
    return {
      ok: false,
      status: 409,
      error: "A ticket change is processing. Wait for it to finish before refunding this order.",
    };
  }
  for (const exchange of active) {
    if (!exchange.checkout_ref || !(await expireCheckoutSession(exchange.checkout_ref))) {
      return {
        ok: false,
        status: 409,
        error:
          "A ticket upgrade may already be paid. Refresh the ticket before refunding this order.",
      };
    }
    await query(
      `update ticket_exchanges set status = 'cancelled', updated_at = now()
        where id = $1 and status = 'awaiting_payment'`,
      [exchange.id],
    );
  }
  return { ok: true, value: undefined };
}
