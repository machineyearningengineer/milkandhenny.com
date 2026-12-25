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
import { refundTicket } from "@/features/tickets/checkout.server";
import { beginTicketExchange } from "@/features/tickets/exchange.server";
import { issueTickets } from "@/features/tickets/tickets.server";
import { query } from "@/lib/platform/postgres.server";
import { applySchema, closeDatabase, describeWithDatabase, truncateAll } from "../helpers/postgres";
import { stripeLedger } from "../helpers/stripe-ledger";

const PURCHASE = "pi_purchase";
const UPGRADE = "pi_upgrade";
const ORIGIN = "https://example.com";

/** Three £20 tickets on one £60 payment, in the order a refund walk visits them. */
async function seedOrder(quantity = 3) {
  const event = normaliseEventInput({
    slug: "refund-night",
    title: "Refund Night",
    status: "published",
    area: "East London",
    startsAt: new Date(Date.now() + 86_400_000).toISOString(),
    ticketTypes: [
      { id: "early", name: "Early", priceMinor: 1000 },
      { id: "entry", name: "Entry", priceMinor: 2000 },
      { id: "vip", name: "VIP", priceMinor: 3000 },
    ].map((type) => ({ ...type, currency: "GBP", quantity: 20, perPersonLimit: 10 })),
  });
  if (!event.ok) throw new Error(event.error);
  await putEvent(event.value);
  const issued = await issueTickets({
    eventSlug: "refund-night",
    ticketTypeId: "entry",
    holderName: "Buyer",
    email: "buyer@example.com",
    quantity,
    kind: "paid",
    paymentRef: PURCHASE,
    amountPaidMinor: 2000,
    currency: "GBP",
  });
  if (!issued.ok) throw new Error(issued.error);
  stripeLedger.addPayment(PURCHASE, 2000 * quantity);
  const rows = await query<{ id: string }>(
    `select id from tickets where payment_ref = $1 order by issued_at, id`,
    [PURCHASE],
  );
  return rows.map((row) => row.id);
}

/** Move a £20 ticket to £30 with a separate £10 payment. */
async function completeUpgrade(ticketId: string) {
  stripeLedger.addPayment(UPGRADE, 1000);
  await query(
    `insert into ticket_exchanges
       (id,event_slug,order_id,ticket_id,from_ticket_type_id,to_ticket_type_id,actor_type,status,
        amount_delta_minor,currency,payment_ref,completed_at)
     select 'tex_upgrade_abcdefghij','refund-night',order_id,id,'entry','vip','purchaser','completed',
            1000,'GBP',$2,now() from tickets where id = $1`,
    [ticketId, UPGRADE],
  );
  await query(`update tickets set ticket_type_id='vip',amount_paid_minor=3000 where id=$1`, [
    ticketId,
  ]);
}

/** Move a £20 ticket down to the £10 type, as its purchaser would. */
async function downgrade(ticketId: string) {
  const managers = await query<{ reference: string }>(
    `select coalesce(access_reference,id) as reference from tickets
      where payment_ref = $1 and parent_ticket_id is null`,
    [PURCHASE],
  );
  return beginTicketExchange({
    managerTicketId: managers[0]!.reference,
    ticketId,
    targetTicketTypeId: "early",
    actorType: "purchaser",
    origin: ORIGIN,
  });
}

async function statuses(ids: string[]) {
  const rows = await query<{ id: string; status: string }>(
    `select id,status from tickets where id = any($1::text[])`,
    [ids],
  );
  return ids.map((id) => rows.find((row) => row.id === id)?.status);
}

async function participantStatus(ticketId: string) {
  const rows = await query<{ status: string }>(
    `select status from event_participants where ticket_id = $1`,
    [ticketId],
  );
  return rows[0]?.status;
}

async function allocationStates(ticketId: string) {
  const rows = await query<{ state: string }>(
    `select state from ticket_refund_allocations where ticket_id = $1 order by created_at,id`,
    [ticketId],
  );
  return rows.map((row) => row.state);
}

async function refundCases() {
  const rows = await query<{ count: number }>(
    `select count(*)::int as count from admin_attention_cases where category = 'refund-failed'`,
  );
  return rows[0]?.count;
}

function deliver(type: string, object: unknown) {
  return handleStripeWebhookEvent({ type, data: { object } } as StripeWebhookEvent, ORIGIN);
}

function chargeRefunded(paymentIntentId: string) {
  return deliver("charge.refunded", {
    payment_intent: paymentIntentId,
    amount_refunded: stripeLedger.refundedMinor(paymentIntentId),
    metadata: {},
  });
}

type LedgerRefund = ReturnType<typeof stripeLedger.createRefund>;

function refundEvent(
  type: "refund.created" | "refund.updated" | "refund.failed",
  paymentIntentId: string,
  refund: LedgerRefund,
  status = refund.status,
) {
  return deliver(type, {
    id: refund.id,
    status,
    payment_intent: paymentIntentId,
    metadata: refund.metadata,
  });
}

describeWithDatabase("refund attribution (postgres)", () => {
  beforeAll(applySchema);
  afterAll(closeDatabase);
  beforeEach(async () => {
    await truncateAll();
    stripeLedger.reset();
  });

  describe("a refund of one ticket in a group order", () => {
    for (const first of ["charge", "refund"] as const) {
      it(`cancels only that ticket when the ${first} event arrives first`, async () => {
        const ids = await seedOrder();
        expect(await refundTicket({ ticketId: ids[2]!, reason: "admin" })).toMatchObject({
          ok: true,
        });
        const refund = stripeLedger.refunds(PURCHASE)[0]!;
        const events = [
          () => chargeRefunded(PURCHASE),
          () => refundEvent("refund.created", PURCHASE, refund),
        ];
        if (first === "refund") events.reverse();
        for (const send of [...events, ...events]) await send();
        expect(await statuses(ids)).toEqual(["valid", "valid", "refunded"]);
      });
    }

    it("still matches a later provider-side refund to the remaining tickets", async () => {
      const ids = await seedOrder();
      await refundTicket({ ticketId: ids[0]!, reason: "admin" });
      stripeLedger.createRefund(PURCHASE, 2000);
      await chargeRefunded(PURCHASE);
      await chargeRefunded(PURCHASE);
      expect(await statuses(ids)).toEqual(["refunded", "refunded", "valid"]);
    });

    it("ignores a refund that never reached the provider", async () => {
      const ids = await seedOrder();
      await query(`update tickets set status = 'void' where id = $1`, [ids[0]]);
      await query(
        `insert into ticket_refund_allocations
           (id,request_id,ticket_id,event_slug,payment_ref,amount_minor,currency,initiated_by_type)
         values ('refund_stuck','refundreq_stuck',$1,'refund-night',$2,2000,'GBP','admin')`,
        [ids[0], PURCHASE],
      );
      stripeLedger.createRefund(PURCHASE, 2000);
      await chargeRefunded(PURCHASE);
      expect(await statuses(ids)).toEqual(["void", "refunded", "valid"]);
    });
  });

  describe("a provider result that disagrees with ours", () => {
    it("settles the refund when the provider succeeded but the response was lost", async () => {
      const ids = await seedOrder();
      stripeLedger.next("timed-out");
      expect((await refundTicket({ ticketId: ids[2]!, reason: "admin" })).ok).toBe(false);
      const refund = stripeLedger.refunds(PURCHASE)[0]!;
      await chargeRefunded(PURCHASE);
      await refundEvent("refund.created", PURCHASE, refund);
      await refundEvent("refund.updated", PURCHASE, refund);
      expect(await statuses(ids)).toEqual(["valid", "valid", "refunded"]);
      expect(await participantStatus(ids[2]!)).toBe("refunded");
      expect(await allocationStates(ids[2]!)).toEqual(["succeeded"]);
    });

    it("leaves a ticket that never reached the provider usable and refundable", async () => {
      const ids = await seedOrder();
      stripeLedger.next("unreachable");
      expect((await refundTicket({ ticketId: ids[1]!, reason: "admin" })).ok).toBe(false);
      expect(await statuses(ids)).toEqual(["valid", "valid", "valid"]);
      expect((await refundTicket({ ticketId: ids[1]!, reason: "admin" })).ok).toBe(true);
      expect(await statuses(ids)).toEqual(["valid", "refunded", "valid"]);
    });

    it("keeps the webhook's result when our own failure is recorded late", async () => {
      const ids = await seedOrder();
      stripeLedger.next("timed-out");
      stripeLedger.beforeReply((refund) => refundEvent("refund.created", PURCHASE, refund));
      expect(await refundTicket({ ticketId: ids[0]!, reason: "admin" })).toMatchObject({
        ok: true,
        value: { state: "succeeded" },
      });
      expect(await statuses(ids)).toEqual(["refunded", "valid", "valid"]);
      expect(await allocationStates(ids[0]!)).toEqual(["succeeded"]);
      expect(await refundCases()).toBe(0);
    });

    it("keeps the webhook's result when our own pending state is recorded late", async () => {
      const ids = await seedOrder();
      stripeLedger.next("pending");
      stripeLedger.beforeReply(async (refund) => {
        refund.status = "succeeded";
        await refundEvent("refund.updated", PURCHASE, refund);
      });
      await refundTicket({ ticketId: ids[0]!, reason: "admin" });
      expect(await statuses(ids)).toEqual(["refunded", "valid", "valid"]);
      expect(await allocationStates(ids[0]!)).toEqual(["succeeded"]);
    });

    it("does not let an old success event revive a refund that failed", async () => {
      const ids = await seedOrder();
      stripeLedger.next("pending");
      await refundTicket({ ticketId: ids[0]!, reason: "admin" });
      const refund = stripeLedger.refunds(PURCHASE)[0]!;
      refund.status = "failed";
      await refundEvent("refund.failed", PURCHASE, refund);
      expect(await statuses(ids)).toEqual(["valid", "valid", "valid"]);
      await refundEvent("refund.updated", PURCHASE, refund, "succeeded");
      expect(await statuses(ids)).toEqual(["valid", "valid", "valid"]);
      expect(await allocationStates(ids[0]!)).toEqual(["failed"]);
    });

    it("raises a case when an earlier attempt also succeeded", async () => {
      const ids = await seedOrder();
      stripeLedger.next("timed-out");
      await refundTicket({ ticketId: ids[0]!, reason: "admin" });
      const earlier = stripeLedger.refunds(PURCHASE)[0]!;
      expect((await refundTicket({ ticketId: ids[0]!, reason: "admin" })).ok).toBe(true);
      const before = await refundCases();
      await refundEvent("refund.created", PURCHASE, earlier);
      await refundEvent("refund.created", PURCHASE, earlier);
      await chargeRefunded(PURCHASE);
      expect(await statuses(ids)).toEqual(["refunded", "valid", "valid"]);
      expect(await refundCases()).toBe(before! + 1);
    });

    it("releases the unsent part of a two-payment refund so it can be tried again", async () => {
      const ids = await seedOrder();
      await completeUpgrade(ids[0]!);
      stripeLedger.next("unreachable");
      expect((await refundTicket({ ticketId: ids[0]!, reason: "admin" })).ok).toBe(false);
      expect(await allocationStates(ids[0]!)).toEqual(["failed", "failed"]);
      expect((await refundTicket({ ticketId: ids[0]!, reason: "admin" })).ok).toBe(true);
      expect(await statuses(ids)).toEqual(["refunded", "valid", "valid"]);
    });
  });

  describe("orders with an upgraded ticket", () => {
    it("keeps the upgraded ticket when another ticket's downgrade drew on its payment", async () => {
      const ids = await seedOrder();
      await completeUpgrade(ids[0]!);
      expect(await downgrade(ids[1]!)).toMatchObject({ ok: true, value: { state: "completed" } });
      const refund = stripeLedger.refunds(UPGRADE)[0]!;
      await chargeRefunded(UPGRADE);
      await refundEvent("refund.created", UPGRADE, refund);
      await chargeRefunded(UPGRADE);
      expect(await statuses(ids)).toEqual(["valid", "valid", "valid"]);
      expect(await participantStatus(ids[0]!)).toBe("active");
    });

    it("completes a downgrade whose confirmed refund lost its response", async () => {
      const ids = await seedOrder();
      stripeLedger.next("timed-out");
      stripeLedger.beforeReply((refund) => refundEvent("refund.created", PURCHASE, refund));
      expect(await downgrade(ids[0]!)).toMatchObject({ ok: true, value: { state: "completed" } });
      expect(
        await query(
          `select exchange.status, refund.status as refund_status
             from ticket_exchanges exchange
             join ticket_exchange_refunds refund on refund.exchange_id = exchange.id`,
        ),
      ).toEqual([{ status: "completed", refund_status: "succeeded" }]);
    });

    it("cancels the upgraded ticket when its upgrade is refunded at the provider", async () => {
      const ids = await seedOrder();
      await completeUpgrade(ids[0]!);
      stripeLedger.createRefund(UPGRADE, 1000);
      await chargeRefunded(UPGRADE);
      expect(await statuses(ids)).toEqual(["void", "valid", "valid"]);
      expect(await participantStatus(ids[0]!)).toBe("void");
    });

    it("leaves a refunded ticket's guest record alone when its upgrade refund arrives", async () => {
      const ids = await seedOrder();
      await completeUpgrade(ids[0]!);
      await refundTicket({ ticketId: ids[0]!, reason: "admin" });
      await chargeRefunded(UPGRADE);
      await chargeRefunded(PURCHASE);
      expect(await statuses(ids)).toEqual(["refunded", "valid", "valid"]);
      expect(await participantStatus(ids[0]!)).toBe("refunded");
    });

    it("refunds all three tickets when the whole purchase is refunded", async () => {
      const ids = await seedOrder();
      await completeUpgrade(ids[0]!);
      stripeLedger.createRefund(PURCHASE, 6000);
      await chargeRefunded(PURCHASE);
      expect(await statuses(ids)).toEqual(["refunded", "refunded", "refunded"]);
    });

    it("counts a downgrade paid from another payment towards the purchase", async () => {
      const ids = await seedOrder();
      await completeUpgrade(ids[0]!);
      await downgrade(ids[1]!);
      stripeLedger.createRefund(PURCHASE, 4000);
      await chargeRefunded(PURCHASE);
      expect(await statuses(ids)).toEqual(["refunded", "refunded", "valid"]);
    });
  });
});
