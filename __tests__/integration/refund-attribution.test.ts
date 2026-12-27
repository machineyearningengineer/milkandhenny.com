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
vi.mock("@/features/tickets/email.server", async (original) => {
  const email = await original<typeof import("@/features/tickets/email.server")>();
  return { ...email, sendRefundEmail: vi.fn(email.sendRefundEmail) };
});

import {
  handleStripeWebhookEvent,
  type StripeWebhookEvent,
} from "@/features/event-operations/stripe-webhook.server";
import { normaliseEventInput } from "@/features/events/events.server";
import { putEvent } from "@/features/events/store.server";
import { refundOrder, refundTicket } from "@/features/tickets/checkout.server";
import { sendRefundEmail } from "@/features/tickets/email.server";
import { beginTicketExchange } from "@/features/tickets/exchange.server";
import { issueTickets } from "@/features/tickets/tickets.server";
import { log } from "@/lib/platform/logger.server";
import { query } from "@/lib/platform/postgres.server";
import { applySchema, closeDatabase, describeWithDatabase, truncateAll } from "../helpers/postgres";
import { stripeLedger, stripeModule } from "../helpers/stripe-ledger";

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

/** Make the database refuse to mark any ticket refunded while `run` is going. */
async function withTicketUpdateFailing(run: () => Promise<void>) {
  await query(
    `create function refuse_refunded_ticket() returns trigger language plpgsql as
     $$ begin raise exception 'connection lost'; end $$`,
  );
  try {
    await query(
      `create trigger refuse_refunded_ticket before update on tickets
         for each row when (new.status = 'refunded') execute function refuse_refunded_ticket()`,
    );
    await run();
  } finally {
    await query(`drop function refuse_refunded_ticket() cascade`);
  }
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

async function refundCaseTitles() {
  const rows = await query<{ title: string }>(
    `select title from admin_notifications where category = 'refund-failed' order by created_at,id`,
  );
  return rows.map((row) => row.title);
}

/** The one case for a downgrade that was only partly refunded, naming what is missing. */
async function expectPartPaidCase() {
  expect(await refundCases()).toBe(1);
  expect(
    await query(`select title,body from admin_notifications where category = 'refund-failed'`),
  ).toEqual([
    {
      title: "Ticket change needs review",
      body: expect.stringContaining("Not confirmed as sent: £10 from pi_purchase."),
    },
  ]);
}

async function changeStates() {
  const rows = await query<{ status: string }>(
    `select status from ticket_exchanges where amount_delta_minor < 0 order by created_at,id`,
  );
  return rows.map((row) => row.status);
}

const downgradeRefunds = (paymentIntentId: string) =>
  stripeLedger.refunds(paymentIntentId).filter((refund) => refund.metadata.ticketExchangeId);

/** An earlier attempt that never seemed to arrive turns up at the provider after all. */
async function lateRefund(ticketId: string, paymentIntentId = PURCHASE) {
  const [first] = await query<{ id: string; amount_minor: number }>(
    `select id,amount_minor from ticket_refund_allocations
      where ticket_id = $1 and payment_ref = $2 order by created_at,id limit 1`,
    [ticketId, paymentIntentId],
  );
  return stripeLedger.createRefund(paymentIntentId, first!.amount_minor, "succeeded", {
    ticketId,
    allocationId: first!.id,
    refundPurpose: "ticket_refund",
  });
}

function deliver(type: string, object: unknown) {
  return handleStripeWebhookEvent({ type, data: { object } } as StripeWebhookEvent, ORIGIN);
}

function chargeRefunded(paymentIntentId: string) {
  return deliver("charge.refunded", {
    payment_intent: paymentIntentId,
    amount_refunded: stripeLedger.reportedRefundedMinor(paymentIntentId),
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
    for (const quantity of [1, 2]) {
      it(`settles only the last of ${quantity} tickets from the charge after a lost reply`, async () => {
        const ids = await seedOrder(quantity);
        const ticketId = ids.at(-1)!;
        stripeLedger.next("timed-out");
        expect((await refundTicket({ ticketId, reason: "admin" })).ok).toBe(false);
        await chargeRefunded(PURCHASE);
        await chargeRefunded(PURCHASE);
        expect(await statuses(ids)).toEqual(quantity === 1 ? ["refunded"] : ["valid", "refunded"]);
        expect(await allocationStates(ticketId)).toEqual(["succeeded"]);
        expect(await participantStatus(ticketId)).toBe("refunded");
        expect(stripeLedger.refunds(PURCHASE)).toHaveLength(1);
      });
    }

    it("uses the saved refund id and current status even on a repeated charge", async () => {
      const ids = await seedOrder(2);
      stripeLedger.next("pending");
      await refundTicket({ ticketId: ids[1]!, reason: "admin" });
      const refund = stripeLedger.refunds(PURCHASE)[0]!;
      refund.metadata = {};
      refund.status = "succeeded";
      await chargeRefunded(PURCHASE);
      expect(await statuses(ids)).toEqual(["valid", "refunded"]);
      refund.status = "failed";
      await chargeRefunded(PURCHASE);
      await refundEvent("refund.updated", PURCHASE, refund, "succeeded");
      expect(await statuses(ids)).toEqual(["valid", "void"]);
      expect(await refundCases()).toBe(1);
    });

    it("leaves an unmatched partial refund for staff even after repeated delivery", async () => {
      const ids = await seedOrder(2);
      stripeLedger.next("pending");
      await refundTicket({ ticketId: ids[1]!, reason: "admin" });
      const refund = stripeLedger.refunds(PURCHASE)[0]!;
      refund.amountMinor = 500;
      refund.status = "succeeded";
      await chargeRefunded(PURCHASE);
      await chargeRefunded(PURCHASE);
      expect(await statuses(ids)).toEqual(["valid", "void"]);
      expect(await allocationStates(ids[1]!)).toEqual(["pending"]);
      expect(await refundCases()).toBe(1);
    });

    it("never assigns a charge total without a refund record to the first ticket", async () => {
      const ids = await seedOrder(2);
      await deliver("charge.refunded", { payment_intent: PURCHASE, amount_refunded: 2000 });
      expect(await statuses(ids)).toEqual(["valid", "valid"]);
      expect(await refundCases()).toBe(1);
    });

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
      stripeLedger.next("unreachable");
      await refundTicket({ ticketId: ids[0]!, reason: "admin" });
      expect((await refundTicket({ ticketId: ids[0]!, reason: "admin" })).ok).toBe(true);
      const earlier = await lateRefund(ids[0]!);
      const before = await refundCases();
      await refundEvent("refund.created", PURCHASE, earlier);
      await refundEvent("refund.created", PURCHASE, earlier);
      await chargeRefunded(PURCHASE);
      expect(await statuses(ids)).toEqual(["refunded", "valid", "valid"]);
      expect(await refundCases()).toBe(before! + 1);
    });

    for (const step of ["the ticket update", "the email"] as const) {
      it(`finishes a refund when ${step} was interrupted`, async () => {
        const ids = await seedOrder();
        stripeLedger.next("timed-out");
        await refundTicket({ ticketId: ids[2]!, reason: "admin" });
        const refund = stripeLedger.refunds(PURCHASE)[0]!;
        const interrupted = () =>
          expect(refundEvent("refund.created", PURCHASE, refund)).rejects.toThrow(
            "connection lost",
          );
        if (step === "the email") {
          vi.mocked(sendRefundEmail).mockRejectedValueOnce(new Error("connection lost"));
          await interrupted();
        } else {
          await withTicketUpdateFailing(interrupted);
          expect(await allocationStates(ids[2]!)).toEqual(["failed"]);
        }
        await refundEvent("refund.created", PURCHASE, refund);
        expect(await statuses(ids)).toEqual(["valid", "valid", "refunded"]);
        expect(await participantStatus(ids[2]!)).toBe("refunded");
        expect(
          await query(
            `select count(*)::int as count from attendee_domain_events where kind = 'refund.completed'`,
          ),
        ).toEqual([{ count: 1 }]);
      });
    }

    for (const status of ["succeeded", "pending"] as const) {
      it(`uses the earlier refund when it turns out to be ${status}`, async () => {
        const ids = await seedOrder();
        stripeLedger.next("timed-out");
        await refundTicket({ ticketId: ids[0]!, reason: "admin" });
        const refund = stripeLedger.refunds(PURCHASE)[0]!;
        refund.status = status;
        expect(await refundTicket({ ticketId: ids[0]!, reason: "admin" })).toMatchObject({
          ok: true,
          value: { state: status },
        });
        expect(stripeLedger.refunds(PURCHASE)).toHaveLength(1);
        expect(await statuses(ids)).toEqual([
          status === "succeeded" ? "refunded" : "void",
          "valid",
          "valid",
        ]);
        refund.status = "succeeded";
        await refundEvent("refund.updated", PURCHASE, refund);
        expect(await statuses(ids)).toEqual(["refunded", "valid", "valid"]);
      });
    }

    it("reports a second refund even when it used another payment", async () => {
      const ids = await seedOrder();
      await completeUpgrade(ids[0]!);
      stripeLedger.next("timed-out");
      await refundTicket({ ticketId: ids[0]!, reason: "admin" });
      const earlier = stripeLedger.refunds(UPGRADE)[0]!;
      stripeModule.listPaymentRefunds.mockResolvedValueOnce([]);
      expect((await refundTicket({ ticketId: ids[0]!, reason: "admin" })).ok).toBe(true);
      await refundEvent("refund.created", UPGRADE, earlier);
      expect(await statuses(ids)).toEqual(["refunded", "valid", "valid"]);
      expect(await refundCaseTitles()).toContain("Ticket refunded more than once");
    });

    it("keeps a ticket void when only one of two attempts paid", async () => {
      const ids = await seedOrder();
      stripeLedger.next("unreachable", "pending");
      await refundTicket({ ticketId: ids[0]!, reason: "admin" });
      await refundTicket({ ticketId: ids[0]!, reason: "admin" });
      const later = stripeLedger.refunds(PURCHASE)[0]!;
      await refundEvent("refund.created", PURCHASE, await lateRefund(ids[0]!));
      later.status = "failed";
      await refundEvent("refund.failed", PURCHASE, later);
      expect(await statuses(ids)).toEqual(["void", "valid", "valid"]);
    });

    for (const change of ["upgraded", "transferred"] as const) {
      it(`asks a person when the ticket was ${change} before its refund arrived`, async () => {
        const ids = await seedOrder();
        stripeLedger.next("unreachable");
        await refundTicket({ ticketId: ids[0]!, reason: "admin" });
        if (change === "upgraded") {
          await completeUpgrade(ids[0]!);
        } else {
          await query(
            `insert into event_people (id,canonical_name) values ('00000000-0000-4000-8000-000000000001','Sender')`,
          );
          await query(
            `insert into ticket_transfers
               (id,event_slug,ticket_id,sender_person_id,recipient_email,recipient_email_hash,
                recipient_email_hint,policy_version,status,expires_at,accepted_at)
             values ('transfer_late','refund-night',$1,'00000000-0000-4000-8000-000000000001','new@example.com',repeat('a',64),
                     'n•••@example.com',1,'accepted',now() + interval '1 day',now())`,
            [ids[0]],
          );
        }
        const before = await refundCases();
        const refund = await lateRefund(ids[0]!);
        await refundEvent("refund.created", PURCHASE, refund);
        await refundEvent("refund.created", PURCHASE, refund);
        expect(await statuses(ids)).toEqual(["void", "valid", "valid"]);
        expect(await refundCases()).toBe(before! + 1);
      });
    }

    it("opens a case and keeps the ticket void when a completed refund later fails", async () => {
      const ids = await seedOrder();
      await refundTicket({ ticketId: ids[0]!, reason: "admin" });
      const refund = stripeLedger.refunds(PURCHASE)[0]!;
      await refundEvent("refund.created", PURCHASE, refund);
      refund.status = "failed";
      await refundEvent("refund.failed", PURCHASE, refund);
      await refundEvent("refund.updated", PURCHASE, refund);
      expect(await statuses(ids)).toEqual(["void", "valid", "valid"]);
      expect(await participantStatus(ids[0]!)).toBe("void");
      expect(await allocationStates(ids[0]!)).toEqual(["failed"]);
      expect(await refundCases()).toBe(1);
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

    for (const status of ["succeeded", "pending"] as const) {
      it(`uses an earlier downgrade refund that turns out to be ${status}`, async () => {
        const ids = await seedOrder();
        stripeLedger.next("timed-out");
        expect(await downgrade(ids[0]!)).toMatchObject({ ok: false });
        const refund = stripeLedger.refunds(PURCHASE)[0]!;
        refund.status = status;
        expect(await downgrade(ids[0]!)).toMatchObject({
          ok: true,
          value: { state: status === "succeeded" ? "completed" : "refund_pending" },
        });
        refund.status = "succeeded";
        await refundEvent("refund.updated", PURCHASE, refund);
        expect(stripeLedger.refunds(PURCHASE)).toHaveLength(1);
        expect(
          await query(`select ticket_type_id,amount_paid_minor from tickets where id = $1`, [
            ids[0],
          ]),
        ).toEqual([{ ticket_type_id: "early", amount_paid_minor: 1000 }]);
        expect(await query(`select status from ticket_exchanges order by status`)).toEqual([
          { status: "cancelled" },
          { status: "completed" },
        ]);
      });
    }

    for (const status of ["succeeded", "pending"] as const) {
      it(`settles an earlier ${status} downgrade refund before refunding the ticket`, async () => {
        const ids = await seedOrder(2);
        stripeLedger.next("timed-out");
        await downgrade(ids[0]!);
        const refund = stripeLedger.refunds(PURCHASE)[0]!;
        refund.status = status;
        expect(await refundTicket({ ticketId: ids[0]!, reason: "admin" })).toMatchObject({
          ok: false,
          status: 409,
          error: expect.stringContaining("Try again"),
        });
        if (status === "pending") {
          expect((await refundTicket({ ticketId: ids[0]!, reason: "admin" })).ok).toBe(false);
          refund.status = "succeeded";
          await refundEvent("refund.updated", PURCHASE, refund);
        }
        expect((await refundTicket({ ticketId: ids[0]!, reason: "admin" })).ok).toBe(true);
        expect(stripeLedger.refundedMinor(PURCHASE)).toBe(2000);
        expect(await statuses(ids)).toEqual(["refunded", "valid"]);
      });
    }

    for (const next of ["refund", "downgrade"] as const) {
      it(`waits for a downgrade reported as pending before another ${next}`, async () => {
        const ids = await seedOrder(2);
        stripeLedger.next("timed-out");
        await downgrade(ids[0]!);
        const refund = stripeLedger.refunds(PURCHASE)[0]!;
        refund.status = "pending";
        await refundEvent("refund.created", PURCHASE, refund);
        if (next === "refund") {
          expect((await refundTicket({ ticketId: ids[0]!, reason: "admin" })).ok).toBe(false);
        } else {
          expect(await downgrade(ids[0]!)).toMatchObject({ value: { state: "refund_pending" } });
        }
        expect(stripeLedger.refundedMinor(PURCHASE)).toBe(1000);
        refund.status = "succeeded";
        await refundEvent("refund.updated", PURCHASE, refund);
        expect((await refundTicket({ ticketId: ids[0]!, reason: "admin" })).ok).toBe(true);
        expect(stripeLedger.refundedMinor(PURCHASE)).toBe(2000);
      });
    }

    it("keeps a downgrade that was confirmed while we were asking about it", async () => {
      const ids = await seedOrder();
      stripeLedger.next("timed-out");
      await downgrade(ids[0]!);
      const refund = stripeLedger.refunds(PURCHASE)[0]!;
      stripeModule.listPaymentRefunds.mockImplementationOnce(async () => {
        await refundEvent("refund.created", PURCHASE, refund);
        return [{ ...refund }];
      });
      expect(await downgrade(ids[0]!)).toMatchObject({ ok: true, value: { state: "completed" } });
      expect(await query(`select status from ticket_exchanges order by status`)).toEqual([
        { status: "cancelled" },
        { status: "completed" },
      ]);
    });

    for (const status of ["void", "refunded"] as const) {
      it(`asks a person when a downgrade is paid after its ticket was ${status}`, async () => {
        const ids = await seedOrder();
        stripeLedger.next("pending");
        await downgrade(ids[0]!);
        await query(`update tickets set status = $2 where id = $1`, [ids[0], status]);
        const refund = stripeLedger.refunds(PURCHASE)[0]!;
        refund.status = "succeeded";
        await refundEvent("refund.updated", PURCHASE, refund);
        await refundEvent("refund.updated", PURCHASE, refund);
        expect(await statuses(ids)).toEqual([status, "valid", "valid"]);
        expect(await query(`select status from ticket_exchanges`)).toEqual([{ status: "failed" }]);
        expect(await refundCases()).toBe(1);
        expect(await refundCaseTitles()).toEqual(["Ticket change needs review"]);
      });
    }

    for (const moment of ["after", "during"] as const) {
      it(`asks a person when an earlier downgrade is confirmed ${moment} a later one`, async () => {
        const ids = await seedOrder();
        stripeLedger.next("timed-out");
        await downgrade(ids[0]!);
        const earlier = stripeLedger.refunds(PURCHASE)[0]!;
        const confirm = () => refundEvent("refund.created", PURCHASE, earlier);
        stripeModule.listPaymentRefunds.mockResolvedValueOnce([]);
        if (moment === "during") stripeLedger.beforeReply(confirm);
        expect((await downgrade(ids[0]!)).ok).toBe(moment === "after");
        await confirm();
        await confirm();
        expect(await query(`select status from ticket_exchanges order by status`)).toEqual([
          { status: "completed" },
          { status: "failed" },
        ]);
        expect(await refundCases()).toBe(1);
      });
    }

    for (const kind of ["ticket", "order"] as const) {
      for (const moment of ["before", "after"] as const) {
        it(`refunds the ${kind} when half a downgrade was paid and confirmed ${moment} the request`, async () => {
          const ids = await seedOrder(2);
          await completeUpgrade(ids[0]!);
          stripeLedger.next("timed-out");
          expect((await downgrade(ids[0]!)).ok).toBe(false);
          const confirm = () =>
            refundEvent("refund.created", UPGRADE, stripeLedger.refunds(UPGRADE)[0]!);
          const refund = () =>
            (kind === "ticket" ? refundTicket : refundOrder)({
              ticketId: ids[0]!,
              reason: "admin",
            });
          if (moment === "before") await confirm();
          expect(await refund()).toMatchObject({ ok: true });
          await confirm();
          await refund();
          await confirm();
          expect(await statuses(ids)).toEqual([
            "refunded",
            kind === "order" ? "refunded" : "valid",
          ]);
          if (kind === "order") expect(stripeLedger.refundedMinor(PURCHASE)).toBe(4000);
          expect(downgradeRefunds(PURCHASE)).toEqual([]);
          expect(await changeStates()).toEqual(["failed"]);
          await expectPartPaidCase();
        });
      }
    }

    it("refunds the order after a half-paid downgrade stopped its ticket's refund", async () => {
      const ids = await seedOrder(1);
      await completeUpgrade(ids[0]!);
      stripeLedger.next("timed-out");
      await downgrade(ids[0]!);
      expect((await refundTicket({ ticketId: ids[0]!, reason: "admin" })).ok).toBe(false);
      expect(await refundOrder({ ticketId: ids[0]!, reason: "admin" })).toMatchObject({ ok: true });
      expect(stripeLedger.refundedMinor(PURCHASE)).toBe(2000);
      await expectPartPaidCase();
    });

    it("refunds the ticket while the paid half of its downgrade is still pending", async () => {
      const ids = await seedOrder(2);
      await completeUpgrade(ids[0]!);
      stripeLedger.next("timed-out");
      await downgrade(ids[0]!);
      const first = stripeLedger.refunds(UPGRADE)[0]!;
      first.status = "pending";
      await refundEvent("refund.created", UPGRADE, first);
      expect(await refundTicket({ ticketId: ids[0]!, reason: "admin" })).toMatchObject({
        ok: true,
      });
      first.status = "succeeded";
      await refundEvent("refund.updated", UPGRADE, first);
      expect(await changeStates()).toEqual(["failed"]);
      await expectPartPaidCase();
    });

    for (const moment of ["before", "after"] as const) {
      it(`does not repeat a half-paid downgrade confirmed ${moment} the next request`, async () => {
        const ids = await seedOrder(2);
        await completeUpgrade(ids[0]!);
        stripeLedger.next("timed-out");
        await downgrade(ids[0]!);
        const confirm = () =>
          refundEvent("refund.created", UPGRADE, stripeLedger.refunds(UPGRADE)[0]!);
        if (moment === "before") await confirm();
        for (let request = 0; request < 2; request += 1) {
          expect(await downgrade(ids[0]!)).toMatchObject({
            ok: false,
            error: expect.stringContaining("Message us"),
          });
          await confirm();
        }
        expect(downgradeRefunds(UPGRADE)).toHaveLength(1);
        expect(downgradeRefunds(PURCHASE)).toEqual([]);
        await expectPartPaidCase();
      });
    }

    it("keeps a new downgrade open when an earlier half-paid one is found", async () => {
      const ids = await seedOrder(2);
      await completeUpgrade(ids[0]!);
      stripeLedger.next("timed-out");
      await downgrade(ids[0]!);
      await query(`update tickets set ticket_type_id='entry',amount_paid_minor=2000 where id=$1`, [
        ids[0],
      ]);
      stripeLedger.next("pending");
      expect(await downgrade(ids[0]!)).toMatchObject({
        ok: true,
        value: { state: "refund_pending" },
      });
      expect(await changeStates()).toEqual(["failed", "refund_pending"]);
      await expectPartPaidCase();
    });

    it("leaves a downgrade for a person when its second refund never goes out", async () => {
      const ids = await seedOrder(2);
      await completeUpgrade(ids[0]!);
      stripeLedger.next("succeeded", "unreachable");
      expect(await downgrade(ids[0]!)).toMatchObject({ ok: false, status: 502 });
      expect(await changeStates()).toEqual(["failed"]);
      await expectPartPaidCase();
      expect(await refundTicket({ ticketId: ids[0]!, reason: "admin" })).toMatchObject({
        ok: true,
      });
      await expectPartPaidCase();
    });

    it("completes a downgrade whose second refund turns out to be paid", async () => {
      const ids = await seedOrder(2);
      await completeUpgrade(ids[0]!);
      stripeLedger.next("succeeded", "timed-out");
      expect((await downgrade(ids[0]!)).ok).toBe(false);
      await refundEvent("refund.created", PURCHASE, stripeLedger.refunds(PURCHASE)[0]!);
      expect(await changeStates()).toEqual(["completed"]);
      await expectPartPaidCase();
    });

    for (const failed of [UPGRADE, PURCHASE]) {
      it(`does not wait on a downgrade after its refund to ${failed} fails`, async () => {
        const ids = await seedOrder(2);
        await completeUpgrade(ids[0]!);
        stripeLedger.next("pending", "pending");
        await downgrade(ids[0]!);
        expect(await changeStates()).toEqual(["refund_pending"]);
        const other = failed === UPGRADE ? PURCHASE : UPGRADE;
        const [lost, paid] = [failed, other].map((id) => stripeLedger.refunds(id)[0]!);
        lost!.status = "failed";
        await refundEvent("refund.failed", failed, lost!);
        paid!.status = "succeeded";
        await refundEvent("refund.updated", other, paid!);
        expect(await changeStates()).toEqual(["failed"]);
        expect(await refundCaseTitles()).toEqual(["Refund failed"]);
        expect((await downgrade(ids[0]!)).ok).toBe(false);
        expect(stripeLedger.refunds(other)).toHaveLength(1);
      });
    }

    it("does not wait on a downgrade whose first refund fails while the second is sent", async () => {
      const ids = await seedOrder(2);
      await completeUpgrade(ids[0]!);
      stripeLedger.next("pending");
      stripeLedger.beforeReply(async (refund) => {
        const first = stripeLedger.refunds(UPGRADE)[0]!;
        if (refund === first) return;
        await refundEvent("refund.created", PURCHASE, refund);
        first.status = "failed";
        await refundEvent("refund.failed", UPGRADE, first);
      });
      expect((await downgrade(ids[0]!)).ok).toBe(false);
      expect(await changeStates()).toEqual(["failed"]);
      expect(await refundCaseTitles()).toEqual(["Refund failed"]);
    });

    it("notes a skipped change email when the site address is not set", async () => {
      const ids = await seedOrder();
      vi.stubEnv("APP_BASE_URL", "");
      vi.stubEnv("VITE_BASE_URL", "");
      const warn = vi.spyOn(log, "warn");
      try {
        stripeLedger.next("timed-out");
        await downgrade(ids[0]!);
        await refundTicket({ ticketId: ids[0]!, reason: "admin" });
        expect(warn.mock.calls).toEqual([
          ["tickets.exchange", "Change email skipped: no site address is set"],
        ]);
      } finally {
        warn.mockRestore();
        vi.unstubAllEnvs();
      }
    });

    it("opens a case when a completed downgrade's refund later fails", async () => {
      const ids = await seedOrder();
      await downgrade(ids[0]!);
      const refund = stripeLedger.refunds(PURCHASE)[0]!;
      refund.status = "failed";
      await refundEvent("refund.failed", PURCHASE, refund);
      await refundEvent("refund.failed", PURCHASE, refund);
      expect(await refundCases()).toBe(1);
      expect(await query(`select status from ticket_exchanges`)).toEqual([{ status: "completed" }]);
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
