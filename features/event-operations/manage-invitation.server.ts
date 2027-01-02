import { HOSTS, movePlusOneEmail } from "@/features/invitation/plus-one-link.server";
import { isValidTicketId } from "@/features/tickets/types";
import type { PoolClient } from "pg";
import { queryOne, transaction } from "@/lib/platform/postgres.server";
import { getAttendeeSessionForRequest } from "@/features/attendee-access/session.server";
import { giveBackTicket } from "@/features/invitation/store.server";
import { updateTicketHolderInTransaction } from "@/features/tickets/store.server";
import { invitationIsOpen } from "@/features/invitation/takeover.server";
import { signedInGuest, verifiedEmails } from "@/features/invitation/you.server";
import {
  answerAgain,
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
        await giveBackTicket(client, ticket, "withdrawn");
      } else
        await client.query(
          "update invitation_requests set status='withdrawn',decided_at=now() where id=$1 and status='waiting'",
          [entry.id],
        );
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

export async function editInvitee(slug: string, body: Record<string, unknown>, request: Request) {
  const { field, previousEmail, value } = body;
  if (
    typeof previousEmail !== "string" ||
    typeof value !== "string" ||
    (field !== "email" && field !== "name")
  )
    return failed(400, "Check their details.");
  const invite = await queryOne<{
    id: string;
    name: string;
    email: string | null;
    design: InvitationDesign;
    guest_name: string;
    relation: string | null;
  }>(
    `select h.id,h.name,h.email,coalesce(r.design,q.design) as design,p.guest_name,p.relation
 from invitation_plus_ones p join ${HOSTS} h on h.id=p.host_id
 left join invitation_requests q on q.id=p.request_id
 left join invitation_replies r on r.ticket_id=p.ticket_id
 where h.event_slug=$1 and p.guest_email=$2 order by p.created_at limit 1`,
    [slug, previousEmail],
  );
  if (!invite?.design) return changed();
  const name = field === "name" ? cleanName(value) : invite.guest_name;
  const email = field === "email" ? normaliseEmail(value) : previousEmail;
  if (!name || !assessEmailAddress(email).valid) return failed(400, "Check the name and email.");
  const result = await changeOwnPlusOne(
    { host: invite, previousEmail, name, email, relation: invite.relation ?? undefined },
    { origin: getBaseUrlForRequest(request), signal: request.signal },
  );
  return result.ok ? null : failed(result.status, result.error);
}

/** Edit one field at a time. Lock the current record so an old tab cannot overwrite a correction. */
export async function editGuestContact(slug: string, body: Record<string, unknown>) {
  const { id, field, value, previous, state } = body;
  if (
    typeof id !== "string" ||
    typeof value !== "string" ||
    typeof previous !== "string" ||
    (field !== "name" && field !== "phone" && field !== "email")
  )
    return failed(400, "Check the guest details.");
  const next =
    field === "name"
      ? cleanName(value)
      : field === "phone"
        ? readPhone(value)
        : normaliseEmail(value);
  if (next === null || (field === "email" && !assessEmailAddress(value).valid))
    return failed(400, "Check the " + field + ".");
  return transaction(async (client) => {
    if (state === "waiting" || state === "out" || state === "withdrawn") {
      // Email corrections have their own route, including consent and delivery.
      if (field === "email") return failed(400, "Use the email correction.");
      const saved = await client.query(
        `update invitation_requests set ${field}=$1 where event_slug=$2 and id::text=$3
         and status=$4 and coalesce(${field},'')=$5 returning id`,
        [next ?? null, slug, id, state, previous],
      );
      return saved.rowCount ? null : changed();
    }
    if (state !== "in") return changed();
    const {
      rows: [row],
    } = await client.query<{
      ticket_id: string;
      name: string;
      email: string | null;
      phone: string | null;
    }>(
      `select t.id as ticket_id,t.holder_name as name,t.email,r.phone from invitation_replies r
       join tickets t on t.id=r.ticket_id where r.event_slug=$1 and t.event_slug=$1 and r.id::text=$2
       and t.status='valid' and t.kind='free' and t.redeemed_at is null for update of t,r`,
      [slug, id],
    );
    if (!row || (row[field] ?? "") !== previous) return changed();
    if (field === "email") {
      if (next === row.email?.toLowerCase()) return null;
      const clash = await client.query(
        `select 1 from invitation_requests where event_slug=$1 and email=$2
         union all select 1 from tickets where event_slug=$1 and lower(email)=$2 and status='valid'`,
        [slug, next],
      );
      if (clash.rowCount) return failed(409, "That address already has an RSVP.");
    }
    if (field === "phone")
      await client.query("update invitation_replies set phone=$1 where id=$2", [next ?? null, id]);
    else
      await updateTicketHolderInTransaction(
        client,
        row.ticket_id,
        field === "name" ? { holderName: next } : { email: next },
      );
    await client.query(
      `update invitation_requests set ${field}=$1 where event_slug=$2 and email=$3 and status='in'`,
      [next ?? null, slug, row.email?.toLowerCase()],
    );
    return null;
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
    if (body.action === "return") {
      const result = await answerAgain(
        typeof body.id === "string" ? body.id : "",
        await verifiedEmails(session.personId),
        { origin: getBaseUrlForRequest(request), signal: request.signal },
      );
      return result.ok
        ? Response.json({ waiting: "waiting" in result }, { headers })
        : failed(result.status, result.error);
    }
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
