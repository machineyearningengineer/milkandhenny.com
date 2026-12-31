import { randomBytes } from "node:crypto";

import { log } from "@/lib/platform/logger.server";
import { query, queryOne, transaction } from "@/lib/platform/postgres.server";
import { isValidEventSlug } from "@/features/events/types";
import { getEvent } from "@/features/events/store.server";
import {
  SCANNER_PERMISSIONS,
  effectiveScannerPermissions,
  isScannerRole,
  isValidCheckpointId,
  isValidScannerToken,
  type ScannerLinkRecord,
  type ScannerPermission,
  type ScannerRole,
} from "./checkpoint-types";
import { getCheckpoint } from "./checkpoints.server";
import type { TicketOpResult } from "./tickets.server";

/**
 * Scanner links.
 *
 * A link is how a non-technical person gets scanning access: the admin makes
 * one, sends it over WhatsApp, and the recipient opens it — no PIN, no
 * account. The token is the credential, scoped to one event and one station,
 * and revocable the moment the shift ends.
 *
 * Same bearer posture as ticket ids (stored plaintext, high entropy): the
 * admin must be able to re-copy a link mid-event when someone loses it.
 */

type ScannerLinkRow = {
  paired_id: string | null;
  event_end?: Date;
  check_ins?: number;
  token: string;
  label: string;
  event_slug: string;
  checkpoint_id: string | null;
  role: string;
  permissions: unknown;
  created_at: Date;
  starts_at: Date | null;
  expires_at: Date | null;
  revoked_at: Date | null;
  last_used_at: Date | null;
};

function toLink(row: ScannerLinkRow): ScannerLinkRecord {
  const role: ScannerRole = isScannerRole(row.role) ? row.role : "scanner";
  const overrides =
    row.permissions && typeof row.permissions === "object" && !Array.isArray(row.permissions)
      ? (row.permissions as Partial<Record<ScannerPermission, unknown>>)
      : undefined;
  return {
    pairedId: row.paired_id ?? undefined,
    checkIns: row.check_ins,
    token: row.token,
    label: row.label,
    eventSlug: row.event_slug,
    checkpointId: row.checkpoint_id,
    role,
    permissions: effectiveScannerPermissions(role, overrides),
    createdAt: row.created_at.toISOString(),
    startsAt: row.starts_at?.toISOString(),
    expiresAt: (row.paired_id ? (row.event_end ?? row.expires_at) : row.expires_at)?.toISOString(),
    revokedAt: row.revoked_at?.toISOString(),
    lastUsedAt: row.last_used_at?.toISOString(),
  };
}

function generateScannerToken(): string {
  return `scn_${randomBytes(20).toString("base64url")}`;
}

export type CreateScannerLinkInput = {
  eventSlug: string;
  /** null gives the link the door; otherwise a checkpoint on the event. */
  checkpointId: string | null;
  label: string;
  checkIn?: boolean;
  permissions?: Partial<Record<ScannerPermission, boolean>>;
  startsAt?: string;
  role?: ScannerRole;
  expiresAt?: string;
};

export async function createScannerLink(
  input: CreateScannerLinkInput,
): Promise<TicketOpResult<ScannerLinkRecord>> {
  const label = input.label?.trim();
  if (!label) return { ok: false, status: 400, error: "Name the person or station" };
  if (label.length > 60) return { ok: false, status: 400, error: "That label is too long" };
  if (!isValidEventSlug(input.eventSlug)) {
    return { ok: false, status: 404, error: "Event not found" };
  }
  if (!(await getEvent(input.eventSlug))) {
    return { ok: false, status: 404, error: "Event not found" };
  }

  if (input.checkpointId !== null) {
    if (!isValidCheckpointId(input.checkpointId)) {
      return { ok: false, status: 400, error: "Unknown checkpoint" };
    }
    const checkpoint = await getCheckpoint(input.eventSlug, input.checkpointId);
    if (!checkpoint) return { ok: false, status: 404, error: "Checkpoint not found" };
  }

  let expiresAt: Date | null = null;
  if (input.expiresAt) {
    const parsed = new Date(input.expiresAt);
    if (Number.isNaN(parsed.getTime())) {
      return { ok: false, status: 400, error: "That expiry doesn't look like a date" };
    }
    if (parsed.getTime() <= Date.now()) {
      return { ok: false, status: 400, error: "Choose an expiry in the future" };
    }
    expiresAt = parsed;
  }

  const starts = input.startsAt === undefined ? null : new Date(input.startsAt);
  if (
    starts &&
    (!Number.isFinite(starts.getTime()) ||
      starts.getTime() <= Date.now() ||
      (expiresAt && starts >= expiresAt))
  ) {
    return { ok: false, status: 400, error: "Choose a future start before the link expires" };
  }
  const permissions: Partial<Record<ScannerPermission, boolean>> = {};
  if (input.checkpointId === null) {
    for (const key of SCANNER_PERMISSIONS) {
      const value = input.permissions?.[key];
      if (typeof value === "boolean") permissions[key] = value;
    }
    if (input.checkIn === false || permissions.checkIn === false) {
      for (const key of SCANNER_PERMISSIONS) permissions[key] = false;
    }
  }
  const role: ScannerRole = isScannerRole(input.role) ? input.role : "scanner";
  const row = await queryOne<ScannerLinkRow>(
    `insert into scanner_links (token, label, event_slug, checkpoint_id, role, expires_at, permissions, starts_at)
     values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)
     returning *`,
    [
      generateScannerToken(),
      label,
      input.eventSlug,
      input.checkpointId,
      role,
      expiresAt,
      JSON.stringify(permissions),
      starts,
    ],
  );
  if (!row) return { ok: false, status: 500, error: "Failed to create the link" };

  log.info("scanner-links.create", "Scanner link created", {
    slug: input.eventSlug,
    checkpointId: input.checkpointId,
    label,
  });
  return { ok: true, value: toLink(row) };
}

export async function listScannerLinks(eventSlug: string): Promise<ScannerLinkRecord[]> {
  if (!isValidEventSlug(eventSlug)) return [];
  const rows = await query<ScannerLinkRow>(
    `select l.*, coalesce(e.ends_at,e.starts_at+interval '12 hours') as event_end, (select count(*)::int from tickets t where t.redeemed_device=l.paired_id
      and t.event_slug=l.event_slug and t.status='valid' and t.redeemed_at is not null) as check_ins
      from scanner_links l join events e on e.slug=l.event_slug where l.event_slug = $1 order by l.created_at desc`,
    [eventSlug],
  );
  return rows.map(toLink);
}

export type ScannerLinkDevices = { count: number; lastSeen?: string };

/** Devices that have opened each of an event's links, keyed by token. */
export async function listScannerLinkDevices(
  eventSlug: string,
): Promise<Record<string, ScannerLinkDevices>> {
  if (!isValidEventSlug(eventSlug)) return {};
  const rows = await query<{ token: string; devices: string; last_seen: Date | null }>(
    `select d.token, count(*)::text as devices, max(d.last_seen) as last_seen
       from scanner_link_devices d
       join scanner_links l on l.token = d.token
      where l.event_slug = $1
      group by d.token`,
    [eventSlug],
  );
  const devices: Record<string, ScannerLinkDevices> = {};
  for (const row of rows) {
    devices[row.token] = {
      count: Number.parseInt(row.devices, 10) || 0,
      lastSeen: row.last_seen?.toISOString(),
    };
  }
  return devices;
}

/** Record that `deviceId` opened `token`. Called on every scanner page load. */
export async function recordScannerDevice(token: string, deviceId: string): Promise<void> {
  if (!isValidScannerToken(token) || !/^[A-Za-z0-9_-]{8,64}$/.test(deviceId)) return;
  await query(
    `insert into scanner_link_devices (token, device_id)
     values ($1, $2)
     on conflict (token, device_id) do update set last_seen = now()`,
    [token, deviceId],
  );
}

/**
 * Change a link's level or ability overrides in place — the URL the helper
 * already holds keeps working with its new powers on their next action.
 */
export async function updateScannerLink(
  token: string,
  changes: {
    startsAt?: string | null;
    role?: ScannerRole;
    permissions?: Partial<Record<ScannerPermission, boolean>>;
  },
): Promise<TicketOpResult<ScannerLinkRecord>> {
  if (!isValidScannerToken(token)) return { ok: false, status: 400, error: "Unknown link" };

  if (changes.startsAt != null && !(Date.parse(changes.startsAt) > Date.now())) {
    return { ok: false, status: 400, error: "Choose a future start time or use Start now" };
  }
  // Merge only the toggled abilities so a stale admin tab cannot restore check-in.
  const overrides: Record<string, boolean> = {};
  for (const permission of SCANNER_PERMISSIONS) {
    const value = changes.permissions?.[permission];
    if (typeof value === "boolean") overrides[permission] = value;
  }

  const row = await queryOne<ScannerLinkRow>(
    `update scanner_links
        set role = coalesce($2, role),
            permissions = permissions || $3::jsonb,
            starts_at = case when $4 then $5::timestamptz else starts_at end
      where token = $1 and revoked_at is null
        and (not $4 or (starts_at > now() and ($5::timestamptz is null or expires_at is null or $5 < expires_at)))
      returning *`,
    [
      token,
      changes.role && isScannerRole(changes.role) ? changes.role : null,
      JSON.stringify(overrides),
      changes.startsAt !== undefined,
      changes.startsAt ?? null,
    ],
  );
  if (!row && changes.startsAt !== undefined)
    return {
      ok: false,
      status: 409,
      error: "Only an upcoming link can be rescheduled. Choose a start before expiry.",
    };
  if (!row) return { ok: false, status: 404, error: "Unknown link" };
  log.info("scanner-links.update", "Scanner link updated", {});
  return { ok: true, value: toLink(row) };
}

export async function revokeScannerLink(token: string): Promise<TicketOpResult<void>> {
  if (!isValidScannerToken(token)) return { ok: false, status: 400, error: "Unknown link" };
  await query(`update scanner_links set revoked_at = now() where token = $1`, [token]);
  log.info("scanner-links.revoke", "Scanner link revoked", {});
  return { ok: true, value: undefined };
}

/** End-of-night kill switch: every live link for the event stops at once. */
export async function revokeAllScannerLinks(eventSlug: string): Promise<TicketOpResult<number>> {
  if (!isValidEventSlug(eventSlug)) return { ok: false, status: 404, error: "Event not found" };
  await stopPairing(eventSlug);
  const rows = await query<{ token: string }>(
    `update scanner_links set revoked_at = now()
      where event_slug = $1 and revoked_at is null
      returning token`,
    [eventSlug],
  );
  log.info("scanner-links.revoke-all", "All scanner links revoked", {
    slug: eventSlug,
    count: rows.length,
  });
  return { ok: true, value: rows.length };
}

/**
 * Resolve a presented token to a live link.
 *
 * Returns null for anything that should not scan: unknown, revoked, or
 * expired. `last_used_at` is refreshed as a side effect so the admin can see
 * which links are actually being worked.
 */
export async function resolveScannerLink(
  token: string,
  browser?: string,
): Promise<ScannerLinkRecord | null> {
  if (!isValidScannerToken(token)) return null;
  const row = await queryOne<ScannerLinkRow>(
    `update scanner_links l
        set last_used_at = now()
      from events e
      where l.token = $1 and e.slug=l.event_slug and l.revoked_at is null
        and (l.starts_at is null or l.starts_at <= now())
        and ((l.paired_id is null and (l.expires_at is null or l.expires_at > now()))
          or (l.paired_id is not null and l.browser_id=$2 and e.status='published'
            and coalesce(e.ends_at,e.starts_at+interval '12 hours')>now()))
      returning l.*, coalesce(e.ends_at,e.starts_at+interval '12 hours') as event_end`,
    [token, browser ?? null],
  );
  return row ? toLink(row) : null;
}

/** Before activation, reveal only the unlock time. No device registration or guest data. */
export async function upcomingScannerStart(token: string) {
  if (!isValidScannerToken(token)) return undefined;
  const row = await queryOne<{ starts_at: Date }>(
    `select starts_at from scanner_links
    where token=$1 and revoked_at is null and starts_at>now()
    and (expires_at is null or expires_at>now())`,
    [token],
  );
  return row?.starts_at.toISOString();
}

export async function startPairing(slug: string) {
  const code = randomBytes(24).toString("base64url");
  const row = await queryOne<{ closes_at: Date }>(
    `insert into scanner_pairing(event_slug,code,closes_at)
 select slug,$2,least(now()+interval '5 minutes',coalesce(ends_at,starts_at+interval '12 hours'))
 from events where slug=$1 and status='published' and coalesce(ends_at,starts_at+interval '12 hours')>now()
 on conflict(event_slug) do update set code=excluded.code,closes_at=excluded.closes_at,opened_at=clock_timestamp()
 returning closes_at`,
    [slug, code],
  );
  return row ? { code, closesAt: row.closes_at.toISOString() } : null;
}

export async function pairingClosesAt(slug: string) {
  const row = await queryOne<{ closes_at: Date }>(
    "select closes_at from scanner_pairing where event_slug=$1 and closes_at>now()",
    [slug],
  );
  return row?.closes_at.toISOString();
}

export async function stopPairing(slug: string) {
  await query("delete from scanner_pairing where event_slug=$1", [slug]);
}

export async function renamePaired(slug: string, token: string, label: string) {
  if (!label.trim() || label.trim().length > 60) return false;
  return !!(await queryOne(
    "update scanner_links set label=$3 where event_slug=$1 and token=$2 and paired_id is not null and revoked_at is null returning paired_id",
    [slug, token, label.trim()],
  ));
}

export async function pairSecurity(code: string, browser: string) {
  if (!/^[A-Za-z0-9_-]{32}$/.test(code) || !/^[A-Za-z0-9_-]{8,64}$/.test(browser)) return null;
  // Serialise joins, QR rotation and closure on this event's single window.
  return transaction(async (client) => {
    const window = (
      await client.query<{ event_slug: string; ends_at: Date }>(
        `select p.event_slug,coalesce(e.ends_at,e.starts_at+interval '12 hours') as ends_at from scanner_pairing p join events e on e.slug=p.event_slug
 where p.code=$1 and e.status='published' and p.closes_at>clock_timestamp() and coalesce(e.ends_at,e.starts_at+interval '12 hours')>now() for update of p`,
        [code],
      )
    ).rows[0];
    if (!window) return null;
    const slug = window.event_slug;
    const old = (
      await client.query<{ token: string; revoked_at: Date | null }>(
        "select token,revoked_at from scanner_links where event_slug=$1 and browser_id=$2 and (revoked_at is null or revoked_at >= (select opened_at from scanner_pairing where event_slug=$1)) order by created_at desc limit 1",
        [slug, browser],
      )
    ).rows[0];
    if (old) return old.revoked_at ? null : old.token;
    const row = (
      await client.query<{ token: string }>(
        `insert into scanner_links
 (token,label,event_slug,permissions,expires_at,browser_id,paired_id,paired_at)
 select $1,'Security '||(select count(*)+1 from scanner_links where event_slug=$2 and paired_id is not null),
 $2,'{"checkIn":true,"requestGuests":false,"addGuests":false,"approveRequests":false}'::jsonb,
 $5,$3,gen_random_uuid(),now() from scanner_pairing where code=$4 and closes_at>clock_timestamp() returning token`,
        [generateScannerToken(), slug, browser, code, window.ends_at],
      )
    ).rows[0];
    return row?.token ?? null;
  });
}
