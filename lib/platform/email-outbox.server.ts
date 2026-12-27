import { createHash, randomUUID } from "node:crypto";
import type { PoolClient } from "pg";

import {
  deliverEmailNow,
  type EmailAttachment,
  type EmailMessage,
  type SendEmailResult,
} from "./email.server";
import { log } from "./logger.server";
import { DURABLE_WORK_LOG_SCOPE, type DurableWorkSnapshot } from "@/features/system/durable-work";
import { isDatabaseConfigured, query, transaction } from "./postgres.server";
import {
  EMAIL_LEDGER_RETENTION_DAYS,
  EMAIL_MAX_DELIVERY_ATTEMPTS,
  EMAIL_QUEUE_CONTENT_DAYS,
  type EmailContext,
  type EmailKind,
  type EmailSource,
} from "../shared/email-operations";

const CLAIM_LIMIT = 8;
const LOCK_SECONDS = 45;
const ADMIN_RESEND_COOLDOWN_MINUTES = 5;

export interface EmailOutboxRow {
  id: string;
  idempotency_key: string;
  message: unknown;
  attempts: number;
}

export interface QueueEmailOptions {
  idempotencyKey: string;
  kind: EmailKind;
  source?: EmailSource;
  context?: EmailContext;
  deliverNow?: boolean;
  notBefore?: Date;
  contentExpiresAt?: Date;
  communicationId?: string;
}

export interface QueuedEmail {
  message: EmailMessage;
  idempotencyKey: string;
  kind: EmailKind;
  source?: EmailSource;
  context?: EmailContext;
  notBefore?: Date;
  contentExpiresAt?: Date;
  communicationId?: string;
}

export function hashEmailRecipient(value: string): string {
  return createHash("sha256").update(value.trim().toLowerCase()).digest("hex");
}

export function maskEmailRecipient(value: string): string {
  const normalized = value.trim().toLowerCase();
  const at = normalized.lastIndexOf("@");
  if (at <= 0 || at === normalized.length - 1) return "hidden recipient";
  return `${normalized.slice(0, 1)}…@${normalized.slice(at + 1)}`;
}

export async function suppressEmailRecipient(
  client: PoolClient,
  recipient: string,
  reason: "bounced" | "complained",
  providerMessageId: string,
  occurredAt?: Date,
): Promise<void> {
  await client.query(
    `insert into email_suppressions (
       recipient_hash, recipient_hint, reason, provider_message_id,
       first_occurred_at, last_occurred_at
     ) values ($1,$2,$3,$4,coalesce($5, now()),coalesce($5, now()))
     on conflict (recipient_hash) do update
       set recipient_hint = excluded.recipient_hint,
           reason = excluded.reason,
           provider_message_id = excluded.provider_message_id,
           last_occurred_at = greatest(email_suppressions.last_occurred_at, excluded.last_occurred_at),
           updated_at = now()
       where (excluded.reason = 'complained' and email_suppressions.reason = 'bounced')
          or (excluded.reason = email_suppressions.reason
              and excluded.last_occurred_at >= email_suppressions.last_occurred_at)`,
    [
      hashEmailRecipient(recipient),
      maskEmailRecipient(recipient),
      reason,
      providerMessageId,
      occurredAt,
    ],
  );
}

function isAttachment(value: unknown): value is EmailAttachment {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  return (
    typeof item.content === "string" &&
    typeof item.filename === "string" &&
    typeof item.type === "string" &&
    (item.disposition === "attachment" || item.disposition === "inline") &&
    (item.contentId === undefined || typeof item.contentId === "string")
  );
}

function isWebUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 2_048 || /[\r\n]/.test(value)) return false;
  try {
    const url = new URL(value);
    return (
      (url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password
    );
  } catch {
    return false;
  }
}

function parseMessage(value: unknown): EmailMessage | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const item = value as Record<string, unknown>;
  if (
    (item.channel !== "tickets" &&
      item.channel !== "studio" &&
      item.channel !== "communications" &&
      item.channel !== "access" &&
      item.channel !== "operations") ||
    typeof item.to !== "string" ||
    typeof item.subject !== "string" ||
    typeof item.text !== "string" ||
    (item.html !== undefined && typeof item.html !== "string") ||
    (item.unsubscribeUrl !== undefined && !isWebUrl(item.unsubscribeUrl)) ||
    (item.attachments !== undefined &&
      (!Array.isArray(item.attachments) || !item.attachments.every(isAttachment)))
  ) {
    return null;
  }
  return {
    channel: item.channel,
    to: item.to,
    subject: item.subject,
    text: item.text,
    ...(typeof item.html === "string" ? { html: item.html } : {}),
    ...(typeof item.unsubscribeUrl === "string" ? { unsubscribeUrl: item.unsubscribeUrl } : {}),
    ...(Array.isArray(item.attachments) ? { attachments: item.attachments } : {}),
  };
}

function retryDelaySeconds(attempts: number): number {
  const schedule = [60, 5 * 60, 15 * 60, 60 * 60, 4 * 60 * 60, 12 * 60 * 60, 24 * 60 * 60];
  return schedule[Math.min(Math.max(0, attempts - 1), schedule.length - 1)] ?? 24 * 60 * 60;
}

function isPermanentFailure(result: Extract<SendEmailResult, { ok: false }>): boolean {
  return result.status === 400 || result.status === 404 || result.status === 422;
}

async function insertEmail(
  client: PoolClient,
  message: EmailMessage,
  idempotencyKey: string,
  options: Pick<
    QueuedEmail,
    "kind" | "source" | "context" | "notBefore" | "contentExpiresAt" | "communicationId"
  >,
): Promise<{ id: string; status: string; deduplicated: boolean }> {
  const normalizedRecipient = message.to.trim().toLowerCase();
  const recipientHash = hashEmailRecipient(normalizedRecipient);
  const orderId = options.context?.orderId;
  const isAdminOrderResend =
    options.source === "admin" &&
    typeof orderId === "string" &&
    (options.kind === "ticket-resend" ||
      (options.kind === "ticket-refund" && typeof options.context?.replayedFrom === "string"));
  if (isAdminOrderResend) {
    const lockKey = `admin-email-resend:${options.kind}:${orderId}`;
    await client.query(`select pg_advisory_xact_lock(hashtextextended($1, 0))`, [lockKey]);
    const recent = await client.query<{ id: string; status: string }>(
      `select id, status
         from email_outbox
        where kind = $1
          and source = 'admin'
          and context->>'orderId' = $2
          and status in ('pending', 'processing', 'accepted')
          and created_at > now() - ($3 * interval '1 minute')
        order by created_at desc
        limit 1`,
      [options.kind, orderId, ADMIN_RESEND_COOLDOWN_MINUTES],
    );
    const existing = recent.rows[0];
    if (existing) return { ...existing, deduplicated: true };
  }
  const suppression = await client.query(
    `select 1 from email_suppressions where recipient_hash = $1 limit 1`,
    [recipientHash],
  );
  if (suppression.rowCount) {
    throw new SuppressedRecipientError();
  }

  const id = randomUUID();
  const result = await client.query<{ id: string; status: string; deduplicated: boolean }>(
    `insert into email_outbox (
       id, idempotency_key, channel, recipient_hash, recipient_hint, subject_hint,
       kind, source, context, message, next_attempt_at, content_expires_at,
       retain_until, communication_id
     ) values (
       $1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,coalesce($11, now()),
       coalesce($15, greatest(coalesce($11, now()), now()) + ($13 * interval '24 hours')),
       greatest(coalesce($11, now()), now()) + ($14 * interval '24 hours'), $12
     )
     on conflict (idempotency_key) do update
       set idempotency_key = excluded.idempotency_key
     returning id, status, (xmax <> 0) as deduplicated`,
    [
      id,
      idempotencyKey,
      message.channel,
      recipientHash,
      maskEmailRecipient(normalizedRecipient),
      message.subject.slice(0, 200),
      options.kind,
      options.source ?? "system",
      JSON.stringify(options.context ?? {}),
      JSON.stringify(message),
      options.notBefore ?? null,
      options.communicationId ?? null,
      EMAIL_QUEUE_CONTENT_DAYS,
      EMAIL_LEDGER_RETENTION_DAYS,
      options.contentExpiresAt ?? null,
    ],
  );
  const row = result.rows[0];
  if (!row) throw new Error("Email outbox did not return the queued message");
  return row;
}

class SuppressedRecipientError extends Error {
  constructor() {
    super("Recipient address is suppressed after a delivery failure");
    this.name = "SuppressedRecipientError";
  }
}

export async function enqueueEmail(
  message: EmailMessage,
  options: QueueEmailOptions,
): Promise<SendEmailResult> {
  if (!isDatabaseConfigured()) {
    return { ok: false, status: 503, error: "Email delivery queue is unavailable" };
  }
  try {
    const queued = await transaction((client) =>
      insertEmail(client, message, options.idempotencyKey, options),
    );
    if (options.deliverNow !== false && queued.status !== "accepted") {
      triggerEmailOutboxDrain();
    }
    return { ok: true, id: queued.id, deduplicated: queued.deduplicated };
  } catch (error) {
    if (error instanceof SuppressedRecipientError) {
      log.warn(DURABLE_WORK_LOG_SCOPE.email, "Suppressed recipient was not queued", {
        channel: message.channel,
      });
      return { ok: false, status: 422, error: error.message };
    }
    log.error(
      DURABLE_WORK_LOG_SCOPE.email,
      "Could not queue email",
      { channel: message.channel },
      error,
    );
    return { ok: false, status: 503, error: "Email could not be queued" };
  }
}

/**
 * Add a message to an outbox inside the caller's product transaction.
 *
 * This is the boundary for workflows where changing durable product state
 * without also recording its email would lose the notification forever.
 * Delivery still happens after commit through the ordinary outbox worker.
 */
export async function enqueueEmailInTransaction(
  client: PoolClient,
  message: EmailMessage,
  options: QueueEmailOptions,
): Promise<SendEmailResult> {
  try {
    const queued = await insertEmail(client, message, options.idempotencyKey, options);
    return { ok: true, id: queued.id, deduplicated: queued.deduplicated };
  } catch (error) {
    if (error instanceof SuppressedRecipientError) {
      log.warn(DURABLE_WORK_LOG_SCOPE.email, "Suppressed recipient was not queued", {
        channel: message.channel,
      });
      return { ok: false, status: 422, error: error.message };
    }
    throw error;
  }
}

export async function enqueueEmails(messages: readonly QueuedEmail[]): Promise<number> {
  if (messages.length === 0) return 0;
  const queued = await transaction(async (client) => {
    let queued = 0;
    for (const item of messages) {
      try {
        const result = await insertEmail(client, item.message, item.idempotencyKey, item);
        if (result.status === "pending" && !result.deduplicated) queued += 1;
      } catch (error) {
        if (!(error instanceof SuppressedRecipientError)) throw error;
        log.warn(DURABLE_WORK_LOG_SCOPE.email, "Suppressed recipient was omitted from batch", {
          channel: item.message.channel,
        });
      }
    }
    return queued;
  });
  triggerEmailOutboxDrain();
  return queued;
}

export async function claimEmailOutboxBatch(): Promise<EmailOutboxRow[]> {
  return transaction(async (client) => {
    const result = await client.query<EmailOutboxRow>(
      `with claimable as (
         select id
           from email_outbox
         where (
                  status = 'pending'
                  or (status = 'processing' and locked_until < now())
                )
            and cancelled_at is null
            and next_attempt_at <= now()
            and attempts < $3
            and content_expires_at > now()
            and not exists (
              select 1 from email_suppressions suppression
               where suppression.recipient_hash = email_outbox.recipient_hash
            )
          order by next_attempt_at, created_at
          for update skip locked
          limit $1
       )
       update email_outbox as outbox
          set status = 'processing',
              attempts = attempts + 1,
              locked_until = now() + ($2 * interval '1 second'),
              updated_at = now()
         from claimable
        where outbox.id = claimable.id
       returning outbox.id, outbox.idempotency_key, outbox.message, outbox.attempts`,
      [CLAIM_LIMIT, LOCK_SECONDS, EMAIL_MAX_DELIVERY_ATTEMPTS],
    );
    return result.rows;
  });
}

async function updateStageDeliveries(
  client: PoolClient,
  outboxRows: { id: string }[],
  status: "accepted" | "failed",
): Promise<void> {
  if (outboxRows.length === 0) return;
  await client.query(
    `update communication_stage_deliveries
        set status = $2, updated_at = now()
      where outbox_id = any($1::uuid[])
        and (status = 'queued' or (status = 'accepted' and $2 = 'failed'))`,
    [outboxRows.map(({ id }) => id), status],
  );
}

export async function expireUndeliverableEmailMessages(client: PoolClient): Promise<number> {
  const { rows } = await client.query<{ id: string }>(
    `update email_outbox
        set status = 'failed', message = null, locked_until = null,
            provider_status = case when exists (
              select 1 from email_suppressions suppression
               where suppression.recipient_hash = email_outbox.recipient_hash
            ) then 422 else 408 end,
            last_error = case
              when exists (
                select 1 from email_suppressions suppression
                 where suppression.recipient_hash = email_outbox.recipient_hash
              ) then 'Delivery stopped because the recipient is blocked after a delivery failure'
              when attempts >= $1 then 'Delivery stopped after the retry limit'
              else 'Delivery window expired before the provider accepted the message'
            end,
            failed_at = now(), updated_at = now()
      where (status = 'pending' or (status = 'processing' and locked_until < now()))
        and (
          attempts >= $1 or content_expires_at <= now() or exists (
            select 1 from email_suppressions suppression
             where suppression.recipient_hash = email_outbox.recipient_hash
          )
        )
      returning id`,
    [EMAIL_MAX_DELIVERY_ATTEMPTS],
  );
  await updateStageDeliveries(client, rows, "failed");
  return rows.length;
}

export async function finishEmailOutboxAttempt(
  row: EmailOutboxRow,
  deliver: typeof deliverEmailNow = deliverEmailNow,
): Promise<void> {
  const message = parseMessage(row.message);
  if (!message) {
    await transaction(async (client) => {
      const { rows } = await client.query<{ id: string }>(
        `update email_outbox
            set status = 'failed', message = null, locked_until = null,
                provider_status = 500, last_error = 'Stored email payload is invalid',
                failed_at = now(), updated_at = now()
          where id = $1 and status = 'processing' and attempts = $2
          returning id`,
        [row.id, row.attempts],
      );
      await updateStageDeliveries(client, rows, "failed");
    });
    return;
  }

  const result = await deliver(message, row.idempotency_key);
  if (result.ok) {
    await transaction(async (client) => {
      const { rows } = await client.query<{ id: string }>(
        `update email_outbox
            set status = 'accepted', message = null, locked_until = null,
                provider_message_id = $2, provider_status = null, last_error = null,
                accepted_at = now(), updated_at = now()
          where id = $1 and status = 'processing' and attempts = $3
          returning id`,
        [row.id, result.id, row.attempts],
      );
      await updateStageDeliveries(client, rows, "accepted");
    });
    return;
  }

  const exhausted = row.attempts >= EMAIL_MAX_DELIVERY_ATTEMPTS;
  const permanent = isPermanentFailure(result) || exhausted;
  const safeError = result.error.replaceAll(message.to, "[recipient]").slice(0, 500);
  await transaction(async (client) => {
    const { rows } = await client.query<{ id: string }>(
      permanent
        ? `update email_outbox
              set status = 'failed', message = null, locked_until = null,
                  provider_status = $2, last_error = $3, failed_at = now(), updated_at = now()
            where id = $1 and status = 'processing' and attempts = $4
            returning id`
        : `update email_outbox
              set status = 'pending', locked_until = null, provider_status = $2, last_error = $3,
                  next_attempt_at = now() + ($4 * interval '1 second'), updated_at = now()
            where id = $1 and status = 'processing' and attempts = $5
            returning id`,
      permanent
        ? [
            row.id,
            result.status,
            exhausted ? `${safeError} (retry limit reached)`.slice(0, 500) : safeError,
            row.attempts,
          ]
        : [row.id, result.status, safeError, retryDelaySeconds(row.attempts), row.attempts],
    );
    if (rows.length === 0) return;
    if (result.suppressRecipient) {
      await suppressEmailRecipient(client, message.to, "bounced", `outbox:${row.id}`);
    }
    if (permanent) await updateStageDeliveries(client, rows, "failed");
  });
}

let draining: Promise<number> | null = null;

export function drainEmailOutbox(): Promise<number> {
  draining ??= (async () => {
    let handled = await transaction(expireUndeliverableEmailMessages);
    for (;;) {
      const rows = await claimEmailOutboxBatch();
      if (rows.length === 0) return handled;
      await Promise.all(rows.map((row) => finishEmailOutboxAttempt(row)));
      handled += rows.length;
      if (rows.length < CLAIM_LIMIT) return handled;
    }
  })().finally(() => {
    draining = null;
  });
  return draining;
}

let effectWake: (() => void) | null = null;

/** Let the scoped communications service own wake-driven drains while its runtime is active. */
export function setEmailOutboxEffectWake(wake: (() => void) | null): void {
  effectWake = wake;
}

function triggerEmailOutboxDrain(): void {
  if (effectWake) {
    effectWake();
    return;
  }
  void drainEmailOutbox().catch((error) => {
    log.error(DURABLE_WORK_LOG_SCOPE.email, "Email delivery drain failed", {}, error);
  });
}

/** Wake delivery after a caller commits messages with `enqueueEmailInTransaction`. */
export function wakeEmailOutbox(): void {
  triggerEmailOutboxDrain();
}

export async function describeEmailOutbox(): Promise<{
  available: boolean;
  pending: number;
  processing: number;
  accepted: number;
  failed: number;
  /** Gave up in the last two days, so somebody may still be waiting for it. */
  recentlyFailed: number;
  cancelled: number;
  delivered: number;
  awaitingProviderFeedback: number;
  oldestPendingAt: string | null;
  latestDeliveryEventAt: string | null;
  durableWork: DurableWorkSnapshot;
}> {
  if (!isDatabaseConfigured()) {
    return {
      available: false,
      pending: 0,
      processing: 0,
      accepted: 0,
      failed: 0,
      recentlyFailed: 0,
      cancelled: 0,
      delivered: 0,
      awaitingProviderFeedback: 0,
      oldestPendingAt: null,
      latestDeliveryEventAt: null,
      durableWork: {
        available: false,
        pending: 0,
        processing: 0,
        failed: 0,
        oldestPendingAt: null,
      },
    };
  }
  try {
    const rows = await query<{
      pending: string;
      processing: string;
      accepted: string;
      failed: string;
      recently_failed: string;
      cancelled: string;
      delivered: string;
      awaiting_feedback: string;
      oldest_pending_at: Date | null;
      latest_delivery_event_at: Date | null;
    }>(
      `select
         count(*) filter (where status = 'pending')::text as pending,
         count(*) filter (where status = 'processing')::text as processing,
         count(*) filter (where status = 'accepted')::text as accepted,
         count(*) filter (where status = 'failed')::text as failed,
         count(*) filter (
           where status = 'failed' and failed_at > now() - interval '2 days'
             and coalesce(provider_delivery_status, '') = ''
         )::text as recently_failed,
         count(*) filter (where status = 'cancelled')::text as cancelled,
         count(*) filter (where provider_delivery_status = 'delivered')::text as delivered,
         count(*) filter (
           where status = 'accepted' and provider_delivery_status is null
             and accepted_at < now() - interval '15 minutes'
         )::text as awaiting_feedback,
         min(created_at) filter (where status in ('pending', 'processing')) as oldest_pending_at,
         (select max(received_at) from email_delivery_events) as latest_delivery_event_at
       from email_outbox`,
    );
    const row = rows[0];
    return {
      available: true,
      pending: Number(row?.pending ?? 0),
      processing: Number(row?.processing ?? 0),
      accepted: Number(row?.accepted ?? 0),
      failed: Number(row?.failed ?? 0),
      recentlyFailed: Number(row?.recently_failed ?? 0),
      cancelled: Number(row?.cancelled ?? 0),
      delivered: Number(row?.delivered ?? 0),
      awaitingProviderFeedback: Number(row?.awaiting_feedback ?? 0),
      oldestPendingAt: row?.oldest_pending_at?.toISOString() ?? null,
      latestDeliveryEventAt: row?.latest_delivery_event_at?.toISOString() ?? null,
      durableWork: {
        available: true,
        pending: Number(row?.pending ?? 0),
        processing: Number(row?.processing ?? 0),
        failed: Number(row?.failed ?? 0),
        oldestPendingAt: row?.oldest_pending_at?.toISOString() ?? null,
      },
    };
  } catch (error) {
    log.error(DURABLE_WORK_LOG_SCOPE.email, "Could not read outbox status", {}, error);
    return {
      available: false,
      pending: 0,
      processing: 0,
      accepted: 0,
      failed: 0,
      recentlyFailed: 0,
      cancelled: 0,
      delivered: 0,
      awaitingProviderFeedback: 0,
      oldestPendingAt: null,
      latestDeliveryEventAt: null,
      durableWork: {
        available: false,
        pending: 0,
        processing: 0,
        failed: 0,
        oldestPendingAt: null,
      },
    };
  }
}

export const __emailOutboxTesting = { isPermanentFailure, parseMessage, retryDelaySeconds };
