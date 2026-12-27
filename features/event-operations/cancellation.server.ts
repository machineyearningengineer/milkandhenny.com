import { createHash, randomUUID } from "node:crypto";

import { emitDomainEvent } from "@/features/attendee-operations/notifications.server";
import { cancelCommunication } from "@/features/communications/communications.server";
import { orderIsRefunded, refundOrder } from "@/features/tickets/checkout.server";
import type { TicketOpResult } from "@/features/tickets/tickets.server";
import { sendEmail } from "@/lib/platform/email.server";
import { log } from "@/lib/platform/logger.server";
import { currentOperationSignal } from "@/lib/platform/operation-context.server";
import {
  DatabaseUnavailableError,
  getPool,
  query,
  transaction,
} from "@/lib/platform/postgres.server";
import { buildAppUrl } from "@/lib/shared/app-url";
import { designsByTicket } from "@/features/invitation/store.server";
import { INVITATION_EVENT_SLUG, type InvitationDesign } from "@/features/invitation/types";
import { renderEventFrame } from "@/features/invitation/email-frame.server";
import { escapeEmailHtml } from "@/lib/shared/email-design";

export type EventCancellationResult = {
  orders: number;
  refundedOrders: number;
  failedOrders: number;
  voidedComplimentaryTickets: number;
  holderEmailsQueued: number;
};

/** Whether this update begins cancellation rather than editing one already completed. */
export async function eventCancellationPending(
  eventSlug: string,
  requestedStatus: unknown,
): Promise<boolean> {
  if (requestedStatus !== "cancelled") return false;
  const rows = await query<{ status: string; completed: boolean }>(
    `select event.status,
            exists (
              select 1 from attendee_operations_audit_events audit
               where audit.event_slug = event.slug
                 and audit.action = 'event.cancellation.completed'
            ) as completed
       from events event where event.slug = $1`,
    [eventSlug],
  );
  return Boolean(rows[0] && (rows[0].status !== "cancelled" || !rows[0].completed));
}

type PaidOrder = { order_id: string; ticket_id: string };

/** An order can begin free and still hold money from a later upgrade. */
const UPGRADE_PAID = `exists (
  select 1 from ticket_exchanges exchange
   where exchange.order_id = tickets.order_id and exchange.status = 'completed'
     and exchange.amount_delta_minor > 0 and exchange.payment_ref is not null
)`;

function listPaidOrders(eventSlug: string): Promise<PaidOrder[]> {
  return query<PaidOrder>(
    `select distinct on (order_id) order_id,id as ticket_id from tickets
      where event_slug = $1 and (payment_ref is not null or ${UPGRADE_PAID})
      order by order_id,parent_ticket_id nulls first,issued_at,id`,
    [eventSlug],
  );
}

async function refundCancelledOrders(
  orders: PaidOrder[],
  input: { eventSlug: string; actorId: string; retryId?: string },
) {
  let refundedOrders = 0;
  let pendingOrders = 0;
  const failed: Array<{ orderId: string; error: string }> = [];
  for (const order of orders) {
    currentOperationSignal()?.throwIfAborted();
    try {
      if (input.retryId && (await orderIsRefunded(order.order_id))) continue;
      const result = await refundOrder({
        ticketId: order.ticket_id,
        reason: "admin",
        retryId: input.retryId,
      });
      if (result.ok) {
        refundedOrders += 1;
        if (result.value.state === "pending") pendingOrders += 1;
        continue;
      }
      failed.push({ orderId: order.order_id, error: result.error });
    } catch (error) {
      log.error("events.cancellation", "Order refund threw", { orderId: order.order_id }, error);
      failed.push({ orderId: order.order_id, error: "The refund could not be checked" });
    }
    const attempt = input.retryId ? `:${input.retryId}` : "";
    await emitDomainEvent({
      kind: "event.cancellation_refund_failed",
      deduplicationKey: `event-cancellation:${input.eventSlug}:order:${order.order_id}:refund-failed${attempt}`,
      actorType: "system",
      actorId: input.actorId,
      eventSlug: input.eventSlug,
      entityRefs: { orderId: order.order_id, ticketId: order.ticket_id },
      severity: "critical",
      admin: {
        title: "Cancellation refund failed",
        body: `Order ${order.order_id} could not be refunded automatically and needs manual review.`,
        deepLink: `/admin?view=operations&event=${encodeURIComponent(input.eventSlug)}`,
        category: "event-cancellation-refund-failed",
        createCase: true,
      },
    }).catch((error: unknown) =>
      log.error(
        "events.cancellation",
        "Refund case not opened",
        { orderId: order.order_id },
        error,
      ),
    );
  }
  return { refundedOrders, pendingOrders, failed };
}

/**
 * Let one refund run at a time move an event's money. Resolves to null while
 * another run holds the event.
 */
async function withRefundRun<T>(eventSlug: string, run: () => Promise<T>): Promise<T | null> {
  const pool = getPool();
  if (!pool) throw new DatabaseUnavailableError();
  const client = await pool.connect();
  const onError = (error: Error) =>
    log.error("events.cancellation", "Refund run connection lost", { eventSlug }, error);
  client.on("error", onError);
  const key = [`event-refunds:${eventSlug}`];
  let discard = false;
  try {
    const { rows } = await client.query<{ held: boolean }>(
      `select pg_try_advisory_lock(hashtextextended($1,0)) as held`,
      key,
    );
    if (!rows[0]?.held) return null;
    try {
      return await run();
    } finally {
      await client
        .query(`select pg_advisory_unlock(hashtextextended($1,0))`, key)
        .catch(() => (discard = true));
    }
  } finally {
    client.off("error", onError);
    client.release(discard);
  }
}

const REFUNDS_RUNNING = "Refunds for this event are already running";

export type CancellationRefundRetryResult = {
  orders: number;
  refundedOrders: number;
  pendingOrders: number;
  failed: Array<{ orderId: string; error: string }>;
};

/**
 * Try again for the orders a cancellation could not refund.
 *
 * Deliberately separate from the cancellation workflow: it never repeats the
 * holder emails, and an order that can only be settled by hand stays in
 * `failed` without holding up the rest.
 */
export async function retryCancellationRefunds(input: {
  eventSlug: string;
  actorId: string;
  actorType: "root-owner" | "admin";
}): Promise<TicketOpResult<CancellationRefundRetryResult>> {
  const [event] = await query<{ status: string }>(`select status from events where slug = $1`, [
    input.eventSlug,
  ]);
  if (!event) return { ok: false, status: 404, error: "Event not found" };
  if (event.status !== "cancelled")
    return { ok: false, status: 409, error: "This event has not been cancelled" };

  const retryId = randomUUID();
  const audit = (action: string, state: object, affected: number) =>
    query(
      `insert into attendee_operations_audit_events
         (action,actor_type,actor_id,event_slug,entity_type,entity_id,before_state,after_state,
          reason,affected_count,correlation_id)
       values ($1,$2,$3,$4,'event',$4,
               '{"status":"cancelled"}'::jsonb,$5::jsonb,'Retry cancellation refunds',$6,$7)`,
      [
        action,
        input.actorType,
        input.actorId,
        input.eventSlug,
        JSON.stringify(state),
        affected,
        retryId,
      ],
    );
  const value = await withRefundRun(input.eventSlug, async () => {
    // Money can still be held for an order whose tickets all say refunded, so
    // every paid order is checked, the visibly unfinished ones first.
    const unfinished = await query<{ order_id: string }>(
      `select distinct order_id from tickets where event_slug = $1 and status <> 'refunded'`,
      [input.eventSlug],
    );
    const first = new Set(unfinished.map((row) => row.order_id));
    const paid = await listPaidOrders(input.eventSlug);
    const orders = [
      ...paid.filter((order) => first.has(order.order_id)),
      ...paid.filter((order) => !first.has(order.order_id)),
    ];
    await audit("event.cancellation.refunds-retry-started", {}, orders.length);
    const outcome = await refundCancelledOrders(orders, { ...input, retryId });
    const result = {
      orders: outcome.refundedOrders + outcome.failed.length,
      refundedOrders: outcome.refundedOrders - outcome.pendingOrders,
      pendingOrders: outcome.pendingOrders,
      failed: outcome.failed,
    };
    await audit(
      "event.cancellation.refunds-retried",
      {
        refundedOrders: result.refundedOrders,
        pendingOrders: result.pendingOrders,
        failedOrders: result.failed.length,
      },
      result.orders,
    );
    return result;
  });
  return value ? { ok: true, value } : { ok: false, status: 409, error: REFUNDS_RUNNING };
}

const REFUNDS_LINE = "Paid tickets are returned only to the purchaser’s original payment method.";

export async function runEventCancellation(input: {
  eventSlug: string;
  actorId: string;
  actorType: "root-owner" | "admin";
  reason: string;
  origin?: string;
}): Promise<EventCancellationResult> {
  if (!input.reason.trim()) throw new Error("An event cancellation reason is required");
  const appOrigin =
    input.origin?.trim() ||
    process.env.APP_BASE_URL?.trim() ||
    process.env.VITE_BASE_URL?.trim() ||
    "";
  const [eventRows, orders, holders] = await Promise.all([
    query<{ title: string; status: string }>(`select title,status from events where slug = $1`, [
      input.eventSlug,
    ]),
    listPaidOrders(input.eventSlug),
    query<{ ticket_id: string; email: string }>(
      `select ticket.id as ticket_id,
              coalesce(accepted.recipient_email,assigned.recipient_email,ticket.email) as email
         from tickets ticket
         left join lateral (
           select recipient_email from ticket_transfers
            where ticket_id = ticket.id and status = 'accepted'
            order by accepted_at desc limit 1
         ) accepted on true
         left join lateral (
           select recipient_email from ticket_assignments
            where ticket_id = ticket.id and status = 'claimed'
            order by claimed_at desc limit 1
         ) assigned on true
        where ticket.event_slug = $1 and ticket.status in ('valid','void')
          and coalesce(accepted.recipient_email,assigned.recipient_email,ticket.email) is not null`,
      [input.eventSlug],
    ),
  ]);
  // Everybody waiting for a yes finds out too. They have no ticket, so nothing is said about money.
  const waiting = await query<{ email: string; design: InvitationDesign }>(
    `select email, design from invitation_requests where event_slug = $1 and status = 'waiting'`,
    [input.eventSlug],
  );
  const event = eventRows[0];
  if (!event || event.status !== "cancelled")
    throw new Error("The event must be cancelled before its cancellation workflow runs");

  await transaction(async (client) => {
    const assignments = await client.query<{ action_link_id: string | null }>(
      `update ticket_assignments
          set status = 'cancelled',cancelled_at = now(),updated_at = now()
        where event_slug = $1 and status = 'pending'
        returning action_link_id`,
      [input.eventSlug],
    );
    const transfers = await client.query<{ action_link_id: string | null }>(
      `update ticket_transfers
          set status = 'invalidated',invalidated_at = now(),updated_at = now(),
              invalidation_reason = 'event-cancelled'
        where event_slug = $1 and status = 'pending'
        returning action_link_id`,
      [input.eventSlug],
    );
    const returns = await client.query<{ action_link_id: string | null }>(
      `update ticket_return_requests
          set status = 'cancelled',resolved_at = now(),updated_at = now(),
              resolution_reason = 'event-cancelled'
        where event_slug = $1 and status = 'awaiting-consent'
        returning action_link_id`,
      [input.eventSlug],
    );
    const linkIds = [...assignments.rows, ...transfers.rows, ...returns.rows]
      .map(({ action_link_id }) => action_link_id)
      .filter((id): id is string => Boolean(id));
    if (linkIds.length > 0) {
      await client.query(
        `update attendee_action_links
            set revoked_at = coalesce(revoked_at, now()),
                revoke_reason = coalesce(revoke_reason, 'event-cancelled')
          where id = any($1::text[]) and consumed_at is null`,
        [linkIds],
      );
    }
  });

  const refunded = await withRefundRun(input.eventSlug, () => refundCancelledOrders(orders, input));
  if (!refunded) throw new Error(REFUNDS_RUNNING);
  const { refundedOrders, failed } = refunded;
  const failedOrders = failed.length;

  const voidedComplimentaryTickets = await transaction(async (client) => {
    const voided = await client.query<{ id: string }>(
      `update tickets set status = 'void'
        where event_slug = $1 and payment_ref is null and status = 'valid'
          and not ${UPGRADE_PAID}
        returning id`,
      [input.eventSlug],
    );
    if (voided.rows.length) {
      await client.query(
        `update event_participants set status = 'void',updated_at = now()
          where ticket_id = any($1::text[]) and status = 'active'`,
        [voided.rows.map((row) => row.id)],
      );
    }
    return voided.rows.length;
  });

  // Anything written for later was about a night that isn't happening.
  const later = await query<{ id: string }>(
    `select id from communication_messages
      where event_slug = $1 and status = 'scheduled' and scheduled_at > now()`,
    [input.eventSlug],
  );
  for (const message of later) await cancelCommunication(message.id);

  let holderEmailsQueued = 0;
  if (appOrigin) {
    const eventUrl = buildAppUrl(appOrigin, `/events/${encodeURIComponent(input.eventSlug)}`);
    const designs =
      input.eventSlug === INVITATION_EVENT_SLUG ? await designsByTicket(input.eventSlug) : null;
    const people = new Map<string, { hasTicket: boolean; design?: InvitationDesign }>([
      ...waiting.map(
        ({ email, design }) => [email.toLowerCase(), { hasTicket: false, design }] as const,
      ),
      ...holders.map(
        (holder) =>
          [
            holder.email.toLowerCase(),
            { hasTicket: true, design: designs?.get(holder.ticket_id) },
          ] as const,
      ),
    ]);
    for (const [email, { hasTicket, design }] of people) {
      const delivery = await sendEmail(
        {
          channel: "communications",
          to: email,
          subject: `${event.title} has been cancelled`,
          text: `${event.title} has been cancelled.\n\n${input.reason.trim()}\n\n${hasTicket ? `${REFUNDS_LINE} ` : ""}See the event page for the latest information: ${eventUrl}\n\n— milk & henny`,
          html: renderEventFrame(
            {
              origin: appOrigin,
              label: "event update",
              title: `${event.title} has been cancelled`,
              contentHtml: `<p style="margin:0">${escapeEmailHtml(input.reason.trim())}</p>${hasTicket ? `<p style="margin:18px 0 0">${REFUNDS_LINE}</p>` : ""}`,
              action: { label: "view event update", url: eventUrl },
            },
            design,
          ),
        },
        {
          idempotencyKey: `event-cancelled:${input.eventSlug}:holder:${createHash("sha256").update(email).digest("hex")}`,
          kind: "event-broadcast",
          source: "admin",
          context: { eventSlug: input.eventSlug },
        },
      );
      if (delivery.ok) holderEmailsQueued += 1;
    }
  }

  await query(
    `insert into attendee_operations_audit_events
       (action,actor_type,actor_id,event_slug,entity_type,entity_id,before_state,after_state,
        reason,affected_count,correlation_id)
     values ('event.cancellation.completed',$1,$2,$3,'event',$3,
             '{"status":"not-cancelled"}'::jsonb,$4::jsonb,$5,$6,$7)`,
    [
      input.actorType,
      input.actorId,
      input.eventSlug,
      JSON.stringify({
        status: "cancelled",
        refundedOrders,
        failedOrders,
        voidedComplimentaryTickets,
        holderEmailsQueued,
      }),
      input.reason.trim(),
      holders.length + waiting.length,
      randomUUID(),
    ],
  );
  await emitDomainEvent({
    kind: "event.cancelled",
    deduplicationKey: `event:${input.eventSlug}:cancelled`,
    actorType: input.actorType,
    actorId: input.actorId,
    eventSlug: input.eventSlug,
    entityRefs: { eventSlug: input.eventSlug },
    payload: { refundedOrders, failedOrders, holderEmailsQueued },
  });
  return {
    orders: orders.length,
    refundedOrders,
    failedOrders,
    voidedComplimentaryTickets,
    holderEmailsQueued,
  };
}
