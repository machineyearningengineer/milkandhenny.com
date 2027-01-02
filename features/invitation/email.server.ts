import type { EmailAttachment } from "@/lib/platform/email.server";
import { log } from "@/lib/platform/logger.server";
import { isPaymentsConfigured } from "@/lib/platform/stripe.server";
import { buildAppUrl } from "@/lib/shared/app-url";
import { escapeEmailHtml as escapeHtml, withoutSignoff } from "@/lib/shared/email-design";
import {
  extractCommunicationLinks,
  inlineHtml,
  plainTextBody,
  resolveCommunicationTokens,
} from "@/features/communications/email.server";
import { mapSearchQuery, mapSearchUrl } from "@/features/events/maps";
import { formatEventDateTime, type EventRecord } from "@/features/events/types";
import { renderSignaturePng } from "./signature-image.server";
import type { SavedReply } from "./store.server";
import {
  savedDesign,
  firstName,
  INVITATION_PATH,
  MANAGE_PATH,
  PRESENT_PATH,
  type InvitationDesign,
} from "./types";
import { whatsappGroupUrl } from "./whatsapp.server";

import {
  SERIF,
  LOOKS,
  type Look,
  row,
  button,
  heading,
  shell,
  picture,
} from "./email-frame.server";

/** "10pm", or "10:30pm" when it isn't on the hour. */
function hour(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
    timeZone,
  })
    .format(new Date(iso))
    .replace(":00", "")
    .replace(/\s/g, "")
    .toLowerCase();
}

/**
 * "Friday 22 January, 10pm to 3am, London" in the event's own timezone. The city goes when the
 * address follows it, so pass `true` anywhere the address isn't shown.
 */
export function invitationDateLine(event: EventRecord, withArea = !event.address): string {
  const day = new Intl.DateTimeFormat("en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: event.timezone,
  })
    .format(new Date(event.startsAt))
    .replace(",", "");
  const hours = [event.startsAt, event.endsAt]
    .flatMap((iso) => (iso ? [hour(iso, event.timezone)] : []))
    .join(" to ");
  return [day, hours, withArea ? event.area : ""].filter(Boolean).join(", ");
}

const PLACE_TO_COME = "I'll tell you where once it's confirmed.";
const PLACE_WITH_TICKET = "You'll get the address with your ticket.";
const PLUS_ONE_LINE =
  "Add them now. They'll need to RSVP from their own email and get their own ticket.";
const WHATSAPP_LINE = "Anything you need to know, I'll say it in there.";

async function signatureRow(
  l: Look,
  reply: SavedReply,
  name: string,
): Promise<{ html: string; attachment?: EmailAttachment }> {
  if ("typed" in reply.signature) {
    return {
      html: row(
        `<p style="margin:0;font:italic 400 34px/1.2 ${SERIF};color:${l.ink}">${escapeHtml(reply.signature.typed)}</p>`,
        "20px 28px 0",
      ),
    };
  }
  try {
    const image = await renderSignaturePng(reply.signature, l.ink);
    if (!image) return { html: "" };
    const scale = Math.min(190 / image.width, 90 / image.height);
    return {
      html: row(
        `<img src="cid:signature" width="${Math.round(image.width * scale)}" height="${Math.round(image.height * scale)}" alt="Signed, ${escapeHtml(name)}" style="display:block;border:0">`,
        "22px 28px 0",
      ),
      attachment: {
        content: image.png.toString("base64"),
        filename: "signature.png",
        type: "image/png",
        disposition: "inline",
        contentId: "signature",
      },
    };
  } catch (error) {
    // The picture is a flourish. The ticket still has to go out.
    log.error("invitation.email", "Signature render failed; sending without it", {}, error);
    return { html: "" };
  }
}

/** The ticket email for someone who answered an invitation. The door code is always included. */
export async function renderInvitationTicketEmail(input: {
  event: EventRecord;
  reply: SavedReply;
  holderName: string;
  ticketId: string;
  ticketUrl: string;
  calendarUrl: string;
  /** Content id of the QR attachment. Absent when it could not be drawn. */
  qrContentId?: string;
  /** False for somebody's +1, who can't bring one of their own. */
  canBring: boolean;
  hasInvitedGuest?: boolean;
  origin: string;
}): Promise<{ subject: string; text: string; html: string; attachments: EmailAttachment[] }> {
  const { event, reply, origin } = input;
  const design = savedDesign(reply.design);
  const l = LOOKS[design];
  const name = firstName(input.holderName);
  const subject = `You're in, ${name}.`;
  const date = invitationDateLine(event);
  const manage = buildAppUrl(origin, MANAGE_PATH);
  const again = buildAppUrl(origin, INVITATION_PATH, { search: { ticket: input.ticketId } });
  const bring = `${again}&bring=1`;
  const separate = "This ticket is just for you. Each +1 needs their own ticket.";
  const clip = `${again}&clip=1`;
  const present = isPaymentsConfigured()
    ? buildAppUrl(origin, PRESENT_PATH, { search: { design } })
    : null;
  const whatsapp = whatsappGroupUrl();
  const signature = await signatureRow(l, reply, name);
  const link = (label: string, url: string) =>
    `<a href="${escapeHtml(url)}" style="color:${l.text};text-decoration:underline;white-space:nowrap">${label}</a>`;

  const where = [
    event.venueName || event.address ? null : PLACE_TO_COME,
    event.doorsAt ? `Doors ${formatEventDateTime(event.doorsAt, event.timezone)}` : null,
    event.lastEntryAt
      ? `Last entry ${formatEventDateTime(event.lastEntryAt, event.timezone)}`
      : null,
    event.venueName,
    event.address,
    event.doorCode ? `Venue door code: ${event.doorCode}` : null,
  ].filter((line): line is string => Boolean(line));

  const html = shell(l, subject, `${date}. Wear something shiny.`, [
    picture(origin, design),
    row(heading(l, subject), "30px 28px 0"),
    row(
      `<p style="margin:0;font-size:17px;line-height:1.5">${[date, ...where].map(escapeHtml).join("<br>")}</p>`,
      "12px 28px 0",
    ),
    signature.html,
    row(button(l, "Open your ticket", input.ticketUrl), "28px 28px 0"),
    input.qrContentId
      ? row(
          `<table role="presentation" cellpadding="0" cellspacing="0"><tr><td bgcolor="#ffffff" style="background:#fff;padding:10px"><img src="cid:${input.qrContentId}" width="180" height="180" alt="Your code for the door" style="display:block;border:0"></td></tr></table>`,
          "28px 28px 0",
        )
      : "",
    row(
      `<p style="margin:0;font-size:15px;line-height:1.55;color:${l.quiet}">Show this at the door.</p>`,
      "14px 28px 0",
    ),
    input.hasInvitedGuest
      ? row(
          `<p style="margin:0;font-size:16px;line-height:1.5">${separate} ${link("Check +1 status", manage)}</p>`,
          "16px 28px 0",
        )
      : "",
    ...(input.canBring
      ? [
          row(
            `<p style="margin:0;font-size:17px;line-height:1.5"><strong>Bringing someone?</strong><br>${PLUS_ONE_LINE}</p>`,
            "34px 28px 0",
          ),
          row(button(l, "Add my +1", bring), "16px 28px 0"),
        ]
      : []),
    whatsapp ? row(button(l, "Join the WhatsApp", whatsapp), "28px 28px 0") : "",
    whatsapp
      ? row(
          `<p style="margin:0;font-size:15px;line-height:1.55;color:${l.quiet}">${WHATSAPP_LINE}</p>`,
          "14px 28px 0",
        )
      : "",
    row(
      `<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="border-top:3px solid ${l.text};border-bottom:3px solid ${l.text};padding:26px 0 28px"><p style="margin:0;font-size:${l.font === SERIF ? 38 : 33}px;line-height:1.08;font-weight:700;letter-spacing:-.045em">One shiny piece.</p><p style="margin:10px 0 18px;font-size:17px;line-height:1.5">Trouser, shirt, boot. And be ready to dance.</p><table role="presentation" cellpadding="0" cellspacing="0"><tr><td bgcolor="${l.button}" style="background:${l.button};padding:9px 14px;font-size:18px;font-weight:700;letter-spacing:-.03em;color:${l.buttonText}">Or you're not getting in.</td></tr></table></td></tr></table>`,
      "34px 28px 0",
    ),
    row(
      `<p style="margin:0;font-size:15px;line-height:2.3">${link("Add to calendar", input.calendarUrl)}<br>${link("Make a clip to post", clip)}<br>${link("Manage my RSVP", manage)}</p>`,
      "22px 28px 0",
    ),
    row(
      present
        ? `<p style="margin:0;font-size:15px;line-height:1.6;color:${l.quiet}">It's free. But if you want to get me a present, ${link("get me a present", present)}.</p>`
        : "",
      "26px 28px 0",
    ),
  ]);

  const text = [
    subject,
    "",
    date,
    ...where,
    "",
    `Your ticket: ${input.ticketUrl}`,
    "Show it at the door.",
    ...(input.hasInvitedGuest ? ["", separate, `Check +1 status: ${manage}`] : []),
    ...(input.canBring ? ["", `Bringing someone? ${PLUS_ONE_LINE}`, `Add my +1: ${bring}`] : []),
    ...(whatsapp ? ["", `Join the WhatsApp: ${whatsapp}`, WHATSAPP_LINE] : []),
    "",
    "One shiny piece. Trouser, shirt, boot. And be ready to dance.",
    "Or you're not getting in.",
    "",
    `Make a clip to post: ${clip}`,
    `Add to calendar: ${input.calendarUrl}`,
    `Manage my RSVP: ${manage}`,
    ...(present ? ["", `It's free. But if you want to get me a present: ${present}`] : []),
    "",
    "Abel",
    "milk & henny",
  ].join("\n");

  return {
    subject,
    text,
    html,
    attachments: signature.attachment ? [signature.attachment] : [],
  };
}

/** Sent when an answer is waiting, turned down, or taken back off the list. Replying reaches a person. */
export function renderStandingEmail(input: {
  event: EventRecord;
  design: InvitationDesign;
  name: string;
  standing: "waiting" | "declined" | "removed" | "returned";
  /** They can name a +1 while they wait. */
  canBring?: boolean;
  origin: string;
}): { subject: string; text: string; html: string } {
  const design = savedDesign(input.design);
  const l = LOOKS[design];
  const name = firstName(input.name);
  const date = invitationDateLine(input.event, true);
  const { subject, lines, foot } = {
    waiting: {
      subject: `I've got you down, ${name}.`,
      lines: [
        "I'll let you know when I accept your RSVP. The room only holds so many, so I'm going through the list myself.",
        input.event.venueName || input.event.address ? PLACE_WITH_TICKET : PLACE_TO_COME,
      ],
      foot: "If I might not recognise your name, reply and tell me how we know each other or who you're coming with.",
    },
    declined: {
      subject: `I can't fit you in, ${name}.`,
      lines: ["The room only holds so many, and I've run out of it."],
      foot: "If you think I've got this wrong, reply and tell me.",
    },
    removed: {
      subject: `You're off the list, ${name}.`,
      lines: ["I've had to cancel your ticket, so it won't work at the door."],
      foot: "If you think I've got this wrong, reply and tell me.",
    },
    returned: {
      subject: `You're back on the waiting list, ${name}.`,
      lines: [
        "I've had to take your ticket back for now, so it won't work at the door.",
        "You haven't lost your place. I'll send you a new ticket if I can let you in.",
      ],
      foot: "If you think I've got this wrong, reply and tell me.",
    },
  }[input.standing];
  const manage = input.standing === "waiting" ? buildAppUrl(input.origin, MANAGE_PATH) : null;
  const whatsapp = input.standing === "waiting" ? whatsappGroupUrl() : null;
  const bring = manage && input.canBring ? `${manage}#plus-one` : null;
  const html = shell(l, subject, lines[0], [
    input.standing === "waiting" ? picture(input.origin, design) : "",
    row(heading(l, subject), "30px 28px 0"),
    row(
      `<p style="margin:0;font-size:17px;line-height:1.5">${escapeHtml(date)}</p>`,
      "12px 28px 0",
    ),
    row(
      `<p style="margin:0;font-size:17px;line-height:1.5">${lines.map(escapeHtml).join("<br>")}</p>`,
      "22px 28px 0",
    ),
    whatsapp ? row(button(l, "Join the WhatsApp", whatsapp), "28px 28px 0") : "",
    whatsapp
      ? row(
          `<p style="margin:0;font-size:15px;line-height:1.55;color:${l.quiet}">${WHATSAPP_LINE}</p>`,
          "14px 28px 0",
        )
      : "",
    ...(bring
      ? [
          row(
            `<p style="margin:0;font-size:17px;line-height:1.5"><strong>Bringing someone?</strong><br>${PLUS_ONE_LINE}</p>`,
            "34px 28px 0",
          ),
          row(button(l, "Add my +1", bring), "16px 28px 0"),
        ]
      : []),
    row(
      `<p style="margin:0;font-size:15px;line-height:1.6;color:${l.quiet}">${escapeHtml(foot)}</p>`,
      "18px 28px 0",
    ),
    manage
      ? row(
          `<p style="margin:0;font-size:15px;line-height:1.6"><a href="${escapeHtml(manage)}" style="color:${l.text};text-decoration:underline">Something wrong? Fix it</a></p>`,
          "10px 28px 0",
        )
      : "",
  ]);
  return {
    subject,
    html,
    text: [
      subject,
      "",
      date,
      "",
      ...lines,
      ...(whatsapp ? ["", `Join the WhatsApp: ${whatsapp}`, WHATSAPP_LINE] : []),
      ...(bring ? ["", `Bringing someone? ${PLUS_ONE_LINE}`, `Add my +1: ${bring}`] : []),
      "",
      foot,
      ...(manage ? [`Something wrong? Fix it: ${manage}`] : []),
      "",
      "Abel",
      "milk & henny",
    ].join("\n"),
  };
}

/** What a +1 receives. They still have to open it and answer for themselves. */
export function renderPlusOneEmail(input: {
  event: EventRecord;
  /** When answers wait for a yes, signing is not the same as being on the list. */
  approval: boolean;
  design: InvitationDesign;
  inviterName: string;
  guestName: string;
  origin: string;
}): { subject: string; text: string; html: string } {
  const design = savedDesign(input.design);
  const l = LOOKS[design];
  const from = firstName(input.inviterName);
  const to = firstName(input.guestName);
  const subject = `${from} wants you there`;
  const date = invitationDateLine(input.event, true);
  const url = buildAppUrl(input.origin, INVITATION_PATH, { search: { to } });
  const rule = input.approval
    ? "RSVP with this email address. Abel reviews each RSVP separately and will email you if you're in."
    : "You're only on the list once you've signed for it.";
  const html = shell(l, subject, `${date}. Open it with the sound on.`, [
    picture(input.origin, design),
    row(heading(l, `${from} wants you there, ${to}.`), "30px 28px 0"),
    row(
      `<p style="margin:0;font-size:17px;line-height:1.5">${escapeHtml(date)}</p>`,
      "12px 28px 0",
    ),
    row(button(l, "Open your invitation", url), "28px 28px 0"),
    row(
      `<p style="margin:0;font-size:15px;line-height:1.6;color:${l.quiet}">It has sound. ${rule}</p>`,
      "18px 28px 0",
    ),
  ]);
  const text = [
    `${from} wants you there, ${to}.`,
    "",
    date,
    "",
    `Open your invitation: ${url}`,
    rule,
    "",
    "Abel",
    "milk & henny",
  ].join("\n");
  return { subject, text, html };
}

export const SHARE_PHOTOS = "Have a look at the photos and share yours too, even the bad ones.";

const TICKET_BUTTON = "[Open your ticket]({{links.ticket}})";

/** What guests hear between their ticket and the photos. Days count from the party; hours are local. */
export const GUEST_EMAILS = [
  {
    stageKey: "week-before",
    label: "The week before",
    day: -7,
    hour: 12,
    lateJoinHours: 12,
    subject: "It's next Friday, {{recipient.first}}.",
    body: `{{event.when}}
{{event.place}}

Bring physical photo ID, no ID no entry.

If you can’t make it, let me know so I can give your place to someone else.

[Manage my RSVP]({{links.manage}})

Last call for the DJs. What gets you moving?

[Request a song]({{links.songs}})

Don't send the address around. If your friend isn't on the list, they're not getting in.

You've got a week to find something shiny. Earrings don't count.

It's my birthday, so if you want to [get me a present]({{links.present}}), I won't stop you.

${TICKET_BUTTON}

Abel`,
  },
  {
    stageKey: "tonight",
    label: "On the day",
    day: 0,
    hour: 14,
    lateJoinHours: 6,
    subject: "It's tonight, {{recipient.first}}.",
    body: `{{event.when}}
{{event.place}}

Bring physical photo ID, no ID no entry.

Have your ticket open before you get to the door. A screenshot is fine.

One shiny piece, and be ready to dance. If you come with no shine, you're going home.

${TICKET_BUTTON}

See you later,
Abel`,
  },
  {
    stageKey: "after",
    label: "After, to people who came",
    day: 2,
    hour: 12,
    lateJoinHours: 12,
    subject: "You actually danced, {{recipient.first}}.",
    body: `Thank you for coming to my birthday.

${SHARE_PHOTOS}

[See the photos]({{links.ticket}})

Abel`,
  },
] as const;

/** An editable email to a guest, in the clothes of the invitation they opened. */
export function renderGuestEmail(input: {
  event: EventRecord;
  design: InvitationDesign;
  subject: string;
  body: string;
  recipientName: string;
  ticketUrl: string;
  origin: string;
}): { subject: string; text: string; html: string } {
  const { event, origin } = input;
  const design = savedDesign(input.design);
  const l = LOOKS[design];
  const address = mapSearchQuery({ address: event.address });
  const own: Record<string, string> = {
    "{{recipient.first}}": firstName(input.recipientName) || "you",
    "{{links.ticket}}": input.ticketUrl,
    "{{links.manage}}": buildAppUrl(origin, MANAGE_PATH),
    "{{links.songs}}": buildAppUrl(origin, "/songs"),
    "{{links.present}}": buildAppUrl(origin, PRESENT_PATH, { search: { design } }),
    "{{event.when}}": invitationDateLine(event),
    "{{event.place}}": [
      event.venueName ? `**${event.venueName}**` : "",
      address ? `[${address}](${mapSearchUrl("google", address)})` : "",
    ]
      .filter(Boolean)
      .join("\n"),
  };
  const fill = (value: string) =>
    resolveCommunicationTokens(
      value.replace(/\{\{[A-Za-z.]+\}\}/g, (token) => own[token] ?? token),
      { event, recipientName: input.recipientName },
      origin,
    );
  const subject = fill(input.subject);
  const blocks = withoutSignoff(fill(input.body.replaceAll("\r\n", "\n")))
    .split(/\n\s*\n/)
    .map((block) => block.trim())
    .filter(Boolean);
  const html = shell(l, subject, plainTextBody(blocks[0] ?? "").replaceAll("\n", ". "), [
    picture(origin, design),
    row(heading(l, subject), "30px 28px 6px"),
    ...blocks.map((block) => {
      const [link, another] = extractCommunicationLinks(block);
      return link && !another && block === `[${link.label}](${link.url})`
        ? row(button(l, escapeHtml(link.label), link.url), "28px 28px 8px")
        : row(
            `<p style="margin:0;font-size:17px;line-height:1.55">${block
              .split("\n")
              .map((line) => inlineHtml(line, undefined, l.text))
              .join("<br>")}</p>`,
            "16px 28px 0",
          );
    }),
  ]);
  return {
    subject,
    html,
    text: [subject, plainTextBody(blocks.join("\n\n")), "Abel", "milk & henny"].join("\n\n"),
  };
}
