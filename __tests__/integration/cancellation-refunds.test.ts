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
  retryCancellationRefunds,
  runEventCancellation,
} from "@/features/event-operations/cancellation.server";
import {
  handleStripeWebhookEvent,
  type StripeWebhookEvent,
} from "@/features/event-operations/stripe-webhook.server";
import { normaliseEventInput } from "@/features/events/events.server";
import { putEvent } from "@/features/events/store.server";
import { issueTickets } from "@/features/tickets/tickets.server";
import { query } from "@/lib/platform/postgres.server";
import { applySchema, closeDatabase, describeWithDatabase, truncateAll } from "../helpers/postgres";
import { stripeLedger, stripeModule } from "../helpers/stripe-ledger";

const SLUG = "called-off-night";

async function seedEvent() {
  const event = normaliseEventInput({
    slug: SLUG,
    title: "Called Off Night",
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

async function seedPaidOrder(payment: string) {
  const issued = await issueTickets({
    eventSlug: SLUG,
    ticketTypeId: "entry",
    holderName: "Buyer",
    email: `${payment.replaceAll("_", "-")}@example.com`,
    quantity: 2,
    kind: "paid",
    paymentRef: payment,
    amountPaidMinor: 2000,
    currency: "GBP",
  });
  if (!issued.ok) throw new Error(issued.error);
  stripeLedger.addPayment(payment, 4000);
  return issued.value.tickets;
}

/** Two free tickets, one of which was later upgraded for money. */
async function seedUpgradedFreeOrder(payment = "pi_upgrade") {
  const issued = await issueTickets({
    eventSlug: SLUG,
    ticketTypeId: "free",
    holderName: "Guest",
    email: "guest@example.com",
    quantity: 2,
    kind: "free",
  });
  if (!issued.ok) throw new Error(issued.error);
  const [ticket] = issued.value.tickets;
  await query(
    `insert into ticket_exchanges
       (id,event_slug,order_id,ticket_id,from_ticket_type_id,to_ticket_type_id,actor_type,status,
        amount_delta_minor,currency,payment_ref,completed_at)
     values ('tex_free_upgrade_abcdef',$1,$2,$3,'free','vip','purchaser','completed',3000,'GBP',$4,now())`,
    [SLUG, ticket!.orderId, ticket!.id, payment],
  );
  await query(
    `update tickets set ticket_type_id='vip',amount_paid_minor=3000,currency='GBP' where id=$1`,
    [ticket!.id],
  );
  stripeLedger.addPayment(payment, 3000);
}

/** Two £20 tickets, one of which was later moved to £30 with its own payment. */
async function seedUpgradedPaidOrder() {
  const [ticket] = await seedPaidOrder("pi_first");
  await query(
    `insert into ticket_exchanges
       (id,event_slug,order_id,ticket_id,from_ticket_type_id,to_ticket_type_id,actor_type,status,
        amount_delta_minor,currency,payment_ref,completed_at)
     values ('tex_paid_upgrade_abcdef',$1,$2,$3,'entry','vip','purchaser','completed',1000,'GBP',
             'pi_upgrade',now())`,
    [SLUG, ticket!.orderId, ticket!.id],
  );
  await query(`update tickets set ticket_type_id='vip',amount_paid_minor=3000 where id=$1`, [
    ticket!.id,
  ]);
  stripeLedger.addPayment("pi_upgrade", 1000);
}

async function cancelEvent() {
  await query(`update events set status = 'cancelled' where slug = $1`, [SLUG]);
  return runEventCancellation({
    eventSlug: SLUG,
    actorId: "admin-test",
    actorType: "admin",
    reason: "Venue unavailable",
  });
}

const retry = () =>
  retryCancellationRefunds({ eventSlug: SLUG, actorId: "admin-test", actorType: "admin" });

async function statuses() {
  const rows = await query<{ status: string }>(
    `select status from tickets where event_slug = $1 order by issued_at,id`,
    [SLUG],
  );
  return rows.map((row) => row.status);
}

function settle(payment: string, status = "succeeded") {
  const refund = stripeLedger.refunds(payment)[0]!;
  refund.status = status;
  return handleStripeWebhookEvent(
    {
      type: "refund.updated",
      data: { object: { ...refund, payment_intent: payment } },
    } as unknown as StripeWebhookEvent,
    "https://example.com",
  );
}

function chargeRefunded(payment: string) {
  return handleStripeWebhookEvent(
    {
      type: "charge.refunded",
      data: {
        object: {
          payment_intent: payment,
          amount_refunded: stripeLedger.reportedRefundedMinor(payment),
          metadata: {},
        },
      },
    } as unknown as StripeWebhookEvent,
    "https://example.com",
  );
}

async function openCases() {
  const [row] = await query<{ count: number }>(
    `select count(*)::int as count from admin_attention_cases`,
  );
  return row!.count;
}

async function audits(action: string) {
  const [row] = await query<{ count: number }>(
    `select count(*)::int as count from attendee_operations_audit_events where action = $1`,
    [action],
  );
  return row!.count;
}

describeWithDatabase("refunds for a cancelled event (postgres)", () => {
  beforeAll(applySchema);
  afterAll(closeDatabase);
  beforeEach(async () => {
    await truncateAll();
    stripeLedger.reset();
    await seedEvent();
  });

  it("returns an upgrade payment on an order that began free", async () => {
    await seedUpgradedFreeOrder();
    expect(await cancelEvent()).toMatchObject({ orders: 1, refundedOrders: 1, failedOrders: 0 });
    expect(stripeLedger.refundedMinor("pi_upgrade")).toBe(3000);
    expect(await statuses()).toEqual(["refunded", "refunded"]);
  });

  it("settles that order when its pending refund completes", async () => {
    await seedUpgradedFreeOrder();
    stripeLedger.next("pending");
    await cancelEvent();
    expect(await statuses()).toEqual(["void", "void"]);
    await settle("pi_upgrade");
    expect(await statuses()).toEqual(["refunded", "refunded"]);
  });

  it("still voids free orders without a payment", async () => {
    const issued = await issueTickets({
      eventSlug: SLUG,
      ticketTypeId: "free",
      holderName: "Guest",
      quantity: 1,
      kind: "free",
    });
    expect(issued.ok).toBe(true);
    expect(await cancelEvent()).toMatchObject({ orders: 0, voidedComplimentaryTickets: 1 });
    expect(await retry()).toMatchObject({ ok: true, value: { orders: 0 } });
    expect(await statuses()).toEqual(["void"]);
  });

  it("keeps an unrefunded upgrade order out of the complimentary void", async () => {
    await seedUpgradedFreeOrder();
    stripeLedger.next("declined");
    expect(await cancelEvent()).toMatchObject({ failedOrders: 1, voidedComplimentaryTickets: 0 });
    expect(await retry()).toMatchObject({ ok: true, value: { refundedOrders: 1 } });
    expect(await statuses()).toEqual(["refunded", "refunded"]);
  });

  for (const behaviour of ["declined", "unreachable", "timed-out"] as const) {
    it(`retries only the order whose refund was ${behaviour}`, async () => {
      await seedPaidOrder("pi_first");
      await seedPaidOrder("pi_second");
      stripeLedger.next(behaviour);
      expect(await cancelEvent()).toMatchObject({ refundedOrders: 1, failedOrders: 1 });

      expect(await retry()).toEqual({
        ok: true,
        value: { orders: 1, refundedOrders: 1, pendingOrders: 0, failed: [] },
      });
      expect(stripeLedger.refundedMinor("pi_first")).toBe(4000);
      expect(stripeLedger.refundedMinor("pi_second")).toBe(4000);
      expect(await statuses()).toEqual(["refunded", "refunded", "refunded", "refunded"]);

      expect(await retry()).toMatchObject({ ok: true, value: { orders: 0 } });
      expect(await audits("event.cancellation.completed")).toBe(1);
    });
  }

  it("does not refund a pending refund again", async () => {
    await seedPaidOrder("pi_first");
    stripeLedger.next("pending");
    await cancelEvent();
    expect(await retry()).toMatchObject({
      ok: true,
      value: { orders: 1, refundedOrders: 0, pendingOrders: 1, failed: [] },
    });
    expect(stripeLedger.refunds("pi_first")).toHaveLength(1);
    expect(await statuses()).toEqual(["void", "void"]);
  });

  for (const counted of [true, false]) {
    describe(`when the provider ${counted ? "still counts" : "drops"} a failed refund from its total`, () => {
      beforeEach(() => stripeLedger.countFailedRefunds(counted));

      it("reports an order whose pending refund later failed", async () => {
        const [ticket] = await seedPaidOrder("pi_first");
        stripeLedger.next("pending");
        await cancelEvent();
        await settle("pi_first", "failed");
        expect(await openCases()).toBe(1);
        expect(await retry()).toMatchObject({
          ok: true,
          value: {
            refundedOrders: 0,
            failed: [
              { orderId: ticket!.orderId, error: expect.stringContaining("earlier refund") },
            ],
          },
        });
        expect(stripeLedger.refunds("pi_first")).toHaveLength(1);
        expect(await statuses()).toEqual(["void", "void"]);
      });

      it("keeps an order open until its upgrade payment is returned too", async () => {
        await seedUpgradedPaidOrder();
        stripeLedger.next("pending", "succeeded");
        await cancelEvent();
        await chargeRefunded("pi_first");
        await settle("pi_first");
        expect(await statuses()).toEqual(["void", "void"]);
        await settle("pi_upgrade", "failed");
        await settle("pi_first");
        expect(await statuses()).toEqual(["void", "void"]);
        expect(await retry()).toMatchObject({
          ok: true,
          value: { orders: 1, refundedOrders: 0, failed: [{ orderId: expect.any(String) }] },
        });
        expect(stripeLedger.refunds("pi_upgrade")).toHaveLength(1);
      });

      it("reopens a refunded order when one of its refunds later fails", async () => {
        await seedUpgradedPaidOrder();
        await cancelEvent();
        expect(await statuses()).toEqual(["refunded", "refunded"]);
        await settle("pi_upgrade", "failed");
        expect(await statuses()).toEqual(["void", "void"]);
        expect(await openCases()).toBe(1);
        expect(await retry()).toMatchObject({ ok: true, value: { failed: [{}] } });
      });
    });
  }

  it("settles a two-payment order when its last refund completes", async () => {
    await seedUpgradedPaidOrder();
    stripeLedger.next("pending", "pending");
    await cancelEvent();
    await settle("pi_first");
    await chargeRefunded("pi_first");
    expect(await statuses()).toEqual(["void", "void"]);
    await settle("pi_upgrade");
    expect(await statuses()).toEqual(["refunded", "refunded"]);
  });

  it("returns an upgrade payment left behind by a refund of the purchase", async () => {
    await seedUpgradedPaidOrder();
    stripeLedger.createRefund("pi_first", 4000);
    await chargeRefunded("pi_first");
    expect(await statuses()).toEqual(["refunded", "refunded"]);
    stripeLedger.next("unreachable");
    expect(await cancelEvent()).toMatchObject({ failedOrders: 1 });
    expect(await retry()).toMatchObject({ ok: true, value: { orders: 1, refundedOrders: 1 } });
    expect(stripeLedger.refundedMinor("pi_upgrade")).toBe(1000);
    expect(await retry()).toMatchObject({ ok: true, value: { orders: 0 } });
  });

  it("carries on when one order throws", async () => {
    await seedPaidOrder("pi_first");
    await seedPaidOrder("pi_second");
    stripeLedger.next("declined", "declined");
    await cancelEvent();
    stripeModule.retrievePaymentBalance.mockRejectedValueOnce(new Error("connection reset"));
    expect(await retry()).toMatchObject({
      ok: true,
      value: { orders: 2, refundedOrders: 1, failed: [{ orderId: expect.any(String) }] },
    });
  });

  it("opens a new case each time an order fails again", async () => {
    await seedPaidOrder("pi_first");
    stripeLedger.next("declined", "declined");
    await cancelEvent();
    expect(await openCases()).toBe(1);
    await retry();
    expect(await openCases()).toBe(2);
  });

  it("runs one retry at a time and records it before any money moves", async () => {
    await seedPaidOrder("pi_first");
    stripeLedger.next("declined");
    await cancelEvent();
    let during: unknown;
    let started = 0;
    stripeLedger.beforeReply(async () => {
      started = await audits("event.cancellation.refunds-retry-started");
      during = await retry();
    });
    expect(await retry()).toMatchObject({ ok: true, value: { refundedOrders: 1 } });
    expect(during).toMatchObject({ ok: false, status: 409 });
    expect(started).toBe(1);
    expect(stripeLedger.refunds("pi_first")).toHaveLength(1);
    stripeLedger.beforeReply(null);
    expect(await retry()).toMatchObject({ ok: true, value: { orders: 0 } });
  });

  it("keeps reporting an order that has checked in", async () => {
    const [ticket] = await seedPaidOrder("pi_first");
    await query(`update tickets set redeemed_at = now() where id = $1`, [ticket!.id]);
    expect(await cancelEvent()).toMatchObject({ failedOrders: 1 });
    expect(await retry()).toMatchObject({
      ok: true,
      value: {
        orders: 1,
        refundedOrders: 0,
        failed: [{ orderId: ticket!.orderId, error: expect.stringContaining("checked in") }],
      },
    });
    expect(stripeLedger.refunds("pi_first")).toHaveLength(0);
  });

  it("refuses to refund an event that is going ahead", async () => {
    await seedPaidOrder("pi_first");
    expect(await retry()).toMatchObject({ ok: false, status: 409 });
    expect(stripeLedger.refunds("pi_first")).toHaveLength(0);
  });
});
