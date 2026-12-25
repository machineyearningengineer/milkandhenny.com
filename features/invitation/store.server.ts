import { randomBytes } from "node:crypto";

import { query, queryOne } from "@/lib/platform/postgres.server";
import {
  firstName,
  type InvitationAdminView,
  type InvitationDesign,
  type InvitationSignature,
  type WallSignature,
} from "./types";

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
}): Promise<void> {
  await query(
    `insert into invitation_replies (ticket_id, order_id, event_slug, design, signature, phone)
     values ($1, $2, $3, $4, $5::jsonb, $6)
     on conflict (ticket_id) do nothing`,
    [
      input.ticketId,
      input.orderId,
      input.eventSlug,
      input.design,
      JSON.stringify(input.signature),
      input.phone ?? null,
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
  if (!/^[0-9a-f-]{36}$/.test(id)) return false;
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

export async function plusOneFor(ticketId: string): Promise<string | null> {
  const row = await queryOne<{ guest_name: string }>(
    "select guest_name from invitation_plus_ones where ticket_id = $1",
    [ticketId],
  );
  return row?.guest_name ?? null;
}

export async function readAdminView(eventSlug: string): Promise<InvitationAdminView> {
  const [settings, rows] = await Promise.all([
    queryOne<{ takeover: boolean; wall_token: string | null }>(
      "select takeover, wall_token from invitations where event_slug = $1",
      [eventSlug],
    ),
    query<{
      id: string;
      holder_name: string;
      email: string | null;
      phone: string | null;
      design: InvitationDesign;
      signature: InvitationSignature;
      hidden_at: Date | null;
      redeemed_at: Date | null;
      created_at: Date;
      guest_name: string | null;
    }>(
      `select r.id, t.holder_name, t.email, r.phone, r.design, r.signature, r.hidden_at,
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
    wallPath: settings?.wall_token ? wallPath(settings.wall_token) : undefined,
    replies: rows.map((row) => ({
      id: row.id,
      name: row.holder_name,
      email: row.email ?? undefined,
      phone: row.phone ?? undefined,
      design: row.design,
      signature: row.signature,
      hidden: row.hidden_at !== null,
      arrivedAt: row.redeemed_at?.toISOString(),
      createdAt: row.created_at.toISOString(),
      plusOne: row.guest_name ?? undefined,
    })),
  };
}
