import type { managedInvitation } from "@/features/event-operations/manage-invitation.server";
import { randomInt } from "node:crypto";

import { log } from "@/lib/platform/logger.server";
import { isPaymentsConfigured } from "@/lib/platform/stripe.server";
import { escapeEmailHtml as escapeHtml } from "@/lib/shared/email-design";
import { CONTACT_EMAIL } from "@/lib/shared/config";
import { absoluteUrl } from "@/lib/shared/seo";
import { getTicketByCurrentReference } from "@/features/tickets/store.server";
import cloth from "./pages/cloth.html?raw";
import film from "./pages/film.html?raw";
import letter from "./pages/letter.html?raw";
import player from "./pages/player.html?raw";
import ring from "./pages/ring.html?raw";
import note from "./pages/note.html?raw";
import wall from "./pages/wall.html?raw";
import { cameAsPlusOne, eventForNote, plusOneFor, replyForTicket } from "./store.server";
import { invitationIsOpen, takeoverIsOn } from "./takeover.server";
import {
  firstName,
  INVITATION_DESIGNS,
  INVITATION_EVENT_SLUG,
  INVITATION_PATH,
  isInvitationDesign,
  savedDesign,
  MAX_NOTE,
  type InvitationDesign,
  type InvitationSignature,
} from "./types";
import { whatsappGroupUrl } from "./whatsapp.server";

const PAGES: Record<InvitationDesign, string> = { letter, film, player, ring, cloth };

/** Remembers which of the five someone was dealt, so coming back is the same invitation. */
const DESIGN_COOKIE = "mh-invitation";
const DESIGN_COOKIE_SECONDS = 60 * 60 * 24 * 60;

type Guest = {
  name: string;
  ticket: string;
  signature: InvitationSignature;
  plusOne: string | null;
  /** They came as a +1 themselves, so they aren't offered one. */
  noPlusOne: boolean;
  whatsapp?: string;
};

type Managed = NonNullable<Awaited<ReturnType<typeof managedInvitation>>>;
type InvitationConfig = {
  path: string;
  managed?: Managed;
  design: InvitationDesign;
  presents: boolean;
  /** Present when a guest returns from their email: they go straight to the dancing. */
  guest?: Guest;
};

function cookie(request: Request, name: string): string | undefined {
  for (const part of request.headers.get("cookie")?.split(";") ?? []) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) return value.join("=");
  }
  return undefined;
}

/** JSON that can sit inside a script element without being able to close it. */
const inlineJson = (value: unknown) => JSON.stringify(value).replace(/</g, "\\u003c");

function fill(page: string, values: Record<string, string>): string {
  // A function replacement, so "$&" in a value is never treated as a pattern.
  return page.replace(/\{\{([a-z]+)\}\}/g, (whole, key: string) => values[key] ?? whole);
}

function head(): string {
  const title = "We go again";
  const description = "Friday 22 January (date might change), London. Wear something shiny.";
  const image = absoluteUrl(`/og/shiny-shokoto.jpg?v=${encodeURIComponent(__BUILD_ID__)}`);
  return [
    `<title>${title} — Milk &amp; Henny</title>`,
    `<meta name="description" content="${description}">`,
    `<link rel="icon" href="/favicon.ico">`,
    `<meta property="og:type" content="website">`,
    `<meta property="og:title" content="${title}">`,
    `<meta property="og:description" content="${description}">`,
    `<meta property="og:url" content="${escapeHtml(absoluteUrl(INVITATION_PATH))}">`,
    `<meta property="og:image" content="${escapeHtml(image)}">`,
    `<meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">`,
    `<meta name="twitter:card" content="summary_large_image">`,
  ].join("\n");
}

const NOSCRIPT = `<noscript><p style="position:relative;z-index:99;margin:0;padding:24px;background:#120d0a;color:#fff;font:18px/1.5 monospace">Shiny Shokoto. Friday 22 January (date might change), London. <a style="color:inherit" href="mailto:${CONTACT_EMAIL}">Email me</a> or <a style="color:inherit" href="/?site=1">go to the site</a>.</p></noscript>`;

const html = (body: string, headers: Record<string, string> = {}) =>
  new Response(body, {
    headers: {
      "Cache-Control": "private, no-store",
      "Content-Type": "text/html; charset=utf-8",
      Vary: "Cookie",
      ...headers,
    },
  });

async function readGuest(reference: string) {
  const ticket = await getTicketByCurrentReference(reference);
  if (!ticket || ticket.eventSlug !== INVITATION_EVENT_SLUG || ticket.status !== "valid") {
    return null;
  }
  const reply = await replyForTicket(ticket.id);
  if (!reply) return null;
  const guest: Guest = {
    name: firstName(ticket.holderName),
    ticket: ticket.accessReference ?? ticket.id,
    signature: reply.signature,
    plusOne: await plusOneFor(ticket.id),
    noPlusOne: await cameAsPlusOne(ticket.id),
    whatsapp: whatsappGroupUrl(),
  };
  return { design: reply.design, guest };
}

/** One invitation, ready to play. Null while there is nothing to invite anyone to. */
export async function invitationDocument(
  request: Request,
  managed?: Managed,
): Promise<Response | null> {
  if (!(await invitationIsOpen())) return null;
  const url = new URL(request.url);
  const reference = managed ? managed.entry.ticket : url.searchParams.get("ticket");
  const returning = reference ? await readGuest(reference) : null;
  if (managed?.entry.ticket && !returning) return null;
  const asked = url.searchParams.get("design");
  const dealt = cookie(request, DESIGN_COOKIE);
  const stored = managed?.entry.design ?? returning?.design;
  const design =
    stored !== undefined
      ? savedDesign(stored)
      : ([asked, dealt].find(isInvitationDesign) ??
        INVITATION_DESIGNS[randomInt(INVITATION_DESIGNS.length)]);

  const config: InvitationConfig = {
    path: INVITATION_PATH,
    design,
    presents: isPaymentsConfigured(),
    managed,
    ...(returning
      ? { guest: returning.guest }
      : managed
        ? {
            guest: {
              name: firstName(managed.entry.name),
              signature: managed.entry.signature,
              ticket: "",
              plusOne: null,
              noPlusOne: true,
              whatsapp: whatsappGroupUrl(),
            },
          }
        : {}),
  };
  const page = fill(PAGES[design], {
    head: head(),
    config: `<script type="application/json" id="invitation">${inlineJson(config)}</script>`,
    noscript: NOSCRIPT,
    v: encodeURIComponent(__BUILD_ID__),
  });
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  // `?design=` is a look at one of them, not the one this person was dealt.
  if (asked || returning || managed) return html(page, { "Referrer-Policy": "no-referrer" });
  return html(page, {
    "Set-Cookie": `${DESIGN_COOKIE}=${design}; Path=/; Max-Age=${DESIGN_COOKIE_SECONDS}; HttpOnly; SameSite=Lax${secure}`,
  });
}

/**
 * The invitation in place of the homepage, or null for the ordinary one.
 * Everyone gets it, every time: one early tap on a way past used to hide it for a week.
 * `/?site=1` is still the ordinary homepage.
 * Any fault here falls through: a broken invitation must not take the site down.
 */
export async function homepageTakeover(request: Request): Promise<Response | null> {
  try {
    // Link previews ask for anything at all, and should show the party too.
    if (!/text\/html|\*\/\*/.test(request.headers.get("accept") ?? "*/*")) return null;
    if (new URL(request.url).searchParams.has("site")) return null;
    if (!(await takeoverIsOn())) return null;
    return await invitationDocument(request);
  } catch (error) {
    log.error("invitation.takeover", "Falling back to the homepage", {}, error);
    return null;
  }
}

/** Where a phone in the room sends something to the screen. */
export async function noteDocument(token: string): Promise<Response> {
  const open = (await eventForNote(token)) !== null;
  const page = fill(note, {
    v: encodeURIComponent(__BUILD_ID__),
    title: open ? "Say something." : "The screen's closed.",
    state: open ? "" : "hidden",
    max: String(MAX_NOTE),
  });
  return html(page, { "Referrer-Policy": "no-referrer" });
}

/** The signature wall. The token stays in the address; the page reads it from there. */
export function wallDocument(): Response {
  return html(fill(wall, { v: encodeURIComponent(__BUILD_ID__) }));
}
