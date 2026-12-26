import { randomBytes } from "node:crypto";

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
  status: "waiting" | "in" | "out";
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

/** Returns null when this email has already asked. */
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
     on conflict (event_slug, email) do nothing returning ${REQUEST_COLUMNS}`,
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
export function setRequestEmail(id: string, email: string): Promise<InvitationRequest | null> {
  return queryOne<InvitationRequest>(
    `update invitation_requests q set email = $2
      where id = $1 and status <> 'in'
        and not exists (select 1 from invitation_requests o
                         where o.event_slug = q.event_slug and o.email = $2)
      returning ${REQUEST_COLUMNS}`,
    [id, email],
  );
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
    `insert into invitation_replies (ticket_id, order_id, event_slug, design, signature, phone, instagram)
     values ($1, $2, $3, $4, $5::jsonb, $6, $7)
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

/** Each guest gets one +1. Returns false when they have already used it. */
export async function savePlusOne(
  ticketId: string,
  guestName: string,
  guestEmail: string,
): Promise<boolean> {
  const row = await queryOne<{ ticket_id: string }>(
    `insert into invitation_plus_ones (ticket_id, guest_name, guest_email)
     values ($1, $2, $3) on conflict (ticket_id) do nothing returning ticket_id`,
    [ticketId, guestName, guestEmail],
  );
  return row !== null;
}

export async function removePlusOne(ticketId: string): Promise<void> {
  await query("delete from invitation_plus_ones where ticket_id = $1", [ticketId]);
}

/** True for a guest who was already somebody's +1 when they got their ticket. They can't bring one of their own. */
export async function cameAsPlusOne(ticketId: string): Promise<boolean> {
  const row = await queryOne<{ came: boolean }>(
    `select exists (
       select 1
         from tickets mine
         join invitation_plus_ones p on p.guest_email = lower(mine.email)
         join tickets theirs on theirs.id = p.ticket_id
        where mine.id = $1
          and theirs.id <> mine.id
          and theirs.event_slug = mine.event_slug
          and p.created_at <= mine.issued_at
     ) as came`,
    [ticketId],
  );
  return row?.came ?? false;
}

export async function plusOneFor(ticketId: string): Promise<string | null> {
  const row = await queryOne<{ guest_name: string }>(
    "select guest_name from invitation_plus_ones where ticket_id = $1",
    [ticketId],
  );
  return row?.guest_name ?? null;
}

export async function readAdminView(eventSlug: string): Promise<InvitationAdminView> {
  const [settings, requests, notes, rows] = await Promise.all([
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
      }
    >(
      `select q.id, q.email, q.name, q.phone, q.instagram, q.design, q.signature, q.status, q.created_at,
              (select t.holder_name
                 from invitation_plus_ones p join tickets t on t.id = p.ticket_id
                where p.guest_email = q.email and t.event_slug = q.event_slug
                order by p.created_at limit 1) as brought_by,
              (select o.status = 'failed'
                 from email_outbox o
                where o.kind = 'invitation'
                  and o.idempotency_key like 'invitation:%:' || q.id || '%'
                order by o.created_at desc limit 1) as email_failed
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
      guest_name: string | null;
    }>(
      `select r.id, t.holder_name, t.email, r.phone, r.instagram, r.design, r.signature, r.hidden_at,
              t.redeemed_at, r.created_at, p.guest_name
         from invitation_replies r
         join tickets t on t.id = r.ticket_id
         left join invitation_plus_ones p on p.ticket_id = r.ticket_id
        where r.event_slug = $1 and t.status = 'valid'
        order by r.created_at desc, r.id`,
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
    })),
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
      plusOne: row.guest_name ?? undefined,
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
