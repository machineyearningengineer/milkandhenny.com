import { queryOne } from "@/lib/platform/postgres.server";

export type AdminToday = {
  slug: string;
  title: string;
  startsAt: string;
  timezone: string;
  coming: number;
  arrived: number;
  places: number;
  /** Answered the invitation and are waiting to be let in. */
  waiting: number;
  /** Asked for at the door by someone scanning. */
  askedFor: number;
};

/** The event on now, or the next one, with only the numbers Today shows. */
export async function readAdminToday(): Promise<AdminToday | null> {
  const row = await queryOne<{
    slug: string;
    title: string;
    starts_at: Date;
    timezone: string;
    coming: number;
    arrived: number;
    places: number;
    waiting: number;
    asked_for: number;
  }>(
    `select event.slug, event.title, event.starts_at, event.timezone,
            sold.coming, sold.arrived,
            coalesce(event.capacity,
                     (select sum(quantity)::int from ticket_types where event_slug = event.slug),
                     0) as places,
            (select count(*)::int from invitation_requests
              where event_slug = event.slug and status = 'waiting') as waiting,
            (select count(*)::int from guest_requests
              where event_slug = event.slug and status = 'pending') as asked_for
       from (select * from events
              where status in ('published','sold-out')
                and coalesce(ends_at, starts_at + interval '6 hours') > now()
              order by starts_at limit 1) event
       cross join lateral (
         select count(*)::int as coming, count(redeemed_at)::int as arrived
           from tickets where event_slug = event.slug and status = 'valid') sold`,
    [],
  );
  if (!row) return null;
  return {
    slug: row.slug,
    title: row.title,
    startsAt: row.starts_at.toISOString(),
    timezone: row.timezone,
    coming: row.coming,
    arrived: row.arrived,
    places: row.places,
    waiting: row.waiting,
    askedFor: row.asked_for,
  };
}
