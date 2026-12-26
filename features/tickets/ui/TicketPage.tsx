import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";

import { AppImage } from "@/components/AppImage";
import { CONTACT_EMAIL, SITE_BRAND } from "@/lib/shared/config";
import { useQrCode } from "@/hooks/useQrCode";
import { dateNote } from "@/features/invitation/types";
import { ticketIcsPath } from "@/features/events/routes";
import { AddressLink } from "@/features/events/ui/AddressLink";
import { ThreeWordHint } from "@/features/events/ui/ThreeWordHint";
import {
  formatEventDate,
  formatEventHours,
  formatEventTime,
  type EventAlbumView,
  type TicketHolderEvent,
} from "@/features/events/types";
import { describeCheckpoints, type OrderTicketView, type TicketPageTicket } from "../types";
import { RefundTicketButton } from "./RefundTicketButton";
import { ManageTickets } from "./ManageTickets";
import { ShareTicketButton } from "./ShareTicketButton";
import { TicketIdentityControls } from "@/features/attendee-access/ui/TicketIdentityControls";
import type { AttendeeTicketIdentity } from "@/features/attendee-access/types";
import { TeamBadge } from "@/features/event-operations/ui/TeamBadge";
import { isTeamColourKey } from "@/lib/shared/team-palette";
import { useTicketAdmissionState } from "../useTicketAdmissionState";

/**
 * The ticket itself.
 *
 * Designed to be opened at a door, one-handed, possibly on a cracked screen
 * with no signal: the QR is the largest thing on the page, the holder's name
 * is directly under it, and the address is right there without scrolling
 * into prose.
 */
const LINK_CLASS =
  "inline-flex min-h-11 items-center font-mono text-xs underline hover:opacity-70 transition-opacity";

/** The whole line is the link, the same as on a guest's own page. */
const ROW_CLASS =
  "flex min-h-12 items-center justify-between gap-4 py-2 transition-opacity hover:opacity-70";

export function TicketPage({
  ticket,
  event,
  qrPayload,
  orderTickets,
  orderSize,
  orderPosition,
  canManageOrder,
  managerTicketId,
  checkpointNames,
  album,
  team,
  preview = false,
  previewIdentityControls,
  embedded = false,
  attendeeIdentity,
  invitation,
  chatHref,
}: {
  ticket: TicketPageTicket;
  event: TicketHolderEvent;
  qrPayload: string;
  orderTickets: OrderTicketView[];
  orderSize: number;
  orderPosition: number;
  canManageOrder: boolean;
  managerTicketId?: string;
  checkpointNames: string[];
  album: EventAlbumView;
  team?: {
    name: string;
    colourKey?: import("@/lib/shared/team-palette").TeamColourKey;
  };
  preview?: boolean;
  /** Production identity UI supplied with synthetic state by the admin preview. */
  previewIdentityControls?: ReactNode;
  embedded?: boolean;
  attendeeIdentity?: AttendeeTicketIdentity;
  /** For somebody who RSVP'd: their own page, and the form for a +1 while they can still bring one. */
  invitation?: { href: string; plusOneHref?: string };
  /** A direct message to Abel. Without it they get the email address. */
  chatHref?: string;
}) {
  const { dataUrl: qr, failed } = useQrCode(qrPayload, 512);
  const eventCancelled = event.status === "cancelled";
  const invalid = ticket.status !== "valid" || eventCancelled;
  const ticketReference = ticket.publicId ?? ticket.id;
  const redeemedAt = useTicketAdmissionState({
    ticketReference,
    initialRedeemedAt: ticket.redeemedAt,
    enabled: !preview && !invalid,
  });
  const redeemed = Boolean(redeemedAt);
  // Self-serve refunds close when doors open; after that it is a conversation.
  const doorsOpen = Date.now() >= Date.parse(event.doorsAt ?? event.startsAt);
  const checkpoints = describeCheckpoints(checkpointNames);
  // The purchaser ticket is the order's credential — see `resolveTicketOrderAccess`.
  // Whoever holds this id gets every sibling QR and the refund button, so it is
  // the one ticket in the order that must not have a "share" next to it.
  const isManagerTicket = ticket.id === managerTicketId || ticket.publicId === managerTicketId;
  const teamColour = isTeamColourKey(team?.colourKey) ? team.colourKey : undefined;

  const PageBody = embedded ? "div" : "main";
  return (
    <div className="min-h-screen bg-background">
      <PageBody id={embedded ? undefined : "main"} className="max-w-md mx-auto px-6 pt-10 pb-16">
        {preview && (
          <aside className="mb-6 border-y theme-border py-3 font-mono text-micro leading-relaxed">
            <strong className="block text-foreground">admin · attendee preview</strong>
            <span className="theme-muted">
              Read-only. Opening this view does not remember, claim, refund, share, or change the
              ticket. Its preview QR cannot admit anyone.
            </span>
          </aside>
        )}
        {invitation ? (
          <a
            href={invitation.href}
            className="inline-flex min-h-11 items-center font-mono text-micro theme-muted tracking-wide hover:text-foreground transition-colors"
          >
            ← my RSVP
          </a>
        ) : (
          <Link
            to="/events/$slug"
            params={{ slug: event.slug }}
            className="inline-flex min-h-11 items-center font-mono text-micro theme-muted tracking-wide hover:text-foreground transition-colors"
          >
            ← {event.title}
          </Link>
        )}

        {orderSize > 1 && canManageOrder && (
          <nav aria-label="Tickets in this order" className="mt-6 border-y theme-border py-3">
            <p className="font-mono text-micro theme-muted">
              {orderSize} tickets in this order · choose a QR, or send each guest their own
            </p>
            {/* A list rather than the old pill row, because every guest needs a
                share control beside their name and a button cannot live inside a
                link. Tapping the name still switches which QR this page shows —
                that stays the fast path; "send" is for handing over the link.

                The action column is a fixed width so the pills all end on the
                same edge: sizing it to its contents made every row a different
                length, since "send", "yours" and nothing are three widths. */}
            <ul className="mt-2 space-y-1">
              {orderTickets.map((entry, index) => {
                const current = entry.id === ticket.id;
                const entryStatus =
                  entry.status === "refunded"
                    ? "refunded"
                    : entry.status !== "valid"
                      ? "void"
                      : entry.redeemedAt
                        ? `in ${formatEventTime(entry.redeemedAt, event.timezone)}`
                        : null;
                return (
                  <li key={entry.id} className="grid grid-cols-[1fr_2.5rem] items-center gap-2">
                    <Link
                      to="/ticket/$id"
                      params={{ id: entry.publicId ?? entry.id }}
                      search={preview ? { preview: true } : {}}
                      aria-current={current ? "page" : undefined}
                      className={`flex min-w-0 items-baseline gap-2 rounded-lg border px-3 py-2 font-mono text-micro transition-opacity hover:opacity-70 ${
                        current
                          ? "border-foreground bg-foreground text-background"
                          : "theme-border-strong text-foreground"
                      }`}
                    >
                      <span className="truncate">
                        {index + 1} · {entry.holderName}
                      </span>
                      {entryStatus && (
                        <span className="ml-auto shrink-0 opacity-60">{entryStatus}</span>
                      )}
                    </Link>
                    <span className="text-right">
                      {entry.id === managerTicketId || entry.publicId === managerTicketId ? (
                        <span className="font-mono text-micro theme-faint">yours</span>
                      ) : entry.status === "valid" && !preview ? (
                        <ShareTicketButton
                          ticketId={entry.publicId ?? entry.id}
                          holderName={entry.holderName}
                          eventTitle={event.title}
                          label="send"
                        />
                      ) : null}
                    </span>
                  </li>
                );
              })}
            </ul>
            <p className="mt-2 font-mono text-micro theme-faint leading-relaxed">
              Send each guest their own link. Keep yours — it manages changes and refunds for the
              order.
            </p>
          </nav>
        )}

        {!preview && ticket.kind === "paid" && canManageOrder && managerTicketId && (
          <div className="mt-4">
            <ManageTickets
              managerTicketId={managerTicketId}
              disabledReason={
                eventCancelled
                  ? "This event is cancelled. Ticket changes are closed while refunds are resolved."
                  : doorsOpen
                    ? "Ticket changes closed when doors opened. Message us if something needs correcting."
                    : undefined
              }
            />
          </div>
        )}

        {orderSize > 1 && !canManageOrder && (
          <p className="mt-6 border-y theme-border py-3 font-mono text-micro theme-muted">
            ticket {orderPosition} of {orderSize} in this order · this link opens only this ticket
          </p>
        )}

        {invalid && (
          <p className="mt-6 px-4 py-3 border theme-border-strong rounded-lg font-mono text-xs text-foreground">
            {eventCancelled
              ? "This event has been cancelled. Keep this page for your records and refund updates."
              : `This ticket is no longer valid${
                  ticket.status === "refunded" ? " — it was refunded." : "."
                }`}
          </p>
        )}

        {/* Quiet, and never over the QR: the door is done with this code but a
            checkpoint is not, so this has to inform without reading as spent. */}
        {redeemed && !invalid && (
          <p className="mt-6 px-4 py-3 border theme-border rounded-lg font-mono text-xs theme-subtle">
            Scanned in
            {redeemedAt ? ` at ${formatEventTime(redeemedAt, event.timezone)}` : ""} — you&apos;re
            through.{" "}
            {checkpoints
              ? `Keep this open: ${checkpoints} scan the same code.`
              : "This code still works if anyone needs to check it again."}
          </p>
        )}

        {/* The QR — deliberately the largest element on the page. */}
        <div className="mt-8 flex items-center justify-center">
          <div
            className={`team-ticket-frame ${teamColour ? `team-colour--${teamColour}` : ""} w-full aspect-square max-w-xs rounded-xl border-[3px] p-1 ${
              invalid ? "opacity-30" : ""
            }`}
          >
            <div className="h-full w-full rounded-lg bg-white p-4">
              {qr ? (
                <AppImage
                  src={qr}
                  id="ticket-code"
                  alt="Your ticket QR code. Show this at the door."
                  width={512}
                  height={512}
                  className="h-full w-full"
                />
              ) : failed ? (
                <div className="flex h-full w-full items-center justify-center text-center">
                  <p className="px-4 font-mono text-xs text-stone-600">
                    Couldn&apos;t draw the code. Show the reference below to staff.
                  </p>
                </div>
              ) : (
                <div className="h-full w-full" aria-hidden="true" />
              )}
            </div>
          </div>
        </div>

        <div className="mt-6 text-center">
          <p className="font-serif text-xl text-foreground">{ticket.holderName}</p>
          {team ? (
            <TeamBadge name={`Team ${team.name}`} colourKey={team.colourKey} className="mt-2" />
          ) : null}
          {/* Readable fallback if the camera or the screen refuses to cooperate. */}
          <p className="mt-2 font-mono text-sm theme-subtle tracking-[0.2em]">
            {ticket.publicId ?? ticket.id}
          </p>
          <p className="mt-5 font-serif text-base text-foreground leading-relaxed">
            {formatEventDate(event.startsAt, event.timezone)}
            {dateNote(event.slug)}
            <br />
            <span className="theme-subtle">
              {formatEventHours(event)}
              {event.address ? "" : `, ${event.venueName ?? event.area ?? "London"}`}
            </span>
          </p>
        </div>

        {!preview && !invalid && (
          <p className="wallet-tip mt-5 text-center font-mono text-micro theme-muted leading-relaxed">
            Newer iPhone? Screenshot the code and tap Add Pass to Wallet.
          </p>
        )}

        <ul className="mt-8 divide-y theme-divide border-y theme-border font-mono text-xs">
          {!preview && !invalid && qr && (
            <li>
              <button
                type="button"
                data-code="#ticket-code"
                data-ticket-picture={JSON.stringify({
                  title: event.title,
                  name: ticket.holderName,
                  lines: [
                    `${formatEventDate(event.startsAt, event.timezone)}${dateNote(event.slug)}`,
                    formatEventHours(event),
                  ],
                  reference: ticketReference,
                })}
                className={`${ROW_CLASS} w-full text-left`}
              >
                <span>Your ticket</span>
                <b data-says>Save to my phone</b>
              </button>
              <script async src={`/ticket-picture.js?v=${encodeURIComponent(__BUILD_ID__)}`} />
            </li>
          )}
          {event.address || event.doorCode || event.threeWordHint || event.mapUrl ? (
            <li className="py-3">
              {event.venueName && <span className="block">{event.venueName}</span>}
              <AddressLink address={event.address} venueName={event.venueName} />
              {event.doorCode && (
                <span className="block mt-1">
                  venue door code <strong>{event.doorCode}</strong>
                </span>
              )}
              {event.threeWordHint && <ThreeWordHint hint={event.threeWordHint} />}
              {event.mapUrl && (
                <a
                  href={event.mapUrl}
                  target="_blank"
                  rel="noreferrer noopener"
                  className={LINK_CLASS}
                >
                  open in maps ↗
                </a>
              )}
            </li>
          ) : null}
          {!eventCancelled && (
            <li>
              <a href={ticketIcsPath(ticketReference)} className={ROW_CLASS}>
                <span>Calendar</span>
                <b>Save the date</b>
              </a>
            </li>
          )}
          {invitation?.plusOneHref && !invalid && (
            <li>
              <a href={invitation.plusOneHref} className={ROW_CLASS}>
                <span>Your +1</span>
                <b>Add them</b>
              </a>
            </li>
          )}
          {/* The reason to open this page again after the night. Silent until there is something to say. */}
          {album.state === "open" && album.uploadPath && !preview && (
            <li>
              <a href={album.uploadPath} className={ROW_CLASS}>
                <span>Your photos</span>
                <b>Add yours</b>
              </a>
            </li>
          )}
          {album.albumPath && (
            <li>
              <a href={album.albumPath} className={ROW_CLASS}>
                <span>
                  {album.state === "open" && album.fileCount > 0
                    ? `${album.fileCount} ${album.fileCount === 1 ? "photo" : "photos"} so far`
                    : "The photos"}
                  {/* An album is a transfer: saying when it goes is not a detail. */}
                  {album.expiresAt && (
                    <span className="mt-1 block text-micro theme-muted">
                      saved until {formatEventDate(album.expiresAt, event.timezone)}
                    </span>
                  )}
                </span>
                <b>See them</b>
              </a>
            </li>
          )}
          {album.state === "pending" && album.opensAt && (
            <li className="flex min-h-12 items-center justify-between gap-4">
              <span>The photos</span>
              <span className="theme-muted">
                from {formatEventDate(album.opensAt, event.timezone)}
              </span>
            </li>
          )}
          {album.state === "closed" && album.reason === "expired" && !album.albumPath && (
            <li className="flex min-h-12 items-center justify-between gap-4">
              <span>The photos</span>
              <span className="theme-muted">gone now</span>
            </li>
          )}
          {/* A way to reach a human, on the page they will actually have open: step-free access, a
              name that needs changing, a QR the door cannot read. */}
          <li>
            <a
              href={
                chatHref ??
                `mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent(
                  `${event.title} — ticket ${ticketReference}`,
                )}`
              }
              {...(chatHref ? { target: "_blank", rel: "noreferrer noopener" } : {})}
              className={ROW_CLASS}
            >
              <span>Something wrong?</span>
              <b>{chatHref ? "Message me" : "Email us"}</b>
            </a>
          </li>
        </ul>

        {!preview && !eventCancelled && !isManagerTicket && !invitation && (
          <div className="mt-4">
            <ShareTicketButton
              ticketId={ticketReference}
              holderName={ticket.holderName}
              eventTitle={event.title}
              className="text-xs"
              label="share this ticket"
            />
          </div>
        )}

        {preview ? (
          previewIdentityControls
        ) : eventCancelled || invitation ? null : (
          // An RSVP is for the person Abel said yes to, so there is nothing to pass on.
          <TicketIdentityControls
            ticketId={ticketReference}
            canManageOrder={canManageOrder}
            initialIdentity={attendeeIdentity ?? { account: null, personallyClaimed: false }}
          />
        )}

        {!preview && ticket.kind === "paid" && canManageOrder && managerTicketId && (
          <div className="mt-8 border-t theme-border pt-6">
            <RefundTicketButton
              ticketId={ticketReference}
              amountMinor={ticket.amountPaidMinor}
              currency={ticket.currency}
              disabledReason={
                eventCancelled
                  ? "This event is cancelled. We will email you about the refund or next steps."
                  : invalid
                    ? "This ticket has already been refunded or voided."
                    : redeemed
                      ? "This ticket is already checked in. Message us and we'll review it with the door record."
                      : doorsOpen
                        ? "Doors are open, so refunds are no longer self-serve. Message us."
                        : undefined
              }
            />
          </div>
        )}

        <p className="mt-10 text-center font-mono text-micro theme-faint tracking-wide">
          {SITE_BRAND.toLowerCase()}
        </p>
      </PageBody>
    </div>
  );
}
