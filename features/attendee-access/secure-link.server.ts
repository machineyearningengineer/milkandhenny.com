import { createHmac, timingSafeEqual } from "node:crypto";

import { removePersonEmail } from "@/features/attendee-operations/identity-manager.server";
import { queryOne } from "@/lib/platform/postgres.server";
import { BASE_URL } from "@/lib/shared/config";

import { revokeAttendeeSessionsForPerson } from "./session.server";

/**
 * "This wasn't me" in a security email. It has to work for somebody locked out, so the link itself
 * is the proof: it names the one thing that was added, can only take that away, and only ever goes
 * to addresses already verified on the account.
 */

const SIGNING_LABEL = "milkandhenny/security-undo/v1";
const LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;

export type AddedCredential = { kind: "passkey" | "email"; id: string };
type Found = AddedCredential & { personId: string; name: string };

function sign(body: string): string | null {
  const secret = process.env.AUTH_SECRET;
  if (!secret || secret.trim().length < 16) return null;
  const key = createHmac("sha256", secret).update(SIGNING_LABEL).digest();
  return createHmac("sha256", key).update(body).digest("base64url");
}

export function createSecureToken(added: AddedCredential, now = Date.now()): string | null {
  const body = `${added.kind}.${added.id}.${now + LIFETIME_MS}`;
  const signature = sign(body);
  return signature ? `${body}.${signature}` : null;
}

/** In the fragment, so the token never reaches a server log. */
export function secureLink(added: AddedCredential): string | null {
  const token = createSecureToken(added);
  return token ? `${BASE_URL}/access/secure#${token}` : null;
}

function readToken(token: string, now = Date.now()): AddedCredential | null {
  const end = token.lastIndexOf(".");
  const body = token.slice(0, end);
  const given = Buffer.from(token.slice(end + 1));
  const wanted = Buffer.from(sign(body) ?? "");
  if (!wanted.length || given.length !== wanted.length || !timingSafeEqual(given, wanted))
    return null;
  const [kind, id, expires] = body.split(".");
  if ((kind !== "passkey" && kind !== "email") || !id || !(Number(expires) > now)) return null;
  return { kind, id };
}

async function find(token: string): Promise<Found | null> {
  const added = readToken(token);
  if (!added) return null;
  const row = await queryOne<{ person_id: string; name: string }>(
    added.kind === "passkey"
      ? `select person_id::text, label as name from person_passkeys
          where id = $1 and revoked_at is null`
      : `select person_id::text, coalesce(display_hint, 'an email') as name
           from event_person_identifiers
          where id = $1 and kind = 'email' and verified_at is not null and historical_until is null`,
    [added.id],
  );
  return row && { ...added, personId: row.person_id, name: row.name };
}

export async function inspectSecureLink(
  token: string,
): Promise<{ kind: AddedCredential["kind"]; name: string } | null> {
  const found = await find(token);
  return found && { kind: found.kind, name: found.name };
}

/**
 * Takes it away and signs everybody out. Unlike removing a passkey from the account page, this
 * takes an administrator's last one too: a stranger's passkey is worse than none.
 */
export async function undoAddedCredential(
  token: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const found = await find(token);
  if (!found) return { ok: false, error: "That's already gone, or the link has expired." };
  if (found.kind === "email") {
    const removed = await removePersonEmail({
      personId: found.personId,
      identifierId: found.id,
      actorId: found.personId,
      actorType: "attendee",
      reason: "reported from a security email",
    });
    return removed.ok ? { ok: true } : { ok: false, error: removed.error };
  }
  await queryOne(
    `update person_passkeys set revoked_at = now()
      where id = $1 and revoked_at is null returning id`,
    [found.id],
  );
  await revokeAttendeeSessionsForPerson(found.personId);
  return { ok: true };
}
