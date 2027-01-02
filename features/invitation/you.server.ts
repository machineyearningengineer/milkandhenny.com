import { getAttendeeSessionForRequest } from "@/features/attendee-access/session.server";
import { attendeeSignInHref } from "@/features/attendee-access/types";
import { mapSearchQuery, mapSearchUrl } from "@/features/events/maps";
import { getEvent } from "@/features/events/store.server";
import { isPubliclyVisible, type EventRecord } from "@/features/events/types";
import { isPaymentsConfigured } from "@/lib/platform/stripe.server";
import { log } from "@/lib/platform/logger.server";
import { query, queryOne } from "@/lib/platform/postgres.server";
import { maskEmailRecipient } from "@/lib/platform/email-outbox.server";
import { escapeEmailHtml as escapeHtml } from "@/lib/shared/email-design";
import you from "./pages/you.html?raw";
import { LOOKS, SERIF } from "./email-frame.server";
import { invitationDateLine, SHARE_PHOTOS } from "./email.server";
import { createReturnToken, idFromReturnToken } from "./fix-token.server";
import { cookie, DESIGN_COOKIE, fill, html } from "./page.server";
import { HOSTS } from "./plus-one-link.server";
import { notePath, plusOnesLeft, readApproval } from "./store.server";
import { invitationIsOpen, partyStage } from "./takeover.server";
import {
  DANCE_PATH,
  firstName,
  INVITATION_EVENT_SLUG,
  INVITATION_PATH,
  isInvitationDesign,
  MANAGE_PATH,
  PRESENT_PATH,
  savedDesign,
  type InvitationDesign,
  type InvitationSignature,
} from "./types";
import { hostChatUrl, messageHostUrl, whatsappGroupUrl } from "./whatsapp.server";
import {
  changePlusOneStage,
  detailsStages,
  doorCode,
  line,
  plusOneStage,
  ticketStage,
  type InvitedPlusOne,
} from "./you-stages.server";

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
  phone: string | null;
  instagram: string | null;
  signature: InvitationSignature;
  /** Null while they wait for a yes. */
  ticket: string | null;
  ticket_id: string | null;
  arrived: boolean;
};

/** Everyone who is waiting or in, with the people who have already walked through the door. */
const YOU = `
select r.id::text, t.holder_name as name, lower(t.email) as email, r.design, r.phone,
       r.instagram, r.signature,
       coalesce(t.access_reference, t.id) as ticket, t.id as ticket_id,
       t.redeemed_at is not null as arrived
  from invitation_replies r join tickets t on t.id = r.ticket_id
 where r.event_slug = $1 and t.event_slug = $1 and t.status = 'valid' and t.kind = 'free'
union all
select id::text, name, email, design, phone, instagram, signature, null, null, false
  from invitation_requests where event_slug = $1 and status = 'waiting'`;

async function guestsByEmail(emails: string[]): Promise<You[]> {
  if (!emails.length) return [];
  return query<You>(
    `select * from (${YOU}) you where email = any($2::text[]) order by ticket is null, id`,
    [INVITATION_EVENT_SLUG, emails],
  );
}

export async function verifiedEmails(personId: string): Promise<string[]> {
  const rows = await query<{ email: string }>(
    `select lower(email_address) as email from event_person_identifiers
      where person_id = $1 and kind = 'email' and verified_at is not null
        and historical_until is null and email_address is not null
      order by verified_at desc`,
    [personId],
  );
  return rows.map((row) => row.email);
}

async function signedInGuests(
  request: Request,
): Promise<{ guests: You[]; emails: string[] } | null> {
  const session = await getAttendeeSessionForRequest(request);
  if (!session?.personId || session.pendingMfa) return null;
  const emails = await verifiedEmails(session.personId);
  return { guests: await guestsByEmail(emails), emails };
}

export async function signedInGuest(request: Request, id: string | null): Promise<You | null> {
  const mine = await signedInGuests(request);
  return mine?.guests.find((guest) => !id || guest.id === id) ?? null;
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

type PlusOne = {
  name: string;
  standing: string;
  /** Set until they answer, or once they can't make it, which is when they can be changed. */
  invited?: InvitedPlusOne;
};

async function plusOnes(hostId: string): Promise<PlusOne[]> {
  const rows = await query<{
    guest_name: string;
    guest_email: string;
    relation: string | null;
    is_in: boolean;
    status: string | null;
  }>(
    `select p.guest_name, p.guest_email, p.relation,
            exists (select 1 from tickets t where t.event_slug = mine.event_slug
                       and t.status = 'valid' and lower(t.email) = p.guest_email) as is_in,
            (select q.status from invitation_requests q
              where q.event_slug = mine.event_slug and q.email = p.guest_email) as status
       from invitation_plus_ones p join ${HOSTS} mine on mine.id = p.host_id
      where p.host_id = $1 order by p.created_at`,
    [hostId],
  );
  return rows.map((row) => ({
    name: firstName(row.guest_name),
    standing: row.is_in
      ? "in"
      : row.status === "waiting"
        ? "Pending approval"
        : row.status === "out"
          ? "not this time"
          : row.status === "withdrawn"
            ? "can't make it"
            : "hasn't RSVP'd yet",
    invited:
      row.is_in || (row.status && row.status !== "withdrawn")
        ? undefined
        : { name: row.guest_name, email: row.guest_email, relation: row.relation ?? "" },
  }));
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
    const signedIn = mine?.guests.find((guest) => !wanted || guest.id === wanted) ?? null;
    const guest = signedIn ?? (await guestOnThisPhone(request));
    if (!guest) return null;
    const event = await getEvent(INVITATION_EVENT_SLUG);
    if (!event || !isPubliclyVisible(event) || event.status === "cancelled") return null;
    const stage = partyStage(event);
    if (stage === "after" && !guest.ticket) return null;
    const others = signedIn ? (mine?.guests ?? []).filter((other) => other !== guest) : [];
    return html(await page(guest, event, stage, signedIn && mine ? mine.emails : null, others), {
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
  /** What opens in place, from `you-stages.server.ts`. */
  stages?: string;
  foot: string;
};

/** Fetches the next page as a finger lands on its link, in browsers that can. They only read. */
/** The dancing's own first frame, so it starts without a jump. scripts/dance-stills.mjs takes them. */
function still(design: InvitationDesign): string {
  const src = (shape: string) => `/invitation/dance-${design}-${shape}-v1.webp`;
  return `<picture><source media="(max-aspect-ratio: 3/5)" srcset="${src("tall")}"><img src="${src("wide")}" alt=""></picture>`;
}

const AHEAD = `<script type="speculationrules">${JSON.stringify({
  prefetch: [
    {
      where: {
        and: [
          { href_matches: ["/ticket/*", "/songs", "/my", "/present*", "/access?*"] },
          { not: { selector_matches: "[download],[target=_blank]" } },
        ],
      },
      eagerness: "moderate",
    },
  ],
})}</script>`;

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
      ? `<div class="picture" data-dance="${DANCE_PATH}?design=${design}&amp;v=${encodeURIComponent(__BUILD_ID__)}">${still(design)}</div>`
      : "",
    stages: parts.stages ?? "",
    ahead: AHEAD,
    foot: parts.foot,
  });
}

const dealtDesign = (request: Request): InvitationDesign => {
  const dealt = cookie(request, DESIGN_COOKIE);
  return isInvitationDesign(dealt) ? dealt : "cloth";
};

/** What every link to the invitation says once the party is off. Null while it's on. */
export async function cancelledDocument(request: Request): Promise<Response | null> {
  const event = await getEvent(INVITATION_EVENT_SLUG);
  if (event?.status !== "cancelled") return null;
  return html(
    draw(dealtDesign(request), {
      title: "The party's off.",
      words: `${event.title} isn't happening. Sorry.`,
      action: "",
      lines: [],
      picture: false,
      foot: `<a href="/">milk &amp; henny</a>`,
    }),
  );
}

/** Somebody I said no to, or who couldn't make it, once they've proved the email is theirs. */
async function offTheList(emails: string[]) {
  return queryOne<{ id: string; name: string; design: InvitationDesign; withdrawn: boolean }>(
    `select id, name, design, status = 'withdrawn' as withdrawn from invitation_requests
      where event_slug = $1 and status in ('out', 'withdrawn') and email = any($2::text[])
      order by withdrawn desc, id limit 1`,
    [INVITATION_EVENT_SLUG, emails],
  );
}

/** Signed in, but not on the list: they couldn't make it, I said no, or they used another email. */
export async function noRsvpDocument(request: Request, personId: string): Promise<Response> {
  const emails = await verifiedEmails(personId);
  const [mine] = emails;
  const no = await offTheList(emails);
  if (no?.withdrawn)
    return html(
      draw(savedDesign(no.design), {
        title: `Can you make it now, ${firstName(no.name)}?`,
        words: `You're off the list for now. I can put you back ${(await readApproval(INVITATION_EVENT_SLUG)) ? "in the queue" : "on"}.`,
        action: `<form data-send="return" data-id="${escapeHtml(no.id)}"><button class="main">Put me back</button><p class="said" role="alert"></p></form>`,
        lines: [],
        picture: true,
        foot: `<a href="/my">My account</a>`,
      }),
      { "Referrer-Policy": "no-referrer" },
    );
  if (no) {
    const chat = hostChatUrl(`Hi, it's ${no.name}. About your birthday: `);
    return html(
      draw(savedDesign(no.design), {
        title: `I can't fit you in, ${firstName(no.name)}.`,
        words: "The room only holds so many, and I've run out of it.",
        action: "",
        lines: [chat ? line("Think I've got this wrong?", "Message me", chat) : ""],
        picture: false,
        foot: `<a href="/my">My account</a>`,
      }),
      { "Referrer-Policy": "no-referrer" },
    );
  }
  return html(
    draw(dealtDesign(request), {
      title: "I can't find your RSVP.",
      words: mine
        ? `There's no RSVP under ${maskEmailRecipient(mine)}. Did you use another email?`
        : "There's no RSVP under the email you signed in with. Did you use another one?",
      action: main("Try another email", attendeeSignInHref(MANAGE_PATH)),
      lines: [line("Haven't RSVP'd yet?", "Do it now", INVITATION_PATH)],
      picture: true,
      foot: `<a href="/my">My account</a>`,
    }),
    { "Referrer-Policy": "no-referrer" },
  );
}

async function page(
  guest: You,
  event: EventRecord,
  stage: ReturnType<typeof partyStage>,
  /** Every address they've proved is theirs, or null when only the phone is known. */
  emails: string[] | null,
  others: You[],
): Promise<string> {
  const signedIn = emails !== null;
  const design = savedDesign(guest.design);
  const name = firstName(guest.name);
  const signIn = attendeeSignInHref(MANAGE_PATH);
  const own = (extra: string) => `${MANAGE_PATH}&entry=${guest.id}${extra}`;
  const ticketPath = guest.ticket ? `/ticket/${encodeURIComponent(guest.ticket)}` : "";
  const ticket = signedIn ? ticketPath : signIn;
  const whatsapp = whatsappGroupUrl();
  const address = mapSearchQuery({ address: event.address, venueName: event.venueName });
  const date = invitationDateLine(event, true);
  const again = !signedIn
    ? `${INVITATION_PATH}?play=1`
    : guest.ticket
      ? `${INVITATION_PATH}?ticket=${encodeURIComponent(guest.ticket)}`
      : own("&play=1");
  // Checked in, or all over: there is nothing left to change.
  const open = await invitationIsOpen();
  const editable = signedIn && open && !guest.arrived && stage !== "after";
  const stages: string[] = [];
  const replay = open ? line("Your invitation", "Play it again", again) : "";
  let title: string;
  let words = "";
  let action = "";
  let lines: string[] = [];

  // Who they're bringing is their business, so it waits for the sign-in.
  const host = guest.ticket_id ?? guest.id;
  const bringing = signedIn ? await plusOnes(host) : [];
  const change = (index: number) => `change-plus-one-${index + 1}`;
  const plus = bringing.map((one, index) =>
    line(
      `Your +1: ${one.name}`,
      one.invited && stage === "before"
        ? `${one.standing === "can't make it" ? "Can't make it" : "Not answered"}. Change`
        : one.standing,
      one.invited && stage === "before" ? `#${change(index)}` : undefined,
    ),
  );
  if (signedIn && stage === "before") {
    if ((await plusOnesLeft(host)).left > 0) {
      stages.push(plusOneStage(guest.ticket, guest.id));
      plus.push(line(plus.length ? "Another +1" : "Your +1", "Add them", "#plus-one"));
    }
    bringing.forEach((one, index) => {
      if (one.invited) stages.push(changePlusOneStage(change(index), guest.id, one.invited));
    });
  }

  if (!guest.ticket) {
    title = `I've got you down, ${name}.`;
    words = "I'll let you know when I accept your RSVP.";
    if (whatsapp) action = main("Join the WhatsApp", whatsapp);
    const message = guest.instagram ? undefined : messageHostUrl(guest.name);
    // Without a sign-in there's nothing else here to send them to it.
    if (!signedIn && stage === "before" && (await plusOnesLeft(host)).allowed > 0)
      plus.push(line("Your +1", "Add or change", signIn));
    lines = [
      ...plus,
      message ? line("Will I know who you are?", "Message me", message) : "",
      replay,
    ];
  } else {
    const group = whatsapp ? line("WhatsApp", "Join", whatsapp) : "";
    if (stage === "tonight") {
      title = guest.arrived ? `You're here, ${name}.` : `It's tonight, ${name}.`;
      if (guest.arrived) {
        words = "Go and dance.";
        // Only once they're in, so nobody writes on the screen from home.
        const note = await notePath(event.slug);
        if (note) action = main("Put a note on the big screen", note);
      } else if (signedIn) {
        action = doorCode(guest.ticket);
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
      words = guest.arrived ? SHARE_PHOTOS : "Have a look at what you missed.";
      action = main("See the photos", ticket);
      lines = [
        ...(signedIn
          ? [
              `<li><button type="button" id="next"><span>The next one</span><em>Invite me</em></button></li>`,
            ]
          : []),
        replay,
      ];
    } else {
      title = `You're in, ${name}.`;
      words = date;
      action = main("Show my ticket", signedIn ? "#ticket" : ticket);
      if (signedIn) stages.push(ticketStage(guest.ticket, guest.name, event));
      lines = [
        ...plus,
        group,
        line("Songs", "Request one", "/songs"),
        isPaymentsConfigured()
          ? line("Get me a present", "Go on then", `${PRESENT_PATH}?design=${design}`)
          : "",
        replay,
      ];
    }
  }

  if (editable) stages.push(detailsStages(guest, emails ?? []));
  return draw(design, {
    title,
    words,
    action,
    lines,
    picture: stage !== "tonight" || guest.arrived,
    stages: stages.join(""),
    foot: signedIn
      ? [
          editable ? `<a href="#details">My details</a>` : "",
          ...others.map(
            (other) =>
              `<a href="${escapeHtml(`${MANAGE_PATH}&entry=${other.id}`)}">Switch to ${escapeHtml(firstName(other.name))}</a>`,
          ),
          `<a href="/my">My account</a>`,
        ].join("")
      : `<a href="${escapeHtml(signIn)}">Sign in</a><a id="notme" href="${INVITATION_PATH}?new=1">Not ${escapeHtml(name)}?</a>`,
  });
}
