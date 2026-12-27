import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

process.env.AUTH_SECRET = "test-secret-value-long-enough-to-pass";
process.env.APP_BASE_URL = "https://example.com";

const email = vi.hoisted(() => ({ send: vi.fn() }));
const browser = vi.hoisted(() => ({ orders: [] as string[], personId: null as string | null }));

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    const builder = {
      validator: () => builder,
      handler: (handle: unknown) => handle,
    };
    return builder;
  },
}));
vi.mock("@tanstack/react-start/server", () => ({
  getRequest: () => new Request("https://example.com/tickets"),
  getRequestIP: () => "127.0.0.1",
}));
vi.mock(
  "@/lib/platform/stripe.server",
  async () => (await import("../helpers/stripe-ledger")).stripeModule,
);
vi.mock("@/lib/platform/email.server", async (original) => ({
  ...(await original<typeof import("@/lib/platform/email.server")>()),
  sendEmail: email.send,
}));
vi.mock("@/lib/platform/redis.server", () => ({
  getRedis: () => null,
  getRedisRestConfig: () => null,
}));
vi.mock("@/features/attendee-access/session.server", () => ({
  authenticateAttendeeSession: vi.fn(async () => undefined),
  getAttendeeSession: async () => (browser.personId ? { personId: browser.personId } : null),
}));
vi.mock("@/features/tickets/order-cookie.server", () => ({
  readManagedTicketOrders: () => browser.orders,
  rememberManagedTicketOrder: vi.fn(),
}));

import { claimTicketForPerson } from "@/features/attendee-access/access.server";
import { actionEmailHash } from "@/features/attendee-operations/action-links.server";
import {
  updateEventOperationsPolicy,
  updateGlobalOperationsSettings,
} from "@/features/attendee-operations/capabilities.server";
import {
  acceptRefundConsent,
  acceptTicketAction,
  requestTicketAssignment,
  requestTicketTransfer,
} from "@/features/attendee-operations/ticket-operations.server";
import { normaliseEventInput } from "@/features/events/events.server";
import { putEvent } from "@/features/events/store.server";
import { refundOwnTicketFn } from "@/features/tickets/tickets.functions";
import { generateTicketId } from "@/features/tickets/qr.server";
import { issueTickets } from "@/features/tickets/tickets.server";
import { query } from "@/lib/platform/postgres.server";
import { applySchema, closeDatabase, describeWithDatabase, truncateAll } from "../helpers/postgres";
import { stripeLedger, stripeModule } from "../helpers/stripe-ledger";

const SLUG = "return-night";
const PAYMENT = "pi_return";
const BUYER = "0198e9d8-53d7-7db7-9834-8896a69f1bdb";
const BUYER_EMAIL = "buyer@example.com";

async function seed() {
  const event = normaliseEventInput({
    slug: SLUG,
    title: "Return Night",
    status: "published",
    area: "London",
    startsAt: new Date(Date.now() + 86_400_000).toISOString(),
    ticketTypes: [{ id: "entry", name: "Entry", priceMinor: 1000, currency: "GBP", quantity: 20 }],
  });
  if (!event.ok) throw new Error(event.error);
  await putEvent(event.value);
  const issued = await issueTickets({
    eventSlug: SLUG,
    ticketTypeId: "entry",
    holderName: "Buyer",
    email: BUYER_EMAIL,
    quantity: 2,
    kind: "paid",
    paymentRef: PAYMENT,
    amountPaidMinor: 1000,
    currency: "GBP",
  });
  if (!issued.ok) throw new Error(issued.error);
  stripeLedger.addPayment(PAYMENT, 2000);
  const [ticket, other] = issued.value.tickets;
  await query(`insert into event_people (id,canonical_name) values ($1,'Buyer')`, [BUYER]);
  await query(
    `insert into event_person_identifiers (id,person_id,kind,value_hash,verified_at,display_hint)
     values ('0198e9d8-53d7-7db8-a907-34db95bc731b',$1,'email',$2,now(),'b•••@example.com')`,
    [BUYER, actionEmailHash(BUYER_EMAIL)],
  );
  await query(
    `insert into event_order_managers
       (id,event_slug,order_id,person_id,identifier_id,status,source)
     values ('manager_return',$1,$2,$3,'0198e9d8-53d7-7db8-a907-34db95bc731b','active',
             'verified-purchaser-email')`,
    [SLUG, ticket!.orderId, BUYER],
  );
  browser.orders = [ticket!.orderId];
  browser.personId = null;
  return { id: ticket!.id, otherId: other!.id };
}

async function claim(ticketId: string) {
  const [participant] = await query<{ id: string }>(
    `select id from event_participants where ticket_id = $1`,
    [ticketId],
  );
  const claimed = await claimTicketForPerson({
    personId: BUYER,
    verifiedEmailHash: actionEmailHash(BUYER_EMAIL),
    ticketId,
    permittedParticipantId: participant!.id,
  });
  if (!claimed.ok) throw new Error(claimed.error);
}

/** A ticket passed on in the past has a link that is no longer its id. */
async function replaceLink(ticketId: string): Promise<string> {
  const reference = generateTicketId();
  await query(`update tickets set access_reference = $2 where id = $1`, [ticketId, reference]);
  return reference;
}

function latestActionToken(): string {
  for (const [message] of email.send.mock.calls.toReversed()) {
    const match = String(message.text).match(/\/action\/(mah_[A-Za-z0-9_-]+)/);
    if (match?.[1]) return match[1];
  }
  throw new Error("No action token was emailed");
}

async function transfer(ticketId: string) {
  const change = {
    actorId: "root-owner",
    actorType: "root-owner" as const,
    reason: "Enable transfers for this test",
  };
  await updateGlobalOperationsSettings({
    section: "globalAvailability",
    values: { transfers: true },
    ...change,
  });
  await updateEventOperationsPolicy({
    eventSlug: SLUG,
    capabilities: { transfers: true },
    ...change,
  });
  const requested = await requestTicketTransfer({
    ticketId,
    senderPersonId: BUYER,
    recipientEmail: "holder@example.com",
    origin: "https://example.com",
  });
  if (!requested.ok) throw new Error(requested.error);
  const accepted = await acceptTicketAction(latestActionToken());
  if (!accepted.ok) throw new Error(accepted.error);
}

async function statuses(ids: string[]) {
  const rows = await query<{ id: string; status: string }>(
    `select id,status from tickets where id = any($1::text[])`,
    [ids],
  );
  return ids.map((id) => rows.find((row) => row.id === id)?.status);
}

async function returnRequests() {
  const rows = await query<{ status: string }>(
    `select status from ticket_return_requests order by created_at`,
  );
  return rows.map((row) => row.status);
}

describeWithDatabase("self-serve ticket refunds (postgres)", () => {
  beforeAll(applySchema);
  afterAll(closeDatabase);
  beforeEach(async () => {
    await truncateAll();
    stripeLedger.reset();
    email.send.mockReset().mockResolvedValue({ ok: true, id: "email_queued" });
  });

  for (const signedIn of [true, false]) {
    it(`refunds a bought ticket nobody claimed, ${signedIn ? "signed in" : "from the buying browser"}`, async () => {
      const { id, otherId } = await seed();
      if (signedIn) {
        browser.orders = [];
        browser.personId = BUYER;
      }
      expect(await refundOwnTicketFn({ data: { ticketId: id } })).toMatchObject({
        ok: true,
        state: "succeeded",
        refunded: 1,
      });
      expect(await statuses([id, otherId])).toEqual(["refunded", "valid"]);
    });
  }

  for (const link of ["new", "old"] as const) {
    it(`refunds a claimed ticket from its ${link} link`, async () => {
      const { id, otherId } = await seed();
      await claim(id);
      const current = await replaceLink(id);
      expect(
        await refundOwnTicketFn({ data: { ticketId: link === "new" ? current : id } }),
      ).toMatchObject({ ok: true, state: "succeeded", refunded: 1 });
      expect(stripeLedger.refundedMinor(PAYMENT)).toBe(1000);
      expect(await statuses([id, otherId])).toEqual(["refunded", "valid"]);
    });
  }

  it("asks the current holder before refunding a transferred ticket", async () => {
    const { id, otherId } = await seed();
    await claim(id);
    await transfer(id);
    browser.personId = BUYER;
    const [row] = await query<{ access_reference: string }>(
      `select access_reference from tickets where id = $1`,
      [id],
    );
    expect(row!.access_reference).not.toBe(id);
    expect(await refundOwnTicketFn({ data: { ticketId: row!.access_reference } })).toMatchObject({
      ok: true,
      state: "consent-pending",
    });
    expect(stripeLedger.refundedMinor(PAYMENT)).toBe(0);
    expect(await acceptRefundConsent(latestActionToken())).toMatchObject({
      ok: true,
      value: { state: "succeeded" },
    });
    expect(await returnRequests()).toEqual(["refunded"]);
    expect(await statuses([id, otherId])).toEqual(["refunded", "valid"]);
  });

  it("does not refund a ticket somebody else claimed from the purchaser", async () => {
    const { id, otherId } = await seed();
    const requested = await requestTicketAssignment({
      ticketId: otherId,
      purchaserPersonId: BUYER,
      recipientEmail: "guest@example.com",
      origin: "https://example.com",
    });
    if (!requested.ok) throw new Error(requested.error);
    const accepted = await acceptTicketAction(latestActionToken());
    if (!accepted.ok) throw new Error(accepted.error);
    browser.personId = BUYER;
    for (const ticketId of [otherId, accepted.value.publicTicketId]) {
      expect(await refundOwnTicketFn({ data: { ticketId } })).toEqual({
        ok: false,
        error: expect.stringContaining("claimed by someone else"),
      });
    }
    expect(stripeLedger.refundedMinor(PAYMENT)).toBe(0);
    expect(await statuses([id, otherId])).toEqual(["valid", "valid"]);
  });

  for (const problem of ["is refused", "throws"] as const) {
    it(`lets a return be requested again when its refund ${problem} before starting`, async () => {
      const { id } = await seed();
      await claim(id);
      await transfer(id);
      browser.personId = BUYER;
      await refundOwnTicketFn({ data: { ticketId: id } });
      if (problem === "throws") {
        stripeModule.retrievePaymentBalance.mockRejectedValueOnce(new Error("connection reset"));
      } else {
        stripeModule.retrievePaymentBalance.mockResolvedValueOnce(null as never);
      }
      expect(await acceptRefundConsent(latestActionToken())).toMatchObject({ ok: false });
      expect(await returnRequests()).toEqual(["failed"]);
      expect(await statuses([id])).toEqual(["valid"]);

      expect(await refundOwnTicketFn({ data: { ticketId: id } })).toMatchObject({
        ok: true,
        state: "consent-pending",
      });
      expect(await acceptRefundConsent(latestActionToken())).toMatchObject({ ok: true });
      expect(await returnRequests()).toEqual(["failed", "refunded"]);
    });
  }
});
