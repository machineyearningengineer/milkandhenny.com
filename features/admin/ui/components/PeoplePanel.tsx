import { useEffect, useMemo, useRef, useState } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";

import { Disclosure, DisclosureSummary } from "@/components/Disclosure";
import { adminPeopleQuery } from "@/features/attendee-operations/admin-people.queries";
import type {
  PersonDirectoryEntry,
  PurchaserContactDirectoryEntry,
} from "@/features/attendee-operations/directory.server";
import type { GlobalAdminPermissionSet } from "@/features/attendee-operations/types";
import { formatMoney } from "@/features/events/types";
import { useActionDialog } from "@/hooks/useActionDialog";
import { useHasMounted } from "@/hooks/useHasMounted";
import type { AdminDestination } from "../admin-places";
import { formatLondonDateTime } from "../format";
import { PersonFiles } from "./PersonFiles";
import { DANGER, Group, MAIN, QUIET, Row } from "./PersonParts";
import { AdminLoadError, AdminLoading } from "./AdminLoadState";
import { useAdminChoice } from "../hooks/useAdminChoice";
import { useRemembered } from "../hooks/useRemembered";
import { AdminStatus } from "./AdminStatus";
import { AdminTextField as Field } from "./AdminTextField";
import { readErrorMessage, type AuthFetch, type StepUpHelpers } from "./event-tools";
import { filterFirst, OutsideFilter } from "./OutsideFilter";
import { useTicketActions } from "./use-ticket-actions";

type Account = PersonDirectoryEntry;
type Ticket = {
  id: string;
  eventSlug: string;
  eventTitle: string;
  holderName: string;
  status: string;
  startsAt: string;
  paid: boolean;
  invited: boolean;
  checkedInAt?: string;
  broughtBy?: string;
  amountPaidMinor?: number;
  currency?: string;
  /** Their last ticket email came back or failed. */
  emailFailed: boolean;
};
/** Someone with an account and someone who only has a ticket are both just a person here. */
type Someone = {
  id: string;
  name: string;
  email?: string;
  tickets: Ticket[];
  account?: Account;
};
const SHOWS = ["everyone", "needs fixing", "helpers", "can send files"] as const;
type Show = (typeof SHOWS)[number];

function everyone(data?: {
  people: Account[];
  purchaserContacts: PurchaserContactDirectoryEntry[];
}): Someone[] {
  if (!data) return [];
  return [
    ...data.people.map((account) => ({
      id: account.personId,
      name: account.canonicalName ?? account.tickets[0]?.holderName ?? "No name yet",
      email: account.verifiedEmails[0] ?? account.identities[0]?.masked,
      account,
      tickets: account.tickets.map((ticket) => ({
        ...ticket,
        emailFailed: ticket.communication.failed > 0,
      })),
    })),
    ...data.purchaserContacts.map((contact) => ({
      id: contact.contactId,
      name: contact.name ?? contact.tickets[0]?.holderName ?? "No name yet",
      email: contact.emailHint,
      tickets: contact.tickets.map((ticket) => ({
        ...ticket,
        emailFailed: ticket.deliveryNeedsAttention,
      })),
    })),
  ].toSorted((left, right) => left.name.localeCompare(right.name));
}

const active = (role: { status: string }) => role.status === "active";
const isHelper = ({ account }: Someone) =>
  Boolean(account && [...account.globalRoles, ...account.eventRoles].some(active));
const canSend = ({ account }: Someone) =>
  account?.accountPermissions.includes("create_transfers") ?? false;
const isBlocked = ({ account }: Someone) => account?.access.acquisitionStatus === "restricted";
const isLive = (ticket: Ticket) => ticket.status === "valid";
const needsFixing = (person: Someone) =>
  person.tickets.some((ticket) => isLive(ticket) && ticket.emailFailed);

/** Find someone, open them, and do the thing. Their page takes the list's place. */
export function PeoplePanel({
  authFetch,
  onError,
  onStatus,
  ensureStepUpToken,
  withStepUpHeaders,
  personId,
  initialSearch = "",
  onPersonChange,
  onNavigate,
  permissions,
}: StepUpHelpers & {
  authFetch: AuthFetch;
  onError: (message: string) => void;
  onStatus: (message: string) => void;
  /** A person, or one of their tickets, since a link from an alert only knows the ticket. */
  personId?: string;
  initialSearch?: string;
  onPersonChange: (personId?: string) => void;
  onNavigate: (destination: AdminDestination) => void;
  permissions: GlobalAdminPermissionSet;
}) {
  const hydrated = useHasMounted();
  const [query, setQuery] = useRemembered("people-search", initialSearch);
  const [search, setSearch] = useState(initialSearch);
  const [show, setShow] = useAdminChoice<Show>(
    "people-show",
    "everyone",
    SHOWS,
    initialSearch ? "everyone" : undefined,
  );
  const lastOpened = useRef<string>(undefined);

  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(query.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [query]);

  const listQuery = useQuery({ ...adminPeopleQuery(search), placeholderData: keepPreviousData });
  const people = useMemo(() => everyone(listQuery.data), [listQuery.data]);
  const matching = (list: Someone[]) =>
    list.find(
      (person) => person.id === personId || person.tickets.some((ticket) => ticket.id === personId),
    );
  const listed = personId ? matching(people) : undefined;
  // Opened from a link, so they may not be in the list that is loaded.
  const linkedQuery = useQuery({
    ...adminPeopleQuery(personId ?? ""),
    enabled: Boolean(personId && !listed),
  });
  const person = listed ?? (personId ? matching(everyone(linkedQuery.data)) : undefined);

  // Coming back puts the list where it was left.
  useEffect(() => {
    if (personId) {
      lastOpened.current = person?.id;
      return;
    }
    if (!lastOpened.current) return;
    const row = document.getElementById(`person-${lastOpened.current}`);
    lastOpened.current = undefined;
    row?.scrollIntoView({ block: "center" });
    row?.focus({ preventScroll: true });
  }, [personId, person?.id]);

  if (personId) {
    if (person)
      return (
        <PersonPage
          key={person.id}
          person={person}
          authFetch={authFetch}
          onError={onError}
          onStatus={onStatus}
          stepUp={{ ensureStepUpToken, withStepUpHeaders }}
          onBack={() => onPersonChange(undefined)}
          onMoved={onPersonChange}
          onNavigate={onNavigate}
          permissions={permissions}
        />
      );
    return (
      <div>
        <BackToPeople onClick={() => onPersonChange(undefined)} />
        {linkedQuery.error ? (
          <AdminLoadError
            message={linkedQuery.error.message}
            retry={() => void linkedQuery.refetch()}
            retrying={linkedQuery.isFetching}
          />
        ) : linkedQuery.isFetching || listQuery.isPending ? (
          <AdminLoading label="Opening…" />
        ) : (
          <p className="mt-4 font-serif text-lg">They're not here any more.</p>
        )}
      </div>
    );
  }

  const counts: Record<Show, number> = {
    everyone: people.length,
    "needs fixing": people.filter(needsFixing).length,
    helpers: people.filter(isHelper).length,
    "can send files": people.filter(canSend).length,
  };
  const wanted = counts[show] ? show : "everyone";
  const { rows: visible, inside } = filterFirst(
    people,
    {
      everyone: () => true,
      "needs fixing": needsFixing,
      helpers: isHelper,
      "can send files": canSend,
    }[wanted],
    Boolean(search),
  );

  return (
    <section aria-label="People" inert={!hydrated}>
      <input
        id="people-search"
        type="search"
        aria-label="Find someone"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder="name, email or ticket"
        className="min-h-12 w-full rounded border theme-border bg-transparent px-3 font-mono text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--prose-hashtag)]"
      />
      {listQuery.error ? (
        <div className="mt-5">
          <AdminLoadError
            message={listQuery.error.message}
            retry={() => void listQuery.refetch()}
            retrying={listQuery.isFetching}
          />
        </div>
      ) : !listQuery.data ? (
        <div className="mt-5">
          <AdminLoading label="Loading people…" />
        </div>
      ) : (
        <>
          <div role="group" aria-label="Show" className="mt-2 flex flex-wrap gap-x-4">
            {(Object.keys(counts) as Show[])
              .filter((name) => name === "everyone" || counts[name] > 0)
              .map((name) => (
                <button
                  key={name}
                  type="button"
                  onClick={() => setShow(name)}
                  aria-pressed={wanted === name}
                  className={`min-h-11 font-mono text-xs hover:opacity-70 ${
                    wanted === name
                      ? "font-bold text-foreground underline decoration-[var(--prose-hashtag)] decoration-2 underline-offset-8"
                      : "theme-muted"
                  }`}
                >
                  {name} {counts[name]}
                </button>
              ))}
          </div>
          {visible.length ? (
            <ul className="divide-y theme-divide border-y theme-border">
              {visible.map((item, index) => (
                <li key={item.id}>
                  {index === inside ? <OutsideFilter filter={wanted} /> : null}
                  <button
                    id={`person-${item.id}`}
                    type="button"
                    onClick={() => onPersonChange(item.id)}
                    className="flex min-h-12 w-full items-center gap-3 py-2 text-left hover:opacity-70"
                  >
                    <span className="min-w-0 flex-1 truncate font-serif text-base">
                      {item.name}
                    </span>
                    <RowNote person={item} />
                    <span aria-hidden="true" className="theme-faint">
                      ›
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="border-y theme-border py-6 font-serif text-lg">
              {search ? `Nobody matches “${search}”.` : "Nobody here yet."}
            </p>
          )}
          {listQuery.data.more ? (
            <p className="mt-3 font-mono text-xs theme-muted">
              There are more people than this. Search to find them.
            </p>
          ) : null}
        </>
      )}
    </section>
  );
}

/** Only what is out of the ordinary is said. */
function RowNote({ person }: { person: Someone }) {
  const note = isBlocked(person)
    ? { tone: "danger" as const, text: "blocked" }
    : needsFixing(person)
      ? { tone: "danger" as const, text: "email didn't arrive" }
      : isHelper(person)
        ? { tone: "neutral" as const, text: "helper" }
        : person.tickets.length && !person.tickets.some(isLive)
          ? { tone: "neutral" as const, text: "no ticket now" }
          : person.tickets.filter(isLive).length > 1
            ? {
                tone: "neutral" as const,
                text: `${person.tickets.filter(isLive).length} tickets`,
              }
            : null;
  return note ? (
    <AdminStatus tone={note.tone} className="shrink-0 font-mono text-micro">
      {note.text}
    </AdminStatus>
  ) : null;
}

function BackToPeople({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="min-h-11 font-mono text-xs theme-muted hover:text-foreground"
    >
      ‹ everyone
    </button>
  );
}

type AccountAction =
  | "sign-out"
  | "restrict"
  | "restore"
  | "remove-email"
  | "grant-transfer-creator"
  | "revoke-transfer-creator";

function PersonPage({
  person,
  authFetch,
  onError,
  onStatus,
  stepUp,
  onBack,
  onMoved,
  onNavigate,
  permissions,
}: {
  person: Someone;
  authFetch: AuthFetch;
  onError: (message: string) => void;
  onStatus: (message: string) => void;
  stepUp: StepUpHelpers;
  onBack: () => void;
  /** A new email makes someone without an account a new entry, so follow their ticket. */
  onMoved: (personId: string) => void;
  onNavigate: (destination: AdminDestination) => void;
  permissions: GlobalAdminPermissionSet;
}) {
  const queryClient = useQueryClient();
  const { confirm, prompt, dialog } = useActionDialog();
  const [busy, setBusy] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const reload = () => queryClient.invalidateQueries({ queryKey: ["admin"] });
  const tickets = useTicketActions({
    authFetch,
    onError,
    onStatus,
    confirmAction: confirm,
    stepUp,
    onChanged: reload,
  });
  const live = person.tickets.filter(isLive);
  const [openTicketId, setOpenTicketId] = useState<string | undefined>(
    () => (live.find((ticket) => ticket.emailFailed) ?? live[0])?.id,
  );
  const { account } = person;

  useEffect(() => {
    window.scrollTo({ top: 0 });
    headingRef.current?.focus({ preventScroll: true });
  }, []);

  const change = async (action: AccountAction, identifierId?: string) => {
    if (!account) return;
    let reason = "From their page in the admin";
    if (action === "restrict") {
      const said = await prompt({
        title: `Block ${person.name}?`,
        description:
          "They can't get new tickets, or be made a helper. Tickets they already have still work.",
        label: "why?",
        required: true,
        confirmLabel: "block them",
        intent: "danger",
        validate: (value) => (value.trim().length < 3 ? "Say a little more." : null),
      });
      if (!said?.trim()) return;
      reason = said.trim();
    } else if (action === "sign-out" || action === "remove-email") {
      const confirmed = await confirm(
        action === "sign-out"
          ? {
              title: `Sign ${person.name} out?`,
              description: "On every device. They can sign straight back in.",
              confirmLabel: "sign them out",
              intent: "danger",
            }
          : {
              title: "Remove this email?",
              description:
                "They can't sign in with it any more, and they're signed out everywhere.",
              confirmLabel: "remove email",
              intent: "danger",
            },
      );
      if (!confirmed) return;
    }
    const step = await stepUp.ensureStepUpToken();
    if (!step.ok) {
      if (!step.cancelled) onError(step.error ?? "Step-up failed");
      return;
    }
    setBusy(true);
    onError("");
    try {
      const response = await authFetch("/api/admin/operations/people", {
        method: "PATCH",
        headers: stepUp.withStepUpHeaders(step.token, { "content-type": "application/json" }),
        body: JSON.stringify({ personId: account.personId, action, reason, identifierId }),
      });
      if (!response.ok) throw new Error(await readErrorMessage(response, "That didn't work"));
      onStatus(
        {
          "sign-out": `${person.name} is signed out everywhere`,
          restrict: `${person.name} is blocked`,
          restore: `${person.name} is unblocked`,
          "remove-email": "Email removed",
          "grant-transfer-creator": `${person.name} can send files`,
          "revoke-transfer-creator": `${person.name} can't send new files`,
        }[action],
      );
      await reload();
    } catch (error) {
      onError(error instanceof Error ? error.message : "That didn't work");
    } finally {
      setBusy(false);
    }
  };

  const emails = account?.identities.filter((identity) => identity.status !== "removed") ?? [];
  // One confirmed email is already under their name.
  const shownEmails = emails.length === 1 && emails[0]?.status === "verified" ? [] : emails;
  const sessions = account?.access.activeSessions ?? 0;
  const blocked = isBlocked(person);
  const canSendFiles = account?.accountPermissions.includes("create_transfers") ?? false;

  return (
    <article aria-labelledby="person-heading" className="max-w-2xl">
      <BackToPeople onClick={onBack} />
      <h2
        id="person-heading"
        ref={headingRef}
        tabIndex={-1}
        className="font-serif text-3xl focus:outline-none"
      >
        {person.name}
      </h2>
      <p className="mt-1 break-words font-mono text-xs theme-muted">{person.email}</p>
      {blocked ? (
        <p className="mt-2 font-mono text-xs">
          <AdminStatus tone="danger">
            Blocked
            {account?.access.restrictionReason ? `: ${account.access.restrictionReason}` : ""}
          </AdminStatus>
        </p>
      ) : null}

      <Group title={person.tickets.length === 1 ? "Ticket" : "Tickets"}>
        {person.tickets.length ? (
          person.tickets.map((ticket) => (
            <TicketRow
              key={ticket.id}
              ticket={ticket}
              personName={person.name}
              open={openTicketId === ticket.id}
              onToggle={() =>
                setOpenTicketId((current) => (current === ticket.id ? undefined : ticket.id))
              }
              actions={tickets}
              permissions={permissions}
              onEmailChanged={() => {
                if (!account) onMoved(ticket.id);
              }}
              onSeeInvite={() =>
                onNavigate({ section: "events", event: ticket.eventSlug, tab: "guests" })
              }
            />
          ))
        ) : (
          <Row label="No tickets" />
        )}
      </Group>

      <Group title="Signing in">
        {account ? (
          <>
            {shownEmails.map((identity) => (
              <Row
                key={identity.id}
                label={identity.masked}
                note={identity.status === "pending" ? "not confirmed yet" : undefined}
              >
                {identity.status === "verified" &&
                emails.filter(({ status }) => status === "verified").length > 1 ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void change("remove-email", identity.id)}
                    className={DANGER}
                  >
                    remove
                  </button>
                ) : null}
              </Row>
            ))}
            <Row
              label={
                sessions
                  ? `Signed in on ${sessions} ${sessions === 1 ? "device" : "devices"}`
                  : "Not signed in now"
              }
              note={
                account.access.lastSeenAt
                  ? `last here ${formatLondonDateTime(account.access.lastSeenAt)}`
                  : undefined
              }
            >
              {sessions ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void change("sign-out")}
                  className={QUIET}
                >
                  sign them out
                </button>
              ) : null}
            </Row>
          </>
        ) : (
          <Row label="Hasn't signed in yet" note="their ticket email has the link" />
        )}
      </Group>

      {account ? (
        <Group title="What they can do">
          {account.globalRoles.filter(active).map((role) => (
            <Row key={role.role} label={`Use this admin as ${role.role}`}>
              {permissions.manageGlobalSettings ? (
                <button
                  type="button"
                  onClick={() => onNavigate({ section: "settings", tab: "team" })}
                  className={QUIET}
                >
                  change
                </button>
              ) : null}
            </Row>
          ))}
          {account.eventRoles.filter(active).map((role) => (
            <Row
              key={`${role.eventSlug}:${role.label}`}
              label={role.label}
              note={
                person.tickets.find((ticket) => ticket.eventSlug === role.eventSlug)?.eventTitle ??
                role.eventSlug.replaceAll("-", " ")
              }
            >
              {permissions.manageEvents ? (
                <button
                  type="button"
                  onClick={() =>
                    onNavigate({ section: "events", event: role.eventSlug, tab: "door" })
                  }
                  className={QUIET}
                >
                  change
                </button>
              ) : null}
            </Row>
          ))}
          <Row label={blocked ? "Can't get new tickets" : "Can get new tickets"}>
            <button
              type="button"
              disabled={busy}
              onClick={() => void change(blocked ? "restore" : "restrict")}
              className={blocked ? QUIET : DANGER}
            >
              {blocked ? "unblock" : "block"}
            </button>
          </Row>
        </Group>
      ) : null}

      {account ? (
        <PersonFiles
          personId={account.personId}
          name={person.name}
          canSend={canSendFiles}
          busy={busy}
          onAllow={
            blocked && !canSendFiles
              ? undefined
              : () =>
                  void change(canSendFiles ? "revoke-transfer-creator" : "grant-transfer-creator")
          }
          authFetch={authFetch}
          stepUp={stepUp}
          confirm={confirm}
          permissions={permissions}
          onError={onError}
          onStatus={onStatus}
          onNavigate={onNavigate}
        />
      ) : null}

      {account?.auditTimeline.length ? (
        <Disclosure className="mt-8 border-y theme-border">
          <DisclosureSummary className="min-h-11 cursor-pointer py-3 font-mono text-xs theme-muted">
            history
          </DisclosureSummary>
          <ol className="divide-y theme-divide pb-2 font-mono text-micro">
            {account.auditTimeline.map((event, index) => (
              <li key={`${event.createdAt}:${index}`} className="py-2">
                <p>{event.action.replaceAll(/[._-]/g, " ")}</p>
                <p className="theme-muted">
                  {formatLondonDateTime(event.createdAt)}
                  {event.reason ? `, ${event.reason}` : ""}
                </p>
              </li>
            ))}
          </ol>
        </Disclosure>
      ) : null}
      {dialog}
    </article>
  );
}

function ticketNote(ticket: Ticket): { text: string; tone: "danger" | "positive" | "neutral" } {
  if (ticket.status === "refunded") return { text: "refunded", tone: "neutral" };
  if (ticket.status !== "valid") return { text: "cancelled", tone: "neutral" };
  if (ticket.checkedInAt) return { text: "in", tone: "positive" };
  if (ticket.emailFailed) return { text: "email didn't arrive", tone: "danger" };
  if (ticket.invited) return { text: "hasn't accepted yet", tone: "neutral" };
  return { text: "", tone: "neutral" };
}

function TicketRow({
  ticket,
  personName,
  open,
  onToggle,
  actions,
  permissions,
  onEmailChanged,
  onSeeInvite,
}: {
  ticket: Ticket;
  personName: string;
  open: boolean;
  onToggle: () => void;
  actions: ReturnType<typeof useTicketActions>;
  permissions: GlobalAdminPermissionSet;
  onEmailChanged: () => void;
  onSeeInvite: () => void;
}) {
  const [editing, setEditing] = useState<{ name: string; email: string } | null>(null);
  const busy = actions.busyTicketId === ticket.id;
  const live = isLive(ticket);
  const note = ticketNote(ticket);
  const run = (action: Parameters<typeof actions.runTicketAction>[2]) =>
    void actions.runTicketAction(ticket.eventSlug, ticket, action);
  const edit = () => setEditing({ name: ticket.holderName, email: "" });
  const facts = [
    formatLondonDateTime(ticket.startsAt),
    ticket.paid
      ? ticket.amountPaidMinor !== undefined && ticket.currency
        ? `paid ${formatMoney(ticket.amountPaidMinor, ticket.currency)}`
        : "paid"
      : "free",
    ...(ticket.holderName !== personName ? [`for ${ticket.holderName}`] : []),
    ...(ticket.broughtBy ? [`with ${ticket.broughtBy}`] : []),
  ].join(", ");

  return (
    <li>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="flex min-h-14 w-full items-center justify-between gap-3 py-2 text-left hover:opacity-70"
      >
        <span className="min-w-0">
          <span className="block truncate font-serif text-lg">{ticket.eventTitle}</span>
          <span className="block font-mono text-micro theme-muted">{facts}</span>
        </span>
        {note.text ? (
          <AdminStatus tone={note.tone} className="shrink-0 font-mono text-micro">
            {note.text}
          </AdminStatus>
        ) : null}
      </button>
      {open ? (
        <div className="pb-4">
          {editing ? (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                const email = editing.email.trim();
                void actions
                  .saveHolder(
                    ticket.eventSlug,
                    ticket.id,
                    { holderName: editing.name.trim(), ...(email ? { email } : {}) },
                    Boolean(email) && live,
                  )
                  .then((saved) => {
                    if (!saved) return;
                    setEditing(null);
                    if (email) onEmailChanged();
                  });
              }}
              className="grid gap-3"
            >
              <Field
                label="name on the ticket"
                value={editing.name}
                onChange={(name) => setEditing((current) => current && { ...current, name })}
              />
              <Field
                label="new email"
                type="email"
                value={editing.email}
                onChange={(email) => setEditing((current) => current && { ...current, email })}
                hint="leave empty to keep the one they have"
              />
              <div className="flex items-center gap-5">
                <button type="submit" disabled={busy || !editing.name.trim()} className={MAIN}>
                  {busy
                    ? "saving…"
                    : editing.email.trim() && live
                      ? "save and send ticket"
                      : "save"}
                </button>
                <button type="button" onClick={() => setEditing(null)} className={QUIET}>
                  cancel
                </button>
              </div>
            </form>
          ) : (
            <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
              {permissions.manageTickets && ticket.invited && live ? (
                <button type="button" onClick={onSeeInvite} className={MAIN}>
                  open in guest list
                </button>
              ) : null}
              {permissions.manageTickets && live && !ticket.invited ? (
                <>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={ticket.emailFailed ? edit : () => run("resend")}
                    className={MAIN}
                  >
                    {ticket.emailFailed ? "fix their email" : "email ticket again"}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => run(ticket.checkedInAt ? "unredeem" : "redeem")}
                    className={QUIET}
                  >
                    {ticket.checkedInAt ? "not in after all" : "let them in"}
                  </button>
                  {ticket.emailFailed ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => run("resend")}
                      className={QUIET}
                    >
                      send again
                    </button>
                  ) : (
                    <button type="button" disabled={busy} onClick={edit} className={QUIET}>
                      edit
                    </button>
                  )}
                </>
              ) : null}
              <a
                href={`/ticket/${ticket.id}?preview=1`}
                target="_blank"
                rel="noreferrer noopener"
                className={`content-center ${QUIET}`}
              >
                see ticket
              </a>
              {live && ticket.paid && permissions.executeRefunds ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => run("refund")}
                  className={`${DANGER} sm:ml-auto`}
                >
                  refund
                </button>
              ) : null}
              {live && !ticket.paid && !ticket.invited && permissions.manageTickets ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => run("void")}
                  className={`${DANGER} sm:ml-auto`}
                >
                  cancel ticket
                </button>
              ) : null}
              {busy ? (
                <span role="status" className="font-mono text-micro theme-muted">
                  working…
                </span>
              ) : null}
            </div>
          )}
        </div>
      ) : null}
    </li>
  );
}
