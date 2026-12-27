import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

process.env.AUTH_SECRET = "test-secret-value-long-enough-to-pass";

vi.mock(
  "@/lib/platform/stripe.server",
  async () => (await import("../helpers/stripe-ledger")).stripeModule,
);
vi.mock("@/lib/platform/redis.server", () => ({
  getRedis: () => null,
  getRedisRestConfig: () => null,
}));

import {
  handleStripeWebhookEvent,
  type StripeWebhookEvent,
} from "@/features/event-operations/stripe-webhook.server";
import { normaliseEventInput } from "@/features/events/events.server";
import { putEvent } from "@/features/events/store.server";
import { resolveCheckoutOutcome } from "@/features/tickets/checkout.server";
import { resolveTicketExchangeOutcome } from "@/features/tickets/exchange.server";
import { issueTickets } from "@/features/tickets/tickets.server";
import { query, transaction } from "@/lib/platform/postgres.server";
import { applySchema, closeDatabase, describeWithDatabase, truncateAll } from "../helpers/postgres";
import { stripeLedger } from "../helpers/stripe-ledger";

const SLUG = "late-payment-night";
const ORIGIN = "https://example.com";
const SESSION_ID = "cs_test_late_payment";
const PAYMENT = "pi_late_payment";
const EXCHANGE_ID = "tex_late_payment_abcdef";

async function seedEvent() {
  const event = normaliseEventInput({
    slug: SLUG,
    title: "Late Payment Night",
    status: "published",
    area: "East London",
    startsAt: new Date(Date.now() + 86_400_000).toISOString(),
    ticketTypes: [
      { id: "free", name: "Free", priceMinor: 0 },
      { id: "entry", name: "Entry", priceMinor: 2000 },
      { id: "vip", name: "VIP", priceMinor: 3000 },
    ].map((type) => ({ ...type, currency: "GBP", quantity: 20, perPersonLimit: 10 })),
  });
  if (!event.ok) throw new Error(event.error);
  await putEvent(event.value);
}

async function seedTickets(paid: boolean) {
  const issued = await issueTickets({
    eventSlug: SLUG,
    ticketTypeId: paid ? "entry" : "free",
    holderName: "Buyer",
    email: "buyer@example.com",
    quantity: 2,
    kind: paid ? "paid" : "free",
    ...(paid ? { paymentRef: "pi_purchase", amountPaidMinor: 2000, currency: "GBP" } : {}),
  });
  if (!issued.ok) throw new Error(issued.error);
  if (paid) stripeLedger.addPayment("pi_purchase", 4000);
  return issued.value.tickets;
}

/** A buyer has paid for an upgrade that is still waiting for its webhook. */
async function seedPaidUpgrade(ticketId: string, amountMinor: number, status = "awaiting_payment") {
  await query(
    `insert into ticket_exchanges
       (id,event_slug,order_id,ticket_id,from_ticket_type_id,to_ticket_type_id,actor_type,status,
        amount_delta_minor,currency,checkout_ref)
     select $2,event_slug,order_id,id,ticket_type_id,'vip','purchaser',$3,$4,'GBP',$5
       from tickets where id = $1`,
    [ticketId, EXCHANGE_ID, status, amountMinor, SESSION_ID],
  );
  payFor(amountMinor, { ticketExchangeId: EXCHANGE_ID, checkoutReference: EXCHANGE_ID });
}

function payFor(amountMinor: number, metadata: Record<string, string>) {
  stripeLedger.addPayment(PAYMENT, amountMinor);
  stripeLedger.addSession(SESSION_ID, {
    paid: true,
    status: "complete",
    paymentIntentId: PAYMENT,
    amountMinor,
    currency: "gbp",
    email: "buyer@example.com",
    metadata,
    disputed: false,
  });
}

function cancelEvent() {
  return query(`update events set status = 'cancelled' where slug = $1`, [SLUG]);
}

function deliver(type: string, object: unknown) {
  return handleStripeWebhookEvent({ type, data: { object } } as StripeWebhookEvent, ORIGIN);
}

const deliverPaid = () => deliver("checkout.session.completed", { id: SESSION_ID });

async function deliverRefunds() {
  const refund = stripeLedger.refunds(PAYMENT)[0]!;
  await deliver("charge.refunded", {
    payment_intent: PAYMENT,
    amount_refunded: stripeLedger.refundedMinor(PAYMENT),
    metadata: { checkoutReference: EXCHANGE_ID },
  });
  await deliver("refund.created", { ...refund, payment_intent: PAYMENT });
}

function ticketRows() {
  return query<{ ticket_type_id: string; status: string }>(
    `select ticket_type_id,status from tickets where event_slug = $1 order by issued_at,id`,
    [SLUG],
  );
}

describeWithDatabase("payment after an event is cancelled (postgres)", () => {
  beforeAll(applySchema);
  afterAll(closeDatabase);
  beforeEach(async () => {
    await truncateAll();
    stripeLedger.reset();
    await seedEvent();
  });

  describe("a ticket purchase", () => {
    beforeEach(async () => {
      await query(
        `insert into checkout_sessions
           (id,event_slug,ticket_type_id,quantity,holder_name,email,email_hash,amount_minor,
            currency,reference,status)
         values ($1,$2,'entry',1,'Buyer','buyer@example.com','hash',2000,'GBP',
                 'checkoutrequest123456','pending')`,
        [SESSION_ID, SLUG],
      );
      payFor(2000, { checkoutReference: "checkoutrequest123456" });
      await cancelEvent();
    });

    it("is refunded once and issues no ticket", async () => {
      await deliverPaid();
      await deliverPaid();
      expect(await ticketRows()).toEqual([]);
      expect(stripeLedger.refunds(PAYMENT)).toHaveLength(1);
      expect(stripeLedger.refundedMinor(PAYMENT)).toBe(2000);
      expect(await resolveCheckoutOutcome(SESSION_ID, ORIGIN)).toEqual({
        state: "problem",
        message: expect.stringContaining("event was cancelled"),
      });
    });

    it("asks the provider to retry until the refund goes through", async () => {
      stripeLedger.next("unreachable");
      await expect(deliverPaid()).rejects.toThrow();
      await deliverPaid();
      expect(await ticketRows()).toEqual([]);
      expect(stripeLedger.refundedMinor(PAYMENT)).toBe(2000);
    });
  });

  describe("a ticket upgrade", () => {
    for (const order of ["free", "paid", "partly checked-in"] as const) {
      it(`is refunded once and leaves a ${order} order unchanged`, async () => {
        const tickets = await seedTickets(order !== "free");
        if (order === "partly checked-in") {
          await query(`update tickets set redeemed_at = now() where id = $1`, [tickets[1]!.id]);
        }
        await seedPaidUpgrade(tickets[0]!.id, order === "free" ? 3000 : 1000);
        await cancelEvent();
        const before = await ticketRows();
        await deliverPaid();
        await deliverPaid();
        await deliverRefunds();
        expect(stripeLedger.refunds(PAYMENT)).toHaveLength(1);
        expect(stripeLedger.refundedMinor(PAYMENT)).toBe(order === "free" ? 3000 : 1000);
        expect(await ticketRows()).toEqual(before);
        expect(
          await resolveTicketExchangeOutcome({
            exchangeId: EXCHANGE_ID,
            sessionId: SESSION_ID,
            origin: ORIGIN,
          }),
        ).toEqual({ state: "refunded", message: expect.stringContaining("event was cancelled") });
      });
    }

    for (const status of ["cancelled", "expired"]) {
      it(`is refunded when the change was already ${status}`, async () => {
        const [ticket] = await seedTickets(true);
        await seedPaidUpgrade(ticket!.id, 1000, status);
        await deliverPaid();
        expect(stripeLedger.refundedMinor(PAYMENT)).toBe(1000);
        expect((await ticketRows()).map((row) => row.ticket_type_id)).toEqual(["entry", "entry"]);
      });
    }

    for (const change of ["refunded", "void", "vip"] as const) {
      it(`is refunded once when its ticket became ${change} first`, async () => {
        const [ticket] = await seedTickets(true);
        await seedPaidUpgrade(ticket!.id, 1000);
        await query(
          change === "vip"
            ? `update tickets set ticket_type_id = $2 where id = $1`
            : `update tickets set status = $2 where id = $1`,
          [ticket!.id, change],
        );
        const before = await ticketRows();
        await deliverPaid();
        await deliverPaid();
        await deliverRefunds();
        expect(stripeLedger.refunds(PAYMENT)).toHaveLength(1);
        expect(stripeLedger.refundedMinor(PAYMENT)).toBe(1000);
        expect(await ticketRows()).toEqual(before);
        expect(await query(`select status,error_message from ticket_exchanges`)).toEqual([
          { status: "cancelled", error_message: expect.stringContaining("is on its way back") },
        ]);
      });
    }

    it("asks the provider to retry until the refund goes through", async () => {
      const [ticket] = await seedTickets(true);
      await seedPaidUpgrade(ticket!.id, 1000);
      await cancelEvent();
      stripeLedger.next("unreachable");
      await expect(deliverPaid()).rejects.toThrow();
      await deliverPaid();
      expect(stripeLedger.refundedMinor(PAYMENT)).toBe(1000);
    });

    it("waits for the ticket before it takes the event", async () => {
      const [ticket] = await seedTickets(true);
      await seedPaidUpgrade(ticket!.id, 1000);
      let upgrade: Promise<void> | undefined;
      // Starting another change holds the ticket and then asks for the event.
      await transaction(async (client) => {
        await client.query(`select 1 from tickets where id = $1 for update`, [ticket!.id]);
        upgrade = deliverPaid();
        upgrade.catch(() => undefined);
        await vi.waitFor(async () => {
          const [waiting] = await query<{ count: number }>(
            `select count(*)::int as count from pg_locks where not granted`,
          );
          expect(waiting!.count).toBeGreaterThan(0);
        });
        await client.query(`select 1 from events where slug = $1 for update nowait`, [SLUG]);
      });
      await upgrade;
      expect((await ticketRows()).map((row) => row.ticket_type_id)).toContain("vip");
    });

    it("still completes while the event is going ahead", async () => {
      const [ticket] = await seedTickets(true);
      await seedPaidUpgrade(ticket!.id, 1000);
      await deliverPaid();
      expect(stripeLedger.refundedMinor(PAYMENT)).toBe(0);
      expect((await ticketRows()).map((row) => row.ticket_type_id).sort()).toEqual([
        "entry",
        "vip",
      ]);
    });
  });

  it("does not issue any kind of ticket for a cancelled event", async () => {
    await cancelEvent();
    expect(
      await issueTickets({
        eventSlug: SLUG,
        ticketTypeId: "free",
        holderName: "Guest",
        quantity: 1,
        kind: "comp",
        bypassSalesWindow: true,
        bypassCapacity: true,
      }),
    ).toEqual({ ok: false, status: 409, error: "This event has been cancelled" });
  });
});
