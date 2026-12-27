import { describe, expect, it } from "vitest";

import { adminTicketsFor } from "@/features/event-operations/admin-event-read.server";
import { permissionsForGlobalRole } from "@/features/attendee-operations/types";

const summary = {
  total: 1,
  valid: 1,
  redeemed: 0,
  refunded: 0,
  void: 0,
  grossMinor: 2_000,
  netMinor: 2_000,
  currency: "GBP",
  reserved: 0,
  checkouts: [],
  byType: {},
  tickets: [
    {
      id: "tkt_private",
      publicId: "public-reference",
      orderId: "ord_1",
      holderName: "Ada",
      email: "ada@example.com",
      amountPaidMinor: 2_000,
      ticketTypeId: "guest",
      ticketTypeName: "Guest",
      kind: "paid",
      status: "valid",
      isPlusOne: false,
      issuedAt: "2026-12-01T00:00:00.000Z",
    },
  ],
} as unknown as Parameters<typeof adminTicketsFor>[0];

describe("what each role is sent about an event's tickets", () => {
  it("keeps the ticket link and the email from someone who is only looking", () => {
    const sent = adminTicketsFor(summary, permissionsForGlobalRole("auditor"));
    expect(JSON.stringify(sent)).not.toContain("tkt_private");
    expect(JSON.stringify(sent)).not.toContain("ada@example.com");
    expect(sent.netMinor).toBe(2_000);
  });

  it("keeps the money from support, and still says the ticket was paid for", () => {
    const sent = adminTicketsFor(summary, permissionsForGlobalRole("support"));
    expect(sent.tickets[0]).toMatchObject({ id: "tkt_private", paid: true });
    expect(sent.tickets[0]).not.toHaveProperty("amountPaidMinor");
    expect(sent.netMinor).toBeUndefined();
  });
});
