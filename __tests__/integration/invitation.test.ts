import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

process.env.AUTH_SECRET = "test-secret-value-long-enough-to-pass";
vi.stubGlobal("__BUILD_ID__", "test");

vi.mock("@/lib/platform/redis.server", () => ({
  getRedis: () => null,
  getRedisRestConfig: () => null,
}));
const sendEmail = vi.hoisted(() => vi.fn());
vi.mock("@/lib/platform/email.server", async (original) => ({
  ...(await original<typeof import("@/lib/platform/email.server")>()),
  sendEmail,
}));

import { applySchema, closeDatabase, describeWithDatabase, truncateAll } from "../helpers/postgres";
import {
  answerInvitation,
  invitePlusOne,
} from "@/features/event-operations/invitation-reply.server";
import { handleStripeWebhookEvent } from "@/features/event-operations/stripe-webhook.server";
import { normaliseEventInput } from "@/features/events/events.server";
import { putEvent } from "@/features/events/store.server";
import { homepageTakeover, invitationDocument } from "@/features/invitation/document.server";
import {
  closeWall,
  eventForWall,
  listWall,
  readAdminView,
  rotateWallToken,
  setReplyHidden,
  setTakeover,
} from "@/features/invitation/store.server";
import { forgetTakeover } from "@/features/invitation/takeover.server";
import { INVITATION_EVENT_SLUG as SLUG } from "@/features/invitation/types";
import { buildTicketQrPayload } from "@/features/tickets/qr.server";
import { redeemTicket, voidTicket } from "@/features/tickets/tickets.server";
import { query } from "@/lib/platform/postgres.server";

const context = { origin: "http://localhost", signal: new AbortController().signal };
const signature = {
  aspect: 2,
  strokes: [
    [
      [0.1, 0.2],
      [0.8, 0.7],
    ] as [number, number][],
  ],
};

async function seed(status: "published" | "draft" = "published", quantity = 5) {
  const event = normaliseEventInput({
    slug: SLUG,
    title: "Shiny Shokoto",
    status,
    area: "London",
    startsAt: new Date(Date.now() + 86_400_000).toISOString(),
    ticketTypes: [
      { id: "guest", name: "Guest", priceMinor: 0, currency: "GBP", quantity, perPersonLimit: 1 },
    ],
  });
  if (!event.ok) throw new Error(event.error);
  await putEvent(event.value);
}

const answer = (email = "ada@example.com", name = "Ada Lovelace") =>
  answerInvitation(
    { design: "ring", name, email, phone: "07700900123", marketingOptIn: false, signature },
    context,
  );

async function signIn(email?: string, name?: string) {
  const result = await answer(email, name);
  if (!result.ok || result.already) throw new Error("Expected a new reply");
  return result.ticketId;
}

const page = (path: string, headers: Record<string, string> = {}) =>
  new Request(`http://localhost${path}`, { headers: { accept: "text/html", ...headers } });

const configIn = async (response: Response | null) =>
  JSON.parse(
    /<script type="application\/json" id="invitation">(.*?)<\/script>/s.exec(
      (await response?.text()) ?? "",
    )?.[1] ?? "null",
  ) as { design: string; guest?: { name: string; plusOne: string | null } } | null;

describeWithDatabase("invitation (postgres)", () => {
  beforeAll(applySchema);
  afterAll(closeDatabase);
  beforeEach(async () => {
    await truncateAll();
    forgetTakeover();
    sendEmail.mockReset().mockResolvedValue({ ok: true, id: "email" });
  });

  it("gives a guest a ticket, keeps their signature and emails both", async () => {
    await seed();
    expect(await answer()).toMatchObject({ ok: true, already: false, emailed: true });
    const { replies } = await readAdminView(SLUG);
    expect(replies).toHaveLength(1);
    expect(replies[0]).toMatchObject({
      name: "Ada Lovelace",
      email: "ada@example.com",
      phone: "07700900123",
      design: "ring",
      signature,
      hidden: false,
    });
    expect(sendEmail.mock.calls[0][0]).toMatchObject({
      to: "ada@example.com",
      subject: "You're in, Ada.",
    });
  });

  it("sends the ticket again for the same email without naming it or adding another", async () => {
    await seed();
    await signIn();
    expect(await answer(" ADA@example.com", "Somebody Else")).toEqual({
      ok: true,
      already: true,
      emailed: true,
    });
    const { replies } = await readAdminView(SLUG);
    expect(replies.map((reply) => reply.name)).toEqual(["Ada Lovelace"]);
  });

  it("lets two taps at once through as one guest", async () => {
    await seed();
    const results = await Promise.all([answer(), answer()]);
    expect(results.every((result) => result.ok)).toBe(true);
    expect((await readAdminView(SLUG)).replies).toHaveLength(1);
  });

  it("closes when the list is full or the event is not published", async () => {
    await seed("published", 1);
    await signIn();
    expect(await answer("late@example.com")).toMatchObject({ ok: false, status: 409 });
    await seed("draft");
    expect(await answer("other@example.com")).toMatchObject({ ok: false, status: 409 });
    expect(await invitationDocument(page("/shiny-shokoto"))).toBeNull();
  });

  it("sends one +1 per guest, never to themselves", async () => {
    await seed();
    const ticketId = await signIn();
    const bring = (email: string, ticket = ticketId) =>
      invitePlusOne({ ticketId: ticket, name: "Kemi Ade", email }, context);
    expect(await bring("ada@example.com")).toMatchObject({ ok: false, status: 400 });
    expect(await bring("kemi@example.com", "NOPE")).toMatchObject({ ok: false, status: 404 });
    expect(await bring("kemi@example.com")).toEqual({ ok: true, name: "Kemi" });
    expect(await bring("tobi@example.com")).toMatchObject({ ok: false, status: 409 });
    expect((await readAdminView(SLUG)).replies[0].plusOne).toBe("Kemi Ade");
  });

  it("gives the +1 back when their email could not be sent", async () => {
    await seed();
    const ticketId = await signIn();
    const input = { ticketId, name: "Kemi", email: "kemi@example.com" };
    sendEmail.mockResolvedValueOnce({ ok: false, error: "down" });
    expect(await invitePlusOne(input, context)).toMatchObject({ ok: false, status: 502 });
    expect(await invitePlusOne(input, context)).toEqual({ ok: true, name: "Kemi" });
  });

  it("shows live signatures on the wall, first names only, and marks arrivals", async () => {
    await seed();
    await signIn();
    await signIn("tobi@example.com", "Tobi B");
    const ids = await query<{ id: string; holder_name: string }>(
      "select id, holder_name from tickets",
    );
    const idOf = (name: string) => ids.find((row) => row.holder_name === name)?.id ?? "";

    expect(await listWall(SLUG)).toMatchObject([{ name: "Ada" }, { name: "Tobi" }]);
    await redeemTicket({ scanned: buildTicketQrPayload(idOf("Ada Lovelace")), eventSlug: SLUG });
    const [ada] = await listWall(SLUG);
    expect(ada.arrivedAt).toBeTruthy();

    await voidTicket(idOf("Tobi B"));
    expect(await listWall(SLUG)).toHaveLength(1);
    expect(await setReplyHidden(SLUG, ada.id, true)).toBe(true);
    expect(await listWall(SLUG)).toHaveLength(0);
    expect(await setReplyHidden("another-event", ada.id, false)).toBe(false);
  });

  it("replaces and turns off the wall's address", async () => {
    await seed();
    const first = await rotateWallToken(SLUG);
    const second = await rotateWallToken(SLUG);
    expect(await eventForWall(first)).toBeNull();
    expect(await eventForWall(second)).toBe(SLUG);
    await closeWall(SLUG);
    expect(await eventForWall(second)).toBeNull();
    expect(await eventForWall("' or 1=1")).toBeNull();
  });

  it("takes over the homepage only when switched on, for browsers that did not skip it", async () => {
    await seed();
    expect(await homepageTakeover(page("/"))).toBeNull();
    await setTakeover(SLUG, true);
    forgetTakeover();
    expect(await homepageTakeover(page("/"))).toBeInstanceOf(Response);
    expect(await homepageTakeover(page("/?site=1"))).toBeNull();
    expect(await homepageTakeover(page("/", { cookie: "a=b; mh-site=1" }))).toBeNull();
    expect(await homepageTakeover(page("/", { accept: "application/json" }))).toBeNull();
    await seed("draft");
    forgetTakeover();
    expect(await homepageTakeover(page("/"))).toBeNull();
  });

  it("deals one of five and remembers it, unless a design is asked for", async () => {
    await seed();
    const dealt = await invitationDocument(page("/shiny-shokoto"));
    const cookie = dealt?.headers.get("set-cookie") ?? "";
    const design = /^mh-invitation=(letter|film|player|ring|cloth);/.exec(cookie)?.[1];
    expect((await configIn(dealt))?.design).toBe(design);
    const back = await invitationDocument(
      page("/shiny-shokoto", { cookie: `mh-invitation=${design}` }),
    );
    expect((await configIn(back))?.design).toBe(design);
    const asked = await invitationDocument(page("/shiny-shokoto?design=cloth"));
    expect(asked?.headers.has("set-cookie")).toBe(false);
    expect((await configIn(asked))?.design).toBe("cloth");
  });

  it("brings a guest back to their own invitation, and escapes their name", async () => {
    await seed();
    const ticketId = await signIn("x@example.com", "</script><b> X");
    const response = await invitationDocument(page(`/shiny-shokoto?ticket=${ticketId}`));
    const body = (await response?.clone().text()) ?? "";
    expect(body).not.toContain("</script><b>");
    expect(await configIn(response)).toMatchObject({
      design: "ring",
      guest: { name: "</script><b>", plusOne: null },
    });
    expect(
      (await configIn(await invitationDocument(page("/shiny-shokoto?ticket=NOPE"))))?.guest,
    ).toBeUndefined();
  });

  it("leaves tickets alone when a present is paid for", async () => {
    await seed();
    await handleStripeWebhookEvent(
      {
        type: "checkout.session.completed",
        data: { object: { id: "cs_1", metadata: { kind: "birthday-present", eventSlug: SLUG } } },
      } as never,
      "http://localhost",
    );
    expect(await query("select id from tickets")).toHaveLength(0);
  });
});
