"use client";

import { useState, type ReactNode } from "react";

import { AppSelect } from "@/components/AppSelect";
import {
  countGuests,
  GUEST_FILTERS,
  isUnknown,
  showGuests,
  type GuestFilter,
  type GuestGroup,
  type GuestSort,
  type ListedGuest,
} from "@/features/invitation/guest-list";
import {
  MAX_PLUS_ONES,
  INVITATION_PATH,
  type InvitationSignature,
} from "@/features/invitation/types";
import { AdminStatus } from "./AdminStatus";

const ACTION =
  "min-h-11 px-2 font-mono text-micro underline underline-offset-4 theme-muted hover:text-foreground disabled:opacity-50";

function Signature({ name, signature }: { name: string; signature: InvitationSignature }) {
  if ("typed" in signature) {
    return <span className="font-serif text-xl italic">{signature.typed}</span>;
  }
  const { aspect, strokes } = signature;
  return (
    <svg
      role="img"
      aria-label={`${name}'s signature`}
      viewBox={`0 0 ${aspect * 100} 100`}
      className="h-12 w-full"
    >
      {strokes.map((stroke, index) => (
        <polyline
          key={index}
          points={stroke.map(([x, y]) => `${x * aspect * 100},${y * 100}`).join(" ")}
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
      ))}
    </svg>
  );
}

type ContactField = "name" | "email" | "phone";

function Contact({
  guest,
  field,
  busy,
  change,
}: {
  guest: ListedGuest;
  field: ContactField;
  busy: boolean;
  change: Change;
}) {
  const [editing, setEditing] = useState(false);
  const answer = "request" in guest ? guest.request : "reply" in guest ? guest.reply : undefined;
  const value = (field === "phone" ? answer?.phone : guest[field]) ?? "";
  const label = field === "phone" ? "phone number" : field;
  if (guest.state === "in" && guest.reply.arrivedAt) return <span>{value}</span>;
  const send = field === "email" && (guest.state === "waiting" || guest.state === "unanswered");
  if (!editing)
    return (
      <button
        type="button"
        disabled={busy}
        aria-label={`Edit ${guest.name}’s ${label}`}
        className="min-h-11 min-w-11 max-w-full text-foreground text-left [overflow-wrap:anywhere] underline decoration-dotted underline-offset-4 hover:text-foreground"
        onClick={() => setEditing(true)}
      >
        {value || `add ${label}`}
      </button>
    );
  return (
    <form
      className="flex min-w-0 w-full flex-wrap items-center gap-1"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !busy) setEditing(false);
      }}
      onSubmit={async (event) => {
        event.preventDefault();
        const next = String(new FormData(event.currentTarget).get(field)).trim();
        if (next === value) {
          setEditing(false);
          return;
        }
        const body =
          guest.state === "unanswered"
            ? { action: "edit-invitee", previousEmail: guest.email, field, value: next }
            : field === "email" && guest.state !== "in"
              ? { action: "correct-email", id: guest.key, email: next, previous: value }
              : {
                  action: "edit-contact",
                  id: guest.key,
                  state: guest.state,
                  field,
                  value: next,
                  previous: value,
                };
        if (await change(body, `Saved ${guest.name}’s ${label}`)) setEditing(false);
      }}
    >
      <input
        ref={(input) => input?.focus()}
        className="min-h-11 min-w-0 basis-full sm:basis-48 grow rounded border theme-border bg-transparent px-2 text-base text-foreground"
        type={field === "phone" ? "tel" : field === "email" ? "email" : "text"}
        name={field}
        autoComplete="off"
        required={field !== "phone"}
        maxLength={field === "name" ? 120 : 254}
        defaultValue={value}
        disabled={busy}
        aria-label={`${guest.name}’s ${label}`}
      />
      <button type="submit" disabled={busy} className={ACTION + " font-bold text-foreground"}>
        {send ? "save and send again" : "save"}
      </button>
      <button type="button" disabled={busy} className={ACTION} onClick={() => setEditing(false)}>
        cancel
      </button>
    </form>
  );
}

const FILTER_LABEL: Record<GuestFilter, string> = {
  all: "everyone",
  waiting: "waiting",
  unknown: "don't know them",
  unanswered: "+1 not answered",
  in: "in",
  out: "said no",
};
const STATE = {
  waiting: { label: "waiting", tone: "neutral" },
  in: { label: "in", tone: "positive" },
  out: { label: "said no", tone: "neutral" },
  unanswered: { label: "not answered", tone: "neutral" },
} as const;
const SORTS = [
  { value: "needs-you", label: "waiting longest first" },
  { value: "newest", label: "newest first" },
  { value: "name", label: "by name" },
];

type Change = (body: Record<string, unknown>, done: string) => Promise<boolean>;
type TurnAway = (
  guest: { id: string; name: string },
  action: "decline" | "remove",
) => Promise<void>;

/** One person: their signature, how to reach them, and who they are. */
function Person({
  guest,
  children,
  busy,
  change,
}: {
  guest: ListedGuest;
  children?: ReactNode;
  busy: boolean;
  change: Change;
}) {
  const props = { guest, busy, change };
  const answer = "request" in guest ? guest.request : "reply" in guest ? guest.reply : undefined;
  const design = guest.state === "unanswered" ? guest.design : answer?.design;
  const { label, tone } = STATE[guest.state];
  const hidden = guest.state === "in" && guest.reply.hidden;
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-2 py-4 has-[form]:[&>span:not(:first-child)]:hidden has-[form]:[&>button]:hidden max-sm:has-[form]:[&>span:first-child]:hidden">
      <span
        className={`w-24 shrink-0 overflow-hidden empty:hidden sm:w-28 ${hidden ? "opacity-30" : ""}`}
      >
        {answer ? <Signature name={guest.name} signature={answer.signature} /> : null}
      </span>
      <div className="min-w-0 flex-1 basis-40">
        <div className="flex flex-wrap items-center gap-x-3 font-mono text-micro">
          <div className="min-w-0 text-xs text-foreground has-[form]:w-full">
            <Contact {...props} field="name" />
          </div>
          <AdminStatus tone={tone}>
            {guest.state === "in" && guest.reply.arrivedAt ? "here" : label}
          </AdminStatus>
          {design ? (
            <a
              className="inline-flex min-h-11 items-center text-foreground underline decoration-dotted underline-offset-4 hover:decoration-solid"
              href={INVITATION_PATH + "?design=" + design}
              target="_blank"
              rel="noreferrer"
              aria-label={`Preview ${guest.name}’s ${design} invitation`}
            >
              {design}
            </a>
          ) : null}
        </div>
        {guest.inviter || guest.relation ? (
          <span className="mt-1 block break-words font-mono text-micro text-foreground">
            {guest.inviter?.split(" ")[0]}&rsquo;s +1
            {guest.relation ? `: \u201c${guest.relation}\u201d` : ""}
          </span>
        ) : null}
        <div className="flex flex-wrap items-center gap-x-4 font-mono text-micro theme-muted">
          <Contact {...props} field="email" />
          {"request" in guest && guest.request.emailFailed ? (
            <span className="text-foreground">email bounced</span>
          ) : null}
          {answer ? <Contact {...props} field="phone" /> : null}
        </div>
        {answer?.instagram ? (
          <a
            href={`https://www.instagram.com/${answer.instagram}/`}
            target="_blank"
            rel="noreferrer"
            aria-label={`${guest.name} on Instagram`}
            className="inline-flex min-h-11 items-center font-mono text-micro text-foreground underline underline-offset-4"
          >
            @{answer.instagram}
          </a>
        ) : null}
        {isUnknown(guest) ? (
          <span className="mt-1 block font-mono text-micro theme-muted">
            left no Instagram, and nobody&rsquo;s said who they are
          </span>
        ) : null}
      </div>
      {children}
    </div>
  );
}

/** How many people one guest can bring. */
function PlusOnes({
  guest,
  busy,
  change,
}: {
  guest: Extract<ListedGuest, { state: "in" }>;
  busy: boolean;
  change: Change;
}) {
  const { id, name, allowed } = guest.reply;
  const step = (count: number) =>
    void change(
      { action: "plus-ones", id, count },
      count === 0 ? `${name} can't bring anyone` : `${name} can bring ${count}`,
    );
  return (
    <span
      role="group"
      aria-label={`How many +1s ${name} can bring`}
      className="flex items-center font-mono text-micro theme-muted"
    >
      <button
        type="button"
        disabled={busy || allowed <= 0}
        aria-label={`One fewer +1 for ${name}`}
        className="min-h-11 min-w-11 text-base hover:text-foreground disabled:opacity-30"
        onClick={() => step(allowed - 1)}
      >
        &minus;
      </button>
      <span>
        +1s: {guest.brought} of {allowed}
      </span>
      <button
        type="button"
        disabled={busy || allowed >= MAX_PLUS_ONES}
        aria-label={`One more +1 for ${name}`}
        className="min-h-11 min-w-11 text-base hover:text-foreground disabled:opacity-30"
        onClick={() => step(allowed + 1)}
      >
        +
      </button>
    </span>
  );
}

function Actions({
  guest,
  busy,
  change,
  turnAway,
}: {
  guest: ListedGuest;
  busy: boolean;
  change: Change;
  turnAway: TurnAway;
}) {
  if (guest.state === "unanswered")
    return (
      <button
        type="button"
        disabled={busy}
        className={ACTION}
        aria-label={`Take ${guest.name} off`}
        onClick={() =>
          void change(
            { action: "free-plus-one", email: guest.email },
            `${guest.name} is off, so ${guest.inviter?.split(" ")[0]} can bring somebody else`,
          )
        }
      >
        take off
      </button>
    );
  if (guest.state === "in") {
    const { reply } = guest;
    return (
      <span className="flex flex-wrap items-center gap-x-2">
        <PlusOnes guest={guest} busy={busy} change={change} />
        <button
          type="button"
          disabled={busy}
          className={ACTION}
          aria-label={
            reply.hidden ? `Put ${reply.name} back on the wall` : `Hide ${reply.name} from the wall`
          }
          onClick={() =>
            void change(
              { action: "hide", id: reply.id, hidden: !reply.hidden },
              reply.hidden ? "Back on the wall" : "Hidden from the wall",
            )
          }
        >
          {reply.hidden ? "put back" : "hide from wall"}
        </button>
        {reply.arrivedAt ? null : (
          <button
            type="button"
            disabled={busy}
            className={ACTION}
            aria-label={`Take ${reply.name} off the list`}
            onClick={() => void turnAway(reply, "remove")}
          >
            take off the list
          </button>
        )}
      </span>
    );
  }
  const { request } = guest;
  const waiting = guest.state === "waiting";
  return (
    <>
      <span className="flex flex-wrap gap-x-2">
        <button
          type="button"
          disabled={busy}
          className="min-h-11 px-2 font-mono text-micro font-bold text-foreground underline underline-offset-4 disabled:opacity-50"
          aria-label={waiting ? `Let ${request.name} in` : `Let ${request.name} in after all`}
          onClick={() =>
            void change({ action: "approve", id: request.id }, `${request.name} is in`)
          }
        >
          {waiting ? "let in" : "let in after all"}
        </button>
        {waiting ? (
          <button
            type="button"
            disabled={busy}
            className={ACTION}
            aria-label={`Say no to ${request.name}`}
            onClick={() => void turnAway(request, "decline")}
          >
            say no
          </button>
        ) : null}
      </span>
    </>
  );
}

/** Everyone, with each +1 under the person bringing them. */
export function InvitationGuests({
  groups,
  busy,
  change,
  turnAway,
  onRefresh,
  onDownload,
}: {
  groups: GuestGroup[];
  busy: boolean;
  change: Change;
  turnAway: TurnAway;
  onRefresh: () => void;
  onDownload: () => void;
}) {
  const [filter, setFilter] = useState<GuestFilter>("all");
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<GuestSort>("needs-you");
  const counts = countGuests(groups);
  const shown = showGuests(groups, { filter, search, sort });
  const row = { busy, change, turnAway };

  return (
    <div className="mt-6">
      <div className="flex flex-wrap items-center gap-3">
        <input
          type="search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="name, email or Instagram"
          aria-label="Search guests"
          className="min-h-11 min-w-0 flex-1 basis-56 rounded border theme-border bg-transparent px-3 font-mono text-base"
        />
        <AppSelect
          value={sort}
          options={SORTS}
          ariaLabel="Sort guests"
          onValueChange={(value) => setSort(value as GuestSort)}
        />
      </div>
      <div role="group" aria-label="Show" className="mt-2 flex flex-wrap gap-x-4">
        {GUEST_FILTERS.filter((name) => name === "all" || name === filter || counts[name] > 0).map(
          (name) => (
            <button
              key={name}
              type="button"
              aria-pressed={filter === name}
              onClick={() => setFilter(name)}
              className={`min-h-11 font-mono text-micro ${
                filter === name
                  ? "font-bold text-foreground underline underline-offset-4"
                  : "theme-muted hover:text-foreground"
              }`}
            >
              {FILTER_LABEL[name]} {counts[name]}
            </button>
          ),
        )}
      </div>
      {shown.length === 0 ? (
        <p className="mt-2 border-y theme-border py-5 font-mono text-xs theme-faint">
          {groups.length === 0 ? "nobody has answered yet" : "nobody matches that"}
        </p>
      ) : (
        <ul className="mt-2 divide-y theme-divide border-y theme-border">
          {shown.map(({ guest, plusOnes, context }) => (
            <li key={guest.key} className="theme-border">
              {context ? (
                <p className="pt-4 font-mono text-micro theme-muted">
                  {guest.name} is {STATE[guest.state].label}, and bringing
                </p>
              ) : (
                <Person busy={busy} change={change} guest={guest}>
                  <Actions guest={guest} {...row} />
                </Person>
              )}
              {plusOnes.length > 0 ? (
                <ul aria-label={`${guest.name}'s +1s`} className="mb-4 pl-6 sm:pl-12">
                  {plusOnes.map((plusOne) => (
                    <li key={plusOne.key}>
                      <Person busy={busy} change={change} guest={plusOne}>
                        <Actions guest={plusOne} {...row} />
                      </Person>
                    </li>
                  ))}
                </ul>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      <div className="flex gap-x-3">
        <button type="button" className={ACTION} disabled={busy} onClick={onRefresh}>
          refresh
        </button>
        {groups.length > 0 ? (
          <button type="button" className={ACTION} onClick={onDownload}>
            download the list
          </button>
        ) : null}
      </div>
    </div>
  );
}
