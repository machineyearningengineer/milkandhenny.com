import { mapSearchQuery, mapSearchUrl } from "@/features/events/maps";
import { ticketIcsPath } from "@/features/events/routes";
import type { EventRecord } from "@/features/events/types";
import { buildTicketQrPayload } from "@/features/tickets/qr.server";
import { escapeEmailHtml as escapeHtml } from "@/lib/shared/email-design";
import { qrArtSvg } from "@/lib/shared/qr-art";
import { invitationDateLine } from "./email.server";
import { hostChatUrl } from "./whatsapp.server";
import { MAX_RELATION, type InvitationSignature } from "./types";

/**
 * What opens in place on a guest's own page. Each is one full screen with one way back, never a box
 * over the page, and is only ever sent to somebody signed in. `you.js` moves between them.
 */

const stage = (id: string, title: string, inside: string, back = "") =>
  `<section id="${id}"${back && ` data-back="${escapeHtml(back)}"`} hidden><h1 tabindex="-1">${escapeHtml(title)}</h1>${inside}</section>`;

/** A row under the button. The whole row is the link; without one it only says how something stands. */
export function line(label: string, action: string, href?: string): string {
  const inside = `<span>${escapeHtml(label)}</span><em>${escapeHtml(action)}</em>`;
  if (!href) return `<li>${inside}</li>`;
  const away = href.startsWith("https:") ? ' target="_blank" rel="noopener"' : "";
  return `<li><a href="${escapeHtml(href)}"${away} aria-label="${escapeHtml(`${label}: ${action}`)}">${inside}</a></li>`;
}

const field = (label: string, attributes: string, value = "") =>
  `<label>${escapeHtml(label)}<input ${attributes} value="${escapeHtml(value)}"></label>`;

const SAID = `<p class="said" role="alert"></p>`;

/** JSON inside an attribute, so a signature can't end it early. */
const attribute = (value: unknown) => escapeHtml(JSON.stringify(value));

export const doorCode = (ticket: string) =>
  `<div class="qr" role="img" aria-label="Your code for the door">${qrArtSvg(buildTicketQrPayload(ticket))}</div><p class="show">Show this at the door<br><small>${escapeHtml(ticket)}</small></p>`;

/** Everything they need on the way there, so there is no second ticket page to go looking for. */
export function ticketStage(ticket: string, name: string, event: EventRecord): string {
  const address = mapSearchQuery({ address: event.address, venueName: event.venueName });
  const chat = hostChatUrl(`Hi, it's ${name}. About my ${event.title} ticket: `);
  const picture = {
    title: event.title,
    name,
    lines: invitationDateLine(event).split(/, (?=\d)/),
    reference: ticket,
  };
  const lines = [
    `<li><button type="button" data-code=".qr svg" data-ticket-picture="${attribute(picture)}"><span>Your ticket</span><em data-says>Save to my phone</em></button></li>`,
    address ? line(event.venueName || "Where", "Directions", mapSearchUrl("google", address)) : "",
    event.doorCode ? line("Venue door code", event.doorCode) : "",
    line("Calendar", "Save the date", ticketIcsPath(ticket)),
    chat ? line("Something wrong?", "Message me", chat) : "",
  ].join("");
  return stage(
    "ticket",
    name,
    `<p>${escapeHtml(invitationDateLine(event))}</p>${doorCode(ticket)}<p class="wallet-tip">Newer iPhone? Screenshot the code and tap Add Pass to Wallet.</p><ul>${lines}</ul>`,
  );
}

/** Somebody still waiting has no ticket, so `id` names their answer instead. */
export function plusOneStage(ticket: string | null, id: string): string {
  return stage(
    "plus-one",
    "Who's your +1?",
    `<p>They need to RSVP from their own email. Your ticket only covers you. A little context helps me place them.</p>
    <form data-send="plus-one" ${ticket ? `data-ticket="${escapeHtml(ticket)}"` : `data-id="${escapeHtml(id)}"`} novalidate>
      ${field("Their name", 'name="name" autocomplete="off" maxlength="120" required')}
      ${field("Their email", 'name="email" type="email" inputmode="email" autocomplete="off" autocapitalize="none" spellcheck="false" required')}
      ${field("Who are they to you? (optional)", `name="relation" autocomplete="off" maxlength="${MAX_RELATION}"`)}
      ${SAID}<button class="main">Send their invite</button>
    </form>`,
  );
}

export type InvitedPlusOne = { name: string; email: string; relation: string };

/** Until they answer, a +1 can be put right, swapped for somebody else or taken off. */
export function changePlusOneStage(id: string, guest: string, invited: InvitedPlusOne): string {
  const who = `data-id="${escapeHtml(guest)}" data-email="${escapeHtml(invited.email)}"`;
  return stage(
    id,
    "Change your +1",
    `<form data-send="change-plus-one" ${who} novalidate>
      ${field("Their name", 'name="name" autocomplete="off" maxlength="120" required', invited.name)}
      ${field("Their email", 'name="email" type="email" inputmode="email" autocomplete="off" autocapitalize="none" spellcheck="false" required', invited.email)}
      ${field("Who are they to you? (optional)", `name="relation" autocomplete="off" maxlength="${MAX_RELATION}"`, invited.relation)}
      ${SAID}<button class="main">Save</button>
    </form>
    <form data-send="remove-plus-one" ${who}>${SAID}<button class="main stop">Take them off</button></form>`,
  );
}

export type Details = {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  instagram: string | null;
  signature: InvitationSignature;
  ticket: string | null;
};

export function detailsStages(mine: Details, emails: string[]): string {
  // Only an address they have already proved is theirs can be picked, so most people have no choice to make.
  const email =
    emails.length > 1
      ? `<fieldset><legend>Email</legend>${emails.map((one) => `<label><input type="radio" name="email" value="${escapeHtml(one)}"${one === mine.email ? " checked" : ""}>${escapeHtml(one)}</label>`).join("")}</fieldset>`
      : `<input type="hidden" name="email" value="${escapeHtml(mine.email)}">`;
  const who = `data-id="${escapeHtml(mine.id)}" data-email="${escapeHtml(mine.email)}"`;
  return (
    stage(
      "details",
      "Your details",
      `<form data-send="save" ${who} novalidate>
        ${field("Full name", 'name="name" autocomplete="name" maxlength="120" required', mine.name)}
        <div class="two">
          ${field("Phone", 'name="phone" type="tel" autocomplete="tel" placeholder="Optional"', mine.phone ?? "")}
          ${field("Instagram", 'name="instagram" autocapitalize="none" autocomplete="off" spellcheck="false" placeholder="Optional"', mine.instagram ?? "")}
        </div>
        ${email}
        <div class="sign"><span id="sign">Signature</span><span>Tap to change it</span></div>
        <canvas width="840" height="336" tabindex="0" role="textbox" aria-labelledby="sign" aria-description="Draw your signature, or type it" data-signature="${attribute(mine.signature)}"></canvas>
        ${SAID}<button class="main">Save</button>
      </form>
      <a class="more" href="#leave">I can't make it</a>`,
    ) +
    stage(
      "leave",
      "Can't make it?",
      `<p>${mine.ticket ? "Your ticket stops working and somebody else gets your spot." : "You lose your place in the queue."} You can't undo this.</p>
      <form data-send="withdraw" ${who}>${SAID}<button class="main stop">${mine.ticket ? "Give up my spot" : "Take me off the list"}</button></form>`,
      "my details",
    )
  );
}
