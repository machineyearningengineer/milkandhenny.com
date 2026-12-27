import type { PoolClient } from "pg";

import { query } from "@/lib/platform/postgres.server";

/** Left on an email that moving the party would have put in the past, so it waits to be looked at. */
export const MOVED_INTO_PAST = "moved into the past";

/**
 * What was planned around the party moves by as many days as the party did and keeps its time of day.
 * An email that would now be late waits as a draft instead of going out at once.
 */
export async function moveEventSchedule(
  client: PoolClient,
  event: { slug: string; startsAt: string; timezone: string },
  previousStart: Date,
): Promise<void> {
  const days = `((($2::timestamptz at time zone $4)::date) - (($3::timestamptz at time zone $4)::date))`;
  const moved = (column: string) =>
    `((${column} at time zone $4 + ${days} * interval '1 day') at time zone $4)`;
  const values = [event.slug, event.startsAt, previousStart.toISOString(), event.timezone];
  const changed = await client.query<{ days: number }>(
    `select ${days}::int as days from events where slug = $1`,
    values,
  );
  if (!changed.rows[0]?.days) return;

  await client.query(
    `update communication_plan_stages stage
        set send_at = next.send_at,
            status = case
              when next.send_at <= now() and stage.status = 'scheduled' then 'draft'
              when next.send_at > now() and stage.last_error = '${MOVED_INTO_PAST}'
                   and next.plan_status = 'scheduled' then 'scheduled'
              else stage.status
            end,
            last_error = case
              when next.send_at <= now() and stage.status = 'scheduled' then '${MOVED_INTO_PAST}'
              when next.send_at > now() and stage.last_error = '${MOVED_INTO_PAST}' then null
              else stage.last_error
            end,
            updated_at = greatest(now(), stage.updated_at + interval '1 millisecond')
       from (select s.id, p.status as plan_status, ${moved("s.send_at")} as send_at
               from communication_plan_stages s
               join communication_plans p on p.id = s.plan_id
              where p.event_slug = $1 and s.send_at is not null
                and s.status in ('draft', 'scheduled', 'paused')
              for update of s) next
      where stage.id = next.id`,
    values,
  );
  await client.query(
    `update event_drop_schedules set opens_at = ${moved("opens_at")}
      where event_slug = $1 and opened_at is null and cancelled_at is null`,
    values,
  );
}

/** What the date moved for by itself, and what it left for somebody to look at. */
export async function readMovedSchedule(
  slug: string,
): Promise<{ moved: number; late: number; ownTime: number }> {
  const [row] = await query<{ moved: number; late: number; own_time: number }>(
    `select count(*) filter (where s.status in ('scheduled', 'paused') and s.send_at > now())::int as moved,
            count(*) filter (where s.status = 'draft' and s.last_error = $2)::int as late,
            (select count(*)::int from communication_messages m
              where m.event_slug = $1 and m.status = 'scheduled' and m.scheduled_at > now()) as own_time
       from communication_plan_stages s
       join communication_plans p on p.id = s.plan_id
      where p.event_slug = $1`,
    [slug, MOVED_INTO_PAST],
  );
  return { moved: row?.moved ?? 0, late: row?.late ?? 0, ownTime: row?.own_time ?? 0 };
}
