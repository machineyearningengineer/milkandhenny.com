import { describe, expect, it, vi } from "vitest";

import { isPresentPayment, startPresent } from "@/features/event-operations/present.server";
import { formatEventHours, type EventRecord } from "@/features/events/types";
import {
  GUEST_EMAILS,
  invitationDateLine,
  renderGuestEmail,
  renderStandingEmail,
} from "@/features/invitation/email.server";
import {
  firstName,
  isPresentAmount,
  parseInstagram,
  parseSignature,
} from "@/features/invitation/types";
import { renderSignaturePng } from "@/features/invitation/signature-image.server";

describe("when the night is", () => {
  const night = {
    slug: "shiny-shokoto",
    startsAt: "2027-01-22T22:00:00Z",
    endsAt: "2027-01-23T03:00:00Z",
    timezone: "Europe/London",
    area: "London",
  } as EventRecord;

  it("puts the hours in the emails", () => {
    expect(invitationDateLine(night)).toBe("Friday 22 January, 10pm to 3am, London");
    expect(
      invitationDateLine({ ...night, startsAt: "2027-01-22T22:30:00Z", endsAt: undefined }),
    ).toBe("Friday 22 January, 10:30pm, London");
  });

  it("puts the hours on the ticket until there's a doors time", () => {
    expect(formatEventHours(night)).toBe("22:00 – 3:00");
    expect(formatEventHours({ ...night, doorsAt: "2027-01-22T21:30:00Z" })).toBe("Doors 21:30");
  });
});

describe("the party's emails", () => {
  const draw = (index: number, event: Partial<EventRecord>) =>
    renderGuestEmail({
      event: {
        startsAt: "2027-01-22T22:00:00Z",
        endsAt: "2027-01-23T03:00:00Z",
        timezone: "Europe/London",
        area: "London",
        ...event,
      } as EventRecord,
      design: "film",
      subject: GUEST_EMAILS[index]!.subject,
      body: GUEST_EMAILS[index]!.body,
      recipientName: "Ada <b>Lovelace",
      ticketUrl: "https://example.com/ticket/ABC",
      origin: "https://example.com",
    });

  it("says when, where, and links the ticket", () => {
    const email = draw(0, { venueName: "The Hall", address: "1 Example Road, London E1 1AA" });
    expect(email.html).toContain('href="https://example.com/songs"');
    expect(email.html).toContain('href="https://example.com/present?design=');
    expect(email.html).toContain('href="https://example.com/shiny-shokoto?manage=1"');
    expect(email.subject).toBe("It's next Friday, Ada.");
    expect(email.html).toContain("Friday 22 January, 10pm to 3am<br>");
    expect(email.html).toContain("<strong>The Hall</strong>");
    expect(email.html).toContain("query=1%20Example%20Road%2C%20London%20E1%201AA");
    expect(email.html).toContain('href="https://example.com/ticket/ABC"');
    expect(email.text).toContain("Open your ticket (https://example.com/ticket/ABC)");
  });

  it("reminds guests about ID before the party and invites them to share photos afterwards", () => {
    const id = "Bring physical photo ID, no ID no entry.";
    for (const index of [0, 1]) {
      const { html, text } = draw(index, {});
      expect(html).toContain(id);
      expect(text).toContain(id);
      expect(html + text).not.toContain("Works even if");
    }
    const after = draw(2, {});
    expect(after.html + after.text).not.toContain(id);
    expect(after.text).toContain(
      "Have a look at the photos and share yours too, even the bad ones.",
    );
  });

  it("offers the WhatsApp to somebody waiting, and not to somebody turned down", () => {
    vi.stubEnv("INVITATION_WHATSAPP_URL", "https://chat.whatsapp.com/Example");
    const standing = (standing: "waiting" | "declined") =>
      renderStandingEmail({
        event: { startsAt: "2027-01-22T22:00:00Z", timezone: "Europe/London" } as EventRecord,
        design: "film",
        name: "Ada",
        standing,
        origin: "https://example.com",
      });
    expect(standing("waiting").html).toContain('href="https://chat.whatsapp.com/Example"');
    expect(standing("waiting").html).toContain('href="https://example.com/shiny-shokoto?manage=1"');
    expect(standing("declined").html + standing("declined").text).not.toContain("whatsapp");
    vi.unstubAllEnvs();
  });

  it("tells somebody waiting the city, and that the address comes later", () => {
    const { html, text } = renderStandingEmail({
      event: {
        startsAt: "2027-01-22T22:00:00Z",
        timezone: "Europe/London",
        area: "London",
        venueName: "The Hall",
        address: "1 Example Road, E1 1AA",
      } as EventRecord,
      design: "film",
      name: "Ada",
      standing: "waiting",
      origin: "https://example.com",
    });
    expect(text).toContain("Friday 22 January, 10pm, London");
    expect(text).toContain("You'll get the address with your ticket.");
    expect(html + text).not.toMatch(/The Hall|Example Road/);
  });

  it("leaves nothing unfilled, even without a venue", () => {
    for (const index of GUEST_EMAILS.keys()) {
      const { html, text } = draw(index, {});
      expect(html + text).not.toMatch(/\{\{|\*\*|undefined/);
    }
  });
});

describe("invitation signatures", () => {
  it("keeps drawn strokes, rounded, and drops anything else on the point", () => {
    expect(
      parseSignature({
        aspect: 1.51234567,
        strokes: [
          [
            [0.123456789, 0.5, 9],
            [0.2, 0.6],
          ],
          [],
        ],
      }),
    ).toEqual({
      aspect: 1.5123,
      strokes: [
        [
          [0.1235, 0.5],
          [0.2, 0.6],
        ],
      ],
    });
  });

  it("keeps a typed name", () => {
    expect(parseSignature({ typed: "  Ada   L " })).toEqual({ typed: "Ada L" });
  });

  it.each([
    ["nothing", null],
    ["an empty pad", { aspect: 1, strokes: [] }],
    ["only empty strokes", { aspect: 1, strokes: [[]] }],
    ["a blank typed name", { typed: "   " }],
    ["a very long typed name", { typed: "a".repeat(41) }],
    ["points off the pad", { aspect: 1, strokes: [[[9, 0]]] }],
    ["points that are not numbers", { aspect: 1, strokes: [[["0", "<svg>"]]] }],
    ["a missing aspect", { strokes: [[[0, 0]]] }],
    ["too many points", { aspect: 1, strokes: [Array.from({ length: 6_001 }, () => [0, 0])] }],
  ])("refuses %s", (_, value) => {
    expect(parseSignature(value)).toBeNull();
  });

  it("draws strokes as a PNG for the email, and leaves typed names to the text", async () => {
    const drawn = await renderSignaturePng(
      {
        aspect: 2,
        strokes: [
          [
            [0.1, 0.1],
            [0.6, 0.7],
          ],
        ],
      },
      "#000000",
    );
    expect(drawn?.png.subarray(1, 4).toString()).toBe("PNG");
    expect(await renderSignaturePng({ typed: "Ada" }, "#000000")).toBeNull();
  });
});

describe("invitation names and presents", () => {
  it("reads an Instagram name however it was pasted", () => {
    for (const typed of [
      "ada.shines",
      " @Ada.Shines ",
      "instagram.com/ada.shines",
      "https://www.instagram.com/ada.shines/?igsh=abc123",
    ]) {
      expect(parseInstagram(typed)).toBe("ada.shines");
    }
    expect(parseInstagram("  ")).toBeUndefined();
    expect(parseInstagram(undefined)).toBeUndefined();
    expect(parseInstagram("not a handle")).toBeNull();
    expect(parseInstagram("javascript:alert(1)")).toBeNull();
  });

  it("uses the first name", () => {
    expect(firstName("  Adaeze Test ")).toBe("Adaeze");
  });

  it("takes whole pence from £1 to £500", () => {
    expect([100, 500, 50_000].every(isPresentAmount)).toBe(true);
    expect([99, 50_001, 100.5, "500", Number.NaN, null].some(isPresentAmount)).toBe(false);
  });

  it("refuses an amount before it reaches Stripe", async () => {
    expect(await startPresent(1, "http://localhost")).toMatchObject({ ok: false, status: 400 });
  });

  it("tells presents from ticket orders", () => {
    expect(isPresentPayment({ metadata: { kind: "birthday-present" } })).toBe(true);
    expect(isPresentPayment({ metadata: { eventSlug: "shiny-shokoto" } })).toBe(false);
    expect(isPresentPayment({ metadata: null })).toBe(false);
  });
});
