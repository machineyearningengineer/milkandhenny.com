import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";

import { TeamBadge } from "@/features/event-operations/ui/TeamBadge";
import type { AttendeeAccount } from "../types";

/** What opens in place on the account page. Each is one list, and is only offered when it has something in it. */

const LIST = "mt-5";
const ROW = "flex min-h-12 items-center justify-between gap-4 py-2 hover:opacity-70";
const NOTE = "font-mono text-micro theme-muted";

export function formatAccountDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("en-GB", {
    dateStyle: "medium",
    timeZone: "Europe/London",
  }).format(date);
}

function formatAccountDateTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Europe/London",
  }).format(date);
}

function formatCreditMoney(amountMinor: number, currency: string): string {
  return new Intl.NumberFormat("en-GB", {
    style: "currency",
    currency,
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(amountMinor / 100);
}

/** "after-school-club-2026-09-01" is an address, not a name. */
function humanise(slug: string): string {
  const words = slug
    .replace(/-\d{4}-\d{2}-\d{2}$/, "")
    .replaceAll("-", " ")
    .trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export type EventGroup = {
  key: string;
  slug: string;
  title: string;
  startsAt?: string;
  waiting: boolean;
  /** Their own page for it, when it has one. */
  href?: string;
  tickets: AttendeeAccount["tickets"];
};

/** One entry for each party, whether they hold tickets for it, are waiting to hear, or both. */
export function eventGroups(account: Pick<AttendeeAccount, "tickets" | "rsvps">): EventGroup[] {
  const groups = new Map<string, EventGroup>();
  for (const ticket of account.tickets) {
    const key = ticket.eventSlug;
    const group = groups.get(key);
    if (group) group.tickets.push(ticket);
    else
      groups.set(key, {
        key,
        slug: ticket.eventSlug,
        title: ticket.eventTitle,
        startsAt: ticket.startsAt,
        waiting: false,
        tickets: [ticket],
      });
  }
  for (const rsvp of account.rsvps) {
    const mine = [...groups.values()].find((group) => group.slug === rsvp.slug && !group.href);
    if (mine) mine.href = rsvp.href;
    else
      groups.set(rsvp.href, {
        key: rsvp.href,
        slug: rsvp.slug,
        title: rsvp.title,
        waiting: rsvp.waiting,
        href: rsvp.href,
        tickets: [],
      });
  }
  return [...groups.values()];
}

const DAY = 24 * 60 * 60 * 1000;

/** The morning after still counts as the party. */
export const isPast = (group: EventGroup, now: number) =>
  Boolean(group.startsAt) && Date.parse(group.startsAt!) < now - DAY;

function TicketLinks({ tickets }: { tickets: EventGroup["tickets"] }) {
  return (
    <ul>
      {tickets.map((ticket) => (
        <li key={ticket.id}>
          <Link
            to="/ticket/$id"
            params={{ id: ticket.publicId }}
            className="flex min-h-11 items-center justify-between gap-4 font-mono text-xs hover:opacity-70"
          >
            <span className="min-w-0">
              <span className="block truncate">{ticket.holderName}</span>
              {ticket.teamName ? (
                <TeamBadge
                  name={`Team ${ticket.teamName}`}
                  colourKey={ticket.teamColourKey}
                  className="mt-1 flex w-fit"
                />
              ) : null}
            </span>
            {ticket.status === "valid" ? (
              <span className="shrink-0 font-bold">Ticket</span>
            ) : (
              <span className="shrink-0 theme-muted">{ticket.status}</span>
            )}
          </Link>
        </li>
      ))}
    </ul>
  );
}

// A cancelled or refunded ticket stays on the account, and must not say they can come.
function standing(group: EventGroup): string {
  if (group.waiting) return "Waiting for a yes";
  const [only] = group.tickets;
  return only && !group.tickets.some((ticket) => ticket.status === "valid")
    ? `Ticket ${only.status}`
    : "You're in";
}

/** The next party: the reason most people open this page. */
export function NextEvent({ group }: { group: EventGroup }) {
  const [only, another] = group.tickets;
  return (
    <section className="mt-6 border theme-border-strong p-5">
      <h2 className="font-serif text-2xl">{group.title}</h2>
      <p className="mt-1 font-mono text-xs theme-muted">
        {group.startsAt ? `${formatAccountDate(group.startsAt)}. ` : ""}
        {standing(group)}.
      </p>
      {another ? (
        <div className="mt-3">
          <TicketLinks tickets={group.tickets} />
        </div>
      ) : null}
      {group.href ? (
        <a
          href={group.href}
          aria-label={`Open my RSVP for ${group.title}`}
          className="mh-action mh-action--primary mt-5 w-full"
        >
          open
        </a>
      ) : only && !another ? (
        <Link
          to="/ticket/$id"
          params={{ id: only.publicId }}
          className="mh-action mh-action--primary mt-5 w-full"
        >
          show my ticket
        </Link>
      ) : null}
    </section>
  );
}

/** Every other party, before or after. One ticket is one line; more are listed under the name. */
export function EventList({ groups }: { groups: EventGroup[] }) {
  return (
    <ul className="mt-6 space-y-5">
      {groups.map((group) => {
        const [only, another] = group.tickets;
        const inside = (
          <>
            <span className="block font-serif text-xl">{group.title}</span>
            <span className={`mt-1 block ${NOTE}`}>
              {group.startsAt ? formatAccountDate(group.startsAt) : standing(group)}
              {only && !another && only.status !== "valid" ? `, ${only.status}` : ""}
            </span>
          </>
        );
        const single = "flex min-h-11 items-center justify-between gap-4 hover:opacity-70";
        const action = <span className="shrink-0 font-mono text-xs font-bold">Open</span>;
        return (
          <li key={group.key}>
            {group.href ? (
              <a href={group.href} className={single}>
                <span>{inside}</span>
                {action}
              </a>
            ) : only && !another ? (
              <Link to="/ticket/$id" params={{ id: only.publicId }} className={single}>
                <span>{inside}</span>
                {action}
              </Link>
            ) : (
              inside
            )}
            {another ? (
              <div className="mt-1">
                <TicketLinks tickets={group.tickets} />
              </div>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

type Credit = AttendeeAccount["credits"][number];

export function creditMoney(credits: Credit[]): string {
  const totals = new Map<string, number>();
  for (const credit of credits)
    totals.set(
      credit.currency,
      (totals.get(credit.currency) ?? 0) + credit.amountMinor * credit.remainingUnits,
    );
  return [...totals].map(([currency, minor]) => formatCreditMoney(minor, currency)).join(" + ");
}

/** The same credit given twice is one line with a bigger number. */
function sameCredits(credits: Credit[]): Credit[] {
  const merged = new Map<string, Credit>();
  for (const credit of credits) {
    const key = [
      credit.campaignName,
      credit.amountMinor,
      credit.currency,
      credit.redemptionEventSlug,
      credit.redeemExpiresAt,
    ].join("|");
    const known = merged.get(key);
    merged.set(
      key,
      known
        ? {
            ...known,
            remainingUnits: known.remainingUnits + credit.remainingUnits,
            reservedUnits: known.reservedUnits + credit.reservedUnits,
            redeemedUnits: known.redeemedUnits + credit.redeemedUnits,
          }
        : credit,
    );
  }
  return [...merged.values()];
}

export function Credits({ credits }: { credits: Credit[] }) {
  return (
    <>
      <p className="mt-2 font-mono text-xs theme-muted">
        Comes off by itself when you buy a ticket, one for each ticket.
      </p>
      <ul className={LIST}>
        {sameCredits(credits).map((credit) => (
          <li key={credit.grantId} className="flex items-center justify-between gap-4 py-4">
            <div>
              <h2 className="font-serif text-xl">{credit.campaignName}</h2>
              <p className="mt-1 font-mono text-xs">
                {credit.remainingUnits} × {formatCreditMoney(credit.amountMinor, credit.currency)}
                {credit.reservedUnits ? ` · ${credit.reservedUnits} in checkout` : ""}
                {credit.redeemedUnits ? ` · ${credit.redeemedUnits} used` : ""}
              </p>
              <p className={`mt-1 ${NOTE}`}>
                {credit.redemptionEventTitle
                  ? `For ${credit.redemptionEventTitle}`
                  : "For the next party that takes it"}
                {credit.redeemExpiresAt ? `, by ${formatAccountDate(credit.redeemExpiresAt)}` : ""}
              </p>
            </div>
            {credit.redemptionEventSlug && credit.remainingUnits > 0 ? (
              <Link
                to="/events/$slug"
                params={{ slug: credit.redemptionEventSlug }}
                className="mh-action mh-action--quiet shrink-0"
              >
                use it
              </Link>
            ) : null}
          </li>
        ))}
      </ul>
    </>
  );
}

export function Pitches({ pitches }: { pitches: AttendeeAccount["pitches"] }) {
  return (
    <>
      <ul className={LIST}>
        {pitches.map((pitch) => (
          <li key={pitch.id}>
            <Link to="/things/pitches/$deckId/edit" params={{ deckId: pitch.id }} className={ROW}>
              <span className="font-serif text-xl">{pitch.title}</span>
              <span className={`shrink-0 ${NOTE}`}>{formatAccountDate(pitch.updatedAt)}</span>
            </Link>
          </li>
        ))}
      </ul>
      <Link to="/things/pitches/new" className="mh-action mh-action--secondary mt-6 w-full">
        new pitch
      </Link>
    </>
  );
}

function gamePath(
  game: string,
  mode: AttendeeAccount["gameHistory"][number]["mode"],
):
  | "/things"
  | "/things/hot-and-cold"
  | "/things/hot-and-cold/daily"
  | "/things/centre"
  | "/things/draw-country"
  | "/things/heads-up"
  | "/things/icebreaker"
  | "/things/liars"
  | "/things/same-brain"
  | "/things/spelling-bee"
  | "/things/spelling-party"
  | "/things/twin" {
  if (game === "hot-and-cold" && mode === "daily") return "/things/hot-and-cold/daily";
  const paths = {
    "hot-and-cold": "/things/hot-and-cold",
    centre: "/things/centre",
    "draw-country": "/things/draw-country",
    "heads-up": "/things/heads-up",
    icebreaker: "/things/icebreaker",
    liars: "/things/liars",
    "same-brain": "/things/same-brain",
    "spelling-bee": "/things/spelling-bee",
    "spelling-party": "/things/spelling-party",
    twin: "/things/twin",
  } as const;
  return game in paths ? paths[game as keyof typeof paths] : "/things";
}

function GameHistoryLink({
  game,
  children,
}: {
  game: AttendeeAccount["gameHistory"][number];
  children: ReactNode;
}) {
  const className = ROW;
  const puzzle = Number(game.reference);
  if (
    game.game === "hot-and-cold" &&
    game.mode === "daily" &&
    Number.isSafeInteger(puzzle) &&
    puzzle > 0
  )
    return (
      <Link
        to="/things/hot-and-cold/daily/$puzzle"
        params={{ puzzle: String(puzzle) }}
        className={className}
      >
        {children}
      </Link>
    );
  return (
    <Link to={gamePath(game.game, game.mode)} className={className}>
      {children}
    </Link>
  );
}

export function Games({
  history,
  stats,
}: {
  history: AttendeeAccount["gameHistory"];
  stats: AttendeeAccount["gameStats"];
}) {
  return (
    <>
      <ul className="mt-6 grid grid-cols-2 gap-x-6 gap-y-5">
        {stats.map((game) => (
          <li key={game.game}>
            <p className="font-mono text-xs">{humanise(game.game)}</p>
            <p className="mt-1 font-serif text-xl">
              {game.plays} played{game.wins ? `, ${game.wins} won` : ""}
            </p>
            {game.bestRank !== undefined ? (
              <p className={`mt-1 ${NOTE}`}>best #{game.bestRank}</p>
            ) : null}
          </li>
        ))}
      </ul>
      <ul className={LIST}>
        {history.map((game) => (
          <li key={game.id}>
            <GameHistoryLink game={game}>
              <span className="font-mono text-xs">
                {humanise(game.game)}
                {game.mode === "daily" ? ` #${game.reference.replace(/@.*$/, "")}` : ""}
              </span>
              <span className={`shrink-0 text-right ${NOTE}`}>
                {game.outcome ?? (game.status === "completed" ? "finished" : "not finished")},{" "}
                {formatAccountDate(game.lastPlayedAt)}
              </span>
            </GameHistoryLink>
          </li>
        ))}
      </ul>
    </>
  );
}

export function StaffAccess({ access }: { access: AttendeeAccount["access"] }) {
  return (
    <ul className={LIST}>
      {access.map((grant, index) => {
        const inside = (
          <>
            <span className="font-mono text-xs">
              {humanise(grant.label)}
              {grant.eventSlug ? (
                <span className={`mt-1 block ${NOTE}`}>{humanise(grant.eventSlug)}</span>
              ) : null}
            </span>
            <span className="shrink-0 font-mono text-xs">
              {grant.href ? <b>Open</b> : <span className="theme-muted">{grant.status}</span>}
            </span>
          </>
        );
        return (
          <li key={`${grant.kind}:${grant.eventSlug ?? "global"}:${grant.label}:${index}`}>
            {grant.href ? (
              <a href={grant.href} className={ROW}>
                {inside}
              </a>
            ) : (
              <div className={ROW.replace(" hover:opacity-70", "")}>{inside}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function FileTransfers({ transfers }: { transfers: AttendeeAccount["fileTransfers"] }) {
  return (
    <>
      {!transfers.available ? (
        <p className="mt-4 font-mono text-xs theme-muted">
          I can't load the ones you've sent right now. You can still send more.
        </p>
      ) : transfers.items.length ? (
        <ul className={LIST}>
          {transfers.items.map((transfer) => (
            <li key={transfer.id}>
              <Link to="/t/$id" params={{ id: transfer.id }} className={ROW}>
                <span className="min-w-0">
                  <span className="block font-serif text-lg">{transfer.title || "Untitled"}</span>
                  <span className={NOTE}>
                    {transfer.fileCount} file{transfer.fileCount === 1 ? "" : "s"}
                  </span>
                </span>
                <span className={`shrink-0 ${NOTE}`}>
                  until {formatAccountDate(transfer.expiresAt)}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-4 font-mono text-xs theme-muted">Nothing sent at the moment.</p>
      )}
      <Link to="/upload" className="mh-action mh-action--primary mt-6 w-full">
        send files
      </Link>
    </>
  );
}

export function AttendeeOperationRow({
  label,
  item,
  busy,
  onCancel,
  onResend,
}: {
  label: string;
  item: AttendeeAccount["ticketOperations"]["outgoingAssignments"][number];
  busy: boolean;
  onCancel?: () => void;
  onResend?: () => void;
}) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 py-4">
      <div>
        <p className="font-mono text-xs">
          {label} · {item.eventTitle}
        </p>
        <p className="mt-1 font-mono text-micro theme-muted">
          {item.status} · expires {formatAccountDateTime(item.expiresAt)}
        </p>
      </div>
      {onCancel && item.status === "pending" ? (
        <div className="flex gap-2">
          {onResend ? (
            <button
              type="button"
              disabled={busy}
              onClick={onResend}
              className="mh-action mh-action--quiet"
            >
              resend
            </button>
          ) : null}
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="mh-action mh-action--quiet"
          >
            cancel
          </button>
        </div>
      ) : null}
    </li>
  );
}
