import { movePlusOneEmail } from "@/features/invitation/plus-one-link.server";
import { isValidTicketId } from "@/features/tickets/types";
import type { PoolClient } from "pg";
import { transaction } from "@/lib/platform/postgres.server";
import { getAttendeeSessionForRequest } from "@/features/attendee-access/session.server";
import {
  markTicketStatusInTransaction,
  updateTicketHolderInTransaction,
} from "@/features/tickets/store.server";
import { invitationIsOpen } from "@/features/invitation/takeover.server";
import { signedInGuest } from "@/features/invitation/you.server";
import {
  changeOwnPlusOne,
  inviteGuestToNext,
  invitePlusOne,
  removeOwnPlusOne,
} from "./invitation-reply.server";
import {
  cleanName,
  readPhone,
  readRelation,
  failed,
  readRecord,
  tooMany,
} from "@/features/invitation/request.server";
import { isFixTokenFor, requestIdFromFixToken } from "@/features/invitation/fix-token.server";
import {
  type RsvpEvent,
  parseInstagram,
  parseSignature,
  type InvitationSignature,
  type InvitationDesign,
} from "@/features/invitation/types";
import { assessEmailAddress, normaliseEmail } from "@/lib/shared/email-address";
import { getBaseUrlForRequest } from "@/lib/shared/config";
import { apiErrorFromRequest } from "@/lib/platform/api-error";

type Entry = {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  instagram: string | null;
  design: InvitationDesign;
  signature: InvitationSignature;
  ticket: string | null;
};
const headers = { "Cache-Control": "private, no-store" };
const changed = () => failed(409, "Your RSVP has changed. Open it again to continue.");

async function addresses(client: PoolClient, personId: string) {
  const result = await client.query<{ email: string }>(
    `select lower(email_address) as email from event_person_identifiers
 where person_id=$1 and kind='email' and verified_at is not null and historical_until is null and email_address is not null order by verified_at desc for share`,
    [personId],
  );
  return result.rows.map((row) => row.email);
}

// The issued reply replaces the waiting request. Never use the public ticket URL as proof of ownership.
async function entries(client: PoolClient, emails: string[], slug: string) {
  const waiting = await client.query<Entry>(
    `select id,name,email,phone,instagram,design,signature,null as ticket
 from invitation_requests where event_slug=$1 and status='waiting' and email=any($2::text[]) for update`,
    [slug, emails],
  );
  const admitted = await client.query<Entry>(
    `select r.id,t.holder_name as name,lower(t.email) as email,r.phone,r.instagram,r.design,r.signature,
 coalesce(t.access_reference,t.id) as ticket from invitation_replies r join tickets t on t.id=r.ticket_id
 where r.event_slug=$1 and t.event_slug=$1 and t.status='valid' and t.kind='free' and t.redeemed_at is null
 and lower(t.email)=any($2::text[]) for update of t,r`,
    [slug, emails],
  );
  return [...admitted.rows, ...waiting.rows];
}

export async function managedInvitation(personId: string, id: string | null, event: RsvpEvent) {
  return transaction(async (client) => {
    const emails = await addresses(client, personId);
    const rows = await entries(client, emails, event.slug);
    const entry = id ? rows.find((row) => row.id === id) : rows[0];
    if (!entry) return null;
    return { entry };
  });
}

export async function editInvitation(
  personId: string,
  body: Record<string, unknown>,
  { slug }: RsvpEvent,
) {
  return transaction(async (client) => {
    const emails = await addresses(client, personId);
    const entry = (await entries(client, emails, slug)).find((row) => row.id === body.id);
    if (!entry || entry.email !== body.previousEmail) return changed();
    const ticket = entry.ticket
      ? (
          await client.query<{ ticket_id: string }>(
            "select ticket_id from invitation_replies where id=$1",
            [entry.id],
          )
        ).rows[0].ticket_id
      : null;
    if (body.action === "withdraw") {
      if (ticket) {
        await markTicketStatusInTransaction(client, ticket, "void");
        await client.query(
          "delete from invitation_requests where event_slug=$1 and email=$2 and status='in'",
          [slug, entry.email],
        );
      } else
        await client.query("delete from invitation_requests where id=$1 and status='waiting'", [
          entry.id,
        ]);
      return Response.json({ withdrawn: true }, { headers });
    }
    const name = cleanName(body.name),
      phone = readPhone(body.phone),
      instagram = parseInstagram(body.instagram);
    const signature =
      body.signature === undefined ? entry.signature : parseSignature(body.signature);
    const email = typeof body.email === "string" ? normaliseEmail(body.email) : "";
    if (body.action !== "save" || !name || !signature)
      return failed(400, "Check your name and signature.");
    if (phone === null) return failed(400, "Check your phone number or leave it blank.");
    if (instagram === null) return failed(400, "Check your Instagram handle or leave it blank.");
    if (!emails.includes(email)) return failed(403, "Verify that address first.");
    if (email !== entry.email) {
      const clash = await client.query(
        `select 1 from invitation_requests where event_slug=$1 and email=$2
 union all select 1 from tickets where event_slug=$1 and lower(email)=$2 and status='valid'`,
        [slug, email],
      );
      if (clash.rowCount) return failed(409, "That address already has an RSVP.");
      await movePlusOneEmail(client, slug, entry.email, email);
    }
    const values = [name, phone ?? null, instagram ?? null, JSON.stringify(signature)];
    if (ticket) {
      await updateTicketHolderInTransaction(client, ticket, { holderName: name, email });
      await client.query(
        "update invitation_replies set phone=$1,instagram=$2,signature=$3 where id=$4",
        [...values.slice(1), entry.id],
      );
    }
    await client.query(
      `update invitation_requests set name=$1,phone=$2,instagram=$3,signature=$4,email=$5
 where event_slug=$6 and email=$7 and status=$8`,
      [...values, email, slug, entry.email, ticket ? "in" : "waiting"],
    );
    return Response.json({ saved: true }, { headers });
  });
}

export async function redoSignature(body: Record<string, unknown>, { slug }: RsvpEvent) {
  const signature = parseSignature(body.signature);
  if (!signature || typeof body.fix !== "string")
    return failed(400, "Sign or type your name first.");
  const fix = body.fix,
    id = requestIdFromFixToken(fix);
  if (isValidTicketId(id)) {
    return transaction(async (client) => {
      const ticket = (
        await client.query<{ id: string; email: string }>(
          `select t.id,lower(t.email) as email from tickets t join invitation_replies r on r.ticket_id=t.id
 where t.id=$1 and t.event_slug=$2 and r.event_slug=$2 and t.status='valid' and t.redeemed_at is null and t.access_reference is null
 and r.created_at>now()-interval '30 minutes' for update of t,r`,
          [id, slug],
        )
      ).rows[0];
      if (!ticket?.email || !isFixTokenFor(fix, ticket)) return changed();
      await client.query("update invitation_replies set signature=$2 where ticket_id=$1", [
        id,
        JSON.stringify(signature),
      ]);
      return Response.json({ signature }, { headers });
    });
  }
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id)) return changed();
  return transaction(async (client) => {
    const row = (
      await client.query<{ id: string; email: string }>(
        `select id,email from invitation_requests where event_slug=$1 and id=$2 and status='waiting' and created_at>now()-interval '30 minutes' for update`,
        [slug, id],
      )
    ).rows[0];
    if (!row || !isFixTokenFor(fix, row)) return changed();
    await client.query("update invitation_requests set signature=$2 where id=$1", [
      id,
      JSON.stringify(signature),
    ]);
    return Response.json({ signature }, { headers });
  });
}

/** Only the signed-in guest who names them, waiting or in, and only until the +1 answers. */
async function managePlusOne(request: Request, body: Record<string, unknown>) {
  const you = await signedInGuest(request, typeof body.id === "string" ? body.id : null);
  if (!you) return failed(401, "Sign in again.");
  const host = { ...you, id: you.ticket_id ?? you.id };
  const previousEmail = typeof body.previousEmail === "string" ? body.previousEmail : "";
  if (body.action === "remove-plus-one") {
    const removed = await removeOwnPlusOne(host.id, previousEmail);
    return removed.ok
      ? Response.json({ removed: true }, { headers })
      : failed(removed.status, removed.error);
  }
  const name = cleanName(body.name);
  if (!name) return failed(400, "What's their name?");
  const email = assessEmailAddress(body.email);
  if (!email.valid) return failed(400, "That email doesn't look right.");
  const guest = { host, name, email: email.normalized, relation: readRelation(body.relation) };
  const context = { origin: getBaseUrlForRequest(request), signal: request.signal };
  if (body.action === "add-plus-one") {
    const added = await invitePlusOne(guest, context);
    return added.ok
      ? Response.json({ name: added.name }, { headers })
      : failed(added.status, added.error);
  }
  const result = await changeOwnPlusOne({ ...guest, previousEmail }, context);
  return result.ok
    ? Response.json({ name: result.name, emailed: result.emailed }, { headers })
    : failed(result.status, result.error);
}

export async function manageRequest(request: Request, event: RsvpEvent) {
  if (
    request.headers.get("origin") !== getBaseUrlForRequest(request) ||
    request.headers.get("content-type")?.split(";")[0] !== "application/json"
  )
    return failed(403, "Open your invitation again.");
  try {
    const limit = await tooMany(request, "manage", 100);
    if (limit) return limit;
    const body = await readRecord(request);
    if (body?.action === "next") {
      const you = await signedInGuest(request, null);
      if (!you) return failed(401, "Sign in again.");
      return (await inviteGuestToNext(you))
        ? Response.json({ saved: true }, { headers })
        : failed(502, "That didn't save. Try again.");
    }
    if (!body || !(await invitationIsOpen(event.slug)))
      return failed(400, "This invitation is closed.");
    if (body.action === "redo") return await redoSignature(body, event);
    if (["add-plus-one", "change-plus-one", "remove-plus-one"].includes(String(body.action)))
      return await managePlusOne(request, body);
    const session = await getAttendeeSessionForRequest(request);
    if (!session?.personId || session.pendingMfa) return failed(401, "Verify your email again.");
    return await editInvitation(session.personId, body, event);
  } catch (error) {
    return apiErrorFromRequest(
      request,
      "invitation.manage",
      "Couldn’t update your RSVP. Open it again to check.",
      error,
    );
  }
}
