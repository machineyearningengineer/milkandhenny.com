"use client";

import { useState, type ReactNode } from "react";

import { adminMemoryKey, writeAdminMemory } from "../admin-memory";
import { useAdminScope } from "../hooks/useAdminDraftState";
import { AppSelect } from "@/components/AppSelect";
import {
  countGuests,
  hiddenMatches,
  visibleGuests,
  approvalSummary,
  matchingRequests,
  rsvpDate,
  type GuestCriteria,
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
import { useActionDialog } from "@/hooks/useActionDialog";
import { activeFilters, GuestFilters, defaults, readGuestFilters } from "./GuestFilters";
import { AdminStatus } from "./AdminStatus";

const ACTION =
  "min-h-11 px-2 font-mono text-micro underline underline-offset-4 theme-muted hover:text-foreground disabled:opacity-50";

function Signature({ name, signature }: { name: string; signature: InvitationSignature }) {
  if (!signature || !("typed" in signature || "strokes" in signature)) return null;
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
  withdrawn: "can't make it",
  out: "said no",
};
const STATE = {
  waiting: { label: "waiting", tone: "neutral" },
  in: { label: "in", tone: "positive" },
  withdrawn: { label: "can't make it", tone: "neutral" },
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
type BackToWaiting = (guest: { id: string; name: string }) => Promise<void>;
type CantMakeIt = (guest: { id: string; name: string }, state: string) => Promise<void>;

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
          {guest.state === "waiting" && guest.request.wasIn ? (
            <AdminStatus tone="attention">was in before</AdminStatus>
          ) : null}
          {answer && <span className="theme-muted">RSVP {rsvpDate(guest.at)}</span>}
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
  backToWaiting,
  cantMakeIt,
}: {
  guest: ListedGuest;
  busy: boolean;
  change: Change;
  turnAway: TurnAway;
  backToWaiting: BackToWaiting;
  cantMakeIt: CantMakeIt;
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
        {reply.arrivedAt ? null : (
          <>
            <button
              type="button"
              disabled={busy}
              className={ACTION}
              aria-label={`Move ${reply.name} back to waiting`}
              onClick={() => void backToWaiting(reply)}
            >
              move back to waiting
            </button>
            <button
              type="button"
              disabled={busy}
              className={ACTION}
              aria-label={`Mark ${reply.name} as can't make it`}
              onClick={() => void cantMakeIt(reply, guest.state)}
            >
              can&rsquo;t make it
            </button>
            <button
              type="button"
              disabled={busy}
              className={ACTION}
              aria-label={`Remove ${reply.name} for good`}
              onClick={() => void turnAway(reply, "remove")}
            >
              remove for good
            </button>
          </>
        )}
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
            void change(
              { action: "approve", id: request.id, state: guest.state },
              `${request.name} is in`,
            )
          }
        >
          {waiting ? "let in" : "let in after all"}
        </button>
        {guest.state === "withdrawn" ? null : (
          <button
            type="button"
            disabled={busy}
            className={ACTION}
            aria-label={
              waiting ? `Mark ${request.name} as can't make it` : `Let ${request.name} RSVP again`
            }
            onClick={() => void cantMakeIt(request, guest.state)}
          >
            {waiting ? <>can&rsquo;t make it</> : "let them RSVP again"}
          </button>
        )}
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
  eventSlug,
  spaces,
  approve,
  groups,
  busy,
  change,
  turnAway,
  backToWaiting,
  cantMakeIt,
  onRefresh,
  onDownload,
}: {
  eventSlug: string;
  spaces?: number;
  approve: (guests: ListedGuest[]) => Promise<boolean>;
  groups: GuestGroup[];
  busy: boolean;
  change: Change;
  turnAway: TurnAway;
  backToWaiting: BackToWaiting;
  cantMakeIt: CantMakeIt;
  onRefresh: () => void;
  onDownload: () => void;
}) {
  const storageKey = adminMemoryKey(useAdminScope(), "guest-filters:" + eventSlug);
  const [criteria, setCriteria] = useState(() => readGuestFilters(storageKey));
  const { filter, sort } = criteria;
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState(new Set<string>());
  const { confirm, dialog } = useActionDialog();
  const update = (patch: Partial<GuestCriteria>) => {
    const next = { ...criteria, ...patch };
    setCriteria(next);
    if (Object.keys(patch).some((key) => key !== "sort")) setSelected(new Set());
    writeAdminMemory(storageKey, patch === defaults ? null : JSON.stringify(next));
  };
  const counts = countGuests(showGuests(groups, { ...criteria, filter: "all", search }));
  const shown = showGuests(groups, { ...criteria, search });
  const hidden = hiddenMatches(groups, shown, { search, sort });
  const matching = matchingRequests(shown, search);
  const filtersOn = activeFilters(criteria);
  if (filter !== "all") filtersOn.unshift(FILTER_LABEL[filter]);
  // A refresh or an inline edit can move someone outside the visible list.
  const visibleSelection = new Set(
    [...shown, ...hidden]
      .flatMap(visibleGuests)
      .filter((g) => selected.has(g.key))
      .map((g) => g.key),
  );
  const { guests, additional, pending } = approvalSummary(groups, visibleSelection);
  const total = guests.length;
  const over = spaces !== undefined && total > spaces;
  const select = (people: ListedGuest[]) => setSelected(new Set(people.map((g) => g.key)));
  const review = async () => {
    if (busy || !total || over) return;
    const ok = await confirm({
      title: `Let ${total} ${total === 1 ? "person" : "people"} in?`,
      description: (
        <>
          <p>
            {total - additional} primary · {additional} additional
          </p>
          <p>
            {pending > 0
              ? `${pending} associated +1${pending === 1 ? " stays" : "s stay"} pending. `
              : ""}
            {total} ticket {total === 1 ? "email" : "emails"} will be sent now.
          </p>
          <ul
            aria-label="Ticket recipients"
            className="mt-3 max-h-[30dvh] overflow-y-auto text-left font-mono text-xs"
          >
            {guests.map((g) => (
              <li key={g.key} className="break-words border-t theme-border py-2">
                {g.name}
                {g.inviter && ` · +1 of ${g.inviter}`}
                <br />
                {g.email}
              </li>
            ))}
          </ul>
        </>
      ),
      confirmLabel: "Let them in",
    });
    if (ok && (await approve(guests))) setSelected(new Set());
  };
  const actions = { busy: busy || total > 0, change, turnAway, backToWaiting, cantMakeIt };
  const person = (guest: ListedGuest) => (
    <div className="flex items-start gap-2">
      {guest.state === "waiting" && (
        <label className="mt-4 flex size-11 shrink-0 cursor-pointer items-center justify-center">
          <input
            type="checkbox"
            className="size-5 accent-current"
            aria-label={`Select ${guest.name}`}
            checked={selected.has(guest.key)}
            disabled={busy}
            onChange={(e) => {
              const next = new Set(selected);
              if (e.target.checked) next.add(guest.key);
              else next.delete(guest.key);
              setSelected(next);
            }}
          />
        </label>
      )}
      <div className="min-w-0 flex-1">
        <Person busy={actions.busy} change={change} guest={guest}>
          {!total && <Actions guest={guest} {...actions} />}
        </Person>
      </div>
    </div>
  );

  const row = ({ guest, plusOnes, context }: (typeof shown)[number]) => (
    <li key={guest.key} className="theme-border">
      {context ? (
        <p className="pt-4 font-mono text-micro theme-muted">
          {guest.name} is {STATE[guest.state].label}, and bringing
        </p>
      ) : (
        person(guest)
      )}
      {plusOnes.length > 0 ? (
        <ul aria-label={`${guest.name}'s +1s`} className="mb-4 pl-6 sm:pl-12">
          {plusOnes.map((plusOne) => (
            <li key={plusOne.key}>{person(plusOne)}</li>
          ))}
        </ul>
      ) : null}
    </li>
  );

  return (
    <div className="mt-6">
      {dialog}
      <fieldset disabled={busy} className="min-w-0">
        <div className="flex flex-wrap items-center gap-3">
          <input
            type="search"
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setSelected(new Set());
            }}
            placeholder="name, email or Instagram"
            aria-label="Search guests"
            className="min-h-11 min-w-0 flex-1 basis-56 rounded border theme-border bg-transparent px-3 font-mono text-base"
          />
          <AppSelect
            value={sort}
            options={SORTS}
            ariaLabel="Sort guests"
            onValueChange={(value) => update({ sort: value as GuestSort })}
          />
        </div>
        <GuestFilters value={criteria} update={update} />
        <div role="group" aria-label="Show" className="mt-2 flex flex-wrap gap-x-4">
          {GUEST_FILTERS.filter(
            (name) => name === "all" || name === filter || counts[name] > 0,
          ).map((name) => (
            <button
              key={name}
              type="button"
              aria-pressed={filter === name}
              onClick={() => update({ filter: name })}
              className={`min-h-11 font-mono text-micro ${
                filter === name
                  ? "font-bold text-foreground underline underline-offset-4"
                  : "theme-muted hover:text-foreground"
              }`}
            >
              {FILTER_LABEL[name]} {counts[name]}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-x-3 border-t theme-border font-mono text-micro">
          <button
            type="button"
            className={ACTION}
            onClick={() => {
              setSearch("");
              update(defaults);
            }}
          >
            Reset filters and sort
          </button>
          {filtersOn.length > 0 ? (
            <span role="status" className="font-bold text-foreground">
              Filtered to {filtersOn.join(", ")}:{" "}
              {countGuests(showGuests(groups, { ...criteria, search: "" })).all} of{" "}
              {countGuests(groups).all}
            </span>
          ) : null}
          {criteria.from && criteria.to && criteria.from > criteria.to ? (
            <span role="alert">Choose an end date on or after the start date.</span>
          ) : null}
          {matching.length > 0 && (
            <>
              <button type="button" className={ACTION} onClick={() => select(matching)}>
                Select all matching ({matching.length})
              </button>
              {([false, true] as const).map((plus) => {
                const subset = matching.filter((g) => !!g.inviter === plus);
                return subset.length ? (
                  <button
                    key={String(plus)}
                    type="button"
                    className={ACTION}
                    onClick={() => select(subset)}
                  >
                    Select {plus ? "+1s" : "primary guests"} only ({subset.length})
                  </button>
                ) : null;
              })}
            </>
          )}
        </div>
        <p className="font-mono text-micro theme-muted">
          Only waiting RSVPs can be selected. Each +1 has their own checkbox. Anyone who was in
          before is left out of select all. Changing filters or search clears your selection.
        </p>
      </fieldset>
      {shown.length > 0 ? (
        <ul className="mt-2 divide-y theme-divide border-y theme-border">{shown.map(row)}</ul>
      ) : hidden.length === 0 ? (
        <p className="mt-2 border-y theme-border py-5 font-mono text-xs theme-faint">
          {groups.length === 0 ? "nobody has answered yet" : "nobody matches that"}
        </p>
      ) : null}
      {hidden.length > 0 ? (
        <section aria-label="Found outside your filters" className="mt-6">
          <h3 className="font-mono text-xs font-bold">found outside your filters</h3>
          <ul className="mt-2 divide-y theme-divide border-y theme-border">{hidden.map(row)}</ul>
        </section>
      ) : null}
      {total > 0 && (
        <div className="sticky bottom-[calc(4rem+env(safe-area-inset-bottom))] sm:bottom-2 z-10 flex flex-wrap items-center justify-between gap-x-3 rounded-xl border theme-border bg-background px-4 py-2 font-mono text-xs shadow-lg">
          <span role="status">
            {total} selected · {additional} +1s{over ? ` · only ${spaces} spaces left` : ""}
          </span>
          <button type="button" className={ACTION} disabled={busy} onClick={() => select([])}>
            Clear selection
          </button>
          <button
            type="button"
            className="min-h-11 rounded-full bg-foreground px-4 text-background disabled:opacity-50"
            disabled={busy || over}
            onClick={() => void review()}
          >
            Let in selected
          </button>
        </div>
      )}
      <div className="flex gap-x-3">
        <button
          type="button"
          className={ACTION}
          disabled={busy}
          onClick={() => {
            select([]);
            onRefresh();
          }}
        >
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
