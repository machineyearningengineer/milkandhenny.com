import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";

import type { AttendeeAccount } from "@/features/attendee-access/types";
import { eventGroups, isPast, NextEvent } from "@/features/attendee-access/ui/AccountSections";
import { mayOfferPasskey } from "@/features/attendee-access/ui/passkey-device";

const ticket = (status: string, id = "ticket"): AttendeeAccount["tickets"][number] => ({
  id,
  publicId: "public",
  orderId: `order-${id}`,
  eventSlug: "party",
  eventTitle: "Party",
  holderName: "Ada",
  status,
  startsAt: "2027-01-22T22:00:00.000Z",
  personallyClaimed: true,
  managesOrder: true,
});
const rsvp = { slug: "party", title: "Party", href: "/party", waiting: false };

it("shows a party once when somebody has both a ticket and an RSVP for it", () => {
  const groups = eventGroups({ tickets: [ticket("valid")], rsvps: [rsvp] });
  expect(groups).toHaveLength(1);
  expect(groups[0]).toMatchObject({ href: "/party", tickets: [{ id: "ticket" }] });
  expect(isPast(groups[0]!, Date.parse("2027-01-23T12:00:00Z"))).toBe(false);
  expect(isPast(groups[0]!, Date.parse("2027-01-24T12:00:00Z"))).toBe(true);
});

it("keeps one party together when its tickets came from separate orders", () => {
  const groups = eventGroups({ tickets: [ticket("valid"), ticket("valid", "second")], rsvps: [] });
  expect(groups.map((group) => group.tickets.length)).toEqual([2]);
});

it("offers to skip the code again after two weeks, not every time", () => {
  const day = 24 * 60 * 60 * 1000;
  expect(mayOfferPasskey(null, 100 * day)).toBe(true);
  expect(mayOfferPasskey(String(99 * day), 100 * day)).toBe(false);
  expect(mayOfferPasskey(String(80 * day), 100 * day)).toBe(true);
});

it("only says they're in while a ticket still works", () => {
  const card = (status: string) =>
    renderToStaticMarkup(
      createElement(NextEvent, {
        group: eventGroups({ tickets: [ticket(status)], rsvps: [rsvp] })[0]!,
      }),
    );
  expect(card("valid")).toContain("You&#x27;re in.");
  expect(card("void")).not.toContain("You&#x27;re in");
  expect(card("void")).toContain("Ticket void.");
});
