import { emitDomainEvent } from "@/features/attendee-operations/notifications.server";
import {
  type EmailDeliveryEvent,
  recordEmailDeliveryEvent,
} from "@/lib/platform/email-delivery-events.server";
import { hashEmailRecipient } from "@/lib/platform/email-outbox.server";
import { query, transaction } from "@/lib/platform/postgres.server";
import type { EmailContext } from "@/lib/shared/email-operations";
import type { PoolClient } from "pg";

type DeliveryRecord = {
  id: string;
  kind: string;
  context: EmailContext;
  recipient_hint: string | null;
  subject_hint: string | null;
  first_occurred_at: Date | null;
  event_slug: string | null;
  is_current?: boolean;
};

function createsAttention(type: EmailDeliveryEvent["type"]): boolean {
  return type === "bounced" || type === "failed" || type === "rejected" || type === "complained";
}

function outcomeLabel(type: EmailDeliveryEvent["type"]): string {
  if (type === "complained") return "complaint";
  if (type === "rejected") return "provider rejection";
  if (type === "failed") return "delivery failure";
  return "bounce";
}

/** Follows corrections back from a delivered email, so fixing a typo twice settles both addresses. */
const CORRECTED_ADDRESSES = `with recursive corrected(recipient_hash, at) as (
  select context->>'replacesRecipient', created_at from email_outbox
   where provider_message_id = $1 and provider_delivery_status = 'delivered'
     and context ? 'replacesRecipient'
  union
  select earlier.context->>'replacesRecipient', earlier.created_at
    from email_outbox earlier join corrected on earlier.recipient_hash = corrected.recipient_hash
   where earlier.context ? 'replacesRecipient' and earlier.created_at < corrected.at
)`;

/** Someone gave a new address and it works. The old one stays blocked, but nobody has to look at it. */
async function closeCorrectedBounces(providerMessageId: string): Promise<void> {
  await transaction(async (client) => {
    const corrected = await client.query<{ recipient_hash: string }>(
      `${CORRECTED_ADDRESSES}
       select distinct corrected.recipient_hash from corrected
         join email_suppressions suppression using (recipient_hash)
        where suppression.reason = 'bounced'`,
      [providerMessageId],
    );
    for (const { recipient_hash } of corrected.rows) {
      await resolveNotifications(
        client,
        recipient_hash,
        "They gave a new address and the email arrived. The old address stays blocked",
      );
    }
  });
}

async function createDeliveryAttention(
  record: DeliveryRecord,
  type: EmailDeliveryEvent["type"],
  recipientHash: string,
  deduplicationSuffix: string,
): Promise<void> {
  const context = record.context ?? {};
  const isTicket = record.kind.startsWith("ticket-");
  await emitDomainEvent({
    kind: `email.delivery_${type}`,
    deduplicationKey: `email-delivery:${recipientHash}:${deduplicationSuffix}`,
    actorType: "system",
    eventSlug: record.event_slug ?? undefined,
    entityRefs: {
      recipientHash,
      outboxId: record.id,
      orderId: context.orderId,
      ticketId: context.ticketId,
      eventSlug: context.eventSlug,
    },
    severity: "warning",
    admin: {
      title: `${isTicket ? "Ticket email" : "Email"} ${type}`,
      body: `${record.recipient_hint ?? "A recipient"} reported a ${outcomeLabel(type)}${record.subject_hint ? ` for “${record.subject_hint}”` : ""}. Correct the address or review the block before sending again.`,
      category: "email-delivery",
      createCase: true,
    },
  });
}

/** Fold provider feedback into the outbox and project durable operator work. */
export async function recordEmailDeliveryFeedback(event: EmailDeliveryEvent): Promise<void> {
  await recordEmailDeliveryEvent(event);
  if (event.type === "delivered") {
    for (const recipient of event.recipients) {
      await resolveEmailBounceAfterConfirmedDelivery(
        hashEmailRecipient(recipient),
        event.providerMessageId,
        event.occurredAt,
      );
    }
    await closeCorrectedBounces(event.providerMessageId);
    return;
  }
  if (!createsAttention(event.type)) return;

  for (const recipient of event.recipients) {
    const recipientHash = hashEmailRecipient(recipient);
    const records = await query<DeliveryRecord>(
      `select outbox.id,outbox.kind,outbox.context,outbox.recipient_hint,outbox.subject_hint,
              suppression.first_occurred_at,event.slug as event_slug,
              not exists (
                select 1
                  from email_delivery_events newer
                 where newer.provider_message_id = $1
                   and newer.recipient_hash = $2
                   and newer.occurred_at > $3
              ) as is_current
         from email_outbox outbox
         left join email_suppressions suppression
           on suppression.recipient_hash = outbox.recipient_hash
         left join events event on event.slug = outbox.context->>'eventSlug'
        where outbox.provider_message_id = $1
          and outbox.recipient_hash = $2
        order by outbox.created_at desc
        limit 1`,
      [event.providerMessageId, recipientHash, event.occurredAt],
    );
    const record = records[0];
    if (!record?.is_current) continue;
    await createDeliveryAttention(
      record,
      event.type,
      recipientHash,
      record.first_occurred_at?.toISOString() ?? event.eventId,
    );
    // A slow bounce can land after the corrected email already arrived.
    if (event.type === "bounced") {
      const replacements = await query<{ provider_message_id: string }>(
        `select provider_message_id from email_outbox
          where context->>'replacesRecipient' = $1 and provider_delivery_status = 'delivered'
            and created_at > (select created_at from email_outbox where id = $2)`,
        [recipientHash, record.id],
      );
      for (const replacement of replacements)
        await closeCorrectedBounces(replacement.provider_message_id);
    }
  }
}

async function resolveNotifications(
  client: PoolClient,
  recipientHash: string,
  reason: string,
): Promise<void> {
  const rows = await client.query<{ id: string; case_id: string | null }>(
    `update admin_notifications notification
        set status = 'resolved',updated_at = now(),resolved_at = now()
       from attendee_domain_events domain
      where notification.source_event_id = domain.id
        and notification.category = 'email-delivery'
        and notification.status in ('new','in-progress')
        and domain.entity_refs->>'recipientHash' = $1
      returning notification.id,notification.case_id`,
    [recipientHash],
  );
  const caseIds = rows.rows.flatMap((row) => (row.case_id ? [row.case_id] : []));
  if (caseIds.length > 0) {
    await client.query(
      `update admin_attention_cases
          set status = 'resolved',resolution_reason = $2,updated_at = now(),resolved_at = now()
        where id = any($1::text[])`,
      [caseIds, reason],
    );
  }
  for (const row of rows.rows) {
    await client.query(
      `insert into attendee_operations_audit_events
         (action,actor_type,actor_id,entity_type,entity_id,before_state,after_state,reason)
       values ('notification.auto-resolved','system','email-delivery','notification',$1,
               '{"status":"new-or-in-progress"}'::jsonb,'{"status":"resolved"}'::jsonb,$2)`,
      [row.id, reason],
    );
  }
}

async function resolveEmailBounceAfterConfirmedDelivery(
  recipientHash: string,
  providerMessageId: string,
  deliveredAt: Date,
): Promise<boolean> {
  return transaction(async (client) => {
    const suppression = await client.query<{ recipient_hash: string }>(
      `delete from email_suppressions
        where recipient_hash = $1
          and reason = 'bounced'
          and last_occurred_at < $2
          and exists (
            select 1
              from email_outbox delivered
             where delivered.provider_message_id = $3
               and delivered.recipient_hash = email_suppressions.recipient_hash
          )
      returning recipient_hash`,
      [recipientHash, deliveredAt, providerMessageId],
    );
    if (!suppression.rows[0]) return false;
    await resolveNotifications(
      client,
      recipientHash,
      "A newer provider event confirmed delivery to this recipient",
    );
    return true;
  });
}

/** Repair attention projections for immediate provider bounces even if feedback is delayed. */
export async function reconcileEmailDeliveryAttention(): Promise<number> {
  const records = await query<
    DeliveryRecord & { recipient_hash: string; suppression_reason: "bounced" | "complained" }
  >(
    `select suppression.recipient_hash,suppression.reason as suppression_reason,
            suppression.first_occurred_at,
            outbox.id,outbox.kind,outbox.context,outbox.recipient_hint,outbox.subject_hint,
            event.slug as event_slug
       from email_suppressions suppression
       join lateral (
         select candidate.id,candidate.kind,candidate.context,candidate.recipient_hint,
                candidate.subject_hint
           from email_outbox candidate
          where candidate.recipient_hash = suppression.recipient_hash
          order by candidate.created_at desc,candidate.id desc
          limit 1
       ) outbox on true
       left join events event on event.slug = outbox.context->>'eventSlug'`,
  );
  for (const record of records) {
    await createDeliveryAttention(
      record,
      record.suppression_reason,
      record.recipient_hash,
      record.first_occurred_at?.toISOString() ?? record.id,
    );
  }
  return records.length;
}

/** Close the operator case and leave the address blocked, for a fake or abandoned address. */
export async function keepEmailDeliveryBlock(recipientHash: string): Promise<boolean> {
  await reconcileEmailDeliveryAttention();
  return transaction(async (client) => {
    const suppression = await client.query(
      `select 1 from email_suppressions where recipient_hash = $1 for update`,
      [recipientHash],
    );
    if (!suppression.rows[0]) return false;
    await resolveNotifications(client, recipientHash, "Reviewed by an administrator. Block kept");
    return true;
  });
}

/** Remove a suppression and close its operator case as one durable state change. */
export async function resolveEmailDeliveryBlock(
  recipientHash: string,
  reason: string,
): Promise<boolean> {
  return transaction(async (client) => {
    const suppression = await client.query<{ recipient_hash: string }>(
      `delete from email_suppressions where recipient_hash = $1 returning recipient_hash`,
      [recipientHash],
    );
    if (!suppression.rows[0]) return false;

    await resolveNotifications(client, recipientHash, reason);
    return true;
  });
}
