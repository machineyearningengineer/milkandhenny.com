import { invitationDesigns } from "@/features/invitation/store.server";
import { INVITATION_EVENT_SLUG, type InvitationDesign } from "@/features/invitation/types";
import { getEvent } from "@/features/events/store.server";
import { renderEventMessage } from "@/features/tickets/email.server";
import { listTicketsForEvent } from "@/features/tickets/store.server";
import { rsvpRecipients } from "@/features/invitation/active.server";
import { enqueueEmails, hashEmailRecipient } from "@/lib/platform/email-outbox.server";

export const MAX_EVENT_BROADCAST_RECIPIENTS = 500;

interface EventBroadcastInput {
  slug: string;
  subject: string;
  body: string;
  rsvpBefore?: string;
  ticketIds?: readonly string[];
}

type PreparedEventBroadcast =
  | { status: "not-found" }
  | {
      status: "ready";
      recipients: Array<{
        email: string;
        name: string;
        rendered: ReturnType<typeof renderEventMessage>;
      }>;
      designCounts: Partial<Record<InvitationDesign, number>>;
      rendered: ReturnType<typeof renderEventMessage>;
    };

export type EventBroadcastPreview = PreparedEventBroadcast;

export type EventBroadcastQueueResult =
  | { status: "not-found" }
  | { status: "empty" }
  | { status: "too-many"; limit: number }
  | { status: "queued"; queued: number; requestId: string };

async function prepareEventBroadcast(input: EventBroadcastInput): Promise<PreparedEventBroadcast> {
  const event = await getEvent(input.slug);
  if (!event) return { status: "not-found" };

  const audience = input.rsvpBefore
    ? await rsvpRecipients(input.slug, input.rsvpBefore)
    : await broadcastTickets(input);
  const designs = await invitationDesigns(
    input.slug,
    audience.map((guest) => guest.email),
  );
  const variants = new Map<InvitationDesign | undefined, ReturnType<typeof renderEventMessage>>();
  const designCounts: Partial<Record<InvitationDesign, number>> = {};
  const render = (design?: InvitationDesign) => {
    const cached = variants.get(design);
    if (cached) return cached;
    const message = renderEventMessage({ event, subject: input.subject, body: input.body, design });
    variants.set(design, message);
    return message;
  };
  const recipients = audience.map((guest) => {
    const design =
      input.slug === INVITATION_EVENT_SLUG ? (designs.get(guest.email) ?? "letter") : undefined;
    if (design) designCounts[design] = (designCounts[design] ?? 0) + 1;
    return { ...guest, rendered: render(design) };
  });
  return {
    status: "ready",
    recipients,
    designCounts,
    rendered: recipients[0]?.rendered ?? render(),
  };
}

async function broadcastTickets(input: EventBroadcastInput) {
  const tickets = await listTicketsForEvent(input.slug);
  const selected = input.ticketIds ? new Set(input.ticketIds) : null;
  const byEmail = new Map<string, string>();
  for (const ticket of tickets) {
    if (ticket.status !== "valid" || !ticket.email || (selected && !selected.has(ticket.id))) {
      continue;
    }
    const email = ticket.email.trim().toLowerCase();
    if (email && !byEmail.has(email)) byEmail.set(email, ticket.holderName);
  }

  return [...byEmail.entries()].map(([email, name]) => ({ email, name }));
}

export function previewEventBroadcast(input: EventBroadcastInput) {
  return prepareEventBroadcast(input);
}

export async function queueEventBroadcast(
  input: EventBroadcastInput & { requestId: string },
): Promise<EventBroadcastQueueResult> {
  const prepared = await prepareEventBroadcast(input);
  if (prepared.status === "not-found") return prepared;
  if (prepared.recipients.length === 0) return { status: "empty" };
  if (prepared.recipients.length > MAX_EVENT_BROADCAST_RECIPIENTS) {
    return { status: "too-many", limit: MAX_EVENT_BROADCAST_RECIPIENTS };
  }

  const queued = await enqueueEmails(
    prepared.recipients.map((recipient, index) => ({
      idempotencyKey: `events:broadcast:${input.slug}:${input.requestId}:${input.rsvpBefore ? hashEmailRecipient(recipient.email) : index}`,
      kind: "event-broadcast" as const,
      source: "admin" as const,
      context: { eventSlug: input.slug },
      message: {
        channel: "communications" as const,
        to: recipient.email,
        subject: recipient.rendered.subject,
        text: recipient.rendered.text,
        html: recipient.rendered.html,
      },
    })),
  );

  return { status: "queued", queued, requestId: input.requestId };
}
