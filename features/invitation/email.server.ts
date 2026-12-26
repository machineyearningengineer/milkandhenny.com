import type { EmailAttachment } from "@/lib/platform/email.server";
import { log } from "@/lib/platform/logger.server";
import { isPaymentsConfigured } from "@/lib/platform/stripe.server";
import { buildAppUrl } from "@/lib/shared/app-url";
import { escapeEmailHtml as escapeHtml } from "@/lib/shared/email-design";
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
  dateNote,
  firstName,
  INVITATION_PATH,
  MANAGE_PATH,
  PRESENT_PATH,
  type InvitationDesign,
} from "./types";
import { whatsappGroupUrl } from "./whatsapp.server";

const MONO = "ui-monospace,'SF Mono',Menlo,Consolas,'Courier New',monospace";
const SERIF = "Georgia,'Times New Roman',serif";

type Look = {
  page: string;
  text: string;
  quiet: string;
  button: string;
  buttonText: string;
  ink: string;
  font: string;
};

/** Each email wears the colours of the invitation the guest actually opened. */
const LOOKS: Record<InvitationDesign, Look> = {
  letter: look("#150c07", "#f3e6d2", "#c9b295", "#e0a63c", "#1a0f06", "#f0b94a", SERIF),
  film: look("#1a0505", "#ffffff", "#e2b8b4", "#ffffff", "#1a0505", "#ffffff", MONO),
  player: look("#ff9ccb", "#17131a", "#4d2740", "#17131a", "#ff9ccb", "#17131a", MONO),
  ring: look("#b9b41c", "#3a0610", "#4d1a14", "#3a0610", "#dcd62e", "#3a0610", MONO),
  cloth: look("#f4f4f2", "#15130f", "#57534a", "#15130f", "#f4f4f2", "#0f7a4c", MONO),
};

function look(
  page: string,
  text: string,
  quiet: string,
  button: string,
  buttonText: string,
  ink: string,
  font: string,
): Look {
  return { page, text, quiet, button, buttonText, ink, font };
}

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

/** "Friday 22 January, 10pm to 3am, London" in the event's own timezone. */
export function invitationDateLine(event: EventRecord): string {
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
  // The address already says which city.
  return [day + dateNote(event.slug), hours, event.address ? "" : event.area]
    .filter(Boolean)
    .join(", ");
}

const PLACE_TO_COME = "I'll tell you where once it's confirmed.";
const WHATSAPP_LINE = "Anything you need to know, I'll say it in there.";

const row = (html: string, padding = "0 28px") =>
  `<tr><td align="center" style="padding:${padding}">${html}</td></tr>`;

function button(l: Look, label: string, url: string): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" bgcolor="${l.button}" style="background:${l.button}"><a href="${escapeHtml(url)}" style="display:block;padding:17px 12px;font-size:17px;font-weight:700;color:${l.buttonText};text-decoration:none">${label}</a></td></tr></table>`;
}

function heading(l: Look, text: string): string {
  const font = l.font === SERIF ? "400 38px/1.1" : "700 32px/1.15";
  return `<h1 style="margin:0;font:${font} ${l.font};letter-spacing:-.03em">${escapeHtml(text)}</h1>`;
}

function shell(l: Look, title: string, preheader: string, rows: string[]): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="color-scheme" content="only light"><title>${escapeHtml(title)}</title></head>
<body style="margin:0;background:${l.page}"><div style="display:none;max-height:0;overflow:hidden">${escapeHtml(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${l.page}" style="background:${l.page}"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;font-family:${l.font};color:${l.text}">
<tr><td align="center" style="font:700 15px ${MONO};padding:22px 28px 16px">milk &amp; henny</td></tr>
${rows.join("\n")}
</table></td></tr></table></body></html>`;
}

const picture = (origin: string, design: InvitationDesign) =>
  `<tr><td><img src="${escapeHtml(buildAppUrl(origin, `/media/email/shiny-shokoto/${design}.jpg`))}" width="480" alt="A pair of trousers, mid dance" style="display:block;width:100%;height:auto;border:0"></td></tr>`;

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
  origin: string;
}): Promise<{ subject: string; text: string; html: string; attachments: EmailAttachment[] }> {
  const { event, reply, origin } = input;
  const l = LOOKS[reply.design];
  const name = firstName(input.holderName);
  const subject = `You're in, ${name}.`;
  const date = invitationDateLine(event);
  const manage = buildAppUrl(origin, MANAGE_PATH);
  const again = buildAppUrl(origin, INVITATION_PATH, { search: { ticket: input.ticketId } });
  const present = isPaymentsConfigured() ? buildAppUrl(origin, PRESENT_PATH) : null;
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
    picture(origin, reply.design),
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
      `<p style="margin:0;font-size:15px;line-height:2.3">${input.canBring ? `${link("Add a +1", again)} &nbsp; ` : ""}${link("Add to calendar", input.calendarUrl)}<br>${link("Make a clip to post", again)}<br>${link("Manage my RSVP", manage)}</p>`,
      "22px 28px 0",
    ),
    row(
      present
        ? `<p style="margin:0;font-size:15px;line-height:1.6;color:${l.quiet}">It's free. But if you want to get me a present, ${link("get me a present", present)}.</p>`
        : "",
      "26px 28px 44px",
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
    ...(whatsapp ? ["", `Join the WhatsApp: ${whatsapp}`, WHATSAPP_LINE] : []),
    "",
    "One shiny piece. Trouser, shirt, boot. And be ready to dance.",
    "Or you're not getting in.",
    "",
    `${input.canBring ? "Add a +1, or make" : "Make"} a clip to post: ${again}`,
    `Add to calendar: ${input.calendarUrl}`,
    `Manage my RSVP: ${manage}`,
    ...(present ? ["", `It's free. But if you want to get me a present: ${present}`] : []),
    "",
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
  standing: "waiting" | "declined" | "removed";
  origin: string;
}): { subject: string; text: string; html: string } {
  const l = LOOKS[input.design];
  const name = firstName(input.name);
  const date = invitationDateLine(input.event);
  const { subject, lines, foot } = {
    waiting: {
      subject: `I've got you down, ${name}.`,
      lines: [
        "I'll let you know when I accept your RSVP. The room only holds so many, so I'm going through the list myself.",
        ...(input.event.venueName || input.event.address ? [] : [PLACE_TO_COME]),
      ],
      foot: "Need to know sooner? Reply to this.",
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
  }[input.standing];
  const manage = input.standing === "waiting" ? buildAppUrl(input.origin, MANAGE_PATH) : null;
  const html = shell(l, subject, lines[0], [
    input.standing === "waiting" ? picture(input.origin, input.design) : "",
    row(heading(l, subject), "30px 28px 0"),
    row(
      `<p style="margin:0;font-size:17px;line-height:1.5">${escapeHtml(date)}</p>`,
      "12px 28px 0",
    ),
    row(
      `<p style="margin:0;font-size:17px;line-height:1.5">${lines.map(escapeHtml).join("<br>")}</p>`,
      "22px 28px 0",
    ),
    manage ? row(button(l, "Manage my RSVP", manage), "22px 28px 0") : "",
    row(
      `<p style="margin:0;font-size:15px;line-height:1.6;color:${l.quiet}">${escapeHtml(foot)}</p>`,
      "18px 28px 44px",
    ),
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
      ...(manage ? [`Manage my RSVP: ${manage}`] : []),
      foot,
      "",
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
  const l = LOOKS[input.design];
  const from = firstName(input.inviterName);
  const to = firstName(input.guestName);
  const subject = `${from} wants you there`;
  const date = invitationDateLine(input.event);
  const url = buildAppUrl(input.origin, INVITATION_PATH, { search: { to } });
  const rule = input.approval
    ? "The room only holds so many, RSVP quick and Abel will let you know if there's still space."
    : "You're only on the list once you've signed for it.";
  const html = shell(l, subject, `${date}. Open it with the sound on.`, [
    picture(input.origin, input.design),
    row(heading(l, `${from} wants you there, ${to}.`), "30px 28px 0"),
    row(
      `<p style="margin:0;font-size:17px;line-height:1.5">${escapeHtml(date)}</p>`,
      "12px 28px 0",
    ),
    row(button(l, "Open your invitation", url), "28px 28px 0"),
    row(
      `<p style="margin:0;font-size:15px;line-height:1.6;color:${l.quiet}">It has sound. ${rule}</p>`,
      "18px 28px 44px",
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
    "milk & henny",
  ].join("\n");
  return { subject, text, html };
}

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

If you can't come any more, reply and tell me, so I can give your place to someone else.

Don't send the address around. If your friend isn't on the list, they're not getting in.

You've got a week to find something shiny. Earrings don't count.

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

The photos are with your ticket. If you took any, put yours in too, even the bad ones.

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
  const l = LOOKS[input.design];
  const address = mapSearchQuery({ address: event.address });
  const own: Record<string, string> = {
    "{{recipient.first}}": firstName(input.recipientName) || "you",
    "{{links.ticket}}": input.ticketUrl,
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
  const blocks = fill(input.body.replaceAll("\r\n", "\n"))
    .split(/\n\s*\n/)
    .map((block) => block.trim())
    .filter(Boolean);
  const html = shell(l, subject, plainTextBody(blocks[0] ?? "").replaceAll("\n", ". "), [
    picture(origin, input.design),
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
    row("", "0 28px 44px"),
  ]);
  return {
    subject,
    html,
    text: [subject, plainTextBody(blocks.join("\n\n")), "milk & henny"].join("\n\n"),
  };
}
