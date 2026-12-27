import type { PoolClient } from "pg";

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
       from tickets t
      where t.id = p.ticket_id and t.event_slug = $1 and p.guest_email = $2
        and not exists (select 1 from invitation_plus_ones o
                         where o.ticket_id = p.ticket_id and o.guest_email = $3)`,
    [eventSlug, from, to],
  );
}
