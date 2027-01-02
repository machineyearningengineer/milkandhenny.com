import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

process.env.AUTH_SECRET = "test-secret-value-long-enough-to-pass";
vi.stubGlobal("__BUILD_ID__", "test");

vi.mock("@/lib/platform/redis.server", () => ({
  getRedis: () => null,
  getRedisRestConfig: () => null,
}));
vi.mock("@/lib/platform/email.server", async (original) => ({
  ...(await original<typeof import("@/lib/platform/email.server")>()),
  sendEmail: vi.fn().mockResolvedValue({ ok: true, id: "email" }),
}));
const session = vi.hoisted(() => ({ personId: null as string | null }));
vi.mock("@/features/attendee-access/session.server", async (original) => ({
  ...(await original<typeof import("@/features/attendee-access/session.server")>()),
  getAttendeeSessionForRequest: () => (session.personId ? { ...session } : null),
}));

import { applySchema, closeDatabase, describeWithDatabase, truncateAll } from "../helpers/postgres";
import {
  answerInvitation,
  approveRequest,
  invitePlusOne,
  removeGuest,
} from "@/features/event-operations/invitation-reply.server";
import { manageRequest } from "@/features/event-operations/manage-invitation.server";
import { normaliseEventInput } from "@/features/events/events.server";
import { putEvent } from "@/features/events/store.server";
import { homepageTakeover, invitationDocument } from "@/features/invitation/document.server";
import { createFixToken } from "@/features/invitation/fix-token.server";
import { invitationPage } from "@/features/invitation/manage-page.server";
import {
  eventForNote,
  setApproval,
  setNotes,
  setTakeover,
} from "@/features/invitation/store.server";
import { forgetTakeover, partyStage } from "@/features/invitation/takeover.server";
import { INVITATION_EVENT_SLUG as SLUG, shinyInvitation } from "@/features/invitation/types";
import { rememberPhone } from "@/features/invitation/you.server";
import { query } from "@/lib/platform/postgres.server";
import { detailsStages } from "@/features/invitation/you-stages.server";
import { requestTicketTransfer } from "@/features/attendee-operations/ticket-operations.server";

const context = { origin: "http://localhost", signal: new AbortController().signal };
const HOUR = 3_600_000;

async function seed({ approval = false } = {}) {
  const event = normaliseEventInput({
    slug: SLUG,
    title: "Shiny Shokoto",
    status: "published",
    area: "London",
    address: "1 Secret Street, London",
    startsAt: new Date(Date.now() + 72 * HOUR).toISOString(),
    ticketTypes: [
      {
        id: "guest",
        name: "Guest",
        priceMinor: 0,
        currency: "GBP",
        quantity: 9,
        perPersonLimit: 1,
      },
    ],
  });
  if (!event.ok) throw new Error(event.error);
  await putEvent(event.value);
  await setApproval(SLUG, approval);
}

const answer = (email = "ada@example.com", name = "Ada Lovelace") =>
  answerInvitation(
    { design: "ring", name, email, marketingOptIn: false, signature: { typed: "Ada" } },
    context,
  );

async function ticketFor(email?: string, name?: string) {
  const result = await answer(email, name);
  if (!result.ok || !("ticketId" in result)) throw new Error("Expected a ticket");
  return result.ticketId;
}

async function signInAs(email: string) {
  const [{ id }] = await query<{ id: string }>(
    "insert into event_people default values returning id",
  );
  await query(
    `insert into event_person_identifiers(person_id,kind,value_hash,email_address,verified_at)
     values ($1,'email',md5($2::text)||md5($2::text),$2::text,now())`,
    [id, email],
  );
  session.personId = id;
}

const phone = (id: string) => rememberPhone(id)["Set-Cookie"]!.split(";")[0]!;
const request = (path: string, cookie = "") =>
  new Request(`http://localhost${path}`, { headers: { accept: "text/html", cookie } });
const visit = async (path = "/shiny-shokoto", cookie = "") =>
  (await invitationPage(request(path, cookie), shinyInvitation, invitationDocument))!;
const isInvitation = (html: string) => html.includes('id="invitation"');

describeWithDatabase("a guest's own page (postgres)", () => {
  beforeAll(applySchema);
  afterAll(closeDatabase);
  beforeEach(async () => {
    await truncateAll();
    forgetTakeover();
    session.personId = null;
  });

  it("tells the phone they answered on only a first name and how they stand", async () => {
    await seed({ approval: true });
    const reply = await answer();
    if (!("waiting" in reply) || !reply.check) throw new Error("Expected a waiting reply");
    const id = reply.check.fix.split(".")[0]!;
    let html = await (await visit("/shiny-shokoto", phone(id))).text();
    expect(html).toContain("I've got you down, Ada.".replace("'", "&#39;"));

    // The same phone hears the yes.
    await approveRequest(id, context);
    html = await (await visit("/shiny-shokoto", phone(id))).text();
    expect(html).toContain("You&#39;re in, Ada.");
    const [{ reference }] = await query<{ reference: string }>(
      "select coalesce(access_reference,id) as reference from tickets",
    );
    for (const secret of [reference, "Lovelace", "ada@example.com", "Secret Street"])
      expect(html).not.toContain(secret);
    expect(html).toContain("/access?returnTo=");
  });

  it("knows nobody by a changed cookie or the token that corrects an email", async () => {
    await seed();
    const ticket = await ticketFor();
    const real = phone(ticket);
    const fix = createFixToken({ id: ticket, email: "ada@example.com" })!;
    for (const cookie of ["", `${real}x`, `mh-rsvp=${ticket}`, `mh-rsvp=${fix}`])
      expect(isInvitation(await (await visit("/shiny-shokoto", cookie)).text())).toBe(true);
    expect(isInvitation(await (await visit("/shiny-shokoto", real)).text())).toBe(false);
  });

  it("still gives the invitation to a link that asks for it, and to somebody taken off", async () => {
    await seed();
    const ticket = await ticketFor();
    const cookie = phone(ticket);
    for (const link of ["?design=film", "?to=Kemi", "?play=1", `?ticket=${ticket}`, "?withdrawn=1"])
      expect(isInvitation(await (await visit(`/shiny-shokoto${link}`, cookie)).text())).toBe(true);
    const forgotten = await visit("/shiny-shokoto?new=1", cookie);
    expect(forgotten.status).toBe(302);
    expect(forgotten.headers.get("set-cookie")).toContain("mh-rsvp=; Path=/; Max-Age=0");
    const [{ id }] = await query<{ id: string }>("select id from invitation_replies");
    await removeGuest(id, context);
    expect(isInvitation(await (await visit("/shiny-shokoto", cookie)).text())).toBe(true);
  });

  it("shows a signed-in guest their ticket and their +1, on the homepage too", async () => {
    await seed();
    const ticket = await ticketFor();
    await setTakeover(SLUG, true);
    await signInAs("ada@example.com");
    let html = await (await homepageTakeover(request("/")))!.text();
    expect(html).toContain(`<small>${ticket}</small>`);
    expect(html).toContain('href="#plus-one"');
    expect(html).toContain('data-send="plus-one"');
    await invitePlusOne({ ticketId: ticket, name: "Kemi Ade", email: "kemi@example.com" }, context);
    html = await (await visit("/shiny-shokoto?manage=1")).text();
    expect(html).toContain("Your +1: Kemi");
    expect(html).toContain("Not answered. Change");
    expect(html).not.toContain('"#plus-one"');
    await ticketFor("kemi@example.com", "Kemi Ade");
    html = await (await visit("/shiny-shokoto?manage=1")).text();
    expect(html).toContain("<em>in</em>");
  });

  it("shows a separately pending +1 after approving only the inviter", async () => {
    await seed({ approval: true });
    const host = await answer();
    if (!("waiting" in host) || !host.check) throw new Error("Expected waiting host");
    await invitePlusOne(
      { fix: host.check.fix, name: "Kemi Ade", email: "kemi@example.com" },
      context,
    );
    await answer("kemi@example.com", "Kemi Ade");
    const [ada, kemi] = await query<{ id: string }>(
      "select id from invitation_requests order by email",
    );
    await approveRequest(ada.id, context);
    await signInAs("ada@example.com");
    const page = async () => (await visit("/shiny-shokoto?manage=1")).text();
    const html = await page();
    expect(html).toContain("Show my ticket");
    expect(html).toContain("Your +1: Kemi");
    expect(html).toContain("<em>Pending approval</em>");
    await approveRequest(kemi.id, context);
    expect(await page()).toContain("<em>in</em>");
  });

  it("opens the code on the night, and only for somebody signed in", async () => {
    await seed();
    const ticket = await ticketFor();
    await setTakeover(SLUG, true);
    await query("update events set starts_at = now() - interval '1 hour', ends_at = null");
    const locked = await (await visit("/shiny-shokoto", phone(ticket))).text();
    expect(locked).toContain("It&#39;s tonight, Ada.");
    expect(locked).not.toContain("<svg");
    await signInAs("ada@example.com");
    // The invitation itself has closed by now, and the homepage still finds them their code.
    const html = await (await homepageTakeover(request("/")))!.text();
    expect(html).toContain("Show this at the door");
    expect(html).toContain("<svg");
    expect(html).toContain("Directions");
    await query("update tickets set redeemed_at = now()");
    const inside = await (await visit()).text();
    expect(inside).toContain("You&#39;re here, Ada.");
    expect(inside).not.toContain("<svg");
    expect(inside).not.toContain("/note/");
  });

  it("lets people in the room write to the screen, only while notes are open", async () => {
    await seed();
    const ticket = await ticketFor();
    await query("update events set starts_at = now() - interval '1 hour', ends_at = null");
    await setNotes(SLUG, true);
    const page = async () => (await visit("/shiny-shokoto", phone(ticket))).text();
    // Still outside, so not yet.
    expect(await page()).not.toContain("/note/");
    await query("update tickets set redeemed_at = now()");
    const path = /href="(\/note\/nte_[^"]+)"/.exec(await page())?.[1];
    expect(path).toBeTruthy();
    expect(await eventForNote(path!.slice("/note/".length))).toBe(SLUG);
    await setNotes(SLUG, false);
    expect(await page()).not.toContain("/note/");
  });

  it("thanks people who came once it's over, and takes a yes to the next one", async () => {
    await seed();
    await ticketFor();
    await query("update events set starts_at = now() - interval '2 days', ends_at = null");
    await signInAs("ada@example.com");
    expect(await (await visit("/shiny-shokoto?manage=1")).text()).toContain("I missed you, Ada.");
    await query("update tickets set redeemed_at = now()");
    const html = await (await visit("/shiny-shokoto?manage=1")).text();
    expect(html).toContain("You actually danced, Ada.");
    expect(html).not.toContain("My details");

    const next = () =>
      manageRequest(
        new Request("http://localhost/shiny-shokoto", {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: "http://localhost" },
          body: JSON.stringify({ action: "next" }),
        }),
        shinyInvitation,
      );
    expect((await next()).status).toBe(200);
    expect(await query("select 1 from communication_contact_consent_events")).toHaveLength(1);
    session.personId = null;
    expect((await next()).status).toBe(401);
  });

  it("says which email has no RSVP, in the invitation's own look", async () => {
    await seed();
    await signInAs("wrong@example.com");
    const response = await visit("/shiny-shokoto?manage=1", "mh-invitation=ring");
    const html = await response.text();
    expect(html).toContain("I can&#39;t find your RSVP.");
    expect(html).toContain('class="mono ring"');
    expect(html).toContain("@example.com. Did you use another email?");
    expect(html).not.toContain("wrong@example.com");
    expect(html).toContain("Try another email");
  });

  it("tells somebody I said no to that it was a no", async () => {
    await seed();
    await ticketFor();
    const [{ id }] = await query<{ id: string }>("select id from invitation_replies");
    await removeGuest(id, context);
    await signInAs("ada@example.com");
    const html = await (await visit("/shiny-shokoto?manage=1")).text();
    expect(html).toContain("I can&#39;t fit you in, Ada.");
    expect(html).not.toContain("find your RSVP");
  });

  it("lets somebody who couldn't make it put themselves back in the queue", async () => {
    await seed({ approval: true });
    await answer();
    await query(
      "update invitation_requests set status = 'withdrawn', created_at = now() - interval '3 days'",
    );
    const [{ id }] = await query<{ id: string }>("select id from invitation_requests");
    const back = async () =>
      (
        await manageRequest(
          new Request("http://localhost/shiny-shokoto", {
            method: "POST",
            headers: { origin: "http://localhost", "content-type": "application/json" },
            body: JSON.stringify({ action: "return", id }),
          }),
          shinyInvitation,
        )
      ).status;
    expect(await back()).toBe(401);
    await signInAs("stranger@example.com");
    expect(await back()).toBe(409);
    await signInAs("ada@example.com");
    const html = await (await visit("/shiny-shokoto?manage=1")).text();
    expect(html).toContain("Can you make it now, Ada?");
    expect(html).toContain(`data-send="return" data-id="${id}"`);
    expect(await back()).toBe(200);
    expect(await back()).toBe(409);
    expect(
      await query(
        "select status, created_at > now() - interval '1 minute' as last from invitation_requests",
      ),
    ).toEqual([{ status: "waiting", last: true }]);
    expect(await (await visit("/shiny-shokoto?manage=1")).text()).toContain("got you down, Ada.");
  });

  it("says the party's off on every link, and gives the homepage back", async () => {
    await seed();
    await setTakeover(SLUG, true);
    const ticket = await ticketFor();
    await query("update events set status = 'cancelled'");
    forgetTakeover();
    for (const path of ["", "?manage=1", "?design=ring", `?ticket=${ticket}`]) {
      const html = await (await visit(`/shiny-shokoto${path}`, phone(ticket))).text();
      expect(html).toContain("The party&#39;s off.");
    }
    expect(await homepageTakeover(request("/", phone(ticket)))).toBeNull();
  });

  it("lets a guest change or take back a +1 until they answer", async () => {
    await seed();
    await ticketFor();
    const [{ id, ticket_id: ticketId }] = await query<{ id: string; ticket_id: string }>(
      "select id, ticket_id from invitation_replies",
    );
    await invitePlusOne({ ticketId, name: "Kemi", email: "kemmi@example.com" }, context);
    const ask = async (body: Record<string, unknown>) => {
      const response = await manageRequest(
        new Request("http://localhost/shiny-shokoto", {
          method: "POST",
          headers: { origin: "http://localhost", "content-type": "application/json" },
          body: JSON.stringify({ id, ...body }),
        }),
        shinyInvitation,
      );
      return { status: response.status, body: await response.json() };
    };
    const named = () => query("select guest_name, guest_email from invitation_plus_ones");
    const change = {
      action: "change-plus-one",
      previousEmail: "kemmi@example.com",
      name: "Kemi Ade",
      email: "kemi@example.com",
    };
    // Not signed in, or somebody else.
    expect((await ask(change)).status).toBe(401);
    await signInAs("stranger@example.com");
    expect((await ask(change)).status).toBe(401);

    await signInAs("ada@example.com");
    expect(await (await visit()).text()).toContain("#change-plus-one-1");
    expect((await ask({ ...change, email: "ada@example.com" })).status).toBe(400);
    expect(await ask(change)).toMatchObject({ status: 200, body: { emailed: true } });
    expect(await named()).toEqual([{ guest_name: "Kemi Ade", guest_email: "kemi@example.com" }]);
    // Only the name: no second email.
    const rename = { ...change, previousEmail: "kemi@example.com", name: "Kemi A" };
    expect((await ask(rename)).body).toMatchObject({ emailed: false });

    const off = { action: "remove-plus-one", previousEmail: "kemi@example.com" };
    expect((await ask(off)).status).toBe(200);
    expect(await named()).toEqual([]);
    expect(await (await visit()).text()).toContain("#plus-one");

    await invitePlusOne({ ticketId, name: "Kemi", email: "kemi@example.com" }, context);
    await ticketFor("kemi@example.com", "Kemi Ade");
    expect((await ask(rename)).status).toBe(409);
    expect((await ask(off)).status).toBe(409);
    expect(await named()).toHaveLength(1);
  });

  it("lets a guest who's still waiting add, change and take back a +1", async () => {
    await seed({ approval: true });
    const reply = await answer();
    if (!("waiting" in reply) || !reply.check) throw new Error("Expected a waiting reply");
    const id = reply.check.fix.split(".")[0]!;
    const ask = async (body: Record<string, unknown>) =>
      (
        await manageRequest(
          new Request("http://localhost/shiny-shokoto", {
            method: "POST",
            headers: { origin: "http://localhost", "content-type": "application/json" },
            body: JSON.stringify({ id, name: "Kemi Ade", ...body }),
          }),
          shinyInvitation,
        )
      ).status;
    const add = { action: "add-plus-one", email: "kemmi@example.com" };
    expect(await ask(add)).toBe(401);
    // The phone alone says there's a +1 to add, and nothing about who it is.
    expect(await (await visit("/shiny-shokoto", phone(id))).text()).toContain("Add or change");

    await signInAs("ada@example.com");
    let html = await (await visit()).text();
    expect(html).toContain('href="#plus-one"');
    expect(html).toContain(`data-send="plus-one" data-id="${id}"`);
    expect(await ask(add)).toBe(200);
    html = await (await visit()).text();
    expect(html).toContain("Your +1: Kemi");
    expect(html).not.toContain('"#plus-one"');
    const previousEmail = "kemmi@example.com";
    expect(await ask({ action: "change-plus-one", previousEmail, email: "kemi@example.com" })).toBe(
      200,
    );
    expect(await ask({ action: "remove-plus-one", previousEmail: "kemi@example.com" })).toBe(200);
    expect(await (await visit()).text()).toContain('href="#plus-one"');
  });

  it("keeps a ticket with the person who RSVP'd", async () => {
    await seed();
    const ticketId = await ticketFor();
    await signInAs("ada@example.com");
    const [row] = await query<{ id: string }>(
      `update event_participants set person_id = $1
        where ticket_id = (select id from tickets where id = $2 or access_reference = $2)
        returning ticket_id as id`,
      [session.personId, ticketId],
    );
    expect(
      await requestTicketTransfer({
        ticketId: row!.id,
        senderPersonId: session.personId!,
        recipientEmail: "bea@example.com",
        origin: "https://example.com",
      }),
    ).toMatchObject({ ok: false, status: 409, error: "This ticket is for the person who RSVP'd" });
  });

  it("offers a choice of email only to somebody with more than one, and can't be broken out of", () => {
    const mine = {
      id: "1",
      name: `"><script>`,
      email: "a@example.com",
      phone: null,
      instagram: null,
      signature: { typed: `'"><script>` },
      ticket: null,
    };
    const one = detailsStages(mine, ["a@example.com"]);
    expect(one).not.toContain('type="radio"');
    expect(one).not.toContain("<script>");
    const two = detailsStages(mine, ["b@example.com", "a@example.com"]);
    expect(two).toContain('value="a@example.com" checked');
    expect(two).toContain('value="b@example.com">');
  });

  it("calls it tonight all day, in the party's own timezone, until it finishes", () => {
    const event = { startsAt: "2027-01-22T21:00:00Z", timezone: "Europe/London" };
    const at = (time: string) => partyStage(event, Date.parse(time));
    expect(at("2027-01-21T23:59:00Z")).toBe("before");
    expect(at("2027-01-22T00:01:00Z")).toBe("tonight");
    expect(at("2027-01-23T04:00:00Z")).toBe("tonight");
    expect(at("2027-01-23T06:00:00Z")).toBe("after");
  });
});
