import type { PoolClient } from "pg";

/**
 * Everybody who can bring someone, by `invitation_plus_ones.host_id`: a ticket, or an answer still
 * waiting for a yes. `since` is when they answered.
 */
export const HOSTS = `(
  select t.id, t.event_slug, t.holder_name as name, lower(t.email) as email,
         least(t.issued_at, (select q.created_at from invitation_requests q
                              where q.event_slug = t.event_slug and q.email = lower(t.email))) as since
    from tickets t
  union all
  select id::text, event_slug, name, email, created_at from invitation_requests
)`;

/** A +1 is known to whoever brought them by email, so a corrected address has to be corrected there too. */
export async function movePlusOneEmail(
  client: PoolClient,
  eventSlug: string,
  from: string,
  to: string,
): Promise<void> {
  if (from === to) return;
  await client.query(
    `update invitation_plus_ones p set guest_email = $3
       from ${HOSTS} host
      where host.id = p.host_id and host.event_slug = $1 and p.guest_email = $2
        and not exists (select 1 from invitation_plus_ones o
                         where o.host_id = p.host_id and o.guest_email = $3)`,
    [eventSlug, from, to],
  );
}
