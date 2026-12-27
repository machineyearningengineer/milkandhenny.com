import { randomBytes } from "node:crypto";

import { log } from "@/lib/platform/logger.server";
import { query, queryOne, transaction } from "@/lib/platform/postgres.server";
import { createPostgresTransferInTransaction } from "@/features/transfers/catalogue-postgres.server";
import { postgresTransferCatalogueSelected } from "@/features/transfers/store-selection.server";
import {
  MAX_EXPIRY_SECONDS,
  createTransfer,
  generateDeleteToken,
  generateTransferId,
  getTransfer,
} from "@/features/transfers/store.server";
import { isValidEventSlug, type EventAlbumView } from "./types";
import { getEvent } from "./store.server";
import { emitDomainEvent } from "@/features/attendee-operations/notifications.server";
import { isCapabilityEffective } from "@/features/attendee-operations/capabilities.server";

type EventDropResult<T> = { ok: true; value: T } | { ok: false; status: number; error: string };

/**
 * Event guest drops.
 *
 * "Everyone at the party can add their photos and videos." The admin turns
 * it on with an expiry, gets a bearer link and QR to share, and the media
 * lands in a normal transfer — previews, video processing, download, and
 * expiry cleanup all come from the machinery that already exists.
 *
 * The transfer's own TTL is the source of truth for lifetime; the row here
 * scopes the token to the event and gives the admin a kill switch.
 */

const DROP_TOKEN_PATTERN = /^drp_[A-Za-z0-9_-]{26,64}$/;

export function isValidDropToken(value: unknown): value is string {
  return typeof value === "string" && DROP_TOKEN_PATTERN.test(value);
}

export function dropPath(token: string): string {
  return `/drop/${token}`;
}

type EventDropRow = {
  event_slug: string;
  token: string;
  transfer_id: string;
  created_at: Date;
  expires_at: Date;
  disabled_at: Date | null;
};

type EventDropScheduleRow = {
  event_slug: string;
  opens_at: Date;
  duration_seconds: number;
  created_by: string;
  created_at: Date;
  opened_at: Date | null;
  cancelled_at: Date | null;
};

export type EventDropSchedule = {
  eventSlug: string;
  opensAt: string;
  durationSeconds: number;
  createdBy: string;
  openedAt?: string;
  cancelledAt?: string;
};

function toDropSchedule(row: EventDropScheduleRow): EventDropSchedule {
  return {
    eventSlug: row.event_slug,
    opensAt: row.opens_at.toISOString(),
    durationSeconds: row.duration_seconds,
    createdBy: row.created_by,
    openedAt: row.opened_at?.toISOString(),
    cancelledAt: row.cancelled_at?.toISOString(),
  };
}

export type EventDropRecord = {
  eventSlug: string;
  token: string;
  transferId: string;
  createdAt: string;
  expiresAt: string;
  disabledAt?: string;
};

function toDrop(row: EventDropRow): EventDropRecord {
  return {
    eventSlug: row.event_slug,
    token: row.token,
    transferId: row.transfer_id,
    createdAt: row.created_at.toISOString(),
    expiresAt: row.expires_at.toISOString(),
    disabledAt: row.disabled_at?.toISOString(),
  };
}

export type EventDropStatus = EventDropRecord & {
  /** Live means guests can upload right now. */
  live: boolean;
  /** Available means the temporary transfer still exists and can be viewed. */
  available: boolean;
  fileCount: number;
};

export async function getEventDrop(eventSlug: string): Promise<EventDropStatus | null> {
  if (!isValidEventSlug(eventSlug)) return null;
  const row = await queryOne<EventDropRow>(`select * from event_drops where event_slug = $1`, [
    eventSlug,
  ]);
  if (!row) return null;

  const record = toDrop(row);
  const transfer = await getTransfer(record.transferId);
  return {
    ...record,
    live: !record.disabledAt && transfer !== null && Date.parse(record.expiresAt) > Date.now(),
    available: transfer !== null,
    fileCount: transfer?.files.length ?? 0,
  };
}

export async function getEventDropSchedule(eventSlug: string): Promise<EventDropSchedule | null> {
  if (!isValidEventSlug(eventSlug)) return null;
  const row = await queryOne<EventDropScheduleRow>(
    `select * from event_drop_schedules where event_slug = $1`,
    [eventSlug],
  );
  return row ? toDropSchedule(row) : null;
}

/**
 * The album as a ticket holder sees it.
 *
 * Deliberately hands back no drop token when uploads are closed: the token is
 * the write capability, and a holder reading old photos has no use for it.
 */
export async function getEventAlbumView(eventSlug: string): Promise<EventAlbumView> {
  if (!isValidEventSlug(eventSlug)) return { state: "pending", fileCount: 0 };
  if (!(await isCapabilityEffective(eventSlug, "guestPhotos"))) {
    return { state: "closed", fileCount: 0, reason: "unavailable" };
  }

  const row = await queryOne<EventDropRow>(`select * from event_drops where event_slug = $1`, [
    eventSlug,
  ]);
  if (!row) {
    const schedule = await getEventDropSchedule(eventSlug);
    return {
      state: "pending",
      fileCount: 0,
      opensAt:
        schedule && !schedule.cancelledAt && !schedule.openedAt ? schedule.opensAt : undefined,
    };
  }

  const record = toDrop(row);
  const transfer = await getTransfer(record.transferId);
  // The transfer's own TTL is the real lifetime; once it lapses there is
  // nothing left to link to.
  if (!transfer) return { state: "closed", fileCount: 0, reason: "expired" };

  const live = !record.disabledAt && Date.parse(record.expiresAt) > Date.now();

  return {
    state: live ? "open" : "closed",
    albumPath: `/t/${record.transferId}`,
    uploadPath: live ? dropPath(record.token) : undefined,
    fileCount: transfer.files.length,
    expiresAt: record.expiresAt,
  };
}

export async function scheduleEventDrop(input: {
  eventSlug: string;
  opensAt: string;
  expirySeconds: number;
  actorId: string;
}): Promise<EventDropResult<EventDropSchedule>> {
  const event = await getEvent(input.eventSlug);
  if (!event) return { ok: false, status: 404, error: "Event not found" };
  const opensAt = new Date(input.opensAt);
  const durationSeconds = Math.floor(input.expirySeconds);
  if (!Number.isFinite(opensAt.getTime())) {
    return { ok: false, status: 400, error: "The album opening time is invalid" };
  }
  if (
    !Number.isFinite(durationSeconds) ||
    durationSeconds < 60 * 60 ||
    durationSeconds > MAX_EXPIRY_SECONDS
  ) {
    return { ok: false, status: 400, error: "Pick an expiry between 1 hour and 30 days" };
  }
  const row = await queryOne<EventDropScheduleRow>(
    `insert into event_drop_schedules (event_slug,opens_at,duration_seconds,created_by)
     values ($1,$2,$3,$4)
     on conflict (event_slug) do update
       set opens_at = excluded.opens_at,
           duration_seconds = excluded.duration_seconds,
           created_by = excluded.created_by,
           created_at = now(),
           opened_at = null,
           cancelled_at = null
     returning *`,
    [input.eventSlug, opensAt.toISOString(), durationSeconds, input.actorId],
  );
  if (!row) return { ok: false, status: 500, error: "Failed to schedule the album" };
  return { ok: true, value: toDropSchedule(row) };
}

export async function cancelEventDropSchedule(eventSlug: string): Promise<void> {
  if (!isValidEventSlug(eventSlug)) return;
  await query(
    `update event_drop_schedules set cancelled_at = now()
      where event_slug = $1 and opened_at is null and cancelled_at is null`,
    [eventSlug],
  );
}

export async function processScheduledEventDrops(now = new Date()): Promise<number> {
  const due = await query<EventDropScheduleRow>(
    `select * from event_drop_schedules
      where opens_at <= $1 and opened_at is null and cancelled_at is null
      order by opens_at, event_slug`,
    [now],
  );
  let opened = 0;
  for (const schedule of due) {
    const result = await enableEventDrop(schedule.event_slug, schedule.duration_seconds);
    if (!result.ok) continue;
    await query(
      `update event_drop_schedules set opened_at = now()
        where event_slug = $1 and opened_at is null and cancelled_at is null`,
      [schedule.event_slug],
    );
    opened += 1;
  }
  return opened;
}

/**
 * Turn uploads on for an event.
 *
 * Re-enabling reuses the existing album while its transfer is alive, so
 * toggling off and on does not orphan what guests already sent.
 */
export async function enableEventDrop(
  eventSlug: string,
  expirySeconds: number,
): Promise<EventDropResult<EventDropStatus>> {
  const event = await getEvent(eventSlug);
  if (!event) return { ok: false, status: 404, error: "Event not found" };

  const ttlSeconds = Math.floor(expirySeconds);
  if (!Number.isFinite(ttlSeconds) || ttlSeconds < 60 * 60 || ttlSeconds > MAX_EXPIRY_SECONDS) {
    return { ok: false, status: 400, error: "Pick an expiry between 1 hour and 30 days" };
  }

  const existing = await getEventDrop(eventSlug);
  if (existing && (await getTransfer(existing.transferId))) {
    const row = await queryOne<EventDropRow>(
      `update event_drops set disabled_at = null where event_slug = $1 returning *`,
      [eventSlug],
    );
    if (row) {
      const revived = await getEventDrop(eventSlug);
      if (revived) return { ok: true, value: revived };
    }
  }

  const transferId = generateTransferId();
  const expiresAt = new Date(Date.now() + ttlSeconds * 1000).toISOString();
  const transfer = {
    id: transferId,
    title: `${event.title} — guest album`,
    files: [],
    createdAt: new Date().toISOString(),
    expiresAt,
    deleteToken: generateDeleteToken(),
  };
  const token = `drp_${randomBytes(20).toString("base64url")}`;
  const upsertDrop = `insert into event_drops (event_slug, token, transfer_id, expires_at)
     values ($1, $2, $3, $4)
     on conflict (event_slug) do update
       set token = excluded.token,
           transfer_id = excluded.transfer_id,
           expires_at = excluded.expires_at,
           created_at = now(),
           disabled_at = null
     returning *`;
  const params = [eventSlug, token, transferId, expiresAt];
  let row: EventDropRow | null;
  if (postgresTransferCatalogueSelected()) {
    row = await transaction(async (client) => {
      if (!(await createPostgresTransferInTransaction(client, transfer))) return null;
      return (await client.query<EventDropRow>(upsertDrop, params)).rows[0] ?? null;
    });
  } else {
    const created = await createTransfer(transfer, ttlSeconds);
    if (!created) return { ok: false, status: 500, error: "Failed to create the album" };
    row = await queryOne<EventDropRow>(upsertDrop, params);
  }
  if (!row) return { ok: false, status: 500, error: "Failed to save the drop" };

  log.info("event-drop.enable", "Guest uploads enabled", { slug: eventSlug, ttlSeconds });
  const status = await getEventDrop(eventSlug);
  if (!status) return { ok: false, status: 500, error: "Failed to load the drop" };
  return { ok: true, value: status };
}

/** The kill switch: uploads stop; media already sent stays until expiry. */
export async function disableEventDrop(eventSlug: string): Promise<EventDropResult<void>> {
  if (!isValidEventSlug(eventSlug)) return { ok: false, status: 404, error: "Event not found" };
  await query(`update event_drops set disabled_at = now() where event_slug = $1`, [eventSlug]);
  log.info("event-drop.disable", "Guest uploads disabled", { slug: eventSlug });
  return { ok: true, value: undefined };
}

export type ResolvedDrop = {
  eventSlug: string;
  eventTitle: string;
  transferId: string;
  expiresAt: string;
  fileCount: number;
};

/** Room for everyone at a party to put in a good few each. */
export const GUEST_ALBUM_FILES = 3_000;

/** Tells the host once, while there's still time to make room. Never costs a guest their photo. */
export async function warnAlbumFilling(
  drop: Pick<ResolvedDrop, "eventSlug" | "eventTitle" | "transferId">,
  files: number,
): Promise<void> {
  if (files < GUEST_ALBUM_FILES * 0.8) return;
  await emitDomainEvent({
    kind: "event.album_filling",
    deduplicationKey: `event-album:${drop.transferId}:filling`,
    actorType: "system",
    eventSlug: drop.eventSlug,
    entityRefs: { transferId: drop.transferId },
    severity: "warning",
    admin: {
      title: "The guest album is nearly full",
      body: `${drop.eventTitle} has ${files.toLocaleString("en-GB")} of ${GUEST_ALBUM_FILES.toLocaleString("en-GB")}. Download it, then delete what you don't need.`,
      deepLink: `/admin?view=events&event=${encodeURIComponent(drop.eventSlug)}&tab=photos`,
    },
  }).catch((error: unknown) =>
    log.error("event-drop.filling", "Host not warned", { slug: drop.eventSlug }, error),
  );
}

/** A presented token resolves only while the drop is live. */
export async function resolveDropToken(token: string): Promise<ResolvedDrop | null> {
  if (!isValidDropToken(token)) return null;
  const row = await queryOne<EventDropRow>(
    `select * from event_drops
      where token = $1 and disabled_at is null and expires_at > now()`,
    [token],
  );
  if (!row) return null;
  if (!(await isCapabilityEffective(row.event_slug, "guestPhotos"))) return null;

  const [event, transfer] = await Promise.all([
    getEvent(row.event_slug),
    getTransfer(row.transfer_id),
  ]);
  if (!event || !transfer) return null;

  return {
    eventSlug: row.event_slug,
    eventTitle: event.title,
    transferId: row.transfer_id,
    expiresAt: row.expires_at.toISOString(),
    fileCount: transfer.files.length,
  };
}
