import { createFixToken } from "@/features/invitation/fix-token.server";
import {
  previewEventBroadcast,
  queueEventBroadcast,
} from "@/features/communications/event-broadcast.server";
import { accountRsvps, rsvpRecipients } from "@/features/invitation/active.server";
import {
  shinyInvitation,
  INVITATION_DESIGNS,
  isInvitationDesign,
} from "@/features/invitation/types";
import {
  editInvitation,
  editGuestContact,
  editInvitee,
  managedInvitation,
  redoSignature,
} from "@/features/event-operations/manage-invitation.server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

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
  approveRequest,
  correctRequestEmail,
  declineRequest,
  fixOwnEmail,
  inviteToNext,
  invitePlusOne,
  markCantMakeIt,
  moveToWaiting,
  removeGuest,
} from "@/features/event-operations/invitation-reply.server";
import {
  createStarterPlan,
  previewCommunicationStage,
  sendCommunicationStageNow,
} from "@/features/communications/communication-plans.server";
import { revealEmailLedgerRecipient } from "@/features/email-operations/email-operations.server";
import { handleStripeWebhookEvent } from "@/features/event-operations/stripe-webhook.server";
import { normaliseEventInput } from "@/features/events/events.server";
import { putEvent } from "@/features/events/store.server";
import { sendOperationsDigests } from "@/features/attendee-operations/notifications.server";
import { hashEmailRecipient } from "@/lib/platform/email-outbox.server";
import { updateTicketHolder } from "@/features/tickets/store.server";
import { homepageTakeover, invitationDocument } from "@/features/invitation/document.server";
import {
  closeWall,
  eventForNote,
  eventForWall,
  listWall,
  plusOnesLeft,
  readAdminView,
  venueRsvps,
  readWallExtras,
  removeUnansweredPlusOne,
  rotateWallToken,
  saveNote,
  setApproval,
  setNoteHidden,
  setNotes,
  setPlusOnes,
  setReplyHidden,
  setTakeover,
  setWords,
  waitingNames,
} from "@/features/invitation/store.server";
import { forgetTakeover } from "@/features/invitation/takeover.server";
import { INVITATION_EVENT_SLUG as SLUG, WALL_WORDS } from "@/features/invitation/types";
import { buildTicketQrPayload } from "@/features/tickets/qr.server";
import { getDoorParties, redeemTicket, voidTicket } from "@/features/tickets/tickets.server";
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

/** Most tests are about guests who are straight in; the ones about asking first pass `approval`. */
async function seed(
  status: "published" | "draft" = "published",
  quantity = 5,
  { approval = false, salesEnd }: { approval?: boolean; salesEnd?: string } = {},
) {
  const event = normaliseEventInput({
    slug: SLUG,
    title: "Shiny Shokoto",
    status,
    area: "London",
    startsAt: new Date(Date.now() + 86_400_000).toISOString(),
    ticketTypes: [
      {
        id: "guest",
        name: "Guest",
        priceMinor: 0,
        currency: "GBP",
        quantity,
        perPersonLimit: 1,
        salesEnd,
      },
    ],
  });
  if (!event.ok) throw new Error(event.error);
  await putEvent(event.value);
  await setApproval(SLUG, approval);
}

const answer = (email = "ada@example.com", name = "Ada Lovelace", marketingOptIn = false) =>
  answerInvitation(
    {
      design: "ring",
      name,
      email,
      phone: "07700900123",
      instagram: "ada.shines",
      marketingOptIn,
      signature,
    },
    context,
  );

async function signIn(email?: string, name?: string) {
  const result = await answer(email, name);
  if (!result.ok || !("ticketId" in result)) throw new Error("Expected a new reply");
  return result.ticketId;
}

const page = (path: string, headers: Record<string, string> = {}) =>
  new Request(`http://localhost${path}`, { headers: { accept: "text/html", ...headers } });

const configIn = async (response: Response | null) =>
  JSON.parse(
    /<script type="application\/json" id="invitation">(.*?)<\/script>/s.exec(
      (await response?.text()) ?? "",
    )?.[1] ?? "null",
  ) as {
    design: string;
    guest?: { name: string; plusOnesLeft: number };
  } | null;

describeWithDatabase("invitation (postgres)", () => {
  beforeAll(applySchema);
  afterAll(closeDatabase);
  beforeEach(async () => {
    await truncateAll();
    forgetTakeover();
    sendEmail.mockReset().mockResolvedValue({ ok: true, id: "email" });
  });

  it("lets only verified owners edit, keeps approval and ticket, and withdraws from the wall", async () => {
    await seed("published", 5, { approval: true });
    const first = await answer();
    if (!("waiting" in first) || !first.check) throw new Error("Expected a waiting reply");
    expect(sendEmail.mock.calls[0][0].html).toContain("Something wrong? Fix it");
    const { fix } = first.check;
    expect((await redoSignature({ fix: fix + "x", signature }, shinyInvitation)).status).toBe(409);
    expect((await redoSignature({ fix, signature: { typed: "Ada" } }, shinyInvitation)).ok).toBe(
      true,
    );
    const [{ id: person }] = await query<{ id: string }>(
      "insert into event_people default values returning id",
    );
    await query(
      `insert into event_person_identifiers(person_id,kind,value_hash,email_address,verified_at) values ($1,'email',repeat('a',64),'ada@example.com',now()),($1,'email',repeat('b',64),'new@example.com',now())`,
      [person],
    );
    const before = new Date(Date.now() + 1000).toISOString();
    expect(await accountRsvps(person)).toEqual([
      { slug: SLUG, href: "/shiny-shokoto?manage=1", title: "Shiny Shokoto", waiting: true },
    ]);
    expect(await rsvpRecipients(SLUG, before)).toHaveLength(1);
    expect(await rsvpRecipients(SLUG, new Date(0).toISOString())).toHaveLength(0);
    await query(
      "insert into email_suppressions(recipient_hash,reason,provider_message_id,first_occurred_at,last_occurred_at) values (encode(sha256('ada@example.com'::bytea),'hex'),'bounced','test',now(),now())",
    );
    expect(await rsvpRecipients(SLUG, before)).toEqual([]);
    await query("delete from email_suppressions where provider_message_id='test'");
    const broadcast = {
      slug: SLUG,
      subject: "Manage your RSVP",
      body: "[Manage my RSVP](https://milkandhenny.com/shiny-shokoto?manage=1)",
      rsvpBefore: before,
      requestId: "manage-rsvp-test-01",
    };
    expect(await previewEventBroadcast(broadcast)).toMatchObject({
      status: "ready",
      recipients: [{ email: "ada@example.com" }],
    });
    expect(await queueEventBroadcast(broadcast)).toMatchObject({ status: "queued", queued: 1 });
    expect(await queueEventBroadcast(broadcast)).toMatchObject({ status: "queued", queued: 0 });
    expect(await query("select channel from email_outbox where kind='event-broadcast'")).toEqual([
      { channel: "communications" },
    ]);
    const otherEvent = { ...shinyInvitation, slug: "other" };
    expect(await managedInvitation(person, null, otherEvent)).toBeNull();
    expect((await redoSignature({ fix, signature }, otherEvent)).status).toBe(409);
    const waiting = await managedInvitation(person, null, shinyInvitation);
    expect(waiting?.entry.signature).toEqual({ typed: "Ada" });
    const save = {
      action: "save",
      id: waiting?.entry.id,
      previousEmail: "ada@example.com",
      email: "new@example.com",
      name: "Ada B",
      phone: "+44 7700900123",
      instagram: "@ada",
      signature,
    };
    expect(
      (await editInvitation("0198e9d8-53d7-7db7-9834-8896a69f1bdb", save, shinyInvitation)).status,
    ).toBe(409);
    expect(
      (await editInvitation(person, { ...save, email: "other@example.com" }, shinyInvitation))
        .status,
    ).toBe(403);
    expect((await editInvitation(person, save, otherEvent)).status).toBe(409);
    expect((await editInvitation(person, save, shinyInvitation)).ok).toBe(true);
    expect((await redoSignature({ fix, signature }, shinyInvitation)).status).toBe(409);
    expect((await approveRequest(waiting!.entry.id, context)).ok).toBe(true);
    expect((await accountRsvps(person))[0]?.waiting).toBe(false);
    expect(await rsvpRecipients(SLUG, before)).toHaveLength(1);
    const admitted = await managedInvitation(person, null, shinyInvitation);
    expect(admitted?.entry).toMatchObject({
      name: "Ada B",
      phone: "+447700900123",
      instagram: "ada",
      email: "new@example.com",
      signature,
    });
    expect(admitted?.entry.ticket).toBeTruthy();
    expect((await editInvitation(person, save, shinyInvitation)).status).toBe(409);
    const edit = {
      ...save,
      id: admitted!.entry.id,
      previousEmail: "new@example.com",
      email: "ada@example.com",
      name: "Grace B",
      signature: { typed: "GB" },
    };
    expect((await editInvitation(person, edit, shinyInvitation)).ok).toBe(true);
    expect((await managedInvitation(person, null, shinyInvitation))?.entry).toMatchObject({
      ticket: admitted!.entry.ticket,
      signature: { typed: "GB" },
      name: "Grace B",
      email: "ada@example.com",
    });
    expect((await listWall(SLUG))[0].signature).toEqual({ typed: "GB" });
    expect(
      (
        await editInvitation(
          person,
          { ...edit, previousEmail: edit.email, action: "withdraw" },
          shinyInvitation,
        )
      ).ok,
    ).toBe(true);
    expect(await accountRsvps(person)).toEqual([]);
    expect(await rsvpRecipients(SLUG, before)).toEqual([]);
    expect(await managedInvitation(person, null, shinyInvitation)).toBeNull();
    expect(await listWall(SLUG)).toHaveLength(0);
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
      instagram: "ada.shines",
      design: "ring",
      signature,
      hidden: false,
    });
    expect(sendEmail.mock.calls[0][0]).toMatchObject({
      to: "ada@example.com",
      subject: "You're in, Ada.",
    });
  });

  it("puts the WhatsApp link in the ticket email and on a guest's own page, nowhere else", async () => {
    const group = "https://chat.whatsapp.com/TestGroup123";
    vi.stubEnv("INVITATION_WHATSAPP_URL", group);
    try {
      await seed();
      const ticket = await signIn();
      expect(sendEmail.mock.calls[0][0].html).toContain(`href="${group}"`);
      expect(sendEmail.mock.calls[0][0].text).toContain(group);
      const body = async (path: string) => (await invitationDocument(page(path)))?.text();
      expect(await body(`/shiny-shokoto?ticket=${ticket}`)).toContain(group);
      expect(await body("/shiny-shokoto")).not.toContain("chat.whatsapp.com");

      vi.stubEnv("INVITATION_WHATSAPP_URL", "javascript:alert(1)");
      await signIn("tobi@example.com", "Tobi B");
      expect(sendEmail.mock.calls[1][0].html).not.toContain("WhatsApp");
    } finally {
      vi.unstubAllEnvs();
    }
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
    expect(await bring("kemi@example.com")).toEqual({ ok: true, name: "Kemi", left: 0 });
    expect(await bring("tobi@example.com")).toMatchObject({ ok: false, status: 409 });
    const { plusOnes, replies } = await readAdminView(SLUG);
    expect(plusOnes).toMatchObject([
      { name: "Kemi Ade", inviter: "Ada Lovelace", inviterId: replies[0].id },
    ]);
  });

  it("keeps the inviter and relation when admin corrects an unanswered +1", async () => {
    await seed();
    const ticketId = await signIn();
    const previousEmail = "kemi@example.com";
    await invitePlusOne(
      { ticketId, name: "Kemi", email: previousEmail, relation: "sister" },
      context,
    );
    sendEmail.mockClear();
    const edit = (field: string, value: string) =>
      editInvitee(SLUG, { previousEmail, field, value }, new Request("http://localhost/"));
    expect(await edit("name", "Kemi Ade")).toBeNull();
    expect(sendEmail).not.toHaveBeenCalled();
    expect(await edit("email", "kemi.ade@example.com")).toBeNull();
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect((await readAdminView(SLUG)).plusOnes).toMatchObject([
      {
        name: "Kemi Ade",
        email: "kemi.ade@example.com",
        relation: "sister",
        inviter: "Ada Lovelace",
      },
    ]);
  });

  it("keeps a +1 with whoever brought them when their email is corrected", async () => {
    await seed();
    const ticketId = await signIn();
    await invitePlusOne({ ticketId, name: "Kemi Ade", email: "kemi@example.com" }, context);
    const kemi = await signIn("kemi@example.com", "Kemi Ade");
    await updateTicketHolder(kemi, { email: "kemi.a@example.com" });
    expect(await query("select guest_email from invitation_plus_ones")).toEqual([
      { guest_email: "kemi.a@example.com" },
    ]);
  });

  it("lets Abel give somebody more +1s, or none", async () => {
    await seed();
    const ticketId = await signIn();
    const bring = (email: string) =>
      invitePlusOne({ ticketId, name: "Kemi Ade", email, relation: "my sister" }, context);
    const [{ id }] = (await readAdminView(SLUG)).replies;

    expect(await setPlusOnes(SLUG, id, 0)).toBe(true);
    expect(await bring("kemi@example.com")).toMatchObject({ ok: false, status: 403 });
    expect(await setPlusOnes(SLUG, id, 2)).toBe(true);
    expect(await bring("kemi@example.com")).toMatchObject({ ok: true, left: 1 });
    expect(await bring("kemi@example.com")).toMatchObject({ ok: false, status: 409 });
    // Two at once can't both take the last one.
    const both = await Promise.all([bring("tobi@example.com"), bring("sam@example.com")]);
    expect(both.filter(({ ok }) => ok)).toHaveLength(1);

    const view = await readAdminView(SLUG);
    expect(view.replies[0].allowed).toBe(2);
    expect(view.plusOnes).toHaveLength(2);
    expect(view.plusOnes[0].relation).toBe("my sister");
    expect(await setPlusOnes("another-event", id, 3)).toBe(false);
  });

  it("lists who's waiting for the daily email, and whose +1 they are", async () => {
    await seed("published", 5, { approval: true });
    expect(await waitingNames()).toEqual([]);
    await answer();
    const [ada] = (await readAdminView(SLUG)).requests;
    await approveRequest(ada.id, context);
    const [ticket] = await query<{ id: string }>("select id from tickets");
    await invitePlusOne({ ticketId: ticket.id, name: "Kemi", email: "kemi@example.com" }, context);
    await answer("kemi@example.com", "Kemi Ade");
    expect(await waitingNames()).toEqual(["Kemi Ade (Ada Lovelace's +1)"]);

    vi.stubEnv("APP_BASE_URL", "https://example.com");
    await query(
      `insert into admin_alert_recipients
         (id,email_hash,email_hint,email_address,categories,event_slugs,cadence,digest_hour,status,verified_at)
       values ('alert_recipient_1',repeat('c',64),'a•••','abel@example.com',array['rsvps-waiting'],'{}','digest',9,'active',now())`,
    );
    sendEmail.mockClear();
    const nine = new Date("2026-12-28T09:10:00Z");
    expect(await sendOperationsDigests(new Date("2026-12-28T08:10:00Z"))).toMatchObject({
      queued: 0,
    });
    expect(await sendOperationsDigests(nine)).toMatchObject({ queued: 1 });
    expect(sendEmail.mock.calls[0][0]).toMatchObject({
      to: "abel@example.com",
      subject: "1 waiting for your yes",
      text: expect.stringContaining("Kemi Ade (Ada Lovelace's +1)"),
    });
    vi.unstubAllEnvs();
  });

  it("doesn't let a +1 bring a +1", async () => {
    await seed();
    const ada = await signIn();
    const bring = (ticketId: string, email: string) =>
      invitePlusOne({ ticketId, name: "Someone", email }, context);
    const guestOf = async (ticketId: string) =>
      (await configIn(await invitationDocument(page(`/shiny-shokoto?ticket=${ticketId}`))))?.guest;

    expect(await bring(ada, "Kemi@example.com")).toMatchObject({ ok: true });
    const kemi = await signIn("kemi@example.com", "Kemi Ade");
    expect(await guestOf(kemi)).toMatchObject({ plusOnesLeft: 0 });
    const sent = sendEmail.mock.calls.length;
    expect(await bring(kemi, "tobi@example.com")).toMatchObject({ ok: false, status: 403 });
    expect(sendEmail.mock.calls).toHaveLength(sent);

    // Being named by someone later takes nothing away from a guest who was already in.
    const tobi = await signIn("tobi@example.com", "Tobi B");
    expect(await guestOf(tobi)).toMatchObject({ plusOnesLeft: 1 });
    expect(await bring(tobi, "ada@example.com")).toMatchObject({ ok: true });
    expect(await guestOf(ada)).toMatchObject({ plusOnesLeft: 0 });
    expect(await guestOf(tobi)).toMatchObject({ plusOnesLeft: 0 });
  });

  it("lets somebody bring a +1 before they've had a yes, and keeps it once they're in", async () => {
    await seed("published", 9, { approval: true });
    const reply = await answer();
    if (!("waiting" in reply) || !reply.check) throw new Error("Expected a waiting reply");
    const { fix } = reply.check;
    const lastEmail = () => sendEmail.mock.calls.at(-1)![0];
    expect(lastEmail().text).toContain(
      "Add my +1: http://localhost/shiny-shokoto?manage=1#plus-one",
    );
    const bring = (email: string, token = fix) =>
      invitePlusOne({ fix: token, name: "Kemi Ade", email, relation: "my sister" }, context);

    expect(await bring("kemi@example.com", `${fix}x`)).toMatchObject({ ok: false, status: 404 });
    expect(await bring("ada@example.com")).toMatchObject({ ok: false, status: 400 });
    // Two at once can't both take the only place.
    const both = await Promise.all([bring("kemi@example.com"), bring("tobi@example.com")]);
    expect(both.filter(({ ok }) => ok)).toHaveLength(1);
    const [{ guest_email: email }] = await query<{ guest_email: string }>(
      "select guest_email from invitation_plus_ones",
    );
    expect(lastEmail()).toMatchObject({ to: email, subject: "Ada wants you there" });

    expect((await venueRsvps(SLUG)).unanswered).toBe(1);
    // The +1 waits like anyone else, under the person who named them, and can't bring anybody.
    await answer(email, "Kemi Ade");
    expect(lastEmail().text).not.toContain("Add my +1");
    expect(await waitingNames()).toEqual(["Ada Lovelace", "Kemi Ade (Ada Lovelace's +1)"]);
    let view = await readAdminView(SLUG);
    const ada = view.requests.find(({ name }) => name === "Ada Lovelace")!;
    const kemi = view.requests.find(({ name }) => name === "Kemi Ade")!;
    expect(view.plusOnes).toMatchObject([{ inviter: "Ada Lovelace", inviterId: ada.id }]);
    expect(kemi.broughtBy).toBe("Ada Lovelace");
    expect(await plusOnesLeft(kemi.id)).toMatchObject({ allowed: 0 });

    // A yes moves the +1 to the ticket, so there isn't a second one to give away.
    await approveRequest(ada.id, context);
    expect(lastEmail().text).toContain("Check +1 status");
    expect(lastEmail().text).not.toContain("Add my +1");
    view = await readAdminView(SLUG);
    expect(view.plusOnes).toMatchObject([
      { inviter: "Ada Lovelace", inviterId: view.replies[0].id, relation: "my sister" },
    ]);
    const [{ id: ticketId }] = await query<{ id: string }>("select id from tickets");
    expect(await plusOnesLeft(ticketId)).toEqual({ allowed: 1, left: 0 });
    expect(await bring("sam@example.com")).toMatchObject({ ok: false, status: 404 });
    expect(view.replies).toHaveLength(1);
    expect(view.requests).toMatchObject([{ id: kemi.id, status: "waiting" }]);
    expect(await venueRsvps(SLUG)).toEqual({
      pending: [{ holderName: "Kemi Ade", inviter: "Ada Lovelace" }],
      unanswered: 0,
    });
    await approveRequest(kemi.id, context);
    expect(await venueRsvps(SLUG)).toEqual({ pending: [], unanswered: 0 });
    expect((await getDoorParties(SLUG)).size).toBe(1);
  });

  it("leaves a +1's own answer standing when whoever named them is turned down", async () => {
    await seed("published", 9, { approval: true });
    const reply = await answer();
    if (!("waiting" in reply) || !reply.check) throw new Error("Expected a waiting reply");
    const guest = { name: "Kemi Ade", email: "kemi@example.com" };
    await invitePlusOne({ fix: reply.check.fix, ...guest }, context);
    const [ada] = (await readAdminView(SLUG)).requests;
    await declineRequest(ada.id, context);
    await answer(guest.email, guest.name);
    const view = await readAdminView(SLUG);
    expect(view.requests.map(({ name, status }) => `${name} ${status}`)).toEqual([
      "Ada Lovelace out",
      "Kemi Ade waiting",
    ]);
    expect(
      await invitePlusOne(
        { fix: reply.check.fix, name: "Tobi", email: "tobi@example.com" },
        context,
      ),
    ).toMatchObject({ ok: false, status: 404 });
  });

  it("gives the +1 back when their email could not be sent", async () => {
    await seed();
    const ticketId = await signIn();
    const input = { ticketId, name: "Kemi", email: "kemi@example.com" };
    sendEmail.mockResolvedValueOnce({ ok: false, error: "down" });
    expect(await invitePlusOne(input, context)).toMatchObject({ ok: false, status: 502 });
    expect(await invitePlusOne(input, context)).toEqual({ ok: true, name: "Kemi", left: 0 });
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

  it("takes over the homepage only when switched on, for every browser and link preview", async () => {
    await seed();
    expect(await homepageTakeover(page("/"))).toBeNull();
    await setTakeover(SLUG, true);
    forgetTakeover();
    expect(await homepageTakeover(page("/"))).toBeInstanceOf(Response);
    expect(await homepageTakeover(page("/?site=1"))).toBeNull();
    // Left behind by a button that is gone: it must not keep hiding the invitation.
    expect(await homepageTakeover(page("/", { cookie: "a=b; mh-site=1" }))).toBeInstanceOf(
      Response,
    );
    expect(await homepageTakeover(page("/", { accept: "*/*" }))).toBeInstanceOf(Response);
    expect(await homepageTakeover(page("/", { accept: "application/json" }))).toBeNull();
    await seed("draft");
    forgetTakeover();
    expect(await homepageTakeover(page("/"))).toBeNull();
  });

  it("stores future design keys but only renders registered styles", async () => {
    await seed();
    const ticket = await signIn();
    await setApproval(SLUG, true);
    await answer("waiting@example.com");
    const future = "next-look_2";
    expect(isInvitationDesign(future)).toBe(false);
    for (const table of ["invitation_requests", "invitation_replies"]) {
      const rows = await query(`update ${table} set design=$1 returning design`, [future]);
      expect(rows).toHaveLength(1);
      await expect(query(`update ${table} set design=$1`, ["../invalid"])).rejects.toMatchObject({
        code: "23514",
      });
    }
    const response = await invitationDocument(page(`/shiny-shokoto?ticket=${ticket}`));
    expect((await configIn(response))?.design).toBe("letter");
    const preview = await previewEventBroadcast({
      slug: SLUG,
      subject: "Hello",
      body: "Test",
      rsvpBefore: new Date(Date.now() + 1000).toISOString(),
    });
    expect(preview).toMatchObject({ designCounts: { letter: 2 } });
  });

  it("deals a registered design and remembers it, unless a design is asked for", async () => {
    await seed();
    const dealt = await invitationDocument(page("/shiny-shokoto"));
    const cookie = dealt?.headers.get("set-cookie") ?? "";
    const design = /^mh-invitation=([^;]+);/.exec(cookie)?.[1];
    expect(INVITATION_DESIGNS).toContain(design);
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
      guest: { name: "</script><b>", plusOnesLeft: 1 },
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

  describe("when Abel says who's in", () => {
    const ask = async (quantity?: number, salesEnd?: string) => {
      await seed("published", quantity, { approval: true, salesEnd });
      expect(await answer()).toMatchObject({ ok: true, waiting: true, emailed: true });
      const [request] = (await readAdminView(SLUG)).requests;
      sendEmail.mockClear();
      return request.id;
    };
    const subjects = () => sendEmail.mock.calls.map(([message]) => message.subject);

    it("asks first unless it is switched off", async () => {
      await seed("published", 5, { approval: true });
      await query("delete from invitations");
      expect(await answer()).toMatchObject({ waiting: true });
    });

    it("keeps an answer without giving a ticket or a place on the wall", async () => {
      await seed("published", 5, { approval: true });
      expect(await answer()).toMatchObject({ ok: true, waiting: true, emailed: true });
      expect(await answer(" ADA@example.com")).toMatchObject({ waiting: true });
      expect(await query("select id from tickets")).toHaveLength(0);
      expect(await listWall(SLUG)).toHaveLength(0);
      const { requests, replies } = await readAdminView(SLUG);
      expect(replies).toHaveLength(0);
      expect(requests).toMatchObject([
        {
          name: "Ada Lovelace",
          email: "ada@example.com",
          phone: "07700900123",
          instagram: "ada.shines",
        },
      ]);
      expect(subjects()[0]).toBe("I've got you down, Ada.");
    });

    it("keeps the original RSVP day when a waiting guest is approved later", async () => {
      const id = await ask();
      await query("update invitation_requests set created_at='2026-08-13T18:00:00Z' where id=$1", [
        id,
      ]);
      expect(
        await approveRequest(id, context, { email: "ada@example.com", name: "Ada Lovelace" }),
      ).toMatchObject({ ok: true });
      expect((await readAdminView(SLUG)).replies[0].createdAt).toBe("2026-08-13T18:00:00.000Z");
    });

    it("stops a reviewed batch on changed details or a subsequent decline", async () => {
      const id = await ask();
      const expected = { email: "ada@example.com", name: "Ada Lovelace" };
      expect(
        await approveRequest(id, context, { ...expected, email: "previous@example.com" }),
      ).toMatchObject({ ok: false, status: 409 });
      expect(await approveRequest(id, context, { ...expected, name: "Old name" })).toMatchObject({
        ok: false,
        status: 409,
      });
      expect(subjects()).toEqual([]);
      await declineRequest(id, context);
      expect(await approveRequest(id, context, expected)).toMatchObject({ ok: false, status: 409 });
      expect(await query("select id from tickets")).toHaveLength(0);
    });

    it("gives the ticket, the email and the wall when they are let in", async () => {
      const id = await ask();
      expect(await approveRequest(id, context)).toEqual({ ok: true, emailed: true });
      expect(await approveRequest(id, context)).toEqual({ ok: true, emailed: true });
      expect(subjects()).toEqual(["You're in, Ada."]);
      expect(await listWall(SLUG)).toMatchObject([{ name: "Ada", signature }]);
      const { requests, replies } = await readAdminView(SLUG);
      expect(replies).toMatchObject([
        { email: "ada@example.com", phone: "07700900123", instagram: "ada.shines" },
      ]);
      expect(requests.filter((request) => request.status === "waiting")).toHaveLength(0);
      expect(await answer()).toMatchObject({ already: true });
    });

    it("edits one field without changing the signature, losing a ticket or sending mail", async () => {
      const id = await ask();
      const edit = (field: string, previous: string, value: string) =>
        editGuestContact(SLUG, { id, field, previous, value, state: "waiting" });
      expect(await edit("phone", "07700900123", "+44 7700 900234")).toBeNull();
      expect((await edit("phone", "07700900123", ""))?.status).toBe(409);
      expect((await edit("name", "Ada", " "))?.status).toBe(400);
      const [request] = (await readAdminView(SLUG)).requests;
      expect(await edit("name", request.name, "Ada King")).toBeNull();
      expect(subjects()).toEqual([]);
      await approveRequest(id, context);
      const [reply] = (await readAdminView(SLUG)).replies;
      expect(reply).toMatchObject({ name: "Ada King", phone: "+447700900234", signature });
      expect(
        await editGuestContact(SLUG, {
          id: reply.id,
          state: "in",
          field: "email",
          previous: reply.email,
          value: "ada.king@example.com",
        }),
      ).toBeNull();
      expect((await readAdminView(SLUG)).replies[0]).toMatchObject({
        id: reply.id,
        email: "ada.king@example.com",
        signature,
      });
      expect(subjects()).toHaveLength(1);
    });

    it("corrects a mistyped address and sends the email again", async () => {
      const id = await ask();
      const fix = (email: string) => correctRequestEmail(id, email, context);
      await query(
        `insert into email_outbox (id, idempotency_key, channel, recipient_hash, status, kind)
         values (gen_random_uuid(), $1, 'tickets', repeat('a', 64), 'failed', 'invitation')`,
        [`invitation:waiting:${id}`],
      );
      expect((await readAdminView(SLUG)).requests[0].emailFailed).toBe(true);
      const [bounced] = await query<{ id: string }>(
        `update email_outbox set recipient_hash = $1, context = $2::jsonb returning id`,
        [hashEmailRecipient("ada@example.com"), JSON.stringify({ eventSlug: SLUG })],
      );
      expect(await revealEmailLedgerRecipient(bounced.id)).toBe("ada@example.com");

      expect(await fix("ada@")).toMatchObject({ ok: false, status: 400 });
      expect(await fix("ada@example.com")).toMatchObject({ ok: false, status: 409 });
      await answer("tobi@example.com", "Tobi B");
      expect(await fix("tobi@example.com")).toMatchObject({ ok: false, status: 409 });
      sendEmail.mockClear();

      expect(await fix(" Ada.L@example.com")).toEqual({ ok: true, emailed: true });
      expect(sendEmail.mock.calls.map(([message]) => [message.to, message.subject])).toEqual([
        ["ada.l@example.com", "I've got you down, Ada."],
      ]);
      // So the old address's bounce closes itself when this one arrives.
      expect(sendEmail.mock.calls[0][1].context.replacesRecipient).toBe(
        hashEmailRecipient("ada@example.com"),
      );
      expect(await approveRequest(id, context)).toMatchObject({ ok: true });
      expect((await readAdminView(SLUG)).replies[0].email).toBe("ada.l@example.com");
      expect(await fix("new@example.com")).toMatchObject({ ok: false, status: 404 });
    });

    it("lets whoever just answered correct their own email, and only them", async () => {
      await seed("published", 5, { approval: true });
      const first = await answer("daa@example.com", "Ada L", true);
      if (!("waiting" in first) || !first.check) throw new Error("expected something to check");
      const { email, fix } = first.check;
      expect(email).toBe("daa@example.com");
      // Anyone can type somebody else's address. That must not hand them the way to change it.
      expect(await answer("daa@example.com")).toEqual({
        ok: true,
        waiting: true,
        emailed: true,
        check: undefined,
      });

      const change = (token: string, address: string) =>
        fixOwnEmail({ fix: token, email: address }, context);
      expect(await change(`${fix.slice(0, -1)}!`, "ada@example.com")).toMatchObject({
        status: 409,
      });
      expect(await change("", "ada@example.com")).toMatchObject({ status: 409 });
      expect(await change(fix, "ada@")).toMatchObject({ status: 400 });
      expect(await change(fix, "DAA@example.com")).toMatchObject({ status: 400 });
      sendEmail.mockClear();

      const fixed = await change(fix, "ada@example.com");
      expect(fixed).toMatchObject({ ok: true, email: "ada@example.com", emailed: true });
      expect(sendEmail.mock.calls.map(([message]) => message.to)).toEqual(["ada@example.com"]);
      expect((await readAdminView(SLUG)).requests.map((request) => request.email)).toEqual([
        "ada@example.com",
      ]);
      // Their yes to hearing about other nights goes with them.
      expect(
        await query(
          "select email, marketing_opted_in as yes from communication_contacts order by email",
        ),
      ).toEqual([
        { email: "ada@example.com", yes: true },
        { email: "daa@example.com", yes: false },
      ]);

      // The old way in is spent; the new one works until somebody decides.
      expect(await change(fix, "x@example.com")).toMatchObject({ status: 409 });
      if (!fixed.ok || !fixed.fix) throw new Error("expected another go");
      const [request] = (await readAdminView(SLUG)).requests;
      await approveRequest(request.id, context);
      expect(await change(fixed.fix, "x@example.com")).toMatchObject({ status: 409 });
    });

    it("saves a yes to the next one from whoever just answered, and only them", async () => {
      const contacts = () =>
        query(
          "select email, marketing_opted_in as yes from communication_contacts where email like 'next-%' order by email",
        );
      await seed("published", 5, { approval: true });
      const waiting = await answer("next-ada@example.com");
      if (!("waiting" in waiting) || !waiting.check) throw new Error("expected a way back");
      expect(await contacts()).toEqual([]);
      const { fix } = waiting.check;
      expect(await inviteToNext("")).toMatchObject({ status: 409 });
      expect(await inviteToNext(`${fix.slice(0, -1)}!`)).toMatchObject({ status: 409 });
      expect(await contacts()).toEqual([]);
      expect(await inviteToNext(fix)).toEqual({ ok: true });
      expect(await inviteToNext(fix)).toEqual({ ok: true });
      expect(await contacts()).toEqual([{ email: "next-ada@example.com", yes: true }]);

      await setApproval(SLUG, false);
      const ticket = await signIn("next-tobi@example.com", "Tobi B");
      expect(await inviteToNext(`${ticket}.nope`)).toMatchObject({ status: 409 });
      const redo = createFixToken({ id: ticket, email: "next-tobi@example.com" });
      expect(await inviteToNext(redo ?? "")).toEqual({ ok: true });
      expect(await contacts()).toEqual([
        { email: "next-ada@example.com", yes: true },
        { email: "next-tobi@example.com", yes: true },
      ]);
    });

    it("gives one ticket when they are let in twice at once", async () => {
      const id = await ask();
      await Promise.all([approveRequest(id, context), approveRequest(id, context)]);
      expect(await query("select id from tickets")).toHaveLength(1);
    });

    it("tells someone no, keeps it no, and can change its mind", async () => {
      const id = await ask();
      expect(await declineRequest(id, context)).toEqual({ ok: true, emailed: true });
      expect(subjects()).toEqual(["I can't fit you in, Ada."]);
      expect(await answer()).toMatchObject({ ok: false, status: 409 });
      await setApproval(SLUG, false);
      expect(await answer()).toMatchObject({ ok: false, status: 409 });
      expect(await approveRequest(id, context)).toMatchObject({ ok: true });
      expect(await listWall(SLUG)).toHaveLength(1);
    });

    it("takes a guest off, cancels their ticket and tells them", async () => {
      await approveRequest(await ask(), context);
      sendEmail.mockClear();
      const [reply] = (await readAdminView(SLUG)).replies;
      expect(await removeGuest(reply.id, context)).toEqual({ ok: true, emailed: true });
      expect(subjects()).toEqual(["You're off the list, Ada."]);
      expect(await query("select id from tickets where status = 'valid'")).toHaveLength(0);
      expect(await listWall(SLUG)).toHaveLength(0);
      expect(await answer()).toMatchObject({ ok: false, status: 409 });
      expect(await removeGuest(reply.id, context)).toMatchObject({ ok: false, status: 404 });
      const [request] = (await readAdminView(SLUG)).requests;
      expect(await approveRequest(request.id, context)).toMatchObject({ ok: true });
    });

    it("moves a guest back to waiting with their place, signature and +1", async () => {
      const id = await ask();
      await query("update invitation_requests set created_at = now() - interval '3 days'");
      const first = (await readAdminView(SLUG)).requests[0];
      expect(first.wasIn).toBe(false);
      await approveRequest(id, context);
      const [{ id: ticketId }] = await query<{ id: string }>("select id from tickets");
      await query(
        "insert into invitation_plus_ones (ticket_id, guest_name, guest_email) values ($1, 'Kemi', 'kemi@example.com')",
        [ticketId],
      );
      sendEmail.mockClear();
      const [reply] = (await readAdminView(SLUG)).replies;
      // Two taps at once take one ticket back, and nobody is told unless Abel says so.
      const both = await Promise.all([
        moveToWaiting(reply.id, false, context),
        moveToWaiting(reply.id, false, context),
      ]);
      expect(both.filter(({ ok }) => ok)).toHaveLength(1);
      expect(sendEmail).not.toHaveBeenCalled();
      expect(await query("select id from tickets where status = 'valid'")).toHaveLength(0);
      expect(await listWall(SLUG)).toHaveLength(0);
      const view = await readAdminView(SLUG);
      expect(view.replies).toHaveLength(0);
      expect(view.requests).toEqual([{ ...first, wasIn: true }]);
      expect(view.plusOnes).toMatchObject([{ name: "Kemi", inviterId: id }]);

      // Letting them in again gives them a new ticket, and the +1 follows.
      expect(await approveRequest(id, context)).toEqual({ ok: true, emailed: true });
      const again = await readAdminView(SLUG);
      expect(again.plusOnes).toMatchObject([{ name: "Kemi", inviterId: again.replies[0].id }]);
      sendEmail.mockClear();
      expect(await moveToWaiting(again.replies[0].id, true, context)).toEqual({
        ok: true,
        emailed: true,
      });
      expect(subjects()).toEqual(["You're back on the waiting list, Ada."]);
    });

    it("moves back a guest who never had to ask, but not one who has arrived", async () => {
      await seed();
      await signIn();
      const [reply] = (await readAdminView(SLUG)).replies;
      await query("update tickets set redeemed_at = now()");
      expect(await moveToWaiting(reply.id, false, context)).toMatchObject({
        ok: false,
        status: 409,
      });
      await query("update tickets set redeemed_at = null");
      expect(await moveToWaiting(reply.id, false, context)).toMatchObject({ ok: true });
      expect((await readAdminView(SLUG)).requests).toMatchObject([
        { name: "Ada Lovelace", status: "waiting", createdAt: reply.createdAt, wasIn: true },
      ]);
    });

    /** What "I can't make it" on their own page does. */
    const withdraw = async () => {
      const [{ id: person }] = await query<{ id: string }>(
        "insert into event_people default values returning id",
      );
      await query(
        `insert into event_person_identifiers(person_id,kind,value_hash,email_address,verified_at)
         values ($1,'email',repeat('c',64),'ada@example.com',now())`,
        [person],
      );
      const mine = await managedInvitation(person, null, shinyInvitation);
      const body = { action: "withdraw", id: mine?.entry.id, previousEmail: "ada@example.com" };
      expect((await editInvitation(person, body, shinyInvitation)).ok).toBe(true);
      await query("delete from event_people where id = $1", [person]);
    };

    it.each([
      ["waiting", false],
      ["in", true],
    ])("keeps everything about a guest who was %s and can't make it", async (_, wasIn) => {
      const id = await ask();
      await query(
        "insert into invitation_plus_ones (request_id, guest_name, guest_email) values ($1, 'Kemi', 'kemi@example.com')",
        [id],
      );
      const [first] = (await readAdminView(SLUG)).requests;
      if (wasIn) await approveRequest(id, context);
      await withdraw();

      const view = await readAdminView(SLUG);
      expect(view.replies).toHaveLength(0);
      expect(view.requests).toEqual([{ ...first, status: "withdrawn", wasIn }]);
      expect(view.plusOnes).toMatchObject([{ name: "Kemi", inviterId: id }]);
      expect(await query("select id from tickets where status = 'valid'")).toHaveLength(0);
      expect(await venueRsvps(SLUG)).toEqual({ pending: [], unanswered: 0 });

      // A tap on a list that hasn't refreshed mustn't send them a ticket, or a no.
      sendEmail.mockClear();
      expect(await approveRequest(id, context)).toMatchObject({ ok: false, status: 409 });
      expect(await declineRequest(id, context)).toMatchObject({ ok: false, status: 404 });
      expect(sendEmail).not.toHaveBeenCalled();
      expect(await approveRequest(id, context, undefined, true)).toMatchObject({ ok: true });
      expect((await readAdminView(SLUG)).replies).toMatchObject([{ name: "Ada Lovelace" }]);
    });

    it("marks a guest who told Abel they can't come, from wherever they stand", async () => {
      const id = await ask();
      const status = async () => (await readAdminView(SLUG)).requests.map((one) => one.status);
      sendEmail.mockClear();
      expect(await markCantMakeIt(id, "waiting", context)).toMatchObject({ ok: true });
      expect(await status()).toEqual(["withdrawn"]);
      // The list they were tapped on is out of date.
      expect(await markCantMakeIt(id, "waiting", context)).toMatchObject({
        ok: false,
        status: 409,
      });
      expect(sendEmail).not.toHaveBeenCalled();

      await approveRequest(id, context, undefined, true);
      let [reply] = (await readAdminView(SLUG)).replies;
      await setPlusOnes(SLUG, reply.id, 3);
      sendEmail.mockClear();
      expect(await markCantMakeIt(reply.id, "in", context)).toMatchObject({ ok: true });
      expect(await status()).toEqual(["withdrawn"]);
      expect(await query("select id from tickets where status = 'valid'")).toHaveLength(0);
      expect(sendEmail).not.toHaveBeenCalled();

      // Taken off too soon: blocked until they're marked instead. Their +1s survive both.
      await approveRequest(id, context, undefined, true);
      [reply] = (await readAdminView(SLUG)).replies;
      expect(reply.allowed).toBe(3);
      await removeGuest(reply.id, context);
      expect(await answer()).toMatchObject({ ok: false, status: 409 });
      expect(await markCantMakeIt(id, "out", context)).toMatchObject({ ok: true });
      expect(await answer()).toMatchObject({ ok: true, waiting: true });
      expect(await status()).toEqual(["waiting"]);
    });

    it("puts a guest who can make it after all at the back, and emails them again", async () => {
      const id = await ask();
      await query("update invitation_requests set created_at = now() - interval '3 days'");
      await withdraw();
      sendEmail.mockClear();
      expect(await answer("ada@example.com", "Ada Byron")).toMatchObject({
        ok: true,
        waiting: true,
        check: { email: "ada@example.com" },
      });
      expect(sendEmail).toHaveBeenCalledTimes(1);
      expect(sendEmail.mock.calls[0][1].idempotencyKey).not.toBe(`invitation:waiting:${id}`);
      const [request] = (await readAdminView(SLUG)).requests;
      expect(request).toMatchObject({ id, name: "Ada Byron", status: "waiting" });
      expect(Date.now() - Date.parse(request.createdAt)).toBeLessThan(60_000);
    });

    it("frees a guest's +1 when the person they named can't make it", async () => {
      await ask();
      await query(
        `insert into invitation_requests (event_slug, email, name, design, signature)
         values ($1, 'host@example.com', 'Host', 'film', '{"typed":"H"}')`,
        [SLUG],
      );
      const [{ id: host }] = await query<{ id: string }>(
        "select id from invitation_requests where email = 'host@example.com'",
      );
      await query(
        "insert into invitation_plus_ones (request_id, guest_name, guest_email) values ($1, 'Ada', 'ada@example.com')",
        [host],
      );
      expect(await removeUnansweredPlusOne(SLUG, "ada@example.com", host)).toBe(false);
      await withdraw();
      expect((await venueRsvps(SLUG)).unanswered).toBe(0);
      expect(await removeUnansweredPlusOne(SLUG, "ada@example.com", host)).toBe(true);
      const { requests } = await readAdminView(SLUG);
      expect(requests.find(({ email }) => email === "ada@example.com")?.status).toBe("withdrawn");
    });

    it("removes a guest who never had to ask", async () => {
      await seed();
      await signIn();
      const [reply] = (await readAdminView(SLUG)).replies;
      expect(await removeGuest(reply.id, context)).toMatchObject({ ok: true });
      expect(await answer()).toMatchObject({ ok: false, status: 409 });
    });

    it("says so when there are no tickets left to give", async () => {
      const id = await ask(1);
      await setApproval(SLUG, false);
      await signIn("tobi@example.com", "Tobi B");
      expect(await approveRequest(id, context)).toMatchObject({ ok: false, status: 409 });
      expect((await readAdminView(SLUG)).requests).toMatchObject([{ status: "waiting" }]);
    });

    it("stops new answers after the reply-by date but still lets people in", async () => {
      const id = await ask();
      await query("update ticket_types set sales_end = now() - interval '1 minute'");
      expect(await answer("late@example.com")).toMatchObject({ ok: false, status: 409 });
      expect(await approveRequest(id, context)).toMatchObject({ ok: true });
    });
  });

  it("puts words and notes on the wall, and takes a note down", async () => {
    await seed();
    expect((await readWallExtras(SLUG)).words).toEqual(WALL_WORDS);
    await setWords(SLUG, ["Gbossa."]);
    await setNotes(SLUG, true);
    const { noteToken } = await readWallExtras(SLUG);
    expect(await eventForNote(noteToken ?? "")).toBe(SLUG);
    await saveNote(SLUG, "Ada", "Happy birthday");
    const { words, notes } = await readWallExtras(SLUG);
    expect(words).toEqual(["Gbossa."]);
    expect(notes).toMatchObject([{ name: "Ada", body: "Happy birthday" }]);
    expect(await setNoteHidden("another-event", notes[0].id, true)).toBe(false);
    expect(await setNoteHidden(SLUG, notes[0].id, true)).toBe(true);
    expect((await readWallExtras(SLUG)).notes).toHaveLength(0);
    await setNotes(SLUG, false);
    expect(await eventForNote(noteToken ?? "")).toBeNull();
  });

  it("previews the saved artwork for waiting and admitted guests in the same broadcast", async () => {
    await seed();
    await signIn("ada@example.com", "Ada");
    await setApproval(SLUG, true);
    await answer("grace@example.com", "Grace");
    await query("update invitation_requests set design='cloth' where email='grace@example.com'");
    const preview = await previewEventBroadcast({
      slug: SLUG,
      subject: "Your invitation",
      body: "A note from me.",
      rsvpBefore: new Date(Date.now() + 1000).toISOString(),
    });
    if (preview.status !== "ready") throw new Error("Missing event");
    expect(preview.designCounts).toEqual({ ring: 1, cloth: 1 });
    for (const [email, design] of [
      ["ada@example.com", "ring"],
      ["grace@example.com", "cloth"],
    ]) {
      const message = preview.recipients.find((r) => r.email === email)?.rendered;
      expect(message?.html).toContain(`/shiny-shokoto/${design}.jpg`);
      expect(message?.html).toContain(">Abel</p>");
      expect(message?.text).toContain("\nAbel\n");
    }
  });

  it("sends the party's own emails, and the thank-you only to people who came", async () => {
    await seed();
    const ada = await signIn("ada@example.com", "Ada Lovelace");
    await signIn("grace@example.com", "Grace Hopper");
    const plan = await createStarterPlan(SLUG);
    expect(plan.stages.map((stage) => stage.stageKey)).toEqual(["week-before", "tonight", "after"]);

    const [week, , after] = plan.stages;
    expect(await sendCommunicationStageNow(week!.id)).toBe(2);
    const sent = await query<{ message: { subject: string; html: string } }>(
      "select message from email_outbox where kind = 'communication-stage' order by message->>'subject'",
    );
    expect(sent.map((row) => row.message.subject)).toEqual([
      "It's next Friday, Ada.",
      "It's next Friday, Grace.",
    ]);
    expect(sent[0]!.message.html).toContain(`/ticket/${ada}`);
    expect(sent[1]!.message.html).not.toContain(`/ticket/${ada}`);
    // The ring's colours: she gets the invitation she opened.
    expect(sent[0]!.message.html).toContain("background:#b9b41c");

    expect((await previewCommunicationStage(after!.id)).recipientCount).toBe(0);
    await query("update tickets set redeemed_at = now() where email = 'ada@example.com'");
    expect((await previewCommunicationStage(after!.id)).recipients.map((r) => r.email)).toEqual([
      "ada@example.com",
    ]);
  });
});
