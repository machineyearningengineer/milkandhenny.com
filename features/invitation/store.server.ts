import { HOSTS, movePlusOneEmail } from "./plus-one-link.server";
import { randomBytes } from "node:crypto";

import type { PoolClient } from "pg";

import { markTicketStatusInTransaction } from "@/features/tickets/store.server";
import { query, queryOne, transaction } from "@/lib/platform/postgres.server";
import {
  firstName,
  WALL_WORDS,
  INVITATION_EVENT_SLUG,
  savedDesign,
  type InvitationAdminView,
  type InvitationRequestView,
  type InvitationDesign,
  type InvitationSignature,
  type WallNote,
  type WallSignature,
} from "./types";

const UUID = /^[0-9a-f-]{36}$/;
const WALL_TOKEN = /^wal_[A-Za-z0-9_-]{26,64}$/;
export const wallPath = (token: string) => `/wall/${token}`;

export async function readTakeover(eventSlug: string): Promise<boolean> {
  const row = await queryOne<{ takeover: boolean }>(
    "select takeover from invitations where event_slug = $1",
    [eventSlug],
  );
  return row?.takeover === true;
}

export async function setTakeover(eventSlug: string, takeover: boolean): Promise<void> {
  await query(
    `insert into invitations (event_slug, takeover) values ($1, $2)
     on conflict (event_slug) do update set takeover = excluded.takeover, updated_at = now()`,
    [eventSlug, takeover],
  );
}

/** Whether answers wait for a yes. On until someone turns it off. */
export async function readApproval(eventSlug: string): Promise<boolean> {
  const row = await queryOne<{ approval: boolean }>(
    "select approval from invitations where event_slug = $1",
    [eventSlug],
  );
  return row?.approval !== false;
}

export async function setApproval(eventSlug: string, approval: boolean): Promise<void> {
  await query(
    `insert into invitations (event_slug, approval) values ($1, $2)
     on conflict (event_slug) do update set approval = excluded.approval, updated_at = now()`,
    [eventSlug, approval],
  );
}

export type InvitationRequest = {
  id: string;
  email: string;
  name: string;
  phone: string | null;
  instagram: string | null;
  design: InvitationDesign;
  signature: InvitationSignature;
  status: "waiting" | "in" | "out" | "withdrawn";
};
const REQUEST_COLUMNS = "id, email, name, phone, instagram, design, signature, status";

export function requestById(eventSlug: string, id: string): Promise<InvitationRequest | null> {
  if (!UUID.test(id)) return Promise.resolve(null);
  return queryOne<InvitationRequest>(
    `select ${REQUEST_COLUMNS} from invitation_requests where event_slug = $1 and id = $2`,
    [eventSlug, id],
  );
}

/** Hold the waiting row while issuing the ticket. An edit or withdrawal must not
 * succeed between reading the guest's details and copying them to the ticket. */
export async function approveLocked<T extends { ok: boolean }>(
  eventSlug: string,
  id: string,
  issue: (request: InvitationRequest) => Promise<T>,
): Promise<T | null> {
  if (!UUID.test(id)) return null;
  return transaction(async (client) => {
    const request = (
      await client.query<InvitationRequest>(
        `select ${REQUEST_COLUMNS} from invitation_requests where event_slug=$1 and id=$2 for update`,
        [eventSlug, id],
      )
    ).rows[0];
    if (!request) return null;
    const result = await issue(request);
    if (result.ok && request.status !== "in")
      await client.query(
        "update invitation_requests set status='in',decided_at=now() where id=$1",
        [id],
      );
    return result;
  });
}

export function requestByEmail(
  eventSlug: string,
  email: string,
): Promise<InvitationRequest | null> {
  return queryOne<InvitationRequest>(
    `select ${REQUEST_COLUMNS} from invitation_requests where event_slug = $1 and email = $2`,
    [eventSlug, email],
  );
}

/**
 * Returns null when this email has already asked. Somebody who said they couldn't make it starts
 * again at the back, with what they've just sent.
 */
export function saveRequest(input: {
  eventSlug: string;
  email: string;
  name: string;
  phone?: string;
  instagram?: string;
  design: InvitationDesign;
  signature: InvitationSignature;
}): Promise<InvitationRequest | null> {
  return queryOne<InvitationRequest>(
    `insert into invitation_requests (event_slug, email, name, phone, instagram, design, signature)
     values ($1, $2, $3, $4, $5, $6, $7::jsonb)
     on conflict (event_slug, email) do update
       set name = excluded.name, phone = excluded.phone, instagram = excluded.instagram,
           design = excluded.design, signature = excluded.signature, status = 'waiting',
           created_at = now(), decided_at = null
       where invitation_requests.status = 'withdrawn'
     returning ${REQUEST_COLUMNS}`,
    [
      input.eventSlug,
      input.email,
      input.name,
      input.phone ?? null,
      input.instagram ?? null,
      input.design,
      JSON.stringify(input.signature),
    ],
  );
}

/** Returns false when it already had that status, so two taps send one email. */
export async function setRequestStatus(
  id: string,
  status: InvitationRequest["status"],
): Promise<boolean> {
  const row = await queryOne<{ id: string }>(
    `update invitation_requests set status = $2, decided_at = now()
      where id = $1 and status <> $2 returning id`,
    [id, status],
  );
  return row !== null;
}

/** Puts right the address of someone who holds no ticket yet. Null when somebody else has answered with it. */
export async function setRequestEmail(
  id: string,
  email: string,
  previous?: string,
): Promise<InvitationRequest | null> {
  return transaction(async (client) => {
    const before = await client.query<{ email: string; event_slug: string }>(
      "select email,event_slug from invitation_requests where id = $1 for update",
      [id],
    );
    if (previous !== undefined && before.rows[0]?.email !== previous) return null;
    const saved = await client.query<InvitationRequest>(
      `update invitation_requests q set email = $2
        where id = $1 and status <> 'in'
          and not exists (select 1 from tickets t where t.event_slug=q.event_slug and lower(t.email)=$2 and t.status='valid')
          and not exists (select 1 from invitation_requests o
                           where o.event_slug = q.event_slug and o.email = $2)
        returning ${REQUEST_COLUMNS}`,
      [id, email],
    );
    const old = before.rows[0];
    if (saved.rows[0] && old) await movePlusOneEmail(client, old.event_slug, old.email, email);
    return saved.rows[0] ?? null;
  });
}

export type ReplyTicket = { ticketId: string; name: string; email: string | null };

/** The live ticket behind a reply. */
export async function ticketForReply(eventSlug: string, id: string): Promise<ReplyTicket | null> {
  if (!UUID.test(id)) return null;
  const row = await queryOne<{ id: string; holder_name: string; email: string | null }>(
    `select t.id, t.holder_name, t.email
       from invitation_replies r join tickets t on t.id = r.ticket_id
      where r.event_slug = $1 and r.id = $2 and t.status = 'valid'`,
    [eventSlug, id],
  );
  return row ? { ticketId: row.id, name: row.holder_name, email: row.email } : null;
}

/** Keeps someone who has been taken off the list from answering straight back onto it. */
export async function markRemoved(eventSlug: string, replyId: string): Promise<void> {
  await query(
    `insert into invitation_requests
            (event_slug, email, name, phone, instagram, design, signature, status, decided_at)
     select r.event_slug, lower(t.email), t.holder_name, r.phone, r.instagram, r.design, r.signature, 'out', now()
       from invitation_replies r join tickets t on t.id = r.ticket_id
      where r.event_slug = $1 and r.id = $2 and t.email is not null
     on conflict (event_slug, email) do update set status = 'out', decided_at = now()`,
    [eventSlug, replyId],
  );
}

/**
 * Takes a ticket back and keeps the answer behind it: where they first stood, what they signed and
 * whoever they named.
 */
export async function giveBackTicket(
  client: PoolClient,
  ticketId: string,
  status: "waiting" | "withdrawn",
): Promise<InvitationRequest> {
  await markTicketStatusInTransaction(client, ticketId, "void");
  const [request] = (
    await client.query<InvitationRequest>(
      `insert into invitation_requests
              (event_slug, email, name, phone, instagram, design, signature, status, created_at, decided_at)
       select r.event_slug, lower(t.email), t.holder_name, r.phone, r.instagram, r.design, r.signature,
              $2, r.created_at, now()
         from invitation_replies r join tickets t on t.id = r.ticket_id where t.id = $1
       on conflict (event_slug, email) do update set status = $2, decided_at = now()
       returning ${REQUEST_COLUMNS}`,
      [ticketId, status],
    )
  ).rows;
  await client.query(
    "update invitation_plus_ones set request_id = $2, ticket_id = null where ticket_id = $1",
    [ticketId, request.id],
  );
  return request;
}

/** Back in the queue, or out of it by choice. Null when they've no ticket left or are through the door. */
export async function takeBackTicket(
  eventSlug: string,
  replyId: string,
  status: "waiting" | "withdrawn",
): Promise<InvitationRequest | null> {
  if (!UUID.test(replyId)) return null;
  return transaction(async (client) => {
    const [ticket] = (
      await client.query<{ id: string }>(
        `select t.id from invitation_replies r join tickets t on t.id = r.ticket_id
          where r.event_slug = $1 and r.id = $2 and t.status = 'valid'
            and t.redeemed_at is null and t.email is not null
          for update of t`,
        [eventSlug, replyId],
      )
    ).rows;
    return ticket ? giveBackTicket(client, ticket.id, status) : null;
  });
}

/** Somebody without a ticket told Abel they can't come. False when they've moved on since. */
export async function markWithdrawn(
  eventSlug: string,
  id: string,
  from: "waiting" | "out",
): Promise<boolean> {
  if (!UUID.test(id)) return false;
  const row = await queryOne(
    `update invitation_requests set status = 'withdrawn', decided_at = now()
      where event_slug = $1 and id = $2 and status = $3 returning id`,
    [eventSlug, id, from],
  );
  return row !== null;
}

export async function setWords(eventSlug: string, words: string[]): Promise<void> {
  await query(
    `insert into invitations (event_slug, words) values ($1, $2)
     on conflict (event_slug) do update set words = excluded.words, updated_at = now()`,
    [eventSlug, words.join("\n")],
  );
}

const wordsFrom = (words: string | null | undefined): string[] =>
  words == null ? WALL_WORDS : words.split("\n").filter(Boolean);

/** Opens notes from the room under a new address, or closes them. */
export async function setNotes(eventSlug: string, open: boolean): Promise<void> {
  const token = open ? `nte_${randomBytes(12).toString("base64url")}` : null;
  await query(
    `insert into invitations (event_slug, note_token) values ($1, $2)
     on conflict (event_slug) do update set note_token = excluded.note_token, updated_at = now()`,
    [eventSlug, token],
  );
}

export async function eventForNote(token: string): Promise<string | null> {
  if (!/^nte_[A-Za-z0-9_-]{16,64}$/.test(token)) return null;
  const row = await queryOne<{ event_slug: string }>(
    "select event_slug from invitations where note_token = $1",
    [token],
  );
  return row?.event_slug ?? null;
}

/** Where somebody in the room writes to the screen, or null while notes are closed. */
export async function notePath(eventSlug: string): Promise<string | null> {
  const row = await queryOne<{ note_token: string | null }>(
    "select note_token from invitations where event_slug = $1",
    [eventSlug],
  );
  return row?.note_token ? `/note/${row.note_token}` : null;
}

export async function saveNote(eventSlug: string, name: string, body: string): Promise<void> {
  await query("insert into invitation_notes (event_slug, name, body) values ($1, $2, $3)", [
    eventSlug,
    name,
    body,
  ]);
}

export async function setNoteHidden(
  eventSlug: string,
  id: string,
  hidden: boolean,
): Promise<boolean> {
  if (!UUID.test(id)) return false;
  const row = await queryOne<{ id: string }>(
    `update invitation_notes set hidden_at = case when $3 then now() else null end
      where event_slug = $1 and id = $2 returning id`,
    [eventSlug, id, hidden],
  );
  return row !== null;
}

/** The words, the notes and where to send one. Everything on the wall that is not a signature. */
export async function readWallExtras(
  eventSlug: string,
): Promise<{ words: string[]; notes: WallNote[]; noteToken: string | null }> {
  const [settings, notes] = await Promise.all([
    queryOne<{ words: string | null; note_token: string | null }>(
      "select words, note_token from invitations where event_slug = $1",
      [eventSlug],
    ),
    query<WallNote>(
      `select id, name, body from invitation_notes
        where event_slug = $1 and hidden_at is null order by created_at desc limit 60`,
      [eventSlug],
    ),
  ]);
  return {
    words: wordsFrom(settings?.words),
    notes,
    noteToken: settings?.note_token ?? null,
  };
}

/** Gives the wall a new address. The previous one stops working at the same moment. */
export async function rotateWallToken(eventSlug: string): Promise<string> {
  const token = `wal_${randomBytes(20).toString("base64url")}`;
  await query(
    `insert into invitations (event_slug, wall_token) values ($1, $2)
     on conflict (event_slug) do update set wall_token = excluded.wall_token, updated_at = now()`,
    [eventSlug, token],
  );
  return token;
}

export async function closeWall(eventSlug: string): Promise<void> {
  await query(
    "update invitations set wall_token = null, updated_at = now() where event_slug = $1",
    [eventSlug],
  );
}

export async function eventForWall(token: string): Promise<string | null> {
  if (!WALL_TOKEN.test(token)) return null;
  const row = await queryOne<{ event_slug: string }>(
    "select event_slug from invitations where wall_token = $1",
    [token],
  );
  return row?.event_slug ?? null;
}

export async function saveReply(input: {
  ticketId: string;
  orderId: string;
  eventSlug: string;
  design: InvitationDesign;
  signature: InvitationSignature;
  phone?: string;
  instagram?: string;
}): Promise<void> {
  await query(
    // However many +1s they were given before they lost their last ticket, they still have.
    `insert into invitation_replies
            (ticket_id, order_id, event_slug, design, signature, phone, instagram, plus_ones)
     values ($1, $2, $3, $4, $5::jsonb, $6, $7,
             (select r.plus_ones
                from tickets mine
                join tickets t on t.event_slug = mine.event_slug and lower(t.email) = lower(mine.email)
                 and t.id <> mine.id
                join invitation_replies r on r.ticket_id = t.id
               where mine.id = $1 order by r.created_at desc limit 1))
     on conflict (ticket_id) do nothing`,
    [
      input.ticketId,
      input.orderId,
      input.eventSlug,
      input.design,
      JSON.stringify(input.signature),
      input.phone ?? null,
      input.instagram ?? null,
    ],
  );
}

export type SavedReply = { design: InvitationDesign; signature: InvitationSignature };

export function replyForOrder(orderId: string): Promise<SavedReply | null> {
  return queryOne<SavedReply>(
    "select design, signature from invitation_replies where order_id = $1 limit 1",
    [orderId],
  );
}

export function replyForTicket(ticketId: string): Promise<SavedReply | null> {
  return queryOne<SavedReply>(
    "select design, signature from invitation_replies where ticket_id = $1",
    [ticketId],
  );
}

/** Which invitation each ticket was signed on, by ticket id. */
export async function designsByTicket(eventSlug: string): Promise<Map<string, InvitationDesign>> {
  const rows = await query<{ ticket_id: string; design: InvitationDesign }>(
    "select ticket_id, design from invitation_replies where event_slug = $1",
    [eventSlug],
  );
  return new Map(rows.map((row) => [row.ticket_id, savedDesign(row.design)]));
}

/** Only live tickets reach the wall. A cancelled guest's signature goes with their ticket. */
export async function listWall(eventSlug: string): Promise<WallSignature[]> {
  const rows = await query<{
    id: string;
    holder_name: string;
    signature: InvitationSignature;
    redeemed_at: Date | null;
  }>(
    `select r.id, t.holder_name, r.signature, t.redeemed_at
       from invitation_replies r join tickets t on t.id = r.ticket_id
      where r.event_slug = $1 and r.hidden_at is null and t.status = 'valid'
      order by r.created_at, r.id`,
    [eventSlug],
  );
  return rows.map((row) => ({
    id: row.id,
    name: firstName(row.holder_name),
    signature: row.signature,
    arrivedAt: row.redeemed_at?.toISOString(),
  }));
}

export async function setReplyHidden(
  eventSlug: string,
  id: string,
  hidden: boolean,
): Promise<boolean> {
  if (!UUID.test(id)) return false;
  const row = await queryOne<{ id: string }>(
    `update invitation_replies set hidden_at = case when $3 then now() else null end
      where event_slug = $1 and id = $2 returning id`,
    [eventSlug, id, hidden],
  );
  return row !== null;
}

/** One +1 each, none for somebody who came as a +1, or whatever number they've been given. */
const ALLOWED = `coalesce(
  (select given.plus_ones from invitation_replies given where given.ticket_id = mine.id),
  case when exists (
    select 1
      from invitation_plus_ones named
      join ${HOSTS} theirs on theirs.id = named.host_id
     where named.guest_email = mine.email
       and theirs.id <> mine.id
       and theirs.event_slug = mine.event_slug
       and named.created_at <= mine.since
  ) then 0 else 1 end
)`;
const USED = "(select count(*)::int from invitation_plus_ones u where u.host_id = mine.id)";

/** `hostId` is a ticket, or the answer of somebody still waiting. */
export async function plusOnesLeft(hostId: string): Promise<{ allowed: number; left: number }> {
  const row = await queryOne<{ allowed: number; used: number }>(
    `select ${ALLOWED} as allowed, ${USED} as used from ${HOSTS} mine where mine.id = $1`,
    [hostId],
  );
  const allowed = row?.allowed ?? 0;
  return { allowed, left: Math.max(0, allowed - (row?.used ?? 0)) };
}

/**
 * Holds the guest's ticket or answer, so two at once can't both take the last place and a yes can't
 * land halfway through. False once they've stopped waiting.
 */
async function lockHost(client: PoolClient, hostId: string): Promise<boolean> {
  const { rowCount } = await client.query(
    UUID.test(hostId)
      ? "select id from invitation_requests where id = $1 and status = 'waiting' for update"
      : "select id from tickets where id = $1 for update",
    [hostId],
  );
  return Boolean(rowCount);
}

export async function savePlusOne(
  hostId: string,
  guest: { name: string; email: string; relation?: string },
): Promise<"saved" | "again" | "full" | "moved"> {
  return transaction(async (client) => {
    if (!(await lockHost(client, hostId))) return "moved";
    const [row] = (
      await client.query<{ allowed: number; used: number; again: boolean }>(
        `select ${ALLOWED} as allowed, ${USED} as used,
                exists (select 1 from invitation_plus_ones
                         where host_id = mine.id and guest_email = $2) as again
           from ${HOSTS} mine where mine.id = $1`,
        [hostId, guest.email],
      )
    ).rows;
    if (row?.again) return "again";
    if (!row || row.used >= row.allowed) return "full";
    await client.query(
      `insert into invitation_plus_ones (${UUID.test(hostId) ? "request_id" : "ticket_id"}, guest_name, guest_email, relation)
       values ($1, $2, $3, $4)`,
      [hostId, guest.name, guest.email, guest.relation ?? null],
    );
    return "saved";
  });
}

export async function removePlusOne(hostId: string, email: string): Promise<void> {
  await query("delete from invitation_plus_ones where host_id = $1 and guest_email = $2", [
    hostId,
    email,
  ]);
}

/** Somebody who was waiting is in, so whoever they named hangs off their ticket from now on. */
export async function movePlusOnesToTicket(
  eventSlug: string,
  email: string,
  ticketId: string,
): Promise<void> {
  await query(
    `update invitation_plus_ones set ticket_id = $3, request_id = null
      where request_id = (select id from invitation_requests where event_slug = $1 and email = $2)`,
    [eventSlug, email, ticketId],
  );
}

/**
 * Named by somebody, and yet to answer. Once they do, they are their own guest, until they can't
 * make it and the place is free for somebody else.
 */
const UNANSWERED = `not exists (select 1 from invitation_requests q
                      where q.event_slug = mine.event_slug and q.email = p.guest_email
                        and q.status <> 'withdrawn')
  and not exists (select 1 from tickets t
                   where t.event_slug = mine.event_slug and t.status = 'valid'
                     and lower(t.email) = p.guest_email)`;

// The venue sees only submitted names. Never return guest contacts, unanswered
// names, private relationship notes or a declined inviter's identity.
export async function venueRsvps(slug: string) {
  const [pending, count] = await Promise.all([
    query<{ holderName: string; inviter: string | null }>(
      `select q.name as "holderName",
              (select mine.name from invitation_plus_ones p
                 join ${HOSTS} mine on mine.id = p.host_id
                where mine.event_slug = q.event_slug and p.guest_email = q.email
                  and (exists (select 1 from tickets t where t.id=p.ticket_id and t.status='valid')
                    or exists (select 1 from invitation_requests h where h.id=p.request_id and h.status='waiting'))
                order by p.created_at limit 1) as inviter
         from invitation_requests q
        where q.event_slug=$1 and q.status='waiting'
          and not exists (select 1 from tickets t where t.event_slug=$1
                          and t.status='valid' and lower(t.email)=q.email)
        order by q.name, q.id`,
      [slug],
    ),
    queryOne<{ total: number }>(
      `select count(distinct p.guest_email)::int as total
         from invitation_plus_ones p join ${HOSTS} mine on mine.id=p.host_id
        where mine.event_slug=$1 and ${UNANSWERED}
          and not exists (select 1 from invitation_requests q
                           where q.event_slug=$1 and q.email=p.guest_email)
          and (exists (select 1 from tickets t where t.id=p.ticket_id and t.status='valid')
            or exists (select 1 from invitation_requests h where h.id=p.request_id and h.status='waiting'))`,
      [slug],
    ),
  ]);
  return { pending, unanswered: count?.total ?? 0 };
}

/** Puts a different person in the same place. `previous` comes back so it can be undone. */
export async function changePlusOne(
  hostId: string,
  previous: string,
  guest: { name: string; email: string; relation?: string },
): Promise<"answered" | "again" | { name: string; email: string; relation: string | null }> {
  return transaction(async (client) => {
    await lockHost(client, hostId);
    const [old] = (
      await client.query<{ name: string; email: string; relation: string | null }>(
        `select p.guest_name as name, p.guest_email as email, p.relation
           from invitation_plus_ones p join ${HOSTS} mine on mine.id = p.host_id
          where p.host_id = $1 and p.guest_email = $2 and ${UNANSWERED}`,
        [hostId, previous],
      )
    ).rows;
    if (!old) return "answered";
    const clash = await client.query(
      "select 1 from invitation_plus_ones where host_id = $1 and guest_email = $2 and guest_email <> $3",
      [hostId, guest.email, previous],
    );
    if (clash.rowCount) return "again";
    await client.query(
      `update invitation_plus_ones set guest_name = $3, guest_email = $4, relation = $5
        where host_id = $1 and guest_email = $2`,
      [hostId, previous, guest.name, guest.email, guest.relation ?? null],
    );
    return old;
  });
}

/** Frees the place of a +1 who hasn't answered, for one guest or, without `hostId`, for the admin. */
export async function removeUnansweredPlusOne(
  eventSlug: string,
  email: string,
  hostId?: string,
): Promise<boolean> {
  const rows = await query(
    `delete from invitation_plus_ones p using ${HOSTS} mine
      where mine.id = p.host_id and mine.event_slug = $1 and p.guest_email = $2
        and ($3::text is null or p.host_id = $3) and ${UNANSWERED}
      returning p.guest_email`,
    [eventSlug, email, hostId ?? null],
  );
  return rows.length > 0;
}

/** Lets one guest bring more people than everyone else, or none. */
export async function setPlusOnes(slug: string, replyId: string, count: number): Promise<boolean> {
  if (!UUID.test(replyId)) return false;
  const row = await queryOne(
    "update invitation_replies set plus_ones = $3 where event_slug = $1 and id = $2 returning id",
    [slug, replyId, count],
  );
  return Boolean(row);
}

/** Everyone waiting for a yes, oldest first, for the daily email. */
export async function waitingNames(): Promise<string[]> {
  const rows = await query<{ name: string; inviter: string | null }>(
    `select q.name,
            (select host.name from invitation_plus_ones p join ${HOSTS} host on host.id = p.host_id
              where p.guest_email = q.email and host.event_slug = q.event_slug
              order by p.created_at limit 1) as inviter
       from invitation_requests q join events e on e.slug = q.event_slug
      where q.status = 'waiting' and coalesce(e.ends_at, e.starts_at) > now()
      order by q.created_at, q.id`,
  );
  return rows.map(({ name, inviter }) => (inviter ? `${name} (${inviter}'s +1)` : name));
}

export async function readAdminView(eventSlug: string): Promise<InvitationAdminView> {
  const [settings, requests, notes, rows, invited, room] = await Promise.all([
    queryOne<{
      takeover: boolean;
      approval: boolean;
      wall_token: string | null;
      note_token: string | null;
      words: string | null;
    }>(
      `select takeover, approval, wall_token, note_token, words
         from invitations where event_slug = $1`,
      [eventSlug],
    ),
    query<
      Omit<InvitationRequest, "status"> & {
        status: InvitationRequestView["status"];
        created_at: Date;
        brought_by: string | null;
        email_failed: boolean | null;
        was_in: boolean;
      }
    >(
      `select q.id, q.email, q.name, q.phone, q.instagram, q.design, q.signature, q.status, q.created_at,
              (select host.name
                 from invitation_plus_ones p join ${HOSTS} host on host.id = p.host_id
                where p.guest_email = q.email and host.event_slug = q.event_slug
                order by p.created_at limit 1) as brought_by,
              (select o.status = 'failed'
                 from email_outbox o
                where o.kind = 'invitation'
                  and o.idempotency_key like 'invitation:%:' || q.id || '%'
                order by o.created_at desc limit 1) as email_failed,
              exists (select 1 from invitation_replies r join tickets t on t.id = r.ticket_id
                       where r.event_slug = q.event_slug and lower(t.email) = q.email) as was_in
         from invitation_requests q
        where q.event_slug = $1 and q.status <> 'in'
        order by q.created_at, q.id`,
      [eventSlug],
    ),
    query<WallNote & { hidden: boolean }>(
      `select id, name, body, hidden_at is not null as hidden from invitation_notes
        where event_slug = $1 order by created_at desc limit 100`,
      [eventSlug],
    ),
    query<{
      id: string;
      holder_name: string;
      email: string | null;
      phone: string | null;
      instagram: string | null;
      design: InvitationDesign;
      signature: InvitationSignature;
      hidden_at: Date | null;
      redeemed_at: Date | null;
      created_at: Date;
      allowed: number;
    }>(
      `select r.id, t.holder_name, t.email, r.phone, r.instagram, r.design, r.signature, r.hidden_at,
              t.redeemed_at, coalesce(original.created_at,r.created_at) as created_at, ${ALLOWED} as allowed
         from invitation_replies r
         join tickets t on t.id = r.ticket_id
         join ${HOSTS} mine on mine.id = t.id
         left join invitation_requests original on original.event_slug=r.event_slug
           and original.email=lower(t.email) and original.status='in'
        where r.event_slug = $1 and t.status = 'valid'
        order by r.created_at desc, r.id`,
      [eventSlug],
    ),
    query<{
      guest_name: string;
      guest_email: string;
      relation: string | null;
      created_at: Date;
      inviter: string;
      inviter_id: string | null;
    }>(
      `select p.guest_name, p.guest_email, p.relation, p.created_at, host.name as inviter,
              coalesce(r.id, q.id) as inviter_id
         from invitation_plus_ones p
         join ${HOSTS} host on host.id = p.host_id
         left join tickets t on t.id = p.ticket_id and t.status = 'valid'
         left join invitation_replies r on r.ticket_id = t.id
         left join invitation_requests q on q.id = p.request_id and q.status <> 'in'
        where host.event_slug = $1
        order by p.created_at, p.guest_email`,
      [eventSlug],
    ),
    // The same free ticket an answer turns into, and the event's own limit if it's lower.
    queryOne<{ spaces: number | null }>(
      `select least(
                (select tt.quantity - (select count(*) from tickets k
                                        where k.event_slug = e.slug and k.ticket_type_id = tt.id
                                          and k.status = 'valid')
                   from ticket_types tt
                  where tt.event_slug = e.slug and tt.price_minor = 0 and not tt.hidden
                  order by tt.position limit 1),
                e.capacity - (select count(*) from tickets k
                               where k.event_slug = e.slug and k.status = 'valid')
              )::int as spaces
         from events e where e.slug = $1`,
      [eventSlug],
    ),
  ]);
  return {
    takeover: settings?.takeover === true,
    approval: settings?.approval !== false,
    notesOpen: Boolean(settings?.note_token),
    words: wordsFrom(settings?.words),
    notes,
    requests: requests.map((request) => ({
      id: request.id,
      name: request.name,
      email: request.email,
      phone: request.phone ?? undefined,
      instagram: request.instagram ?? undefined,
      design: request.design,
      signature: request.signature,
      status: request.status,
      createdAt: request.created_at.toISOString(),
      broughtBy: request.brought_by ?? undefined,
      emailFailed: request.email_failed ?? false,
      wasIn: request.was_in,
    })),
    plusOnes: invited.map((guest) => ({
      name: guest.guest_name,
      email: guest.guest_email,
      relation: guest.relation ?? undefined,
      createdAt: guest.created_at.toISOString(),
      inviter: guest.inviter,
      inviterId: guest.inviter_id ?? undefined,
    })),
    spaces: room?.spaces == null ? undefined : Math.max(0, room.spaces),
    wallPath: settings?.wall_token ? wallPath(settings.wall_token) : undefined,
    replies: rows.map((row) => ({
      id: row.id,
      name: row.holder_name,
      email: row.email ?? undefined,
      phone: row.phone ?? undefined,
      instagram: row.instagram ?? undefined,
      design: row.design,
      signature: row.signature,
      hidden: row.hidden_at !== null,
      arrivedAt: row.redeemed_at?.toISOString(),
      createdAt: row.created_at.toISOString(),
      allowed: row.allowed,
    })),
  };
}

/** Only the saved artwork follows the address. No ticket links or guest data leave this lookup. */
export async function invitationDesigns(slug: string | undefined, emails: string[]) {
  const designs = new Map<string, InvitationDesign>();
  if (slug !== INVITATION_EVENT_SLUG || !emails.length) return designs;
  const rows = await query<{ email: string; design: InvitationDesign }>(
    `
 select distinct on (email) email,design from (
 select lower(t.email) as email,r.design,0 as priority,r.created_at
 from invitation_replies r join tickets t on t.id=r.ticket_id and t.event_slug=r.event_slug
 where r.event_slug=$1 and t.status='valid'
 union all
 select email,design,1,created_at from invitation_requests where event_slug=$1 and status='waiting'
 ) guest where email=any($2::text[]) order by email,priority,created_at desc,design`,
    [slug, emails.map((email) => email.trim().toLowerCase())],
  );
  for (const row of rows) designs.set(row.email, savedDesign(row.design));
  return designs;
}

/** An approval replaces the waiting request with its ticket reply. */
export async function designCounts() {
  const rows = await query<{ design: string; total: number }>(
    `
 select design,count(*)::int as total from (
 select design from invitation_requests where event_slug=$1 and status='waiting'
 union all
 select r.design from invitation_replies r join tickets t on t.id=r.ticket_id
 where r.event_slug=$1 and t.status='valid'
 ) active group by design`,
    [INVITATION_EVENT_SLUG],
  );
  return Object.fromEntries(rows.map((row) => [row.design, row.total]));
}
