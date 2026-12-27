import { createHash } from "node:crypto";
import { LOOKS, button, renderEventFrame } from "@/features/invitation/email-frame.server";
import { INVITATION_EVENT_SLUG, type InvitationDesign } from "@/features/invitation/types";
import {
  EMAIL_COLOURS,
  emailButton,
  emailSubheading,
  escapeEmailHtml,
  withoutSignoff,
} from "@/lib/shared/email-design";
import { BASE_URL, MEDIA_PUBLIC_URL } from "@/lib/shared/config";
import { buildAppUrl } from "@/lib/shared/app-url";
import { isValidEmail } from "@/lib/shared/email-address";
import type { EventRecord } from "@/features/events/types";

export type CommunicationKind =
  | "newsletter"
  | "event_update"
  | "pitch_nudge"
  | "event_service"
  | "feedback";
export type CommunicationMedia = {
  kind: "image" | "gif" | "video";
  url: string;
  alt: string;
  posterUrl?: string;
};

function safeUrl(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return trimmed;
  try {
    const url = new URL(trimmed);
    return url.protocol === "http:" || url.protocol === "https:" ? trimmed : null;
  } catch {
    return null;
  }
}

function safeLinkUrl(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed.startsWith("mailto:")) {
    return isValidEmail(trimmed.slice("mailto:".length)) ? trimmed : null;
  }
  return safeUrl(trimmed);
}

export type CommunicationEmailContext = {
  event?: EventRecord;
  surveyUrl?: string;
  recipientName?: string;
  credit?: {
    claimUrl: string;
    units: number;
    amountMinor: number;
    currency: string;
  };
};

function replaceTokens(value: string, context: CommunicationEmailContext, origin: string): string {
  const event = context.event;
  const eventDate = event
    ? new Intl.DateTimeFormat("en-GB", {
        dateStyle: "full",
        timeZone: event.timezone,
      }).format(new Date(event.startsAt))
    : "";
  const eventTime = event
    ? new Intl.DateTimeFormat("en-GB", {
        timeStyle: "short",
        timeZone: event.timezone,
      }).format(new Date(event.startsAt))
    : "";
  const doorsTime = event?.doorsAt
    ? new Intl.DateTimeFormat("en-GB", {
        timeStyle: "short",
        timeZone: event.timezone,
      }).format(new Date(event.doorsAt))
    : "";
  const values: Record<string, string> = {
    "recipient.name": context.recipientName ?? "",
    "event.title": event?.title ?? "After School Club",
    "event.date": eventDate,
    "event.time": eventTime,
    "event.doors": doorsTime,
    "event.timing": event ? eventTiming(event) : "",
    "event.venue": event?.venueName ?? "",
    "event.address": event ? addressWithoutVenue(event) : "",
    "event.map": event?.mapUrl ?? buildAppUrl(origin, "/contact"),
    "links.spellingGame": buildAppUrl(origin, "/things/spelling-bee"),
    "links.pitch": buildAppUrl(origin, "/things/pitches/new"),
    "links.walkingVideo": buildAppUrl(
      origin,
      "/media/events/after-school-club-2026-09-01/walking.mp4",
      { search: { v: "1" } },
    ),
    "links.contact": buildAppUrl(origin, "/contact"),
    "links.email": "mailto:hello@milkandhenny.com",
    "survey.url": context.surveyUrl ?? "",
    "credit.claimUrl": context.credit?.claimUrl ?? "",
    "credit.units": context.credit ? String(context.credit.units) : "",
    "credit.ticketSummary": context.credit
      ? `${context.credit.units} food ticket${context.credit.units === 1 ? "" : "s"}`
      : "",
    "credit.unitAmount": context.credit
      ? new Intl.NumberFormat("en-GB", {
          style: "currency",
          currency: context.credit.currency,
          minimumFractionDigits: 0,
          maximumFractionDigits: 2,
        }).format(context.credit.amountMinor / 100)
      : "",
    "credit.total": context.credit
      ? new Intl.NumberFormat("en-GB", {
          style: "currency",
          currency: context.credit.currency,
          minimumFractionDigits: 0,
          maximumFractionDigits: 2,
        }).format((context.credit.amountMinor * context.credit.units) / 100)
      : "",
    "credit.claimLabel": context.credit
      ? context.credit.units === 1
        ? `save my ${new Intl.NumberFormat("en-GB", {
            style: "currency",
            currency: context.credit.currency,
            minimumFractionDigits: 0,
            maximumFractionDigits: 2,
          }).format(context.credit.amountMinor / 100)} credit`
        : `save my ${context.credit.units} × ${new Intl.NumberFormat("en-GB", {
            style: "currency",
            currency: context.credit.currency,
            minimumFractionDigits: 0,
            maximumFractionDigits: 2,
          }).format(context.credit.amountMinor / 100)} credits`
      : "",
  };
  return value.replace(/\{\{([A-Za-z.]+)\}\}/g, (_, key: string) => values[key] ?? "");
}

export function resolveCommunicationTokens(
  value: string,
  context: CommunicationEmailContext,
  origin: string,
): string {
  return replaceTokens(value, context, origin);
}

function eventTiming(event: EventRecord): string {
  const eventTime = new Intl.DateTimeFormat("en-GB", {
    timeStyle: "short",
    timeZone: event.timezone,
  }).format(new Date(event.startsAt));
  const doorsTime = event.doorsAt
    ? new Intl.DateTimeFormat("en-GB", {
        timeStyle: "short",
        timeZone: event.timezone,
      }).format(new Date(event.doorsAt))
    : "";
  return [
    doorsTime ? "Doors open: **" + doorsTime + "**" : "",
    eventTime && eventTime !== doorsTime ? "Starts: **" + eventTime + "**" : "",
  ]
    .filter(Boolean)
    .join("\n");
}

function addressWithoutVenue(event: EventRecord): string {
  const address = event.address?.trim() ?? "";
  const venue = event.venueName?.trim().toLowerCase();
  if (!address || !venue) return address;
  return address
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part && part.toLowerCase() !== venue)
    .join(", ");
}

function replaceMarkdownLinks(
  value: string,
  replace: (label: string, url: string) => string,
): string {
  let output = "";
  let cursor = 0;
  while (cursor < value.length) {
    const open = value.indexOf("[", cursor);
    if (open < 0) {
      output += value.slice(cursor);
      break;
    }
    const labelEnd = value.indexOf("](", open + 1);
    if (labelEnd < 0) {
      output += value.slice(cursor);
      break;
    }
    let depth = 1;
    let end = labelEnd + 2;
    for (; end < value.length; end += 1) {
      if (value[end] === "(") depth += 1;
      if (value[end] === ")") {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    if (depth !== 0) {
      output += value.slice(cursor);
      break;
    }
    output += value.slice(cursor, open);
    output += replace(value.slice(open + 1, labelEnd), value.slice(labelEnd + 2, end));
    cursor = end + 1;
  }
  return output;
}

/** Extract links before the body is turned into HTML. */
export function extractCommunicationLinks(value: string): Array<{ label: string; url: string }> {
  const links: Array<{ label: string; url: string }> = [];
  replaceMarkdownLinks(value, (label, url) => {
    links.push({ label, url });
    return "";
  });
  return links;
}

const OWN_HOSTS = new Set([
  "milkandhenny.com",
  "www.milkandhenny.com",
  "milkandhenny.invalid",
  URL.parse(BASE_URL)?.host,
  URL.parse(MEDIA_PUBLIC_URL)?.host,
]);

/** A provider-neutral, readable key used for aggregate click reporting. Other sites include their host. */
export function communicationLinkKey(value: string): string | null {
  const safe = safeLinkUrl(value);
  if (!safe || safe.startsWith("mailto:")) return null;
  try {
    const url = safe.startsWith("/")
      ? new URL(safe, "https://milkandhenny.invalid")
      : new URL(safe);
    const path = `${url.pathname}${url.search}`.replace(/\/$/, "") || "/";
    const own = OWN_HOSTS.has(url.host);
    const key = (own ? path : `${url.host}${path}`)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
    if (own || key.length <= 150) return key.slice(0, 150) || "link";
    return `${key.slice(0, 137)}-${createHash("sha256").update(key).digest("hex").slice(0, 12)}`;
  } catch {
    return null;
  }
}

function unescapeEmailHtml(value: string): string {
  return value
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'");
}

export function inlineHtml(
  value: string,
  trackingLinks?: ReadonlyMap<string, string>,
  linkColour: string = EMAIL_COLOURS.brandy,
): string {
  const escaped = escapeEmailHtml(value);
  const withLinks = replaceMarkdownLinks(escaped, (label, url) => {
    const rawUrl = unescapeEmailHtml(url);
    const safe = safeLinkUrl(rawUrl);
    const key = safe ? communicationLinkKey(safe) : null;
    const tracked = key ? trackingLinks?.get(key) : undefined;
    return safe
      ? `<a href="${escapeEmailHtml(tracked ?? safe)}" style="color:${linkColour};text-decoration:underline;text-underline-offset:3px">${label}</a>`
      : label;
  });
  return withLinks
    .replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(?<!\w)_([^_\n]+)_(?!\w)/g, "<em>$1</em>");
}

function richBodyHtml(
  value: string,
  trackingLinks?: ReadonlyMap<string, string>,
  design?: InvitationDesign,
): string {
  const colour = design ? LOOKS[design].text : undefined;
  const lines = value.replaceAll("\r\n", "\n").replaceAll("\r", "\n").trim().split("\n");
  const blocks: string[] = [];
  let paragraph: string[] = [];
  let list: string[] = [];

  const flushParagraph = () => {
    if (paragraph.length === 0) return;
    if (paragraph.length === 1) {
      const line = paragraph[0].trim();
      const [link] = extractCommunicationLinks(line);
      if (link && line === `[${link.label}](${link.url})`) {
        const safe = safeLinkUrl(link.url);
        if (safe) {
          const key = communicationLinkKey(safe);
          const url = (key && trackingLinks?.get(key)) || safe;
          blocks.push(
            design
              ? `<div style="padding-bottom:18px">${button(LOOKS[design], escapeEmailHtml(link.label), url)}</div>`
              : emailButton(link.label, url, "8px auto 24px"),
          );
          paragraph = [];
          return;
        }
      }
    }
    blocks.push(
      `<p style="margin:0 0 18px;line-height:1.7">${paragraph.map((line) => inlineHtml(line, trackingLinks, colour)).join("<br>")}</p>`,
    );
    paragraph = [];
  };
  const flushList = () => {
    if (list.length === 0) return;
    blocks.push(
      `<ul style="margin:0 0 20px;padding-left:22px;text-align:left">${list.map((item) => `<li style="margin:0 0 8px;padding-left:4px">${inlineHtml(item, trackingLinks, colour)}</li>`).join("")}</ul>`,
    );
    list = [];
  };

  for (const line of lines) {
    if (!line.trim()) {
      flushParagraph();
      flushList();
      continue;
    }
    const listItem = /^(?:[-*+]\s+)(.*)$/.exec(line);
    if (listItem) {
      flushParagraph();
      list.push(listItem[1].trim());
      continue;
    }
    const heading = /^#{1,6}\s+(.+)$/.exec(line);
    if (heading) {
      flushParagraph();
      flushList();
      blocks.push(
        design
          ? `<h2 style="margin:24px 0 10px;font:600 20px/1.25 Georgia,serif">${inlineHtml(heading[1].trim(), trackingLinks, colour)}</h2>`
          : emailSubheading(inlineHtml(heading[1].trim(), trackingLinks)),
      );
      continue;
    }
    paragraph.push(line);
  }
  flushParagraph();
  flushList();
  return blocks.join("");
}

export function plainTextBody(value: string, trackingLinks?: ReadonlyMap<string, string>): string {
  return replaceMarkdownLinks(value, (label, url) => {
    const safe = safeLinkUrl(url);
    const key = safe ? communicationLinkKey(safe) : null;
    const tracked = key ? trackingLinks?.get(key) : undefined;
    return safe && !safe.startsWith("mailto:") ? `${label} (${tracked ?? safe})` : label;
  })
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/^##\s+/gm, "")
    .replace(/^- /gm, "• ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function mediaHtml(
  media: CommunicationMedia[],
  trackingLinks?: ReadonlyMap<string, string>,
): string {
  return media
    .map((item) => {
      const url = safeUrl(item.url);
      if (!url) return "";
      const tracked =
        item.kind === "video" ? trackingLinks?.get(communicationLinkKey(url) ?? "") : undefined;
      const alt = escapeEmailHtml(item.alt || "shared media");
      if (item.kind === "video") {
        const poster = item.posterUrl ? safeUrl(item.posterUrl) : null;
        const image = poster
          ? `<img src="${escapeEmailHtml(poster)}" alt="${alt}" style="display:block;width:100%;height:auto;border:0">`
          : `<span style="display:block;padding:28px 16px;border:1px solid ${EMAIL_COLOURS.band};text-align:center">watch the video →</span>`;
        return `<p style="margin:24px 0"><a href="${escapeEmailHtml(tracked ?? url)}" style="color:${EMAIL_COLOURS.brandy};text-decoration:none">${image}</a></p>`;
      }
      return `<p style="margin:24px 0"><img src="${escapeEmailHtml(url)}" alt="${alt}" style="display:block;width:100%;height:auto;border:0"></p>`;
    })
    .join("");
}

const isKidScene = (item: CommunicationMedia) =>
  item.kind !== "video" && item.url.includes("/media/email/mascots/");

/** Headings, lists and long copy are hard to follow when every line starts somewhere new. */
function readsBetterFromTheLeft(body: string): boolean {
  return /^(?:#{1,6}|[-*+])\s/m.test(body) || body.length > 420;
}

/** The first thing the message says, without the greeting the inbox already implies. */
function inboxPreview(body: string): string | undefined {
  return plainTextBody(body)
    .split("\n")
    .map((line) => line.replace(/\s*\(https?:[^)]*\)/g, "").trim())
    .find((line) => line && !/^hi\b[^,]*,$/i.test(line))
    ?.slice(0, 140);
}

export function renderCommunicationMessage(input: {
  design?: InvitationDesign;
  kind: CommunicationKind;
  subject: string;
  body: string;
  media?: CommunicationMedia[];
  recipientName?: string;
  unsubscribeUrl?: string;
  origin?: string;
  meta?: string;
  context?: CommunicationEmailContext;
  trackingLinks?: ReadonlyMap<string, string>;
}) {
  const origin = input.origin ?? BASE_URL;
  const context = {
    ...input.context,
    recipientName: input.recipientName ?? input.context?.recipientName,
  };
  const subject = replaceTokens(input.subject, context, origin);
  const body = withoutSignoff(replaceTokens(input.body, context, origin));
  const design =
    context.event?.slug === INVITATION_EVENT_SLUG ? (input.design ?? "letter") : undefined;
  const bodyStartsWithGreeting = /^hi\b[^\n,]*,\s*(?:\n|$)/i.test(body.trimStart());
  const greeting =
    input.recipientName && !bodyStartsWithGreeting ? `Hi ${input.recipientName},` : "";
  const paragraphs = richBodyHtml(body, input.trackingLinks, design);
  const contentHtml = [
    greeting ? `<p style="margin:0 0 14px;line-height:1.6">${escapeEmailHtml(greeting)}</p>` : "",
    paragraphs,
  ].join("");
  // The pixel kid stands on the footer. Everything else sits with the words.
  const allMedia = input.media ?? [];
  const kid = design ? undefined : allMedia.find(isKidScene);
  const kidUrl = kid ? safeUrl(kid.url) : null;
  const media = mediaHtml(
    allMedia.filter((item) => item !== kid),
    input.trackingLinks,
  );
  const label =
    input.kind === "newsletter"
      ? "news from milk & henny"
      : input.kind === "event_update"
        ? "event update"
        : input.kind === "pitch_nudge"
          ? "a note about your pitch"
          : input.kind === "feedback"
            ? "a small question from milk & henny"
            : "after school club details";
  const footerLink = input.unsubscribeUrl
    ? { label: "stop marketing emails", url: input.unsubscribeUrl }
    : undefined;
  const rendered = renderEventFrame(
    {
      origin,
      label: design ? (context.event?.title ?? subject) : label,
      title: subject,
      meta: input.kind === "event_service" || input.kind === "feedback" ? undefined : input.meta,
      contentHtml,
      footerLink,
      preheader: inboxPreview(body),
      align: readsBetterFromTheLeft(body) ? "left" : "center",
      mediaHtml: media,
      scene: kid && kidUrl ? { url: kidUrl, alt: kid.alt } : undefined,
    },
    design,
  );
  return {
    subject,
    text: [
      greeting,
      plainTextBody(body, input.trackingLinks),
      "\nAbel",
      ...(input.media?.length ? ["", "Media is included in the HTML version."] : []),
      ...(input.unsubscribeUrl ? ["", `Stop marketing emails: ${input.unsubscribeUrl}`] : []),
      "",
      "— milk & henny · hello@milkandhenny.com",
    ]
      .filter(Boolean)
      .join("\n"),
    html: rendered,
  };
}
