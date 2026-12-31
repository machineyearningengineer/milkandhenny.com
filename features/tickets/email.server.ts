import { sendEmail, type EmailAttachment } from "@/lib/platform/email.server";
import type { EmailSource } from "@/lib/shared/email-operations";
import { log } from "@/lib/platform/logger.server";
import { qrPng } from "@/lib/platform/qr-image.server";
import { buildEventUrl, buildTicketIcsUrl, buildTicketUrl } from "@/features/events/routes";
import { buildEventIcs, buildTicketHolderIcsOptions } from "@/features/events/ics";
import { formatEventDateTime, formatMoney, threeWordMapUrl } from "@/features/events/types";
import type { EventRecord, TicketType } from "@/features/events/types";
import { buildTicketQrPayload } from "./qr.server";
import type { TicketRecord } from "./types";
import { BASE_URL } from "@/lib/shared/config";
import { buildAppUrl } from "@/lib/shared/app-url";
import {
  emailButton,
  emailLink,
  emailNote,
  escapeEmailHtml as escapeHtml,
  renderBrandedEmail,
} from "@/lib/shared/email-design";
import { renderCommunicationMessage } from "@/features/communications/email.server";
import { renderInvitationTicketEmail } from "@/features/invitation/email.server";
import { firstName } from "@/features/invitation/types";
import { plusOnesLeft, replyForOrder, type SavedReply } from "@/features/invitation/store.server";
import { TEAM_EMAIL_COLOURS, type TeamColourKey } from "@/lib/shared/team-palette";

/**
 * Ticket delivery email.
 *
 * Text-first with the ticket link as the primary affordance. The QR is
 * embedded as an inline attachment rather than a remote image because remote
 * images are blocked by default in most clients — but the link is what
 * actually gets someone through the door if the image never renders.
 */

/**
 * How many QRs ride along in the email.
 *
 * A group arriving together at a flat with no signal cannot load three ticket
 * pages, and redemption is per person — so every guest needs their own code in
 * the one thing that works offline. Beyond a small group the email becomes a
 * scroll, and the links carry the rest.
 */
const MAX_EMAILED_QRS = 6;

const publicTicketId = (ticket: TicketRecord): string => ticket.accessReference ?? ticket.id;

type TicketQr = {
  ticketId: string;
  holderName: string;
  contentId: string;
  managesOrder: boolean;
};

export type TicketTeamAssignment = { name: string; colourKey: TeamColourKey };
type TicketTeamAssignments = Record<string, TicketTeamAssignment>;

async function renderQrAttachment(
  ticket: TicketRecord,
  index: number,
): Promise<{ attachment: EmailAttachment; qr: TicketQr } | null> {
  try {
    const png = await qrPng(buildTicketQrPayload(publicTicketId(ticket)), 480);
    const contentId = `ticketqr${index}`;
    return {
      attachment: {
        content: png.toString("base64"),
        filename: `ticket-${index + 1}-qr.png`,
        type: "image/png",
        disposition: "inline",
        contentId,
      },
      qr: {
        ticketId: publicTicketId(ticket),
        holderName: ticket.holderName,
        contentId,
        managesOrder: !ticket.parentTicketId,
      },
    };
  } catch (error) {
    log.error("tickets.email", "QR render failed; sending link-only", {}, error);
    return null;
  }
}

/**
 * The night, as a calendar entry.
 *
 * Attached rather than linked because an attachment needs no cookie, no
 * network and no second device: one tap in Mail or Gmail and the address,
 * door code and ticket link are in their calendar for good. The link in the
 * body is the fallback for clients that strip attachments.
 */
function renderCalendarAttachment(
  event: EventRecord,
  ticket: TicketRecord,
  origin: string,
): EmailAttachment | null {
  try {
    const ics = buildEventIcs(
      event,
      buildTicketHolderIcsOptions(event, {
        eventUrl: buildEventUrl(origin, event.slug),
        ticketUrl: buildTicketUrl(origin, publicTicketId(ticket)),
      }),
    );
    return {
      content: Buffer.from(ics, "utf8").toString("base64"),
      filename: `${event.slug}.ics`,
      type: "text/calendar",
      disposition: "attachment",
    };
  } catch (error) {
    log.error("tickets.email", "Calendar render failed; sending without it", {}, error);
    return null;
  }
}

function buildText(
  event: EventRecord,
  tickets: TicketRecord[],
  origin: string,
  teams: TicketTeamAssignments = {},
): string {
  const calendarUrl = buildTicketIcsUrl(origin, publicTicketId(tickets[0]));
  const when = formatEventDateTime(event.startsAt, event.timezone);
  const threeWordUrl = threeWordMapUrl(event.threeWordHint);
  const canUpgrade = tickets.some((ticket) => {
    const current = event.ticketTypes.find((type) => type.id === ticket.ticketTypeId);
    return Boolean(
      current &&
      event.ticketTypes.some(
        (type) =>
          !type.hidden &&
          type.currency.toLowerCase() === current.currency.toLowerCase() &&
          type.priceMinor > current.priceMinor,
      ),
    );
  });
  const lines = [
    `You're in — ${event.title}`,
    "",
    when,
    event.doorsAt ? `Doors ${formatEventDateTime(event.doorsAt, event.timezone)}` : null,
    event.venueName ? event.venueName : null,
    event.address ? event.address : null,
    event.doorCode ? `Venue door code: ${event.doorCode}` : null,
    event.threeWordHint
      ? `Find it: ${event.threeWordHint}${threeWordUrl ? ` — ${threeWordUrl}` : ""}`
      : null,
    "",
    tickets.length === 1 ? "Your ticket:" : `Your ${tickets.length} tickets:`,
    ...tickets.flatMap((ticket) => {
      const team = teams[publicTicketId(ticket)] ?? teams[ticket.id];
      return [
        `  ${ticket.holderName} — ${buildTicketUrl(origin, publicTicketId(ticket))}${tickets.length > 1 && !ticket.parentTicketId ? " (manages the full order)" : ""}`,
        team ? `    Team ${team.name}` : null,
      ].filter((line): line is string => line !== null);
    }),
    tickets.length > 1 ? "Everyone scans their own code — one per person at the door." : null,
    tickets.length > 1
      ? "Share each guest's own link. A shared link opens only that ticket."
      : null,
    canUpgrade
      ? "Want a different ticket later? If another type is available, open the purchaser ticket and choose manage tickets — upgrades charge only the difference."
      : "Open the purchaser ticket and choose manage tickets if you need to update this order.",
    "",
    `Add to calendar: ${calendarUrl}`,
    "The .ics attached to this email does the same thing offline.",
    "",
    "Open the link at the door and we'll scan it. Screenshots work too.",
    event.lastEntryAt
      ? `Last entry ${formatEventDateTime(event.lastEntryAt, event.timezone)}.`
      : null,
    event.ageLimit ? `${event.ageLimit}.` : null,
    "",
    "Ticket terms:",
    event.terms ??
      "Tickets are for this named, dated event. Transfers are reassignment or gifting only; Milk & Henny does not arrange or protect private resale payments.",
    event.refundPolicy ??
      "Eligible refunds apply to one unused ticket at a time before doors open and return only to the original payment method. A transferred ticket needs purchaser and current-holder consent. After check-in, contact us for review.",
    "",
    "— milk & henny",
  ];
  return lines.filter((line) => line !== null).join("\n");
}

function buildHtml(
  event: EventRecord,
  tickets: TicketRecord[],
  origin: string,
  qrs: TicketQr[],
  title: string,
  teams: TicketTeamAssignments = {},
): string {
  const threeWordUrl = threeWordMapUrl(event.threeWordHint);
  const canUpgrade = tickets.some((ticket) => {
    const current = event.ticketTypes.find((type) => type.id === ticket.ticketTypeId);
    return Boolean(
      current &&
      event.ticketTypes.some(
        (type) =>
          !type.hidden &&
          type.currency.toLowerCase() === current.currency.toLowerCase() &&
          type.priceMinor > current.priceMinor,
      ),
    );
  });
  const detail = [
    event.doorsAt
      ? `Doors ${escapeHtml(formatEventDateTime(event.doorsAt, event.timezone))}`
      : null,
    event.venueName ? escapeHtml(event.venueName) : null,
    event.address ? escapeHtml(event.address) : null,
    event.doorCode ? `Venue door code: <strong>${escapeHtml(event.doorCode)}</strong>` : null,
    event.threeWordHint
      ? `Find it: ${
          threeWordUrl
            ? emailLink(event.threeWordHint, threeWordUrl)
            : escapeHtml(event.threeWordHint)
        }`
      : null,
  ].filter((line): line is string => line !== null);

  // Every guest is named exactly once, under their own code, and that name is
  // the way into their ticket — a second list of the same names underneath
  // taught nobody anything.
  const covered = new Set(qrs.map((qr) => qr.ticketId));
  const withoutQr = tickets.filter((ticket) => !covered.has(publicTicketId(ticket)));

  const ticketRows = withoutQr
    .map((ticket) => {
      const label =
        tickets.length > 1 && !ticket.parentTicketId ? "open ticket · manage order" : "open ticket";
      const team = teams[publicTicketId(ticket)] ?? teams[ticket.id];
      const teamText = team ? ` · Team ${escapeHtml(team.name)}` : "";
      return `<p style="margin:0 0 8px">${emailLink(`${ticket.holderName} — ${label}`, buildTicketUrl(origin, publicTicketId(ticket)))}${teamText}</p>`;
    })
    .join("");

  // One QR per guest, because the door admits one person per scan and a group
  // standing in a doorway should not have to work out whose is whose.
  const qrBlocks = qrs
    .map((qr) => {
      const size = tickets.length > 1 ? 200 : 240;
      const ticketUrl = buildTicketUrl(origin, qr.ticketId);
      const label =
        qrs.length > 1 && qr.managesOrder ? "open ticket · manage order" : "open ticket";
      const team = teams[qr.ticketId];
      const colour = team ? TEAM_EMAIL_COLOURS[team.colourKey] : null;
      const teamLabel = team
        ? `<p style="margin:0 0 10px;color:${colour!.ink};font-size:16px;line-height:1.4;font-weight:700">Team ${escapeHtml(team.name)}</p>`
        : "";
      const frame = colour
        ? `border:4px solid ${colour.border};background:${colour.wash};border-radius:18px;padding:16px;`
        : "";
      // A lone ticket has the main button; in a group, each code carries its own way in.
      const caption =
        tickets.length > 1
          ? `<p style="margin:10px 0 0">${emailLink(`${qr.holderName} — ${label}`, ticketUrl)}</p>`
          : "";
      return `<div style="margin:0 auto 24px;max-width:300px;${frame}">${teamLabel}<img src="cid:${qr.contentId}" width="${size}" height="${size}" alt="Ticket QR code for ${escapeHtml(qr.holderName)}" style="display:block;margin:0 auto;max-width:100%;height:auto;background:#fff;border-radius:16px">${caption}</div>`;
    })
    .join("");

  const missingQrs = withoutQr.length;

  const single = tickets.length === 1 ? tickets[0] : null;
  const atTheDoor = [
    tickets.length > 1
      ? "Everyone scans their own code. Share each guest's own link; it opens only that ticket."
      : "Show this at the door. A screenshot is fine.",
    event.lastEntryAt
      ? `Last entry ${escapeHtml(formatEventDateTime(event.lastEntryAt, event.timezone))}.`
      : "",
    event.ageLimit ? `${escapeHtml(event.ageLimit)}.` : "",
  ]
    .filter(Boolean)
    .join(" ");
  const contentHtml = `${detail.length > 0 ? `<p style="margin:0">${detail.join("<br>")}</p>` : ""}
    ${qrs.length > 0 ? `<div style="margin:26px 0 0">${qrBlocks}</div>` : ""}
    ${missingQrs > 0 ? emailNote(`The other ${missingQrs} ${missingQrs === 1 ? "ticket is" : "tickets are"} on the links below.`, "0 0 12px") : ""}
    ${single ? "" : ticketRows}
    ${emailNote(atTheDoor, "0")}
    ${single ? emailButton("open your ticket", buildTicketUrl(origin, publicTicketId(single)), "24px auto 0") : ""}
    <p style="margin:22px 0 0">${emailLink("add to calendar", buildTicketIcsUrl(origin, publicTicketId(tickets[0])))}</p>
    ${emailNote(
      canUpgrade
        ? "Want a different ticket later? If another type is available, open the purchaser ticket and choose manage tickets; upgrades charge only the difference."
        : "Open the purchaser ticket and choose manage tickets if you need to update this order.",
      "22px 0 0",
    )}
    <div style="text-align:left">${emailNote(
      `<strong>Ticket terms</strong><br>${escapeHtml(event.terms ?? "Tickets are for this named, dated event. Transfers are reassignment or gifting only; Milk & Henny does not arrange or protect private resale payments.")}<br><br>${escapeHtml(event.refundPolicy ?? "Eligible refunds apply to one unused ticket at a time before doors open and return only to the original payment method. A transferred ticket needs purchaser and current-holder consent. After check-in, contact us for review.")}`,
      "26px 0 0",
    )}</div>`;
  return renderBrandedEmail({
    origin,
    label: tickets.length === 1 ? "your ticket" : `your ${tickets.length} tickets`,
    title,
    meta: `${event.title} · ${formatEventDateTime(event.startsAt, event.timezone)}`,
    contentHtml,
    preheader: [formatEventDateTime(event.startsAt, event.timezone), event.venueName]
      .filter(Boolean)
      .join(", "),
    scene: {
      url: buildAppUrl(origin, "/media/email/mascots/ticket-celebration.gif", {
        search: { v: "1" },
      }),
      alt: "The pixel kid cheers beside a little henny bottle with a plant growing out of it",
    },
  });
}

/** Someone who answered an invitation gets their ticket in the same clothes, resends included. */
async function invitationEmail(
  input: { event: EventRecord; tickets: TicketRecord[]; origin: string; kind: string },
  qrContentId: string | undefined,
) {
  const [ticket] = input.tickets;
  if (input.kind === "event-team" || input.tickets.length !== 1 || !ticket) return null;
  let reply: SavedReply | null;
  let canBring = false;
  let hasInvitedGuest = false;
  try {
    reply = await replyForOrder(ticket.orderId);
    if (reply) {
      const { allowed, left } = await plusOnesLeft(ticket.id);
      canBring = left > 0;
      hasInvitedGuest = left < allowed;
    }
  } catch (error) {
    log.error("tickets.email", "Invitation lookup failed; sending the standard email", {}, error);
    return null;
  }
  if (!reply) return null;
  const ticketId = publicTicketId(ticket);
  return renderInvitationTicketEmail({
    event: input.event,
    reply,
    holderName: ticket.holderName,
    ticketId,
    ticketUrl: buildTicketUrl(input.origin, ticketId),
    calendarUrl: buildTicketIcsUrl(input.origin, ticketId),
    qrContentId,
    canBring,
    hasInvitedGuest,
    origin: input.origin,
  });
}

export type TicketEmailResult = { queued: boolean; alreadyRequested?: boolean; error?: string };

/**
 * Send one order's tickets.
 *
 * Returns rather than throws: a ticket that exists but was not queued is
 * recoverable through the resend flow, so queue failure must never fail
 * the issuance that already took someone's money.
 */
export async function sendTicketEmail(input: {
  event: EventRecord;
  tickets: TicketRecord[];
  origin: string;
  idempotencyKey: string;
  kind: "ticket-issued" | "ticket-resend" | "event-team";
  source?: EmailSource;
  replayedFrom?: string;
  teams?: TicketTeamAssignments;
  subject?: string;
}): Promise<TicketEmailResult> {
  const { event, tickets, origin } = input;
  const recipient = tickets.find((ticket) => ticket.email)?.email;
  if (!recipient) return { queued: false, error: "No email address on this order" };
  if (tickets.length === 0) return { queued: false, error: "No tickets to send" };

  const rendered = (
    await Promise.all(
      tickets.slice(0, MAX_EMAILED_QRS).map((ticket, index) => renderQrAttachment(ticket, index)),
    )
  ).filter((item): item is { attachment: EmailAttachment; qr: TicketQr } => item !== null);

  const qrs = rendered.map((item) => item.qr);
  const calendar = renderCalendarAttachment(event, tickets[0], origin);
  const invitation = await invitationEmail(input, qrs[0]?.contentId);
  const attachments = [
    ...rendered.map((item) => item.attachment),
    ...(invitation?.attachments ?? []),
    calendar,
  ].filter((item): item is EmailAttachment => item !== null);

  const name = firstName(tickets[0].holderName);
  const title =
    input.kind === "event-team"
      ? (input.subject ?? event.title)
      : name
        ? `You're in, ${name}.`
        : "You're in.";

  const result = await sendEmail(
    {
      channel: "tickets",
      to: recipient,
      subject: input.subject ?? invitation?.subject ?? `You're in — ${event.title}`,
      text: invitation?.text ?? buildText(event, tickets, origin, input.teams),
      html: invitation?.html ?? buildHtml(event, tickets, origin, qrs, title, input.teams),
      attachments: attachments.length > 0 ? attachments : undefined,
    },
    {
      idempotencyKey: input.idempotencyKey,
      kind: input.kind,
      source: input.source,
      context: {
        eventSlug: event.slug,
        orderId: tickets[0]?.orderId,
        ticketId: tickets[0]?.id,
        ticketIds: tickets.map((ticket) => ticket.id),
        replayedFrom: input.replayedFrom,
      },
    },
  );

  if (!result.ok) {
    log.error("tickets.email", "Ticket email failed", {
      slug: event.slug,
      count: tickets.length,
      status: result.status,
    });
    return { queued: false, error: result.error };
  }

  log.info("tickets.email", "Ticket email queued", { slug: event.slug, count: tickets.length });
  return { queued: true, alreadyRequested: result.deduplicated === true };
}

export type RenderedEmail = { subject: string; text: string; html: string };

/** One concise receipt for a change; the permanent QR links do not need resending. */
export async function sendTicketExchangeEmail(input: {
  event: EventRecord;
  tickets: TicketRecord[];
  changedTicket: TicketRecord;
  fromType: TicketType;
  toType: TicketType;
  amountDeltaMinor: number;
  managerUrl: string;
  exchangeId: string;
  source?: EmailSource;
}): Promise<TicketEmailResult> {
  const recipient = input.tickets.find((ticket) => ticket.email)?.email;
  if (!recipient) return { queued: false, error: "No email address on this order" };

  const difference = formatMoney(Math.abs(input.amountDeltaMinor), input.toType.currency);
  const moneyLine =
    input.amountDeltaMinor < 0
      ? `${difference} is going back to the original payment method.`
      : input.amountDeltaMinor > 0
        ? `${difference} was paid for the change.`
        : "There was no price difference.";
  const when = formatEventDateTime(input.event.startsAt, input.event.timezone);
  const text = [
    `Ticket changed — ${input.event.title}`,
    "",
    `${input.changedTicket.holderName}: ${input.fromType.name} → ${input.toType.name}`,
    moneyLine,
    "",
    "The ticket link and QR code have not changed.",
    input.tickets.length > 1
      ? `The other ${input.tickets.length - 1} ticket${input.tickets.length === 2 ? "" : "s"} in the order are unchanged.`
      : null,
    `Manage tickets: ${input.managerUrl}`,
    "",
    `${input.event.title} · ${when}`,
    "",
    "— milk & henny",
  ]
    .filter((line) => line !== null)
    .join("\n");
  const html = renderBrandedEmail({
    origin: BASE_URL,
    label: "ticket changed",
    title: `${input.fromType.name} → ${input.toType.name}`,
    meta: `${input.event.title} · ${when}`,
    contentHtml: `<p style="margin:0 0 12px"><strong>${escapeHtml(input.changedTicket.holderName)}</strong></p>
      <p style="margin:0 0 16px">${escapeHtml(moneyLine)}</p>
      ${emailNote(`The ticket link and QR code have not changed.${input.tickets.length > 1 ? ` The other ${input.tickets.length - 1} ticket${input.tickets.length === 2 ? "" : "s"} in the order are unchanged.` : ""}`, "0")}`,
    action: { label: "manage tickets", url: input.managerUrl },
  });
  const result = await sendEmail(
    {
      channel: "tickets",
      to: recipient,
      subject: `Ticket changed — ${input.event.title}`,
      text,
      html,
    },
    {
      idempotencyKey: `tickets:exchange:${input.exchangeId}`,
      kind: "ticket-exchange",
      source: input.source ?? "self-service",
      context: {
        eventSlug: input.event.slug,
        orderId: input.changedTicket.orderId,
        ticketId: input.changedTicket.id,
        exchangeId: input.exchangeId,
      },
    },
  );
  if (!result.ok) {
    log.error("tickets.email", "Exchange email failed", {
      slug: input.event.slug,
      exchangeId: input.exchangeId,
      status: result.status,
    });
    return { queued: false, error: result.error };
  }
  return { queued: true };
}

/** Recovery link for an upgrade that still needs its Stripe difference paid. */
export async function sendTicketExchangePaymentEmail(input: {
  event: EventRecord;
  ticket: Pick<TicketRecord, "id" | "holderName" | "email">;
  targetType: TicketType;
  amountMinor: number;
  checkoutUrl: string;
  exchangeId: string;
  source?: EmailSource;
}): Promise<TicketEmailResult> {
  if (!input.ticket.email) return { queued: false, error: "No email address on this ticket" };
  const amount = formatMoney(input.amountMinor, input.targetType.currency);
  const when = formatEventDateTime(input.event.startsAt, input.event.timezone);
  const text = [
    `Complete your ticket change — ${input.event.title}`,
    "",
    `${input.ticket.holderName}'s ticket is ready to change to ${input.targetType.name}.`,
    `Pay the ${amount} difference here: ${input.checkoutUrl}`,
    "",
    "The ticket changes only after payment succeeds. Until then, the current ticket and QR remain valid.",
    "This payment link expires after 30 minutes. You can start again from manage tickets if needed.",
    "",
    `${input.event.title} · ${when}`,
    "",
    "— milk & henny",
  ].join("\n");
  const html = renderBrandedEmail({
    origin: BASE_URL,
    label: "complete ticket change",
    title: `Change to ${input.targetType.name}`,
    meta: `${input.event.title} · ${when}`,
    contentHtml: `<p style="margin:0">${escapeHtml(input.ticket.holderName)}'s ticket is ready to change.</p>`,
    action: { label: `pay ${amount} difference`, url: input.checkoutUrl },
    note: "The ticket changes only after payment succeeds. Until then, the current ticket and QR remain valid. This link expires after 30 minutes.",
  });
  const result = await sendEmail(
    {
      channel: "tickets",
      to: input.ticket.email,
      subject: `Complete your ticket change — ${input.event.title}`,
      text,
      html,
    },
    {
      idempotencyKey: `tickets:exchange-payment:${input.exchangeId}`,
      kind: "ticket-exchange-payment",
      source: input.source ?? "self-service",
      context: {
        eventSlug: input.event.slug,
        ticketId: input.ticket.id,
        exchangeId: input.exchangeId,
      },
    },
  );
  if (!result.ok) return { queued: false, error: result.error };
  return { queued: true };
}

/**
 * An update from the organiser to attendees, in the same clothes as the
 * ticket email. Plain paragraphs in, branded email out — the admin panel
 * previews exactly this output before anything sends.
 */
export function renderEventMessage(input: {
  design?: import("@/features/invitation/types").InvitationDesign;
  event: EventRecord;
  subject: string;
  body: string;
  origin?: string;
}): RenderedEmail {
  const { event, subject, body, origin = BASE_URL } = input;
  return renderCommunicationMessage({
    kind: "event_update",
    design: input.design,
    subject,
    body,
    origin,
    meta: event.title,
    context: { event },
  });
}

function refundAmount(tickets: TicketRecord[]): string | null {
  const currency = tickets.find((ticket) => ticket.currency)?.currency;
  if (!currency) return null;
  const amount = tickets.reduce((sum, ticket) => sum + (ticket.amountPaidMinor ?? 0), 0);
  return amount > 0 ? formatMoney(amount, currency) : null;
}

/** Confirm that money is going back and every affected QR has been cancelled. */
export async function sendRefundEmail(input: {
  event: EventRecord;
  tickets: TicketRecord[];
  idempotencyKey?: string;
  source?: EmailSource;
  replayedFrom?: string;
}): Promise<TicketEmailResult> {
  const { event, tickets } = input;
  const recipient = tickets.find((ticket) => ticket.email)?.email;
  if (!recipient) return { queued: false, error: "No email address on this order" };
  if (tickets.length === 0) return { queued: false, error: "No refunded tickets to confirm" };

  const amount = refundAmount(tickets);
  const count = tickets.length;
  const ticketLabel = `${count} ticket${count === 1 ? "" : "s"}`;
  const when = formatEventDateTime(event.startsAt, event.timezone);
  const text = [
    `Refund confirmed — ${event.title}`,
    "",
    `${amount ? `${amount} for ` : ""}${ticketLabel} is on its way back to the original payment method.`,
    "It usually arrives within a few working days.",
    "",
    `${event.title} · ${when}`,
    ...tickets.map((ticket) => `  ${ticket.holderName} — ${ticket.id}`),
    "",
    `The ${count === 1 ? "QR code is" : "QR codes are"} cancelled and will no longer work at the door.`,
    "",
    "— milk & henny",
  ].join("\n");
  const rows = tickets
    .map((ticket) => `${escapeHtml(ticket.holderName)} · ${escapeHtml(ticket.id)}`)
    .join("<br>");
  const html = renderBrandedEmail({
    origin: BASE_URL,
    label: "refund confirmed",
    title: "Your refund is on its way",
    meta: `${event.title} · ${when}`,
    contentHtml: `<p style="margin:0">${amount ? `${escapeHtml(amount)} for ` : ""}${ticketLabel} is on its way back to the original payment method. It usually arrives within a few working days.</p>
    ${emailNote(rows, "18px 0 0")}
    ${emailNote(`The ${count === 1 ? "QR code is" : "QR codes are"} cancelled and will no longer work at the door.`, "18px 0 0")}`,
  });

  const refundKey = [...new Set(tickets.map((ticket) => ticket.refundRef ?? "refund"))]
    .sort()
    .join(":");
  const result = await sendEmail(
    {
      channel: "tickets",
      to: recipient,
      subject: `Refund confirmed — ${event.title}`,
      text,
      html,
    },
    {
      idempotencyKey: input.idempotencyKey ?? `tickets:refund:${tickets[0].orderId}:${refundKey}`,
      kind: "ticket-refund",
      source: input.source,
      context: {
        eventSlug: event.slug,
        orderId: tickets[0]?.orderId,
        ticketId: tickets[0]?.id,
        ticketIds: tickets.map((ticket) => ticket.id),
        replayedFrom: input.replayedFrom,
      },
    },
  );

  if (!result.ok) {
    log.error("tickets.email", "Refund email failed", {
      slug: event.slug,
      count,
      status: result.status,
    });
    return { queued: false, error: result.error };
  }

  log.info("tickets.email", "Refund email queued", { slug: event.slug, count });
  return { queued: true, alreadyRequested: result.deduplicated === true };
}
