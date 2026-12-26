import { getAttendeeSessionForRequest } from "@/features/attendee-access/session.server";
import { attendeeSignInHref } from "@/features/attendee-access/types";
import { mapSearchQuery, mapSearchUrl } from "@/features/events/maps";
import { ticketIcsPath } from "@/features/events/routes";
import { getEvent } from "@/features/events/store.server";
import { isPubliclyVisible, type EventRecord } from "@/features/events/types";
import { buildTicketQrPayload } from "@/features/tickets/qr.server";
import { isPaymentsConfigured } from "@/lib/platform/stripe.server";
import { log } from "@/lib/platform/logger.server";
import { query, queryOne } from "@/lib/platform/postgres.server";
import { maskEmailRecipient } from "@/lib/platform/email-outbox.server";
import { escapeEmailHtml as escapeHtml } from "@/lib/shared/email-design";
import { qrArtSvg } from "@/lib/shared/qr-art";
import you from "./pages/you.html?raw";
import { LOOKS, SERIF } from "./email-frame.server";
import { invitationDateLine } from "./email.server";
import { createReturnToken, idFromReturnToken } from "./fix-token.server";
import { cookie, DESIGN_COOKIE, fill, html } from "./page.server";
import { plusOnesLeft } from "./store.server";
import { invitationIsOpen, partyStage } from "./takeover.server";
import {
  firstName,
  INVITATION_EVENT_SLUG,
  INVITATION_PATH,
  isInvitationDesign,
  MANAGE_PATH,
  PRESENT_PATH,
  savedDesign,
  type InvitationDesign,
} from "./types";
import { messageHostUrl, whatsappGroupUrl } from "./whatsapp.server";

/** The phone somebody answered on. See createReturnToken for how little it unlocks. */
const PHONE_COOKIE = "mh-rsvp";
const PHONE_COOKIE_SECONDS = 60 * 60 * 24 * 60;

function phoneCookie(value: string, seconds: number): Record<string, string> {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return {
    "Set-Cookie": `${PHONE_COOKIE}=${value}; Path=/; Max-Age=${seconds}; HttpOnly; SameSite=Lax${secure}`,
  };
}

export function rememberPhone(id: string): Record<string, string> {
  const token = createReturnToken(id);
  return token ? phoneCookie(token, PHONE_COOKIE_SECONDS) : {};
}

type You = {
  id: string;
  name: string;
  email: string;
  design: InvitationDesign;
  instagram: string | null;
  /** Null while they wait for a yes. */
  ticket: string | null;
  ticket_id: string | null;
  arrived: boolean;
};

/** Everyone who is waiting or in, with the people who have already walked through the door. */
const YOU = `
select r.id::text, t.holder_name as name, lower(t.email) as email, r.design, r.instagram,
       coalesce(t.access_reference, t.id) as ticket, t.id as ticket_id,
       t.redeemed_at is not null as arrived
  from invitation_replies r join tickets t on t.id = r.ticket_id
 where r.event_slug = $1 and t.event_slug = $1 and t.status = 'valid' and t.kind = 'free'
union all
select id::text, name, email, design, instagram, null, null, false
  from invitation_requests where event_slug = $1 and status = 'waiting'`;

async function guestsByEmail(emails: string[]): Promise<You[]> {
  if (!emails.length) return [];
  return query<You>(
    `select * from (${YOU}) you where email = any($2::text[]) order by ticket is null, id`,
    [INVITATION_EVENT_SLUG, emails],
  );
}

async function verifiedEmails(personId: string): Promise<string[]> {
  const rows = await query<{ email: string }>(
    `select lower(email_address) as email from event_person_identifiers
      where person_id = $1 and kind = 'email' and verified_at is not null
        and historical_until is null and email_address is not null
      order by verified_at desc`,
    [personId],
  );
  return rows.map((row) => row.email);
}

async function signedInGuests(request: Request): Promise<You[] | null> {
  const session = await getAttendeeSessionForRequest(request);
  if (!session?.personId || session.pendingMfa) return null;
  return guestsByEmail(await verifiedEmails(session.personId));
}

export async function signedInGuest(request: Request, id: string | null): Promise<You | null> {
  const guests = await signedInGuests(request);
  return guests?.find((guest) => !id || guest.id === id) ?? null;
}

async function guestOnThisPhone(request: Request): Promise<You | null> {
  const id = idFromReturnToken(cookie(request, PHONE_COOKIE));
  if (!id) return null;
  const answered = await queryOne<{ email: string }>(
    `select email from invitation_requests where event_slug = $1 and id::text = $2 and status <> 'out'
     union all
     select lower(email) from tickets
      where event_slug = $1 and coalesce(access_reference, id) = $2 and email is not null
     limit 1`,
    [INVITATION_EVENT_SLUG, id],
  );
  return answered ? ((await guestsByEmail([answered.email]))[0] ?? null) : null;
}

type PlusOne = { name: string; standing: string };

async function plusOnes(ticketId: string): Promise<PlusOne[]> {
  const rows = await query<{ guest_name: string; is_in: boolean; status: string | null }>(
    `select p.guest_name,
            exists (select 1 from tickets t where t.event_slug = mine.event_slug
                       and t.status = 'valid' and lower(t.email) = p.guest_email) as is_in,
            (select q.status from invitation_requests q
              where q.event_slug = mine.event_slug and q.email = p.guest_email) as status
       from invitation_plus_ones p join tickets mine on mine.id = p.ticket_id
      where p.ticket_id = $1 order by p.created_at`,
    [ticketId],
  );
  return rows.map((row) => ({
    name: firstName(row.guest_name),
    standing: row.is_in
      ? "in"
      : row.status === "waiting"
        ? "waiting for a yes"
        : row.status === "out"
          ? "not this time"
          : "hasn't RSVP'd yet",
  }));
}

/** A row under the button. Without a link it only says how something stands. */
function line(label: string, action: string, href?: string): string {
  const away = href?.startsWith("https:") ? ' target="_blank" rel="noopener"' : "";
  return `<li><span>${escapeHtml(label)}</span>${
    href
      ? `<a href="${escapeHtml(href)}"${away} aria-label="${escapeHtml(`${label}: ${action}`)}">${escapeHtml(action)}</a>`
      : `<em>${escapeHtml(action)}</em>`
  }</li>`;
}

const main = (label: string, href: string) => {
  const away = href.startsWith("https:") ? ' target="_blank" rel="noopener"' : "";
  return `<a class="main" href="${escapeHtml(href)}"${away}>${escapeHtml(label)}</a>`;
};

/** Addresses that are asking for the invitation itself, whoever is holding the phone. */
const FOR_THE_INVITATION = ["design", "ticket", "to", "play", "withdrawn"];

/**
 * Where somebody who has already RSVP'd lands: how they stand, and the one thing to do about it.
 * Null when we don't know them, and they get the invitation.
 */
export async function youDocument(request: Request): Promise<Response | null> {
  try {
    const params = new URL(request.url).searchParams;
    if (FOR_THE_INVITATION.some((name) => params.has(name))) return null;
    // "Not Ada?" hands the phone back, and this visit starts afresh.
    if (params.has("new"))
      return new Response(null, {
        status: 302,
        headers: {
          Location: INVITATION_PATH,
          "Cache-Control": "private, no-store",
          ...phoneCookie("", 0),
        },
      });
    const mine = await signedInGuests(request);
    const wanted = params.get("entry");
    const signedIn = mine?.find((guest) => !wanted || guest.id === wanted) ?? null;
    const guest = signedIn ?? (await guestOnThisPhone(request));
    if (!guest) return null;
    const event = await getEvent(INVITATION_EVENT_SLUG);
    if (!event || !isPubliclyVisible(event) || event.status === "cancelled") return null;
    const stage = partyStage(event);
    if (stage === "after" && !guest.ticket) return null;
    const others = signedIn ? (mine ?? []).filter((other) => other !== guest) : [];
    return html(await page(guest, event, stage, Boolean(signedIn), others), {
      "Referrer-Policy": "no-referrer",
    });
  } catch (error) {
    // They can still reach everything from their email, so never let this take the invitation down.
    log.error("invitation.you", "Showing the invitation instead", {}, error);
    return null;
  }
}

type Parts = {
  title: string;
  words: string;
  /** Ready-made markup, from `main` and `line`. */
  action: string;
  lines: string[];
  picture: boolean;
  details: string;
  foot: string;
};

function draw(design: InvitationDesign, parts: Parts): string {
  const look = LOOKS[design];
  return fill(you, {
    v: encodeURIComponent(__BUILD_ID__),
    design,
    colours: `--page:${look.page};--text:${look.text};--quiet:${look.quiet};--button:${look.button};--label:${look.buttonText}`,
    font: look.font === SERIF ? "serif" : "mono",
    title: escapeHtml(parts.title),
    words: parts.words ? `<p>${escapeHtml(parts.words)}</p>` : "",
    action: parts.action,
    lines: parts.lines.join(""),
    picture: parts.picture
      ? `<img src="/media/email/shiny-shokoto/${design}.jpg" alt="" width="1000" height="600">`
      : "",
    details: parts.details,
    foot: parts.foot,
  });
}

/** Signed in, but with an email that hasn't RSVP'd. Nearly always they used another one. */
export async function noRsvpDocument(request: Request, personId: string): Promise<Response> {
  const [mine] = await verifiedEmails(personId);
  const dealt = cookie(request, DESIGN_COOKIE);
  return html(
    draw(isInvitationDesign(dealt) ? dealt : "cloth", {
      title: "I can't find your RSVP.",
      words: mine
        ? `You're signed in with ${maskEmailRecipient(mine)}, and that one hasn't RSVP'd.`
        : "The email you're signed in with hasn't RSVP'd.",
      action: main("Try another email", attendeeSignInHref(MANAGE_PATH)),
      lines: [line("Haven't RSVP'd yet?", "Do it now", INVITATION_PATH)],
      picture: true,
      details: "",
      foot: `<a href="/my">My account</a>`,
    }),
    { "Referrer-Policy": "no-referrer" },
  );
}

async function page(
  guest: You,
  event: EventRecord,
  stage: ReturnType<typeof partyStage>,
  signedIn: boolean,
  others: You[],
): Promise<string> {
  const design = savedDesign(guest.design);
  const name = firstName(guest.name);
  const signIn = attendeeSignInHref(MANAGE_PATH);
  const own = (extra: string) => `${MANAGE_PATH}&entry=${guest.id}${extra}`;
  const ticketPath = guest.ticket ? `/ticket/${encodeURIComponent(guest.ticket)}` : "";
  const ticket = signedIn ? ticketPath : signIn;
  const whatsapp = whatsappGroupUrl();
  const address = mapSearchQuery({ address: event.address, venueName: event.venueName });
  const date = invitationDateLine(event);
  const again = !signedIn
    ? `${INVITATION_PATH}?play=1`
    : guest.ticket
      ? `${INVITATION_PATH}?ticket=${encodeURIComponent(guest.ticket)}`
      : own("&play=1");
  const replay = (await invitationIsOpen()) ? line("Your invitation", "Play it again", again) : "";
  let title: string;
  let words = "";
  let action = "";
  let lines: string[] = [];

  if (!guest.ticket) {
    title = `I've got you down, ${name}.`;
    words = "I'll let you know when I accept your RSVP.";
    if (whatsapp) action = main("Join the WhatsApp", whatsapp);
    const message = guest.instagram ? undefined : messageHostUrl(guest.name);
    lines = [message ? line("Will I know who you are?", "Message me", message) : "", replay];
  } else {
    // Who they're bringing is their business, so it waits for the sign-in.
    const bringing = signedIn && guest.ticket_id ? await plusOnes(guest.ticket_id) : [];
    const plus = bringing.map((one) => line(`Your +1: ${one.name}`, one.standing));
    const group = whatsapp ? line("WhatsApp", "Join", whatsapp) : "";
    if (stage === "tonight") {
      title = guest.arrived ? `You're here, ${name}.` : `It's tonight, ${name}.`;
      if (guest.arrived) words = "Go and dance.";
      else if (signedIn) {
        action = `<div class="qr" role="img" aria-label="Your code for the door">${qrArtSvg(buildTicketQrPayload(guest.ticket))}</div><p class="show">Show this at the door</p>`;
      } else {
        words = "One shiny piece, and be ready to dance.";
        action = main("Show my ticket", ticket);
      }
      lines = [
        // The address stays off a phone that hasn't signed in.
        signedIn && address
          ? line(event.venueName || "Where", "Directions", mapSearchUrl("google", address))
          : "",
        ...plus,
        group,
      ];
    } else if (stage === "after") {
      title = guest.arrived ? `You actually danced, ${name}.` : `I missed you, ${name}.`;
      words = guest.arrived
        ? "The photos are with your ticket. Put yours in too, even the bad ones."
        : "The photos are with your ticket, so you can see what you missed.";
      action = main("See the photos", ticket);
      lines = [
        ...(signedIn
          ? [
              `<li><span>The next one</span><button type="button" id="next" aria-label="The next one: invite me">Invite me</button></li>`,
            ]
          : []),
        replay,
      ];
    } else {
      title = `You're in, ${name}.`;
      words = date;
      action = main("Show my ticket", ticket);
      const { left } =
        signedIn && guest.ticket_id ? await plusOnesLeft(guest.ticket_id) : { left: 0 };
      lines = [
        ...plus,
        left > 0
          ? line(
              plus.length ? "Another +1" : "Your +1",
              "Add them",
              `${INVITATION_PATH}?ticket=${encodeURIComponent(guest.ticket)}&bring=1`,
            )
          : "",
        group,
        line("Songs", "Request one", "/songs"),
        signedIn ? line("Calendar", "Save the date", ticketIcsPath(guest.ticket)) : "",
        isPaymentsConfigured() ? line("Get me a present", "Go on then", PRESENT_PATH) : "",
        replay,
      ];
    }
  }

  // Checked in, or all over: there is nothing left to change.
  const fixed = guest.arrived || stage === "after";
  return draw(design, {
    title,
    words,
    action,
    lines,
    picture: stage !== "tonight" || guest.arrived,
    details: fixed
      ? ""
      : `<a href="${escapeHtml(signedIn ? own("&edit=1") : signIn)}">${signedIn ? "My details" : "Sign in"}</a>`,
    foot: signedIn
      ? [
          ...others.map(
            (other) =>
              `<a href="${escapeHtml(`${MANAGE_PATH}&entry=${other.id}`)}">Switch to ${escapeHtml(firstName(other.name))}</a>`,
          ),
          `<a href="/my">My account</a>`,
        ].join("")
      : `<a id="notme" href="${INVITATION_PATH}?new=1">Not ${escapeHtml(name)}?</a>`,
  });
}
