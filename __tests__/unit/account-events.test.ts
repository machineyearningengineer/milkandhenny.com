import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";

import type { AttendeeAccount } from "@/features/attendee-access/types";
import { eventGroups, isPast, NextEvent } from "@/features/attendee-access/ui/AccountSections";

const ticket = (status: string): AttendeeAccount["tickets"][number] => ({
  id: "ticket",
  publicId: "public",
  orderId: "order",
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
