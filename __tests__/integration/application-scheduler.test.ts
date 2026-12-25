import { randomUUID } from "node:crypto";
import { Effect } from "effect";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

import {
  expandDueCommunicationStages,
  sendCommunicationStageNow,
} from "@/features/communications/communication-plans.server";
import { enqueueEmail, hashEmailRecipient } from "@/lib/platform/email-outbox.server";
import {
  describeScheduledJobs,
  runLeasedScheduledJobEffect,
} from "@/lib/platform/scheduled-jobs.server";
import { query } from "@/lib/platform/postgres.server";
import { applySchema, closeDatabase, describeWithDatabase, truncateAll } from "../helpers/postgres";

describeWithDatabase("application scheduler (postgres)", () => {
  const runLeased = <T>(options: {
    jobKey: string;
    intervalMs: number;
    retryMs: number;
    leaseMs: number;
    force?: boolean;
    run: () => Promise<T>;
  }) =>
    Effect.runPromise(
      runLeasedScheduledJobEffect({ ...options, run: Effect.promise(options.run) }),
    );

  beforeAll(applySchema);
  afterAll(closeDatabase);
  beforeEach(async () => {
    await truncateAll();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("runs one lease holder and waits until the durable next run", async () => {
    let calls = 0;
    const run = () => {
      calls += 1;
      return Promise.resolve({ queued: calls });
    };
    const options = {
      jobKey: "test-delivery",
      intervalMs: 60_000,
      retryMs: 1_000,
      leaseMs: 30_000,
      run,
    };

    await expect(runLeased(options)).resolves.toMatchObject({
      ran: true,
      value: { queued: 1 },
    });
    await expect(runLeased(options)).resolves.toEqual({ ran: false });
    expect(calls).toBe(1);

    const [snapshot] = await describeScheduledJobs();
    expect(snapshot).toMatchObject({
      jobKey: "test-delivery",
      attemptCount: 1,
      failureCount: 0,
      lastError: null,
    });
    expect(snapshot?.lastSucceededAt).not.toBeNull();
    expect(new Date(snapshot?.nextRunAt ?? 0).getTime()).toBeGreaterThan(Date.now());
  });

  it("records a failure, releases its lease, and permits a forced recovery", async () => {
    await expect(
      runLeased({
        jobKey: "test-recovery",
        intervalMs: 60_000,
        retryMs: 60_000,
        leaseMs: 30_000,
        run: () => Promise.reject(new Error("temporary failure")),
      }),
    ).rejects.toThrow("temporary failure");

    const failed = await describeScheduledJobs();
    expect(failed[0]).toMatchObject({
      jobKey: "test-recovery",
      failureCount: 1,
      lastError: "temporary failure",
      leaseUntil: null,
    });

    await expect(
      runLeased({
        jobKey: "test-recovery",
        intervalMs: 60_000,
        retryMs: 60_000,
        leaseMs: 30_000,
        force: true,
        run: () => Promise.resolve("recovered"),
      }),
    ).resolves.toMatchObject({ ran: true, value: "recovered" });

    const recovered = await describeScheduledJobs();
    expect(recovered[0]).toMatchObject({
      attemptCount: 2,
      failureCount: 1,
      lastError: null,
    });
    expect(recovered[0]?.lastSucceededAt).not.toBeNull();
  });

  it("reclaims work after a crashed runner's lease expires", async () => {
    await query(
      `insert into application_scheduled_jobs
         (job_key,next_run_at,lease_token,lease_until)
       values ('test-stale',now() - interval '1 minute',$1,now() - interval '1 second')`,
      [crypto.randomUUID()],
    );

    await expect(
      runLeased({
        jobKey: "test-stale",
        intervalMs: 60_000,
        retryMs: 1_000,
        leaseMs: 30_000,
        run: () => Promise.resolve(1),
      }),
    ).resolves.toMatchObject({ ran: true, value: 1 });
  });

  it("records Effect failures and releases the durable lease", async () => {
    await expect(
      Effect.runPromise(
        runLeasedScheduledJobEffect({
          jobKey: "test-effect-failure",
          intervalMs: 60_000,
          retryMs: 1_000,
          leaseMs: 30_000,
          run: Effect.fail(new Error("effect failure")),
        }),
      ),
    ).rejects.toThrow("effect failure");

    const [failed] = await describeScheduledJobs();
    expect(failed).toMatchObject({
      jobKey: "test-effect-failure",
      failureCount: 1,
      leaseUntil: null,
    });
  });

  it("resumes an interrupted communication fan-out without losing or duplicating recipients", async () => {
    const eventSlug = "scheduler-test-event";
    const planId = randomUUID();
    const stageId = randomUUID();
    const firstEmail = "first@example.com";
    const secondEmail = "second@example.com";
    const firstHash = hashEmailRecipient(firstEmail);
    const secondHash = hashEmailRecipient(secondEmail);

    await query(
      `insert into events (slug,title,status,starts_at,timezone)
       values ($1,'Scheduler test','published',now() + interval '1 day','Europe/London')`,
      [eventSlug],
    );
    await query(
      `insert into ticket_types (event_slug,id,name,quantity) values ($1,'general','General',10)`,
      [eventSlug],
    );
    await query(
      `insert into tickets
         (id,event_slug,ticket_type_id,holder_name,email,email_hash,order_id,issued_at)
       values
         ('TICKET-SCHEDULER-01',$1,'general','First',$2,$3,'order-1',now() - interval '2 days'),
         ('TICKET-SCHEDULER-02',$1,'general','Second',$4,$5,'order-2',now() - interval '2 days')`,
      [eventSlug, firstEmail, firstHash, secondEmail, secondHash],
    );
    await query(
      `insert into communication_contacts
         (email_hash,email,display_name,sources,unsubscribe_token)
       values ($1,$2,'First','{event}',$3),($4,$5,'Second','{event}',$6)`,
      [firstHash, firstEmail, randomUUID(), secondHash, secondEmail, randomUUID()],
    );
    await query(
      `insert into communication_plans (id,event_slug,name,status)
       values ($1,$2,'Scheduler test plan','scheduled')`,
      [planId, eventSlug],
    );
    await query(
      `insert into communication_plan_stages
         (id,plan_id,stage_key,label,position,kind,audience,subject,body,send_at,
          late_join_hours,status,updated_at)
       values ($1,$2,'notice','Notice',0,'event_service','event_attendees',
               'The notice','The message',now() - interval '1 hour',24,'fanout',
               now() - interval '20 minutes')`,
      [stageId, planId],
    );

    const orphanedOutbox = await enqueueEmail(
      {
        channel: "communications",
        to: firstEmail,
        subject: "The notice",
        text: "The message",
      },
      {
        idempotencyKey: `communication-stage:${stageId}:${firstHash}`,
        kind: "communication-stage",
        source: "scheduled",
        context: { eventSlug, communicationId: stageId },
        communicationId: stageId,
        deliverNow: false,
      },
    );
    expect(orphanedOutbox.ok).toBe(true);
    await query(
      `insert into communication_stage_deliveries (stage_id,email_hash,email,status)
       values ($1,$2,$3,'queued')`,
      [stageId, firstHash, firstEmail],
    );

    await expect(expandDueCommunicationStages()).resolves.toBe(2);

    const [stage] = await query<{
      status: string;
      recipient_count: number;
      queued_count: number;
      last_error: string | null;
    }>(
      `select status,recipient_count,queued_count,last_error
         from communication_plan_stages where id = $1`,
      [stageId],
    );
    expect(stage).toEqual({
      status: "queued",
      recipient_count: 2,
      queued_count: 2,
      last_error: null,
    });
    const deliveries = await query<{ email_hash: string; outbox_id: string | null }>(
      `select email_hash,outbox_id from communication_stage_deliveries
        where stage_id = $1 order by email_hash`,
      [stageId],
    );
    expect(deliveries).toHaveLength(2);
    expect(deliveries.every((delivery) => delivery.outbox_id !== null)).toBe(true);
    const outbox = await query<{ count: string }>(
      `select count(*)::text as count from email_outbox where communication_id = $1`,
      [stageId],
    );
    expect(outbox[0]?.count).toBe("2");
  });

  /** An event with one valid ticket holder per name and one planned email. */
  async function seedPlannedEmail(options: {
    eventSlug: string;
    guests: string[];
    status: "scheduled" | "queued";
    hoursOverdue: number;
    stageKey?: string;
    timezone?: string;
  }): Promise<string> {
    const { eventSlug } = options;
    const planId = randomUUID();
    const stageId = randomUUID();
    await query(
      `insert into events (slug,title,status,starts_at,timezone)
       values ($1,$1,'published',now() + interval '1 day',$2)`,
      [eventSlug, options.timezone ?? "Europe/London"],
    );
    await query(
      `insert into ticket_types (event_slug,id,name,quantity) values ($1,'general','General',10)`,
      [eventSlug],
    );
    for (const guest of options.guests) await seedTicket(eventSlug, guest);
    await query(
      `insert into communication_plans (id,event_slug,name,status)
       values ($1,$2,'Plan','scheduled')`,
      [planId, eventSlug],
    );
    await query(
      `insert into communication_plan_stages
         (id,plan_id,stage_key,label,position,kind,audience,subject,body,send_at,
          late_join_hours,status)
       values ($1,$2,$3,'Notice',0,'event_service','event_attendees','The notice','The message',
               now() - $4 * interval '1 hour',48,$5)`,
      [stageId, planId, options.stageKey ?? "notice", options.hoursOverdue, options.status],
    );
    return stageId;
  }

  async function seedTicket(eventSlug: string, guest: string): Promise<void> {
    const email = `${guest}@example.com`;
    await query(
      `insert into tickets
         (id,event_slug,ticket_type_id,holder_name,email,email_hash,order_id,issued_at)
       values ($1,$2,'general',$3,$4,$5,$6,now() - interval '3 days')`,
      [
        `TICKET-${eventSlug}-${guest}`,
        eventSlug,
        guest,
        email,
        hashEmailRecipient(email),
        `order-${eventSlug}-${guest}`,
      ],
    );
  }

  const emailsQueuedFor = async (stageId: string): Promise<string[]> =>
    (
      await query<{ email: string }>(
        `select delivery.email from email_outbox outbox
           join communication_stage_deliveries delivery on delivery.outbox_id = outbox.id
          where outbox.communication_id = $1 order by delivery.email`,
        [stageId],
      )
    ).map((row) => row.email);

  it("sends a new event email while older ones stay open for late buyers", async () => {
    for (const [index, hoursOverdue] of [40, 30, 20].entries()) {
      await seedPlannedEmail({
        eventSlug: `open-event-${index}`,
        guests: ["guest"],
        status: "queued",
        hoursOverdue,
      });
    }
    const dayOf = await seedPlannedEmail({
      eventSlug: "tonight",
      guests: ["guest"],
      status: "scheduled",
      hoursOverdue: 0,
    });

    for (let run = 0; run < 3; run += 1) await expandDueCommunicationStages();
    expect(await emailsQueuedFor(dayOf)).toEqual(["guest@example.com"]);
  });

  it("takes turns between emails that are still open for late buyers", async () => {
    const stages: string[] = [];
    for (const [index, hoursOverdue] of [40, 30, 20, 10].entries()) {
      stages.push(
        await seedPlannedEmail({
          eventSlug: `open-event-${index}`,
          guests: ["guest"],
          status: "queued",
          hoursOverdue,
        }),
      );
    }
    await expandDueCommunicationStages();
    await expandDueCommunicationStages();
    for (const stage of stages) expect(await emailsQueuedFor(stage)).toEqual(["guest@example.com"]);
  });

  /** An event whose guests all bought recently, with both of its arrival emails due. */
  async function seedArrivalEmails(guests: string[], status: "scheduled" | "queued") {
    const practical = await seedPlannedEmail({
      eventSlug: "tonight",
      guests,
      status,
      hoursOverdue: 40,
      stageKey: "getting-there",
    });
    await query(`update tickets set issued_at = now() - interval '2 hours'`);
    // Far enough away that the ticket was not bought on the event day.
    await query(`update events set starts_at = now() + interval '40 hours'`);
    const dayOf = randomUUID();
    await query(
      `insert into communication_plan_stages
         (id,plan_id,stage_key,label,position,kind,audience,subject,body,send_at,
          late_join_hours,status)
       select $1,plan_id,'today','Today',1,kind,audience,subject,body,now(),48,'scheduled'
         from communication_plan_stages where id = $2`,
      [dayOf, practical],
    );
    return { practical, dayOf };
  }

  it("sends a recent buyer the earlier email, not both, when two fall due together", async () => {
    const { practical, dayOf } = await seedArrivalEmails(["guest"], "queued");
    await expandDueCommunicationStages();
    expect(await emailsQueuedFor(practical)).toEqual(["guest@example.com"]);
    expect(await emailsQueuedFor(dayOf)).toEqual([]);
  });

  it("sends a recent buyer one email when the later one goes out in an earlier run", async () => {
    const { practical, dayOf } = await seedArrivalEmails(["guest"], "queued");
    for (const eventSlug of ["elsewhere-1", "elsewhere-2"]) {
      await seedPlannedEmail({
        eventSlug,
        guests: ["other"],
        status: "scheduled",
        hoursOverdue: 1,
      });
    }
    for (let run = 0; run < 3; run += 1) await expandDueCommunicationStages();
    expect(await emailsQueuedFor(dayOf)).toEqual(["guest@example.com"]);
    expect(await emailsQueuedFor(practical)).toEqual([]);
  });

  it.each([
    ["before the guest is claimed", "communication_stage_deliveries", "stage_id"],
    ["after the guest is claimed", "email_outbox", "communication_id"],
  ])(
    "sends a recent buyer one email when the first fails once %s",
    async (_when, table, column) => {
      const { practical, dayOf } = await seedArrivalEmails(["guest"], "scheduled");
      await query(
        `alter table ${table} add constraint test_fails_once
         check (${column} is distinct from '${practical}') not valid`,
      );
      try {
        await expect(expandDueCommunicationStages()).rejects.toThrow(/test_fails_once/);
      } finally {
        await query(`alter table ${table} drop constraint test_fails_once`);
      }
      expect(await emailsQueuedFor(dayOf)).toEqual(["guest@example.com"]);

      await query(
        `update communication_plan_stages set updated_at = now() - interval '20 minutes'
        where id = $1`,
        [practical],
      );
      await expandDueCommunicationStages();
      expect(await emailsQueuedFor(practical)).toEqual([]);
      expect(await emailsQueuedFor(dayOf)).toEqual(["guest@example.com"]);
      const [skipped] = await query<{ status: string }>(
        `select status from communication_stage_deliveries where stage_id = $1`,
        [practical],
      );
      expect(skipped?.status).toBe("skipped");
    },
  );

  it("sends the later arrival email if the earlier one had already failed for good", async () => {
    const { practical, dayOf } = await seedArrivalEmails(["guest"], "queued");
    const setDayOf = (sendAt: string) =>
      query(`update communication_plan_stages set send_at = ${sendAt} where id = $1`, [dayOf]);
    await setDayOf("now() + interval '1 hour'");
    await expandDueCommunicationStages();
    expect(await emailsQueuedFor(practical)).toEqual(["guest@example.com"]);
    await query(`update communication_stage_deliveries set status = 'failed' where stage_id = $1`, [
      practical,
    ]);
    await setDayOf("now()");
    await expandDueCommunicationStages();
    expect(await emailsQueuedFor(dayOf)).toEqual(["guest@example.com"]);
  });

  it("sends each recent buyer one email when two runs overlap", async () => {
    const guests = Array.from({ length: 25 }, (_, index) => `guest-${index}`);
    const { practical, dayOf } = await seedArrivalEmails(guests, "scheduled");
    await Promise.all([sendCommunicationStageNow(practical), sendCommunicationStageNow(dayOf)]);
    const sent = [...(await emailsQueuedFor(practical)), ...(await emailsQueuedFor(dayOf))];
    expect(sent.toSorted()).toEqual(guests.map((guest) => `${guest}@example.com`).toSorted());
  });

  const contactEmails = async (): Promise<string[]> =>
    (await query<{ email: string }>(`select email from communication_contacts order by email`)).map(
      (row) => row.email,
    );

  it("leaves the contact list alone when no event email is due", async () => {
    await query(`delete from communication_contacts`);
    const stage = await seedPlannedEmail({
      eventSlug: "later",
      guests: ["guest"],
      status: "scheduled",
      hoursOverdue: -1,
    });
    await expect(expandDueCommunicationStages()).resolves.toBe(0);
    expect(await contactEmails()).toEqual([]);
    expect(await emailsQueuedFor(stage)).toEqual([]);
  });

  it("only does work for guests an open email has not reached yet", async () => {
    await query(`delete from communication_contacts`);
    const stage = await seedPlannedEmail({
      eventSlug: "open-event",
      guests: ["first", "second"],
      status: "scheduled",
      hoursOverdue: 1,
    });
    await expect(expandDueCommunicationStages()).resolves.toBe(2);

    await seedPlannedEmail({
      eventSlug: "other-event",
      guests: ["elsewhere"],
      status: "scheduled",
      hoursOverdue: -1,
    });
    await expect(expandDueCommunicationStages()).resolves.toBe(0);
    expect(await contactEmails()).toEqual(["first@example.com", "second@example.com"]);

    await seedTicket("open-event", "late");
    await expect(expandDueCommunicationStages()).resolves.toBe(1);
    await expect(expandDueCommunicationStages()).resolves.toBe(0);
    expect(await emailsQueuedFor(stage)).toEqual([
      "first@example.com",
      "late@example.com",
      "second@example.com",
    ]);
  });

  it("still sends the other event emails when one of them fails", async () => {
    const broken = await seedPlannedEmail({
      eventSlug: "broken",
      guests: ["guest"],
      status: "scheduled",
      hoursOverdue: 5,
      stageKey: "getting-there",
      timezone: "Not/A_Timezone",
    });
    const dayOf = await seedPlannedEmail({
      eventSlug: "tonight",
      guests: ["guest"],
      status: "scheduled",
      hoursOverdue: 0,
    });

    // The run still reports the failure, so it stays visible in the scheduler record.
    await expect(expandDueCommunicationStages()).rejects.toThrow(/time zone/i);
    expect(await emailsQueuedFor(dayOf)).toEqual(["guest@example.com"]);

    await query(
      `update communication_plan_stages set updated_at = now() - interval '20 minutes'
        where id = $1`,
      [broken],
    );
    await expect(expandDueCommunicationStages()).rejects.toThrow(/time zone/i);
    expect(await emailsQueuedFor(dayOf)).toEqual(["guest@example.com"]);
  });
});
