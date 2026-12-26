import { query } from "@/lib/platform/postgres.server";
import { invitationIsOpen } from "./takeover.server";
import { managePath, rsvpEvents } from "./types";

// Use the current ticket holder after approval. Keep the original request date for audience cutoffs.
const active = `
select event_slug,email,name,true as waiting,created_at from invitation_requests where status='waiting'
union all
select r.event_slug,lower(t.email),t.holder_name,false,coalesce(q.created_at,r.created_at)
from invitation_replies r join tickets t on t.id=r.ticket_id and t.event_slug=r.event_slug
left join invitation_requests q on q.event_slug=r.event_slug and q.email=lower(t.email) and q.status='in'
where t.status='valid' and t.kind='free' and t.redeemed_at is null and t.email is not null`;

export async function accountRsvps(personId: string) {
  const rows = await query<{ event_slug: string; waiting: boolean }>(
    `
 select a.event_slug,bool_and(a.waiting) as waiting from (${active}) a
 join event_person_identifiers i on lower(i.email_address)=a.email
 where i.person_id=$1 and i.kind='email' and i.verified_at is not null and i.historical_until is null
 group by a.event_slug`,
    [personId],
  );
  const links = [];
  for (const row of rows) {
    const event = rsvpEvents.find((item) => item.slug === row.event_slug);
    if (event && (await invitationIsOpen(event.slug)))
      links.push({
        slug: event.slug,
        href: managePath(event),
        title: event.title,
        waiting: row.waiting,
      });
  }
  return links;
}

export async function rsvpRecipients(slug: string, before: string) {
  return query<{ email: string; name: string }>(
    `
 select distinct on (email) email,name from (${active}) a
 where event_slug=$1 and created_at<$2 and trim(email)<>'' and not exists
 (select 1 from email_suppressions s where s.recipient_hash=encode(sha256(convert_to(lower(trim(a.email)),'UTF8')),'hex'))
 order by email,waiting`,
    [slug, before],
  );
}
