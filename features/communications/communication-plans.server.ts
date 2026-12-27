import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";

import {
  enqueueEmail,
  enqueueEmailInTransaction,
  hashEmailRecipient,
  wakeEmailOutbox,
} from "@/lib/platform/email-outbox.server";
import { query, transaction } from "@/lib/platform/postgres.server";
import { BASE_URL, getBaseUrlForRequest } from "@/lib/shared/config";
import { buildAppUrl } from "@/lib/shared/app-url";
import { isValidEmail, normaliseEmail } from "@/lib/shared/email-address";
import { getEvent } from "@/features/events/store.server";
import { buildTicketUrl } from "@/features/events/routes";
import type { EventRecord } from "@/features/events/types";
import { GUEST_EMAILS, renderGuestEmail } from "@/features/invitation/email.server";
import { designsByTicket } from "@/features/invitation/store.server";
import {
  INVITATION_DESIGNS,
  INVITATION_EVENT_SLUG,
  INVITATION_PATH,
  type InvitationDesign,
} from "@/features/invitation/types";
import { listTicketsForEvent } from "@/features/tickets/store.server";
import { ticketPublicId } from "@/features/tickets/types";
import {
  renderCommunicationMessage,
  type CommunicationEmailContext,
  type CommunicationKind,
  type CommunicationMedia,
} from "./email.server";
import { prepareCommunicationLinkMap } from "./email-links.server";
import {
  listCommunicationContacts,
  syncContacts,
  type CommunicationDeliveryCounts,
  type CommunicationLinkMetric,
} from "./communications.server";

export type CommunicationPlanStage = {
  id: string;
  updatedAt: string;
  stageKey: string;
  label: string;
  position: number;
  kind: CommunicationKind;
  audience: "event_attendees" | "marketing_opted_in" | "selected";
  subject: string;
  body: string;
  media: CommunicationMedia[];
  templateName: string | null;
  sendAt: string | null;
  lateJoinHours: number;
  status: string;
  deliveryState: string;
  recipientCount: number;
  audienceCount: number;
  receivedCount: number;
  missingRecipientCount: number;
  deliveryUpdatedAt: string | null;
  queuedCount: number;
  lastError: string | null;
  surveyId: string | null;
  delivery: CommunicationDeliveryCounts;
  linkClicks: CommunicationLinkMetric[];
};

export type CommunicationStageDelivery = {
  emailHash: string;
  email: string;
  displayName: string | null;
  isCurrentRecipient: boolean;
  deliveryStatus: string;
  outboxStatus: string | null;
  attempts: number;
  lastError: string | null;
  providerDeliveryStatus: string | null;
  nextAttemptAt: string | null;
  acceptedAt: string | null;
  deliveredAt: string | null;
};

export type CommunicationPlan = {
  id: string;
  eventSlug: string;
  eventTitle: string;
  name: string;
  status: string;
  stages: CommunicationPlanStage[];
  createdAt: string;
  updatedAt: string;
};

export type CommunicationTemplate = {
  id: string;
  name: string;
  kind: CommunicationKind;
  subject: string;
  body: string;
  media: CommunicationMedia[];
  isDefault: boolean;
  archivedAt: string | null;
  updatedAt: string;
};

function iso(value: Date | string | null): string | null {
  return value ? new Date(value).toISOString() : null;
}

const EMPTY_DELIVERY_COUNTS: CommunicationDeliveryCounts = {
  queued: 0,
  accepted: 0,
  delivered: 0,
  deferred: 0,
  failed: 0,
  bounced: 0,
  rejected: 0,
  complained: 0,
  skipped: 0,
};

function deliveryCounts(value: unknown): CommunicationDeliveryCounts {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ...EMPTY_DELIVERY_COUNTS };
  }
  const row = value as Record<string, unknown>;
  return Object.fromEntries(
    Object.keys(EMPTY_DELIVERY_COUNTS).map((key) => [key, Number(row[key]) || 0]),
  ) as unknown as CommunicationDeliveryCounts;
}

function stageDeliveryState(
  status: string,
  recipientCount: number,
  delivery: CommunicationDeliveryCounts,
): string {
  if (status === "draft") return "draft";
  if (status === "scheduled") return "scheduled";
  if (status === "paused") return "paused";
  if (status === "fanout") return "preparing";
  if (delivery.queued > 0) return "queued";
  if (delivery.accepted > 0) return "accepted";
  if (delivery.deferred > 0) return "deferred";

  const failures = delivery.failed + delivery.bounced + delivery.rejected + delivery.complained;
  const settled = delivery.delivered + failures + delivery.skipped;
  if (settled > 0 && settled >= recipientCount) {
    return failures > 0 ? "complete with issues" : "delivered";
  }
  return status === "complete" ? "complete" : status;
}

function linkMetrics(value: unknown): CommunicationLinkMetric[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
    .map((item) => ({
      linkKey: String(item.linkKey ?? ""),
      uniqueRecipients: Number(item.uniqueRecipients) || 0,
      totalClicks: Number(item.totalClicks) || 0,
    }))
    .filter((item) => item.linkKey);
}

function validMedia(value: unknown): CommunicationMedia[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
    .map((item) => ({
      kind: (item.kind === "gif" || item.kind === "video"
        ? item.kind
        : "image") as CommunicationMedia["kind"],
      url: typeof item.url === "string" ? item.url.trim() : "",
      alt: typeof item.alt === "string" ? item.alt.trim().slice(0, 200) : "",
      ...(typeof item.posterUrl === "string" && item.posterUrl.trim()
        ? { posterUrl: item.posterUrl.trim() }
        : {}),
    }))
    .filter((item) => item.url)
    .slice(0, 3);
}

function fromStage(row: Record<string, unknown>): CommunicationPlanStage {
  const status = String(row.status);
  const recipientCount = Number(row.recipient_count) || 0;
  const audienceCount = Number(row.audience_count) || 0;
  const delivery = deliveryCounts(row.delivery);
  const activeRecipientCount = row.audience === "event_attendees" ? audienceCount : recipientCount;
  return {
    id: String(row.id),
    updatedAt: new Date(row.updated_at as string).toISOString(),
    stageKey: String(row.stage_key),
    label: String(row.label),
    position: Number(row.position) || 0,
    kind: row.kind as CommunicationKind,
    audience: row.audience as CommunicationPlanStage["audience"],
    subject: String(row.subject),
    body: String(row.body),
    media: validMedia(row.media),
    templateName: typeof row.template_name === "string" ? row.template_name : null,
    sendAt: iso(row.send_at as Date | null),
    lateJoinHours: Number(row.late_join_hours) || 0,
    status,
    deliveryState: stageDeliveryState(status, activeRecipientCount, delivery),
    recipientCount,
    audienceCount,
    receivedCount: Number(row.received_count) || 0,
    missingRecipientCount: Number(row.missing_recipient_count) || 0,
    deliveryUpdatedAt: iso(row.delivery_updated_at as Date | string | null),
    queuedCount: Number(row.queued_count) || 0,
    lastError: typeof row.last_error === "string" ? row.last_error : null,
    surveyId: typeof row.survey_id === "string" ? row.survey_id : null,
    delivery,
    linkClicks: linkMetrics(row.link_clicks),
  };
}

/** The thank-you goes only to people who were scanned in. */
const AFTER = "after";
const STAGE_TICKETS = `(s.stage_key <> '${AFTER}' or ticket.redeemed_at is not null)`;

async function rowsForPlans(where = "", values: unknown[] = []): Promise<CommunicationPlan[]> {
  const rows = await query<Record<string, unknown>>(
    `select p.id, p.event_slug, p.name, p.status, p.created_at, p.updated_at,
            e.title as event_title,
            coalesce(jsonb_agg(jsonb_build_object(
              'id', s.id,
              'updated_at', s.updated_at,
              'stage_key', s.stage_key,
              'label', s.label,
              'position', s.position,
              'kind', s.kind,
              'audience', s.audience,
              'subject', s.subject,
              'body', s.body,
              'media', s.media,
              'template_name', t.name,
              'send_at', s.send_at,
              'late_join_hours', s.late_join_hours,
              'status', s.status,
              'recipient_count', s.recipient_count,
              'audience_count', (
                select count(distinct lower(ticket.email))
                  from tickets ticket
                 where ticket.event_slug = p.event_slug
                   and ticket.status = 'valid'
                   and ${STAGE_TICKETS}
                   and ticket.email is not null
              ),
              'received_count', (
                select count(distinct lower(ticket.email))
                  from tickets ticket
                 where ticket.event_slug = p.event_slug
                   and ticket.status = 'valid'
                   and ${STAGE_TICKETS}
                   and ticket.email is not null
                   and exists (
                     select 1
                       from communication_stage_deliveries delivery
                      where delivery.stage_id = s.id
                        and delivery.status = 'delivered'
                        and lower(delivery.email) = lower(ticket.email)
                   )
              ),
              'missing_recipient_count', (
                select count(distinct lower(ticket.email))
                  from tickets ticket
                 where ticket.event_slug = p.event_slug
                   and ticket.status = 'valid'
                   and ${STAGE_TICKETS}
                   and ticket.email is not null
                   and not exists (
                     select 1
                       from communication_stage_deliveries delivery
                      where delivery.stage_id = s.id
                        and lower(delivery.email) = lower(ticket.email)
                   )
              ),
              'delivery_updated_at', (
                select max(delivery.updated_at)
                  from communication_stage_deliveries delivery
                 where delivery.stage_id = s.id
                   and (
                     s.audience <> 'event_attendees'
                     or exists (
                       select 1
                         from tickets current_ticket
                        where current_ticket.event_slug = p.event_slug
                          and current_ticket.status = 'valid'
                          and lower(current_ticket.email) = lower(delivery.email)
                     )
                   )
              ),
              'queued_count', s.queued_count,
              'last_error', s.last_error,
              'survey_id', s.survey_id,
              'delivery', (
                select jsonb_build_object(
                  'queued', count(*) filter (where d.status = 'queued'),
                  'accepted', count(*) filter (where d.status = 'accepted'),
                  'delivered', count(*) filter (where d.status = 'delivered'),
                  'deferred', count(*) filter (where d.status = 'deferred'),
                  'failed', count(*) filter (where d.status = 'failed'),
                  'bounced', count(*) filter (where d.status = 'bounced'),
                  'rejected', count(*) filter (where d.status = 'rejected'),
                  'complained', count(*) filter (where d.status = 'complained'),
                  'skipped', count(*) filter (where d.status = 'skipped')
                )
                  from communication_stage_deliveries d
                 where d.stage_id = s.id
                   and (
                     s.audience <> 'event_attendees'
                     or exists (
                       select 1
                         from tickets current_ticket
                        where current_ticket.event_slug = p.event_slug
                          and current_ticket.status = 'valid'
                          and lower(current_ticket.email) = lower(d.email)
                     )
                   )
              ),
              'link_clicks', coalesce((
                select jsonb_agg(jsonb_build_object(
                  'linkKey', clicks.link_key,
                  'uniqueRecipients', clicks.unique_recipients,
                  'totalClicks', clicks.total_clicks
                ) order by clicks.link_key)
                  from (
                    select link_key,
                           count(*) filter (where click_count > 0) as unique_recipients,
                           coalesce(sum(click_count), 0) as total_clicks
                      from communication_links
                     where source_type = 'stage' and source_id = s.id
                     group by link_key
                  ) clicks
              ), '[]'::jsonb)
            ) order by s.position) filter (where s.id is not null), '[]'::jsonb) as stages
       from communication_plans p
       join events e on e.slug = p.event_slug
       left join communication_plan_stages s on s.plan_id = p.id
       left join communication_templates t on t.id = s.template_id
      ${where}
      group by p.id, e.title
      order by p.updated_at desc`,
    values,
  );
  return rows.map((row) => ({
    id: String(row.id),
    eventSlug: String(row.event_slug),
    eventTitle: String(row.event_title),
    name: String(row.name),
    status: String(row.status),
    stages: Array.isArray(row.stages)
      ? row.stages.map((stage) => fromStage(stage as Record<string, unknown>))
      : [],
    createdAt: new Date(row.created_at as Date).toISOString(),
    updatedAt: new Date(row.updated_at as Date).toISOString(),
  }));
}

export async function listCommunicationPlans(eventSlug?: string): Promise<CommunicationPlan[]> {
  return eventSlug ? rowsForPlans("where p.event_slug = $1", [eventSlug]) : rowsForPlans();
}

export async function listCommunicationStageDeliveries(
  stageId: string,
): Promise<CommunicationStageDelivery[]> {
  await listCommunicationContacts();
  const rows = await query<{
    email_hash: string;
    email: string;
    display_name: string | null;
    is_current_recipient: boolean;
    delivery_status: string;
    outbox_status: string | null;
    attempts: number | null;
    last_error: string | null;
    provider_delivery_status: string | null;
    next_attempt_at: Date | null;
    accepted_at: Date | null;
    delivered_at: Date | null;
  }>(
    `select delivery.*
       from (
         select d.email_hash, d.email, c.display_name,
                case
                  when s.audience <> 'event_attendees' then true
                  else exists (
                    select 1
                      from tickets current_ticket
                     where current_ticket.event_slug = p.event_slug
                       and current_ticket.status = 'valid'
                       and lower(current_ticket.email) = lower(d.email)
                  )
                end as is_current_recipient,
                d.status as delivery_status,
                o.status as outbox_status,
                o.attempts,
                o.last_error,
                o.provider_delivery_status,
                o.next_attempt_at,
                o.accepted_at,
                o.delivered_at
           from communication_stage_deliveries d
           join communication_plan_stages s on s.id = d.stage_id
           join communication_plans p on p.id = s.plan_id
           left join communication_contacts c on c.email_hash = d.email_hash
           left join email_outbox o on o.id = d.outbox_id
          where d.stage_id = $1
       ) delivery
      order by
        case when delivery.is_current_recipient then 0 else 1 end,
        case delivery.delivery_status
          when 'failed' then 0
          when 'bounced' then 0
          when 'rejected' then 0
          when 'complained' then 0
          when 'deferred' then 1
          when 'queued' then 2
          when 'accepted' then 3
          when 'delivered' then 4
          else 5
        end,
        lower(delivery.email)`,
    [stageId],
  );
  return rows.map((row) => ({
    emailHash: row.email_hash,
    email: row.email,
    displayName: row.display_name,
    isCurrentRecipient: row.is_current_recipient,
    deliveryStatus: row.delivery_status,
    outboxStatus: row.outbox_status,
    attempts: Number(row.attempts) || 0,
    lastError: row.last_error,
    providerDeliveryStatus: row.provider_delivery_status,
    nextAttemptAt: iso(row.next_attempt_at),
    acceptedAt: iso(row.accepted_at),
    deliveredAt: iso(row.delivered_at),
  }));
}

export async function listCommunicationTemplates(): Promise<CommunicationTemplate[]> {
  const rows = await query<Record<string, unknown>>(`
    select id, name, kind, subject, body, media, is_default, archived_at, updated_at
      from communication_templates
     where archived_at is null
     order by is_default desc, updated_at desc
  `);
  return rows.map((row) => ({
    id: String(row.id),
    name: String(row.name),
    kind: row.kind as CommunicationKind,
    subject: String(row.subject),
    body: String(row.body),
    media: validMedia(row.media),
    isDefault: row.is_default === true,
    archivedAt: iso(row.archived_at as Date | null),
    updatedAt: new Date(row.updated_at as Date).toISOString(),
  }));
}

export async function saveCommunicationTemplate(input: {
  id?: string;
  expectedUpdatedAt?: string;
  name: string;
  kind: CommunicationKind;
  subject: string;
  body: string;
  media: unknown;
  isDefault: boolean;
}): Promise<CommunicationTemplate> {
  const name = input.name.trim().slice(0, 120);
  const subject = input.subject.trim().slice(0, 150);
  const body = input.body.trim().slice(0, 8000);
  if (!name || !subject || !body) throw new Error("Add a template name, subject, and message");
  const id = input.id || randomUUID();
  await transaction(async (client) => {
    // Serialize default replacement with template edits; rollback retains the old default on conflict.
    await client.query("select pg_advisory_xact_lock(hashtext('communication-templates'))");
    if (input.expectedUpdatedAt) {
      const current = await client.query<{ updated_at: Date }>(
        "select updated_at from communication_templates where id = $1 for update",
        [id],
      );
      if (current.rows[0]?.updated_at.toISOString() !== input.expectedUpdatedAt)
        throw new CommunicationStageConflictError(
          "This template changed. Reload before editing. Your draft has been kept.",
        );
    }
    if (input.isDefault)
      await client.query(
        `update communication_templates set is_default = false, updated_at = now() where kind = $1`,
        [input.kind],
      );
    await client.query(
      `insert into communication_templates (id, name, kind, subject, body, media, is_default)
     values ($1,$2,$3,$4,$5,$6::jsonb,$7)
     on conflict (id) do update set
       name = excluded.name, kind = excluded.kind, subject = excluded.subject,
       body = excluded.body, media = excluded.media, is_default = excluded.is_default,
       archived_at = null, updated_at = greatest(now(), communication_templates.updated_at + interval '1 millisecond')`,
      [
        id,
        name,
        input.kind,
        subject,
        body,
        JSON.stringify(validMedia(input.media)),
        input.isDefault,
      ],
    );
  });
  const rows = await query<Record<string, unknown>>(
    `select id, name, kind, subject, body, media, is_default, archived_at, updated_at from communication_templates where id = $1`,
    [id],
  );
  const row = rows[0];
  if (!row) throw new Error("Template was not saved");
  return {
    id: String(row.id),
    name: String(row.name),
    kind: row.kind as CommunicationKind,
    subject: String(row.subject),
    body: String(row.body),
    media: validMedia(row.media),
    isDefault: row.is_default === true,
    archivedAt: iso(row.archived_at as Date | null),
    updatedAt: new Date(row.updated_at as Date).toISOString(),
  };
}

export async function archiveCommunicationTemplate(id: string): Promise<void> {
  await query(
    `update communication_templates set archived_at = now(), is_default = false, updated_at = now() where id = $1`,
    [id],
  );
}

function localDateAt(
  event: { startsAt: string; timezone: string },
  daysFromStart: number,
  hour: number,
): Date {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: event.timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(event.startsAt));
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  const candidate = new Date(
    Date.UTC(get("year"), get("month") - 1, get("day") + daysFromStart, hour, 0),
  );
  const offsetParts = new Intl.DateTimeFormat("en-GB", {
    timeZone: event.timezone,
    timeZoneName: "longOffset",
  }).formatToParts(candidate);
  const offset = offsetParts.find((part) => part.type === "timeZoneName")?.value ?? "GMT";
  const match = /GMT([+-])(\d{2}):?(\d{2})?/.exec(offset);
  const offsetMinutes = match
    ? (Number(match[2]) * 60 + Number(match[3] ?? 0)) * (match[1] === "-" ? -1 : 1)
    : 0;
  return new Date(candidate.getTime() - offsetMinutes * 60_000);
}

function eventStartLocal(event: { startsAt: string; timezone: string }, hoursBefore: number): Date {
  return new Date(new Date(event.startsAt).getTime() - hoursBefore * 60 * 60_000);
}

function hoursUntilEvent(event: { startsAt: string }, from: Date): number {
  return Math.max(1, Math.ceil((new Date(event.startsAt).getTime() - from.getTime()) / 3_600_000));
}

async function ensureSurvey(eventSlug: string, eventTitle: string): Promise<string> {
  const slug =
    eventSlug === "after-school-club-2026-09-01"
      ? "after-school-club-feedback"
      : `${eventSlug}-feedback`.slice(0, 80);
  const existing = await query<{ id: string }>(`select id from surveys where slug = $1 limit 1`, [
    slug,
  ]);
  if (existing[0]) return existing[0].id;
  const id = randomUUID();
  const intro =
    eventSlug === "after-school-club-2026-09-01"
      ? "A few honest answers help us make the next one simpler, warmer, and better. This takes about two minutes."
      : "A few honest answers help us make the next one better. There are no wrong answers.";
  const questions =
    eventSlug === "after-school-club-2026-09-01"
      ? [
          {
            id: "overall",
            type: "rating",
            label: "How was the night overall?",
            hint: "1 is not for you; 5 is more please.",
            required: true,
          },
          {
            id: "duration",
            type: "single_choice",
            label: "How did the length of the night feel?",
            options: ["Too short", "About right", "Too long"],
            required: true,
          },
          {
            id: "more_time",
            type: "multi_choice",
            label: "What would you have liked more time for?",
            hint: "Choose as many as you like, or skip this if the balance felt right.",
            options: [
              "The spelling bee",
              "Hosted conversations",
              "Team games",
              "Pitches and presentations",
              "Meeting people",
            ],
            required: false,
          },
          {
            id: "worked",
            type: "long_text",
            label: "What should we definitely keep?",
            hint: "A moment, a detail, a person, a game — anything.",
            required: true,
          },
          {
            id: "change",
            type: "long_text",
            label: "What should we simplify or change next time?",
            required: false,
          },
          { id: "return", type: "yes_no", label: "Would you come again?", required: true },
        ]
      : [
          {
            id: "overall",
            type: "rating",
            label: "How was the overall feeling?",
            hint: "1 is not for you; 5 is more please.",
            required: true,
          },
          {
            id: "worked",
            type: "long_text",
            label: "What worked?",
            hint: "A moment, a detail, a person, a game — anything.",
            required: true,
          },
          {
            id: "change",
            type: "long_text",
            label: "What should we change next time?",
            required: false,
          },
          { id: "return", type: "yes_no", label: "Would you come again?", required: true },
        ];
  await query(
    `insert into surveys (id, slug, event_slug, title, intro, questions, status)
     values ($1,$2,$3,$4,$5,$6::jsonb,'draft')`,
    [id, slug, eventSlug, `Tell us about ${eventTitle}`, intro, JSON.stringify(questions)],
  );
  return id;
}

export async function createStarterPlan(eventSlug: string): Promise<CommunicationPlan> {
  const event = await getEvent(eventSlug);
  if (!event) throw new Error("Event not found");
  const existing = await listCommunicationPlans(eventSlug);
  if (existing[0]) return existing[0];
  if (eventSlug === INVITATION_EVENT_SLUG) return createGuestPlan(event);
  const surveyId = await ensureSurvey(eventSlug, event.title);
  const planId = randomUUID();
  const isCurrentAfterSchool = eventSlug === "after-school-club-2026-09-01";
  const prepAt = isCurrentAfterSchool
    ? new Date("2026-08-24T09:00:00.000Z")
    : localDateAt(event, -7, 10);
  const practicalAt = localDateAt(event, -2, 10);
  const dayOfAt = event.doorsAt
    ? eventStartLocal({ startsAt: event.doorsAt, timezone: event.timezone }, 4)
    : eventStartLocal(event, 4);
  const thankYouAt = localDateAt(event, 1, 10);
  const surveyReminderAt = localDateAt(event, 4, 10);
  const emailMascotBase = `${BASE_URL}/media/email/mascots`;
  const mediaVersion = "?v=11";
  const preparationMascot = `${emailMascotBase}/plant-watering/walking-across.gif${mediaVersion}`;
  const gettingThereMascot = `${emailMascotBase}/walking-to-studio.gif${mediaVersion}`;
  const dayOfMascot = `${emailMascotBase}/today.gif${mediaVersion}`;
  const feedbackMascot = `${emailMascotBase}/feedback-card.gif${mediaVersion}`;
  const stages: NewStage[] = [
    {
      stageKey: "prepare",
      label: "Optional preparation",
      position: 0,
      kind: "event_service" as const,
      subject: `A little ${event.title} preparation`,
      body: "You’re coming to **{{event.title}}** on {{event.date}}.\n\nNothing is required for the event. If you would like to make something just for fun, here are two ideas:\n\n## Just for fun\n\n- [Practise your spelling]({{links.spellingGame}}) with the Milk & Henny spelling game.\n- [Create a short pitch]({{links.pitch}}) about an idea, opinion, product, or theory.\n\nYou do not have to present your pitch. It can be something silly or interesting that you make just for yourself.\n\nSee you soon.",
      media: [
        {
          kind: "gif",
          url: preparationMascot,
          alt: "A small pixel character pours milk into a little amber bottle-tree",
        },
      ],
      sendAt: prepAt,
      lateJoinHours: hoursUntilEvent(event, prepAt),
      surveyId: null,
    },
    {
      stageKey: "getting-there",
      label: "Getting there",
      position: 1,
      kind: "event_service" as const,
      subject: `Getting to ${event.title}`,
      body: "Here is the practical bit for **{{event.title}}**.\n\n## Where\n\n**{{event.venue}}**\n{{event.address}}\n\n## Walk from\n\n- Woolwich Dockyard Station — 12-minute walk\n- Charlton Station — 20-minute walk\n- Woolwich Arsenal — 26-minute walk\n\nWhen you reach the roundabout near McDonald’s, follow the signs for Thames Side Studios. You will be there in minutes.\n\n## By car\n\nFree parking is available. Follow the milk & henny signs once you enter the gate on the **left** when you arrive. There is a car park on the very first right from the gate that is right next to the venue.\n\n## Timing\n\n{{event.timing}}\n\n[Watch the walking video]({{links.walkingVideo}}).\n\nIf you get stuck, email [hello@milkandhenny.com]({{links.email}}).",
      media: [
        {
          kind: "gif",
          url: gettingThereMascot,
          alt: "A small pixel character walks towards a studio wayfinding sign",
        },
      ],
      sendAt: practicalAt,
      lateJoinHours: hoursUntilEvent(event, practicalAt),
      surveyId: null,
    },
    {
      stageKey: "today",
      label: "Today",
      position: 2,
      kind: "event_service" as const,
      subject: `Today: ${event.title}`,
      body: "Today’s the day.\n\n## Where\n\n**{{event.venue}}**\n{{event.address}}\n\n## Timing\n\n{{event.timing}}\n\nFree parking is available. Follow the milk & henny signs once you enter the gate on the **left** when you arrive. There is a car park on the very first right from the gate that is right next to the venue.\n\nKeep your ticket email handy; a screenshot is fine.\n\nSee you soon.",
      media: [
        {
          kind: "gif",
          url: dayOfMascot,
          alt: "A small pixel character arrives at a small studio entrance",
        },
      ],
      sendAt: dayOfAt,
      lateJoinHours: hoursUntilEvent(event, dayOfAt),
      surveyId: null,
    },
    {
      stageKey: "thank-you",
      label: "Thank you and feedback",
      position: 3,
      kind: "feedback" as const,
      subject: `Thank you for coming to ${event.title}`,
      body: "Thank you for coming to **{{event.title}}**.\n\nWe would love to hear what you thought. It should take about two minutes:\n\n[Share your thoughts]({{survey.url}})\n\nWhat worked? What should we change? Would you come again?\n\nThank you for being there.",
      media: [
        {
          kind: "gif",
          url: feedbackMascot,
          alt: "A small pixel character walks beside a neat feedback bulletin",
        },
      ],
      sendAt: thankYouAt,
      lateJoinHours: 48,
      surveyId,
    },
    {
      stageKey: "survey-reminder",
      label: "Survey reminder",
      position: 4,
      kind: "feedback" as const,
      subject: `One last question about ${event.title}`,
      body: "If you have two minutes, we would still love your feedback:\n\n[Share your thoughts]({{survey.url}})\n\nThank you for being there.",
      media: [],
      sendAt: surveyReminderAt,
      lateJoinHours: 24,
      surveyId,
    },
  ];

  return savePlan(planId, event, stages);
}

/** The party's own emails, in the host's words rather than the event template's. */
function createGuestPlan(event: EventRecord): Promise<CommunicationPlan> {
  return savePlan(
    randomUUID(),
    event,
    GUEST_EMAILS.map(({ day, hour, ...email }, position) => ({
      ...email,
      position,
      kind: "event_service" as const,
      media: [],
      sendAt: localDateAt(event, day, hour),
      surveyId: null,
    })),
  );
}

type NewStage = Pick<
  CommunicationPlanStage,
  "stageKey" | "label" | "position" | "kind" | "subject" | "body" | "media" | "surveyId"
> & { sendAt: Date; lateJoinHours: number };

async function savePlan(
  planId: string,
  event: EventRecord,
  stages: NewStage[],
): Promise<CommunicationPlan> {
  await query(`insert into communication_plans (id, event_slug, name) values ($1,$2,$3)`, [
    planId,
    event.slug,
    `${event.title} · event plan`,
  ]);
  for (const stage of stages) {
    const templateId = randomUUID();
    await query(
      `insert into communication_templates (id, name, kind, subject, body, media, is_default)
       values ($1,$2,$3,$4,$5,$6::jsonb,false)`,
      [
        templateId,
        `${event.title} · ${stage.label}`,
        stage.kind,
        stage.subject,
        stage.body,
        JSON.stringify(stage.media),
      ],
    );
    await query(
      `insert into communication_plan_stages
         (id, plan_id, stage_key, label, position, kind, audience, subject, body, media,
          template_id, survey_id, send_at, late_join_hours)
       values ($1,$2,$3,$4,$5,$6,'event_attendees',$7,$8,$9::jsonb,$10,$11,$12,$13)`,
      [
        randomUUID(),
        planId,
        stage.stageKey,
        stage.label,
        stage.position,
        stage.kind,
        stage.subject,
        stage.body,
        JSON.stringify(stage.media),
        templateId,
        stage.surveyId,
        stage.sendAt,
        stage.lateJoinHours,
      ],
    );
  }
  const created = await listCommunicationPlans(event.slug);
  if (!created[0]) throw new Error("Event plan was not saved");
  return created[0];
}

export class CommunicationStageConflictError extends Error {
  constructor(
    message = "This stage changed or delivery has started. Reload its status before editing. Your draft has been kept.",
  ) {
    super(message);
    this.name = "CommunicationStageConflictError";
  }
}

export async function updateCommunicationPlanStage(input: {
  id: string;
  expectedUpdatedAt?: string;
  subject: string;
  body: string;
  media: unknown;
  sendAt: string | null;
}): Promise<void> {
  const subject = input.subject.trim();
  const body = input.body.trim();
  const sendAt = input.sendAt ? new Date(input.sendAt) : null;
  if (!subject || !body || (input.sendAt && (!sendAt || Number.isNaN(sendAt.getTime()))))
    throw new Error("Add a subject, message, and valid send time");
  const media = JSON.stringify(validMedia(input.media));
  const updated = await query<{ id: string }>(
    `update communication_plan_stages s
        set subject = $2, body = $3, media = $4::jsonb, send_at = $5,
            status = case
              when s.status = 'complete' and s.queued_count = 0 and s.last_error = 'send window passed'
                then case when p.status = 'scheduled' and $5 > now() then 'scheduled' else 'draft' end
              when p.status = 'scheduled' and $5 > now() then 'scheduled'
              else 'draft'
            end,
            last_error = case
              when s.status = 'complete' and s.queued_count = 0 and s.last_error = 'send window passed'
                then null
              else s.last_error
            end,
            updated_at = greatest(now(), s.updated_at + interval '1 millisecond')
      from communication_plans p
      where s.id = $1 and p.id = s.plan_id
        and ($6::timestamptz is null or date_trunc('milliseconds', s.updated_at) = $6)
        and (s.status in ('draft', 'scheduled', 'paused')
          or (s.status = 'complete' and s.queued_count = 0 and s.last_error = 'send window passed'))
      returning s.id`,
    [input.id, subject, body, media, sendAt, input.expectedUpdatedAt ?? null],
  );
  if (updated.length === 0) {
    throw new CommunicationStageConflictError();
  }
}

export async function resetCommunicationPlanStageFromTemplate(stageId: string): Promise<void> {
  const rows = await query<{
    subject: string;
    body: string;
    media: unknown;
    send_at: Date | null;
  }>(
    `select t.subject, t.body, t.media, s.send_at
       from communication_plan_stages s
       join communication_templates t on t.id = s.template_id
      where s.id = $1`,
    [stageId],
  );
  const template = rows[0];
  if (!template) throw new Error("This stage has no source template to restore");
  await updateCommunicationPlanStage({
    id: stageId,
    subject: template.subject,
    body: template.body,
    media: template.media,
    sendAt: iso(template.send_at),
  });
}

export async function scheduleCommunicationPlan(planId: string): Promise<void> {
  await query(
    `update communication_plans set status = 'scheduled', updated_at = now() where id = $1 and status in ('draft', 'paused')`,
    [planId],
  );
  await query(
    `update communication_plan_stages
        set status = 'scheduled', updated_at = now()
      where plan_id = $1 and status in ('draft', 'paused') and send_at > now()`,
    [planId],
  );
}

export async function pauseCommunicationPlan(planId: string): Promise<void> {
  await query(
    `update communication_plans set status = 'paused', updated_at = now() where id = $1 and status = 'scheduled'`,
    [planId],
  );
  await query(
    `update communication_plan_stages set status = 'paused', updated_at = now() where plan_id = $1 and status = 'scheduled'`,
    [planId],
  );
}

export async function sendCommunicationStageNow(
  stageId: string,
  request?: Request,
): Promise<number> {
  const stage = await claimStageForImmediateSend(stageId);
  return fanOutClaimedStages([stage], request);
}

export async function sendCommunicationStageToMissingRecipients(
  stageId: string,
  request?: Request,
): Promise<number> {
  const rows = await query<{
    plan_id: string;
    event_slug: string;
    plan_status: string;
    stage_status: string;
  }>(
    `select s.plan_id, p.event_slug, p.status as plan_status, s.status as stage_status
       from communication_plan_stages s
       join communication_plans p on p.id = s.plan_id
      where s.id = $1`,
    [stageId],
  );
  const stage = rows[0];
  if (!stage) throw new Error("Stage not found");
  if (!["queued", "complete", "failed"].includes(stage.stage_status)) {
    throw new Error("Send this stage normally before sending it to missing attendees");
  }
  if (stage.plan_status === "cancelled") {
    throw new Error("A cancelled plan cannot send more messages");
  }
  return fanOutClaimedStages(
    [{ stageId, planId: stage.plan_id, eventSlug: stage.event_slug }],
    request,
  );
}

function validTestEmail(value: string): string {
  const email = normaliseEmail(value);
  if (!isValidEmail(email)) {
    throw new Error("Enter a valid test email address");
  }
  return email;
}

async function stageDetails(
  stageId: string,
  request?: Request,
): Promise<{
  plan: CommunicationPlan;
  stage: CommunicationPlanStage;
  event: NonNullable<Awaited<ReturnType<typeof getEvent>>>;
  origin: string;
  surveyUrl?: string;
}> {
  const rows = await query<{ plan_id: string; event_slug: string }>(
    `select s.plan_id, p.event_slug
       from communication_plan_stages s
       join communication_plans p on p.id = s.plan_id
      where s.id = $1`,
    [stageId],
  );
  const row = rows[0];
  if (!row) throw new Error("Stage not found");
  const plan = (await listCommunicationPlans(row.event_slug)).find(
    (candidate) => candidate.id === row.plan_id,
  );
  const stage = plan?.stages.find((candidate) => candidate.id === stageId);
  const event = await getEvent(row.event_slug);
  if (!plan || !stage || !event) throw new Error("Stage not found");
  const surveyRow = stage.surveyId
    ? await query<{ slug: string }>(`select slug from surveys where id = $1`, [stage.surveyId])
    : [];
  const origin = request ? getBaseUrlForRequest(request) : BASE_URL;
  return {
    plan,
    stage,
    event,
    origin,
    surveyUrl: surveyRow[0] ? buildAppUrl(origin, `/surveys/${surveyRow[0].slug}`) : undefined,
  };
}

type StageGuest = { ticketUrl: string; design: InvitationDesign };

/** Every stage email is drawn here, so a preview, a test and the real one match. */
function renderStage(input: {
  stage: CommunicationPlanStage;
  event: EventRecord;
  origin: string;
  surveyUrl?: string;
  recipientName?: string;
  guest?: StageGuest;
  trackingLinks?: ReadonlyMap<string, string>;
}) {
  const { stage, event, origin, recipientName } = input;
  if (event.slug === INVITATION_EVENT_SLUG) {
    return renderGuestEmail({
      event,
      design: input.guest?.design ?? "letter",
      subject: stage.subject,
      body: stage.body,
      recipientName: recipientName ?? "",
      ticketUrl: input.guest?.ticketUrl ?? buildAppUrl(origin, INVITATION_PATH),
      origin,
    });
  }
  return renderCommunicationMessage({
    kind: stage.kind,
    subject: stage.subject,
    body: stage.body,
    media: stage.media,
    recipientName,
    origin,
    meta: event.title,
    context: { event, surveyUrl: input.surveyUrl, recipientName },
    trackingLinks: input.trackingLinks,
  });
}

/** A test shows a different invitation each time, so one test plan covers several looks. */
function sampleGuest(origin: string, position: number): StageGuest {
  return {
    ticketUrl: buildAppUrl(origin, INVITATION_PATH),
    design: INVITATION_DESIGNS[position % INVITATION_DESIGNS.length] ?? "letter",
  };
}

export async function previewCommunicationStageEmail(stageId: string, request?: Request) {
  const details = await stageDetails(stageId, request);
  return renderStage({
    stage: details.stage,
    event: details.event,
    origin: details.origin,
    surveyUrl: details.surveyUrl,
    recipientName: "Test recipient",
    guest: sampleGuest(details.origin, details.stage.position),
  });
}

export async function sendCommunicationPlanTest(
  planId: string,
  testEmailInput: string,
  request?: Request,
): Promise<number> {
  const testEmail = validTestEmail(testEmailInput);
  const plan = (await listCommunicationPlans()).find((candidate) => candidate.id === planId);
  if (!plan) throw new Error("Event plan not found");
  const event = await getEvent(plan.eventSlug);
  if (!event) throw new Error("Event not found");
  const origin = request ? getBaseUrlForRequest(request) : BASE_URL;
  let queued = 0;
  // Survey links need a contact, and the tester may have only just bought a ticket.
  await syncContacts();
  for (const stage of plan.stages) {
    const surveyRow = stage.surveyId
      ? await query<{ slug: string }>(`select slug from surveys where id = $1`, [stage.surveyId])
      : [];
    const surveyUrl = surveyRow[0]
      ? buildAppUrl(origin, `/surveys/${surveyRow[0].slug}`)
      : undefined;
    const context = { event, surveyUrl, recipientName: "Test recipient" };
    const trackingLinks = await prepareCommunicationLinkMap({
      body: stage.body,
      context,
      origin,
      media: stage.media,
      source: {
        sourceType: "test",
        sourceId: stage.id,
        recipientHash: hashEmailRecipient(testEmail),
      },
    });
    const rendered = renderStage({
      stage: { ...stage, subject: `[TEST] ${stage.subject}` },
      event,
      origin,
      surveyUrl,
      recipientName: "Test recipient",
      guest: sampleGuest(origin, stage.position),
      trackingLinks,
    });
    const result = await enqueueEmail(
      {
        channel: "communications",
        to: testEmail,
        subject: rendered.subject,
        text: rendered.text,
        html: rendered.html,
      },
      {
        idempotencyKey: `communication-test:${plan.id}:${stage.id}:${randomUUID()}`,
        kind: "communication-test",
        source: "test",
        context: { eventSlug: event.slug, communicationId: stage.id },
        communicationId: plan.id,
      },
    );
    if (!result.ok) throw new Error(result.error);
    queued += 1;
  }
  return queued;
}

type StageRecipient = {
  email: string;
  displayName: string | null;
  emailHash: string;
  issuedAt: string;
  ticketId: string;
  design: InvitationDesign;
};

function localDayKey(value: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(value));
}

function isEventDay(
  recipient: StageRecipient,
  event: { startsAt: string; timezone: string },
): boolean {
  return (
    localDayKey(recipient.issuedAt, event.timezone) === localDayKey(event.startsAt, event.timezone)
  );
}

function boughtWithin48Hours(recipient: StageRecipient, event: { startsAt: string }): boolean {
  const hoursUntilStart =
    (new Date(event.startsAt).getTime() - new Date(recipient.issuedAt).getTime()) / 3_600_000;
  return hoursUntilStart >= 0 && hoursUntilStart <= 48;
}

async function recipientsForStage(
  stage: CommunicationPlanStage,
  eventSlug: string,
): Promise<StageRecipient[]> {
  if (stage.audience !== "event_attendees") return [];
  const [tickets, designs] = await Promise.all([
    listTicketsForEvent(eventSlug),
    eventSlug === INVITATION_EVENT_SLUG
      ? designsByTicket(eventSlug)
      : new Map<string, InvitationDesign>(),
  ]);
  const recipients = new Map<string, StageRecipient>();
  for (const ticket of tickets) {
    if (ticket.status !== "valid" || !ticket.email) continue;
    if (stage.stageKey === AFTER && !ticket.redeemedAt) continue;
    const email = ticket.email.trim().toLowerCase();
    const emailHash = hashEmailRecipient(email);
    const existing = recipients.get(emailHash);
    if (!existing) {
      recipients.set(emailHash, {
        email,
        emailHash,
        displayName: ticket.holderName || null,
        issuedAt: ticket.issuedAt,
        ticketId: ticketPublicId(ticket),
        design: designs.get(ticket.id) ?? "letter",
      });
    } else if (new Date(ticket.issuedAt).getTime() < new Date(existing.issuedAt).getTime()) {
      existing.issuedAt = ticket.issuedAt;
    }
  }
  return [...recipients.values()];
}

/** Whether this email was really queued. An unfinished, skipped or failed one does not count. */
async function hasStageDelivery(
  stageId: string,
  emailHash: string,
  client?: PoolClient,
): Promise<boolean> {
  const sql = `select 1 from communication_stage_deliveries
                where stage_id = $1 and email_hash = $2 and status not in ('skipped', 'failed')
                  and not (status = 'queued' and outbox_id is null)`;
  const values = [stageId, emailHash];
  const rows = client ? (await client.query(sql, values)).rows : await query(sql, values);
  return rows.length > 0;
}

/** Someone who bought in the last 48 hours gets one arrival email: this is the other one. */
function otherArrivalStage(
  stage: CommunicationPlanStage,
  plan: CommunicationPlan,
  recipient: StageRecipient,
  event: { startsAt: string; timezone: string },
): CommunicationPlanStage | undefined {
  const pair = ["getting-there", "today"];
  if (
    !pair.includes(stage.stageKey) ||
    isEventDay(recipient, event) ||
    !boughtWithin48Hours(recipient, event)
  )
    return undefined;
  return plan.stages.find(({ stageKey }) => stageKey !== stage.stageKey && pair.includes(stageKey));
}

export async function previewCommunicationStage(
  stageId: string,
): Promise<{ recipientCount: number; recipients: Array<{ name: string | null; email: string }> }> {
  const rows = await query<{ plan_id: string; event_slug: string }>(
    `select s.plan_id, p.event_slug
       from communication_plan_stages s
       join communication_plans p on p.id = s.plan_id
      where s.id = $1`,
    [stageId],
  );
  const stage = rows[0];
  if (!stage) throw new Error("Stage not found");
  const plans = await listCommunicationPlans(stage.event_slug);
  const plan = plans.find((candidate) => candidate.id === stage.plan_id);
  const selected = plan?.stages.find((candidate) => candidate.id === stageId);
  if (!selected) throw new Error("Stage not found");
  const recipients = await recipientsForStage(selected, stage.event_slug);
  return {
    recipientCount: recipients.length,
    recipients: recipients.map((recipient) => ({
      name: recipient.displayName,
      email: recipient.email,
    })),
  };
}

type ClaimedCommunicationStage = { stageId: string; planId: string; eventSlug: string };

async function claimStageForImmediateSend(stageId: string): Promise<ClaimedCommunicationStage> {
  return transaction(async (client) => {
    const selected = await client.query<{
      plan_id: string;
      event_slug: string;
      plan_status: string;
      stage_status: string;
      queued_count: number;
      last_error: string | null;
    }>(
      `select s.plan_id, p.event_slug, p.status as plan_status, s.status as stage_status,
              s.queued_count, s.last_error
         from communication_plan_stages s
         join communication_plans p on p.id = s.plan_id
        where s.id = $1
        for update of s, p`,
      [stageId],
    );
    const stage = selected.rows[0];
    if (!stage) throw new Error("Stage not found");
    const expiredWithoutSending =
      stage.stage_status === "complete" &&
      stage.queued_count === 0 &&
      stage.last_error === "send window passed";
    if (!["draft", "scheduled", "paused"].includes(stage.stage_status) && !expiredWithoutSending) {
      throw new Error("This stage has already been sent or is being sent");
    }
    if (!["draft", "scheduled", "paused"].includes(stage.plan_status)) {
      throw new Error("This plan can no longer send stages");
    }
    await client.query(
      `update communication_plan_stages
          set send_at = now(), status = 'fanout', last_error = null, updated_at = now()
        where id = $1`,
      [stageId],
    );
    return { stageId, planId: stage.plan_id, eventSlug: stage.event_slug };
  });
}

async function claimDueStages(): Promise<ClaimedCommunicationStage[]> {
  return transaction(async (client) => {
    // A process can stop after claiming a stage but before every recipient is
    // queued. Delivery rows and outbox idempotency make replay safe, so return
    // abandoned fan-outs to the claimable set instead of leaving them wedged.
    await client.query(
      `update communication_plan_stages stage
          set status = case
                when exists (
                  select 1 from communication_stage_deliveries delivery
                   where delivery.stage_id = stage.id
                ) then 'queued'
                else 'scheduled'
              end,
              last_error = 'fan-out interrupted; retrying',
              updated_at = now()
        where status = 'fanout'
          and updated_at < now() - interval '15 minutes'`,
    );
    await client.query(
      `update communication_plan_stages
          set status = 'complete', last_error = 'send window passed', updated_at = now()
        where status in ('scheduled', 'queued')
          and send_at < now()
          and send_at + (late_join_hours * interval '1 hour') < now()`,
    );
    const result = await client.query<{
      stage_id: string;
      plan_id: string;
      event_slug: string;
      send_at: Date;
    }>(
      `with due as (
         select s.id
           from communication_plan_stages s
           join communication_plans p on p.id = s.plan_id
           join events e on e.slug = p.event_slug
          where p.status = 'scheduled'
            and e.status <> 'cancelled'
            and s.status in ('scheduled', 'queued')
            and s.send_at <= now()
            and s.send_at + (s.late_join_hours * interval '1 hour') >= now()
          -- Emails not sent yet go first. Ones kept open for late buyers take turns.
          order by (s.status = 'scheduled') desc,
                   case when s.status = 'queued' then s.updated_at end,
                   s.send_at, s.position
          for update of s skip locked
          limit 3
       )
       update communication_plan_stages s
          set status = 'fanout', updated_at = now()
         from due, communication_plans p
        where s.id = due.id and p.id = s.plan_id
       returning s.id as stage_id, s.plan_id, p.event_slug, s.send_at`,
    );
    // Earlier emails go first: later ones skip guests who just had the previous one.
    const rows = result.rows.sort((a, b) => a.send_at.getTime() - b.send_at.getTime());
    return rows.map((row) => ({
      stageId: row.stage_id,
      planId: row.plan_id,
      eventSlug: row.event_slug,
    }));
  });
}

async function fanOutStage(item: ClaimedCommunicationStage, request?: Request): Promise<number> {
  const plans = await listCommunicationPlans(item.eventSlug);
  const plan = plans.find((candidate) => candidate.id === item.planId);
  const stage = plan?.stages.find((candidate) => candidate.id === item.stageId);
  const event = await getEvent(item.eventSlug);
  if (!plan || !stage || !event) return 0;
  const stageSendAt = stage.sendAt;
  // Skip guests this email already reached. A row with no outbox entry was interrupted, so retry it.
  const settled = new Set(
    (
      await query<{ email_hash: string }>(
        `select email_hash from communication_stage_deliveries
          where stage_id = $1 and not (status = 'queued' and outbox_id is null)`,
        [stage.id],
      )
    ).map((row) => row.email_hash),
  );
  const recipients = (await recipientsForStage(stage, item.eventSlug)).filter(
    (recipient) => !settled.has(recipient.emailHash),
  );
  if (recipients.length > 0) await syncContacts();
  const surveyRow = stage.surveyId
    ? await query<{ slug: string }>(`select slug from surveys where id = $1`, [stage.surveyId])
    : [];
  const origin = request ? getBaseUrlForRequest(request) : BASE_URL;
  const surveyUrl = surveyRow[0] ? buildAppUrl(origin, `/surveys/${surveyRow[0].slug}`) : undefined;
  let stageQueued = 0;
  for (const recipient of recipients) {
    const other = otherArrivalStage(stage, plan, recipient, event);
    if (
      (stage.stageKey === "getting-there" && isEventDay(recipient, event)) ||
      (other && (await hasStageDelivery(other.id, recipient.emailHash)))
    ) {
      await query(
        `insert into communication_stage_deliveries (stage_id, email_hash, email, status)
         values ($1,$2,$3,'skipped')
         on conflict (stage_id, email_hash) do update set status = 'skipped', updated_at = now()
         where communication_stage_deliveries.status = 'queued'
           and communication_stage_deliveries.outbox_id is null`,
        [stage.id, recipient.emailHash, recipient.email],
      );
      continue;
    }
    const inserted = await query<{ email_hash: string }>(
      `insert into communication_stage_deliveries (stage_id, email_hash, email)
       values ($1,$2,$3)
       on conflict (stage_id, email_hash) do update
         set email = excluded.email, updated_at = now()
       where communication_stage_deliveries.status = 'queued'
         and communication_stage_deliveries.outbox_id is null
       returning email_hash`,
      [stage.id, recipient.emailHash, recipient.email],
    );
    if (!inserted[0]) continue;
    const context: CommunicationEmailContext = {
      event,
      surveyUrl,
      recipientName: recipient.displayName ?? undefined,
    };
    const trackingLinks = await prepareCommunicationLinkMap({
      body: stage.body,
      context,
      origin,
      media: stage.media,
      source: { sourceType: "stage", sourceId: stage.id, recipientHash: recipient.emailHash },
    });
    const rendered = renderStage({
      stage,
      event,
      origin,
      surveyUrl,
      recipientName: recipient.displayName ?? undefined,
      guest: {
        ticketUrl: buildTicketUrl(origin, recipient.ticketId),
        design: recipient.design,
      },
      trackingLinks,
    });
    const linked = await transaction(async (client) => {
      if (other) {
        // Another run may be sending the other email now, so check again under a lock.
        await client.query(`select pg_advisory_xact_lock(hashtextextended($1, 0))`, [
          `arrival-email:${plan.id}:${recipient.emailHash}`,
        ]);
        if (await hasStageDelivery(other.id, recipient.emailHash, client)) {
          await client.query(
            `update communication_stage_deliveries set status = 'skipped', updated_at = now()
              where stage_id = $1 and email_hash = $2 and outbox_id is null`,
            [stage.id, recipient.emailHash],
          );
          return false;
        }
      }
      const result = await enqueueEmailInTransaction(
        client,
        {
          channel: "communications",
          to: recipient.email,
          subject: rendered.subject,
          text: rendered.text,
          html: rendered.html,
        },
        {
          idempotencyKey: `communication-stage:${stage.id}:${recipient.emailHash}`,
          kind: "communication-stage",
          source: "scheduled",
          context: {
            eventSlug: event.slug,
            communicationId: stage.id,
            ...(stageSendAt && recipient.issuedAt > stageSendAt
              ? { deliveryReason: "late-join-catch-up" as const }
              : {}),
          },
          communicationId: stage.id,
        },
      );
      if (!result.ok) {
        await client.query(
          `update communication_stage_deliveries
              set status = 'failed', updated_at = now()
            where stage_id = $1 and email_hash = $2 and outbox_id is null`,
          [stage.id, recipient.emailHash],
        );
        return false;
      }
      const link = await client.query(
        `update communication_stage_deliveries as delivery
            set outbox_id = outbox.id,
                status = coalesce(outbox.provider_delivery_status, case outbox.status
                  when 'accepted' then 'accepted'
                  when 'failed' then 'failed'
                  when 'cancelled' then 'failed'
                  else 'queued'
                end),
                updated_at = now()
           from email_outbox as outbox
          where delivery.stage_id = $1 and delivery.email_hash = $2
            and delivery.outbox_id is null and outbox.id = $3`,
        [stage.id, recipient.emailHash, result.id],
      );
      return link.rowCount === 1;
    });
    if (linked) {
      stageQueued += 1;
      wakeEmailOutbox();
    }
  }
  await query(
    `update communication_plan_stages
        set status = case
              when exists (
                select 1 from communication_stage_deliveries delivery
                 where delivery.stage_id = communication_plan_stages.id
              ) then 'queued'
              else 'complete'
            end,
            recipient_count = (
              select count(*) from communication_stage_deliveries delivery
               where delivery.stage_id = communication_plan_stages.id
            ),
            queued_count = (
              select count(*) from communication_stage_deliveries delivery
               where delivery.stage_id = communication_plan_stages.id
                 and delivery.outbox_id is not null
            ),
            queued_at = case
              when $2 > 0 then coalesce(queued_at, now())
              else queued_at
            end,
            last_error = null,
            updated_at = now()
      where id = $1`,
    [stage.id, stageQueued],
  );
  return stageQueued;
}

async function fanOutClaimedStages(
  due: ClaimedCommunicationStage[],
  request?: Request,
): Promise<number> {
  let queued = 0;
  const failures: unknown[] = [];
  for (const item of due) {
    try {
      queued += await fanOutStage(item, request);
    } catch (error) {
      // One broken email must not hold back the others. The stage is retried later.
      failures.push(error);
    }
  }
  if (failures.length > 0) throw failures[0];
  return queued;
}

export async function expandDueCommunicationStages(request?: Request): Promise<number> {
  return fanOutClaimedStages(await claimDueStages(), request);
}
