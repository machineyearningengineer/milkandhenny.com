import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

process.env.AUTH_SECRET = "event-change-test-secret-at-least-32-characters";
vi.mock("@/lib/platform/redis.server", () => ({
  getRedis: () => null,
  getRedisRestConfig: () => null,
}));
const sendEmail = vi.hoisted(() => vi.fn());
vi.mock("@/lib/platform/email.server", async (original) => ({
  ...(await original<typeof import("@/lib/platform/email.server")>()),
  sendEmail,
}));

import {
  createStarterPlan,
  expandDueCommunicationStages,
  scheduleCommunicationPlan,
} from "@/features/communications/communication-plans.server";
import {
  listCommunicationMessages,
  saveCommunication,
} from "@/features/communications/communications.server";
import { runEventCancellation } from "@/features/event-operations/cancellation.server";
import { answerInvitation } from "@/features/event-operations/invitation-reply.server";
import { GUEST_ALBUM_FILES, warnAlbumFilling } from "@/features/events/drop.server";
import { normaliseEventInput, updateEvent } from "@/features/events/events.server";
import { readMovedSchedule } from "@/features/events/move-schedule.server";
import { putEvent } from "@/features/events/store.server";
import { setApproval } from "@/features/invitation/store.server";
import { INVITATION_EVENT_SLUG as SLUG } from "@/features/invitation/types";
import { query } from "@/lib/platform/postgres.server";
import { applySchema, closeDatabase, describeWithDatabase, truncateAll } from "../helpers/postgres";

const context = { origin: "http://localhost", signal: new AbortController().signal };
const year = new Date().getUTCFullYear() + 1;
// Either side of the clocks going forward, so the time of day has to be kept on purpose.
const START = `${year}-03-20T22:00:00.000Z`;

async function seed(startsAt = START) {
  const event = normaliseEventInput({
    slug: SLUG,
    title: "Shiny Shokoto",
    status: "published",
    area: "London",
    timezone: "Europe/London",
    startsAt,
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
}
const stages = () =>
  query<{ stage_key: string; at: string; status: string }>(
    `select stage_key, to_char(send_at at time zone 'Europe/London', 'YYYY-MM-DD HH24:MI') as at, status
       from communication_plan_stages order by position`,
  );
const answer = (email: string, name: string) =>
  answerInvitation(
    { design: "ring", name, email, marketingOptIn: false, signature: { typed: name } },
    context,
  );

describeWithDatabase("changing an event (postgres)", () => {
  beforeAll(applySchema);
  afterAll(closeDatabase);
  beforeEach(async () => {
    await truncateAll();
    sendEmail.mockReset().mockResolvedValue({ ok: true, id: "email" });
  });

  it("moves its unsent emails and album by the same days, at the same time of day", async () => {
    await seed();
    await scheduleCommunicationPlan((await createStarterPlan(SLUG)).id);
    await query(
      `insert into event_drop_schedules (event_slug, opens_at, duration_seconds, created_by)
       values ($1, $2, 86400, 'root-owner')`,
      [SLUG, START],
    );
    await query("update communication_plan_stages set status = 'complete' where position = 0");
    const [week] = await stages();

    const moved = await updateEvent(SLUG, { startsAt: `${year}-04-03T21:00:00.000Z` });
    expect(moved.ok).toBe(true);
    expect(await stages()).toEqual([
      week,
      { stage_key: "tonight", at: `${year}-04-03 14:00`, status: "scheduled" },
      { stage_key: "after", at: `${year}-04-05 12:00`, status: "scheduled" },
    ]);
    const [album] = await query<{ opens_at: Date }>("select opens_at from event_drop_schedules");
    expect(album?.opens_at.toISOString()).toBe(`${year}-04-03T21:00:00.000Z`);
    expect(await readMovedSchedule(SLUG)).toEqual({ moved: 2, late: 0, ownTime: 0 });
  });

  it("holds back an email the move made late, and brings it back if the date does", async () => {
    await seed();
    await scheduleCommunicationPlan((await createStarterPlan(SLUG)).id);
    const before = await stages();
    const soon = new Date(Date.now() + 3 * 86_400_000);
    soon.setUTCHours(22, 0, 0, 0);
    await updateEvent(SLUG, { startsAt: soon.toISOString() });
    expect((await stages()).map(({ status }) => status)).toEqual([
      "draft",
      "scheduled",
      "scheduled",
    ]);
    expect(await readMovedSchedule(SLUG)).toEqual({ moved: 2, late: 1, ownTime: 0 });
    expect(await expandDueCommunicationStages()).toBe(0);

    await updateEvent(SLUG, { startsAt: START });
    expect(await stages()).toEqual(before);
  });

  it("leaves the emails alone when only the words change", async () => {
    await seed();
    await createStarterPlan(SLUG);
    const before = await stages();
    await updateEvent(SLUG, { title: "Shinier Shokoto" });
    expect(await stages()).toEqual(before);
  });

  it("tells people still waiting that it's off, and stops everything planned", async () => {
    await seed();
    await setApproval(SLUG, false);
    await answer("ada@example.com", "Ada");
    await setApproval(SLUG, true);
    await answer("tobi@example.com", "Tobi");
    const plan = await createStarterPlan(SLUG);
    await scheduleCommunicationPlan(plan.id);
    await query("update communication_plan_stages set send_at = now() where position = 1");
    const later = await saveCommunication({
      kind: "event_update",
      audience: "event_attendees",
      eventSlug: SLUG,
      subject: "See you Friday",
      body: "Bring shine",
      media: [],
      selectedContactHashes: [],
      scheduledAt: new Date(Date.now() + 86_400_000).toISOString(),
      request: new Request("http://localhost/"),
    });
    await updateEvent(SLUG, { status: "cancelled" });
    sendEmail.mockClear();
    const result = await runEventCancellation({
      eventSlug: SLUG,
      actorId: "root-owner",
      actorType: "root-owner",
      reason: "The venue flooded",
      origin: "http://localhost",
    });
    expect(result.holderEmailsQueued).toBe(2);
    const sent = new Map(sendEmail.mock.calls.map(([message]) => [message.to, message.text]));
    expect([...sent.keys()].sort()).toEqual(["ada@example.com", "tobi@example.com"]);
    expect(sent.get("tobi@example.com")).toContain("The venue flooded");
    expect(sent.get("tobi@example.com")).not.toContain("Paid tickets");
    expect(sent.get("ada@example.com")).toContain("Paid tickets");
    expect(await expandDueCommunicationStages()).toBe(0);
    expect((await listCommunicationMessages(later.id))[0]?.status).toBe("cancelled");
    expect(await answer("new@example.com", "New")).toMatchObject({ ok: false });
  });

  it("sends one message however many times it's asked for", async () => {
    await seed();
    await setApproval(SLUG, false);
    await answer("ada@example.com", "Ada");
    const send = (requestId: string, subject = "Doors at ten") =>
      saveCommunication({
        kind: "event_update",
        audience: "event_attendees",
        eventSlug: SLUG,
        subject,
        body: "Bring shine",
        media: [],
        selectedContactHashes: [],
        scheduledAt: new Date().toISOString(),
        requestId,
        request: new Request("http://localhost/"),
      });
    const id = randomUUID();
    const first = await send(id);
    expect((await send(id)).id).toBe(first.id);
    await expect(send(id, "Something else")).rejects.toThrow("already been saved");
    // Stopped after it was saved and before anybody was emailed: sending again finishes it.
    await query("delete from email_outbox where communication_id = $1", [id]);
    await query("update communication_messages set queued_at = null where id = $1", [id]);
    await send(id);
    expect(
      await query("select 1 from email_outbox where communication_id = $1", [id]),
    ).toHaveLength(1);
  });

  it("warns the host once when the guest album is filling up", async () => {
    await seed();
    const drop = { eventSlug: SLUG, eventTitle: "Shiny Shokoto", transferId: "album-1" };
    const warnings = () =>
      query("select 1 from attendee_domain_events where kind = 'event.album_filling'");
    await warnAlbumFilling(drop, 500);
    expect(await warnings()).toHaveLength(0);
    await warnAlbumFilling(drop, GUEST_ALBUM_FILES * 0.8);
    await warnAlbumFilling(drop, GUEST_ALBUM_FILES * 0.9);
    expect(await warnings()).toHaveLength(1);
  });
});
