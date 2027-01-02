"use client";

import { Link } from "@tanstack/react-router";
import { SITE_TIME_ZONE } from "@/lib/shared/config";
import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { AppSelect } from "@/components/AppSelect";
import { Disclosure, DisclosureSummary } from "@/components/Disclosure";
import { adminTicketInvitationsQuery } from "@/features/attendee-operations/admin-ticket-invitations.queries";
import type { GlobalAdminPermissionSet } from "@/features/attendee-operations/types";
import { formatMoney, type EventRecord } from "@/features/events/types";
import { adminGuestRequestsQuery } from "@/features/tickets/admin-guest-requests.queries";
import type { GuestRequestRecord } from "@/features/tickets/checkpoint-types";
import { useAdminAutoRefresh } from "../hooks/useAdminAutoRefresh";
import { AdminFormAction } from "./AdminFormAction";
import { useAdminChoice } from "../hooks/useAdminChoice";
import { useRemembered } from "../hooks/useRemembered";
import { AdminStatus, adminToneTextClass, type AdminStatusTone } from "./AdminStatus";
import { AdminTextField as Field } from "./AdminTextField";
import { EventWaitlistPanel } from "./EventWaitlistPanel";
import {
  readErrorMessage,
  type AdminTicket,
  type AuthFetch,
  type ConfirmAction,
  type EventTicketSummary,
  type StepUpHelpers,
} from "./event-tools";
import { matchesSearch } from "@/lib/shared/search-text";
import { filterFirst, OutsideFilter } from "./OutsideFilter";
import { useTicketActions } from "./use-ticket-actions";

const FIRST_ROWS = 60;

export type GuestState = "to arrive" | "in" | "invited" | "gone";
const FILTERS = ["everyone", "to arrive", "in", "invited", "gone"] as const;
type Filter = (typeof FILTERS)[number];
const GUEST_ORDERS = ["name", "newest"] as const;

const TONES: Record<GuestState, AdminStatusTone> = {
  "to arrive": "neutral",
  in: "positive",
  invited: "attention",
  gone: "neutral",
};

/** The one word that says where a guest is, and so what can be done next. */
export function guestState(
  ticket: Pick<AdminTicket, "status" | "redeemedAt">,
  invitation?: Pick<AdminTicketInvitation, "status">,
): GuestState {
  if (ticket.status !== "valid") return "gone";
  if (ticket.redeemedAt) return "in";
  return invitation?.status === "pending" || invitation?.status === "expired"
    ? "invited"
    : "to arrive";
}

function londonDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "date unavailable"
    : date.toLocaleString("en-GB", {
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
        timeZone: SITE_TIME_ZONE,
      });
}

type AdminTicketInvitation = {
  id: string;
  ticketId: string;
  holderName: string;
  recipientEmail: string;
  ticketTypeId: string;
  ticketTypeName: string;
  status: "pending" | "claimed" | "cancelled" | "expired";
  createdAt: string;
  expiresAt: string;
  claimedAt?: string;
  cancelledAt?: string;
};
const EMPTY_INVITATIONS: AdminTicketInvitation[] = [];

export function TicketSalesBreakdown({
  summary,
}: {
  summary: Pick<EventTicketSummary, "byType" | "currency" | "netMinor">;
}) {
  const ticketTypes = Object.entries(summary.byType);

  return (
    <Disclosure>
      <DisclosureSummary className="min-h-11 cursor-pointer list-none font-mono marker:content-none">
        <span className="block text-micro theme-muted">net ticket sales</span>
        <span className="text-lg text-foreground">
          {summary.currency && summary.netMinor !== undefined
            ? formatMoney(summary.netMinor, summary.currency)
            : "—"}
        </span>
      </DisclosureSummary>
      {ticketTypes.length > 0 ? (
        <ul className="mt-2 space-y-1 border-l theme-border pl-3 font-mono text-micro">
          {ticketTypes.map(([id, type]) => (
            <li key={id} className="flex justify-between gap-3">
              <span className="min-w-0 truncate theme-muted">{type.name}</span>
              <span className="shrink-0 text-foreground">
                {type.valid}
                {type.reserved > 0 ? ` + ${type.reserved} held` : ""}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </Disclosure>
  );
}

/** Issue one complimentary ticket and invite its named holder to claim it. */
function AddGuestForm({
  event,
  availability,
  eventUsed,
  authFetch,
  onError,
  onStatus,
  onIssued,
  confirmAction,
  initialName,
}: {
  event: EventRecord;
  availability: EventTicketSummary["byType"];
  eventUsed: number;
  authFetch: AuthFetch;
  onError: (message: string) => void;
  onStatus: (message: string) => void;
  onIssued: () => Promise<void>;
  confirmAction: ConfirmAction;
  initialName: string;
}) {
  const typeId = useId();
  const [name, setName] = useState(initialName);
  const [email, setEmail] = useState("");
  const [ticketTypeId, setTicketTypeId] = useState(event.ticketTypes[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const typeRemaining = availability[ticketTypeId]?.remaining ?? 0;
  const eventCapacity =
    event.capacity ?? event.ticketTypes.reduce((total, type) => total + type.quantity, 0);
  const eventOverBy = Math.max(0, eventUsed + 1 - eventCapacity);
  const selectedType = event.ticketTypes.find((type) => type.id === ticketTypeId);
  const selectedTypeAvailability = availability[ticketTypeId];
  const typeOverBy = selectedType
    ? Math.max(
        0,
        (selectedTypeAvailability?.valid ?? 0) +
          (selectedTypeAvailability?.reserved ?? 0) +
          1 -
          selectedType.quantity,
      )
    : 0;
  const needsCapacityOverride = eventOverBy > 0 || typeOverBy > 0 || typeRemaining < 1;

  const submit = async () => {
    if (!name.trim() || !email.trim()) {
      onError("Enter the ticket holder's name and email address");
      return;
    }
    if (needsCapacityOverride) {
      const confirmed = await confirmAction({
        title: "Send beyond capacity?",
        description:
          eventOverBy > 0
            ? `This ticket will put ${event.title} ${eventOverBy} ${eventOverBy === 1 ? "person" : "people"} over its maximum of ${eventCapacity}.`
            : `This ticket will put ${selectedType?.name ?? "this ticket type"} ${typeOverBy} ${typeOverBy === 1 ? "ticket" : "tickets"} over its allocation of ${selectedType?.quantity ?? 0}. The event itself still has room.`,
        confirmLabel: "send anyway",
        intent: "danger",
      });
      if (!confirmed) return;
    }
    setBusy(true);
    onError("");
    try {
      const response = await authFetch(`/api/admin/events/${event.slug}/tickets`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "invite",
          holderName: name.trim(),
          email: email.trim(),
          ticketTypeId,
          overrideCapacity: needsCapacityOverride,
        }),
      });
      if (!response.ok) throw new Error(await readErrorMessage(response, "Failed to add guest"));
      const data = (await response.json().catch(() => null)) as { emailQueued?: boolean } | null;
      onStatus(
        data?.emailQueued
          ? `Ticket sent to ${email.trim()}`
          : `Ticket reserved for ${name.trim()}, but the email didn't send`,
      );
      setName("");
      setEmail("");
      await onIssued();
    } catch (error) {
      onError(error instanceof Error ? error.message : "Failed to add guest");
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      onSubmit={(formEvent) => {
        formEvent.preventDefault();
        void submit();
      }}
      aria-label="Add a guest"
      className="mt-3 grid gap-3 border-y theme-border py-4 sm:grid-cols-2"
    >
      <Field label="name" value={name} onChange={setName} />
      <Field label="email" value={email} onChange={setEmail} type="email" />
      {event.ticketTypes.length > 1 ? (
        <div>
          <label htmlFor={typeId} className="font-mono text-micro theme-muted tracking-wide">
            ticket type
          </label>
          <AppSelect
            id={typeId}
            value={ticketTypeId}
            onValueChange={setTicketTypeId}
            options={event.ticketTypes.map((type) => ({
              value: type.id,
              label: `${type.name}${(availability[type.id]?.remaining ?? 0) === 0 ? " (sold out)" : ""}`,
            }))}
            variant="field"
            className="mt-1 rounded text-sm"
          />
        </div>
      ) : null}
      <p className="self-end pb-1 font-mono text-micro leading-relaxed theme-faint">
        Free, and holds a place now. They get an email to accept.
      </p>
      <div className="sm:col-span-2">
        <button
          type="submit"
          disabled={busy || !ticketTypeId}
          className="min-h-11 rounded bg-foreground px-4 font-mono text-xs text-background disabled:opacity-50"
        >
          {busy ? "sending…" : "send their ticket"}
        </button>
      </div>
    </form>
  );
}

/** Scanners' "can we add this person?" — approve comps them straight on. */
function GuestRequestsAdmin({
  event,
  authFetch,
  onError,
  onStatus,
  onDecided,
}: {
  event: EventRecord;
  authFetch: AuthFetch;
  onError: (message: string) => void;
  onStatus: (message: string) => void;
  onDecided: () => Promise<void>;
}) {
  const queryClient = useQueryClient();
  const requestsQuery = useQuery(adminGuestRequestsQuery(event.slug));
  const requests: GuestRequestRecord[] | null = requestsQuery.data ?? null;
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      await queryClient.fetchQuery({ ...adminGuestRequestsQuery(event.slug), staleTime: 0 });
    } catch (error) {
      onError(error instanceof Error ? error.message : "Failed to load guest requests");
    }
  }, [queryClient, event.slug, onError]);

  useEffect(() => {
    if (requestsQuery.error) onError(requestsQuery.error.message);
  }, [requestsQuery.error, onError]);

  const decide = async (request: GuestRequestRecord, approve: boolean) => {
    setBusy(true);
    onError("");
    try {
      const response = await authFetch(`/api/admin/events/${event.slug}/guest-requests`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: request.id, action: approve ? "approve" : "decline" }),
      });
      if (!response.ok) throw new Error(await readErrorMessage(response, "Failed to decide"));
      onStatus(
        approve
          ? `${request.name} is on the list, with a free ticket`
          : `${request.name} won't be added`,
      );
      await load();
      if (approve) await onDecided();
    } catch (error) {
      onError(error instanceof Error ? error.message : "Failed to decide");
    } finally {
      setBusy(false);
    }
  };

  const pending = (requests ?? []).filter((request) => request.status === "pending");
  if (requests === null || pending.length === 0) return null;

  return (
    <div className="mb-6">
      <h3 className="font-mono text-xs font-bold">asked for at the door</h3>
      <ul className="mt-2 divide-y theme-divide">
        {pending.map((request) => (
          <li key={request.id} className="flex items-center justify-between gap-3 py-2">
            <div className="min-w-0">
              <p className="truncate font-mono text-sm text-foreground">{request.name}</p>
              <p className="font-mono text-micro theme-muted">
                asked by {request.requestedBy},{" "}
                {new Date(request.createdAt).toLocaleTimeString("en-GB", {
                  hour: "2-digit",
                  minute: "2-digit",
                  timeZone: SITE_TIME_ZONE,
                })}
              </p>
            </div>
            <div className="flex shrink-0 gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => void decide(request, true)}
                className="min-h-11 rounded bg-foreground px-3 font-mono text-micro text-background disabled:opacity-50"
              >
                let them in
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void decide(request, false)}
                className="min-h-11 rounded border theme-border-strong px-3 font-mono text-micro text-foreground disabled:opacity-50"
              >
                no
              </button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

const MAIN =
  "min-h-11 rounded bg-foreground px-4 font-mono text-xs text-background hover:opacity-80 disabled:opacity-50";
const QUIET =
  "min-h-11 font-mono text-xs underline underline-offset-4 hover:opacity-70 disabled:opacity-50";
const DANGER = `${QUIET} text-[var(--status-danger)] sm:ml-auto`;

/** Everyone with a ticket. Tap a name to see what can be done for them. */
export function EventGuests({
  event,
  summary,
  authFetch,
  onError,
  onStatus,
  reload,
  confirmAction,
  stepUp,
  permissions,
  startAdding = false,
}: {
  event: EventRecord;
  summary: EventTicketSummary;
  authFetch: AuthFetch;
  onError: (message: string) => void;
  onStatus: (message: string) => void;
  reload: () => Promise<void>;
  confirmAction: ConfirmAction;
  stepUp: StepUpHelpers;
  permissions: GlobalAdminPermissionSet;
  startAdding?: boolean;
}) {
  const [query, setQuery] = useRemembered(`guests-search:${event.slug}`, "");
  const [savedFilter, setFilter] = useAdminChoice<Filter>(
    `guests-show:${event.slug}`,
    "everyone",
    FILTERS,
  );
  const [order, setOrder] = useAdminChoice("guests-order", "name", GUEST_ORDERS);
  const newestFirst = order === "newest";
  const [showAll, setShowAll] = useState(false);
  const [adding, setAdding] = useState(startAdding);
  const [openTicketId, setOpenTicketId] = useState<string>();
  const { busyTicketId, setBusyTicketId, runTicketAction, saveHolder } = useTicketActions({
    authFetch,
    onError,
    onStatus,
    confirmAction,
    stepUp,
    onChanged: reload,
  });
  const [busyInvitationId, setBusyInvitationId] = useState<string | null>(null);
  const [editingTicket, setEditingTicket] = useState<{
    id: string;
    name: string;
    email: string;
  } | null>(null);
  const [exchangingTicket, setExchangingTicket] = useState<{
    id: string;
    holderName: string;
    fromTicketTypeId: string;
    targetTicketTypeId: string;
  } | null>(null);
  const [exchangePaymentLink, setExchangePaymentLink] = useState<{
    ticketId: string;
    url: string;
  } | null>(null);
  const [waitlistOpen, setWaitlistOpen] = useState(false);
  const queryClient = useQueryClient();
  const invitationsQuery = useQuery({
    ...adminTicketInvitationsQuery(event.slug),
    enabled: permissions.manageTickets,
  });
  const invitations: AdminTicketInvitation[] = invitationsQuery.data ?? EMPTY_INVITATIONS;

  const loadInvitations = useCallback(async () => {
    await queryClient.fetchQuery({ ...adminTicketInvitationsQuery(event.slug), staleTime: 0 });
  }, [queryClient, event.slug]);

  useEffect(() => {
    if (invitationsQuery.error) onError(invitationsQuery.error.message);
  }, [invitationsQuery.error, onError]);

  const invitationByTicketId = useMemo(
    () => new Map(invitations.map((invitation) => [invitation.ticketId, invitation])),
    [invitations],
  );
  useAdminAutoRefresh({
    enabled: invitations.some((invitation) => invitation.status === "pending"),
    cadence: "monitoring",
    identity: `event-ticket-invitations:${event.slug}`,
    refreshOnEnable: false,
    refresh: loadInvitations,
  });

  const runInvitationAction = async (
    invitation: AdminTicketInvitation,
    action: "resend-invitation" | "cancel-invitation",
  ) => {
    if (action === "cancel-invitation") {
      const confirmed = await confirmAction({
        title: `Cancel ${invitation.holderName}'s invitation?`,
        description:
          "The acceptance link and reserved ticket will stop working, and the place returns to capacity.",
        confirmLabel: "cancel invitation",
        intent: "danger",
      });
      if (!confirmed) return;
    }
    let headers: Record<string, string> = { "Content-Type": "application/json" };
    if (action === "cancel-invitation") {
      const token = await stepUp.ensureStepUpToken();
      if (!token.ok) {
        if (!token.cancelled) onError(token.error ?? "Step-up failed");
        return;
      }
      headers = stepUp.withStepUpHeaders(token.token, headers);
    }
    setBusyInvitationId(invitation.id);
    onError("");
    try {
      const response = await authFetch(`/api/admin/events/${event.slug}/tickets`, {
        method: "POST",
        headers,
        body: JSON.stringify({ action, invitationId: invitation.id }),
      });
      if (!response.ok) {
        throw new Error(
          await readErrorMessage(
            response,
            action === "cancel-invitation" ? "Cancellation failed" : "Resend failed",
          ),
        );
      }
      const result = (await response.json().catch(() => null)) as {
        emailQueued?: boolean;
      } | null;
      onStatus(
        action === "cancel-invitation"
          ? `${invitation.holderName}'s invitation and ticket cancelled`
          : result?.emailQueued
            ? `Sent again to ${invitation.recipientEmail}`
            : `The invitation email didn't send`,
      );
      await Promise.all([loadInvitations(), reload()]);
    } catch (error) {
      onError(error instanceof Error ? error.message : "Invitation action failed");
    } finally {
      setBusyInvitationId(null);
    }
  };

  const saveEditing = async () => {
    const editing = editingTicket;
    if (!editing) return;
    const saved = await saveHolder(event.slug, editing.id, {
      holderName: editing.name,
      email: editing.email.trim(),
    });
    if (saved) setEditingTicket(null);
  };

  const exchangeTicket = async () => {
    const exchange = exchangingTicket;
    if (!exchange?.targetTicketTypeId) return;
    const from = event.ticketTypes.find((type) => type.id === exchange.fromTicketTypeId);
    const target = event.ticketTypes.find((type) => type.id === exchange.targetTicketTypeId);
    if (!from || !target) return;
    const delta = target.priceMinor - from.priceMinor;
    const confirmed = await confirmAction({
      title: `Change ${exchange.holderName}'s ticket?`,
      description:
        delta < 0
          ? `${from.name} → ${target.name}. ${formatMoney(Math.abs(delta), target.currency)} will return to the original payment method. The QR stays the same.`
          : delta > 0
            ? `${from.name} → ${target.name}. A ${formatMoney(delta, target.currency)} Stripe payment link will be copied for the purchaser. The ticket changes after payment.`
            : `${from.name} → ${target.name}. No money moves and the QR stays the same.`,
      confirmLabel: delta > 0 ? "create payment link" : "change ticket",
      intent: "default",
    });
    if (!confirmed) return;

    const token = await stepUp.ensureStepUpToken();
    if (!token.ok) {
      if (!token.cancelled) onError(token.error ?? "Step-up failed");
      return;
    }
    setBusyTicketId(exchange.id);
    onError("");
    try {
      const response = await authFetch(`/api/admin/events/${event.slug}/tickets`, {
        method: "POST",
        headers: stepUp.withStepUpHeaders(token.token, { "Content-Type": "application/json" }),
        body: JSON.stringify({
          action: "exchange",
          ticketId: exchange.id,
          targetTicketTypeId: exchange.targetTicketTypeId,
        }),
      });
      if (!response.ok) throw new Error(await readErrorMessage(response, "Ticket change failed"));
      const result = (await response.json()) as { state?: string; url?: string; message?: string };
      if (result.state === "checkout" && result.url) {
        setExchangePaymentLink({ ticketId: exchange.id, url: result.url });
        try {
          await navigator.clipboard.writeText(result.url);
          onStatus(`Payment link ready and copied for ${exchange.holderName}`);
        } catch {
          onStatus(`Payment link ready for ${exchange.holderName}`);
        }
      } else {
        onStatus(result.message ?? `${exchange.holderName}'s ticket changed`);
      }
      setExchangingTicket(null);
      await reload();
    } catch (error) {
      onError(error instanceof Error ? error.message : "Ticket change failed");
    } finally {
      setBusyTicketId(null);
    }
  };

  const term = query.trim().toLowerCase();
  const guests = useMemo(() => {
    const rows = summary.tickets.map((ticket) => {
      const invitation = invitationByTicketId.get(ticket.id);
      return { ticket, invitation, state: guestState(ticket, invitation) };
    });
    return rows.toSorted((left, right) =>
      newestFirst
        ? right.ticket.issuedAt.localeCompare(left.ticket.issuedAt)
        : left.ticket.holderName.localeCompare(right.ticket.holderName),
    );
  }, [summary.tickets, invitationByTicketId, newestFirst]);
  const counts = useMemo(() => {
    const result: Record<Filter, number> = {
      everyone: 0,
      "to arrive": 0,
      in: 0,
      invited: 0,
      gone: 0,
    };
    for (const { state } of guests) {
      result[state] += 1;
      if (state !== "gone") result.everyone += 1;
    }
    return result;
  }, [guests]);
  const filters = FILTERS.filter(
    (name) => name === "everyone" || (counts[name] > 0 && counts[name] !== counts.everyone),
  );
  // What was picked last time may have nobody in it now, and then it has no button to undo it.
  const filter = filters.includes(savedFilter) ? savedFilter : "everyone";
  // Everyone means everyone coming. A search still finds cancelled and refunded tickets.
  const { rows: matches, inside } = filterFirst(
    guests.filter(({ ticket }) =>
      matchesSearch(term, [ticket.holderName, ticket.email, ticket.id]),
    ),
    ({ state }) => (filter === "everyone" ? state !== "gone" || Boolean(term) : state === filter),
    Boolean(term),
  );
  const visible = showAll ? matches : matches.slice(0, FIRST_ROWS);
  const canAdd = permissions.manageTickets;

  return (
    <div>
      {permissions.manageEvents ? (
        <GuestRequestsAdmin
          event={event}
          authFetch={authFetch}
          onError={onError}
          onStatus={onStatus}
          onDecided={reload}
        />
      ) : null}

      <div className="flex items-stretch rounded border theme-border focus-within:ring-2 focus-within:ring-[var(--prose-hashtag)]">
        <input
          type="search"
          value={query}
          onChange={(change) => {
            setQuery(change.target.value);
            setShowAll(false);
          }}
          aria-label="Find a guest"
          placeholder="find a guest…"
          className="min-h-12 min-w-0 flex-1 bg-transparent px-3 font-mono text-sm focus:outline-none"
        />
        {canAdd ? (
          <button
            type="button"
            onClick={() => setAdding((current) => !current)}
            aria-expanded={adding}
            className="shrink-0 border-l theme-border px-4 font-mono text-xs hover:opacity-70"
          >
            {adding ? "close" : "+ add"}
          </button>
        ) : null}
      </div>
      {adding ? (
        <AddGuestForm
          event={event}
          availability={summary.byType}
          eventUsed={summary.valid + summary.reserved}
          authFetch={authFetch}
          onError={onError}
          onStatus={onStatus}
          onIssued={async () => {
            setQuery("");
            await Promise.all([reload(), loadInvitations()]);
          }}
          confirmAction={confirmAction}
          initialName={term.includes("@") || matches.length ? "" : query.trim()}
        />
      ) : null}

      <div className="mt-2 flex flex-wrap items-center gap-x-4">
        <div role="group" aria-label="Show" className="flex flex-wrap gap-x-4">
          {filters.map((name) => (
            <button
              key={name}
              type="button"
              onClick={() => {
                setFilter(name);
                setShowAll(false);
              }}
              aria-pressed={filter === name}
              className={`min-h-11 font-mono text-xs hover:opacity-70 ${
                filter === name
                  ? "font-bold text-foreground underline decoration-[var(--prose-hashtag)] decoration-2 underline-offset-8"
                  : "theme-muted"
              }`}
            >
              {name} {counts[name]}
            </button>
          ))}
        </div>
        {guests.length > 1 ? (
          <button
            type="button"
            onClick={() => setOrder(newestFirst ? "name" : "newest")}
            className="ml-auto min-h-11 font-mono text-xs theme-muted hover:text-foreground"
          >
            {newestFirst ? "newest first" : "a to z"}
            <span className="sr-only">, change order</span>
          </button>
        ) : null}
      </div>

      {matches.length === 0 ? (
        <div className="border-y theme-border py-6">
          <p className="font-serif text-lg">
            {term ? `Nobody called “${query.trim()}”.` : "Nobody here yet."}
          </p>
          {canAdd && !adding ? (
            <button type="button" onClick={() => setAdding(true)} className={`mt-3 ${MAIN}`}>
              {term ? "add them" : "add a guest"}
            </button>
          ) : null}
        </div>
      ) : (
        <ul className="divide-y theme-divide border-y theme-border">
          {visible.map(({ ticket, invitation, state }, index) => {
            const open = openTicketId === ticket.id;
            const busy = busyTicketId === ticket.id || busyInvitationId === invitation?.id;
            const live = ticket.status === "valid";
            const invited = state === "invited";
            const paid = ticket.paid;
            return (
              <li key={ticket.id}>
                {index === inside ? <OutsideFilter filter={filter} /> : null}
                <button
                  type="button"
                  onClick={() => {
                    setOpenTicketId(open ? undefined : ticket.id);
                    setEditingTicket(null);
                    setExchangingTicket(null);
                  }}
                  aria-expanded={open}
                  className="flex min-h-12 w-full items-center gap-3 py-2 text-left hover:opacity-70"
                >
                  <span className="min-w-0 flex-1 truncate font-serif text-base">
                    {ticket.holderName}
                  </span>
                  {/* Only what differs is said, so an exception is what the eye finds. */}
                  {ticket.ticketTypeId !== event.ticketTypes[0]?.id ? (
                    <span className="shrink-0 font-mono text-micro theme-muted">
                      {ticket.ticketTypeName}
                    </span>
                  ) : null}
                  {state !== "to arrive" ? (
                    <AdminStatus tone={TONES[state]} className="shrink-0 font-mono text-micro">
                      {state === "gone"
                        ? ticket.status === "refunded"
                          ? "refunded"
                          : "cancelled"
                        : invitation?.status === "expired"
                          ? "invite expired"
                          : state}
                    </AdminStatus>
                  ) : null}
                </button>
                {open ? (
                  <div className="pb-4">
                    <div className="break-words font-mono text-micro leading-relaxed theme-muted">
                      {ticket.email ? <p>{ticket.email}</p> : null}
                      <p>
                        {paid
                          ? ticket.amountPaidMinor !== undefined && ticket.currency
                            ? `Paid ${formatMoney(ticket.amountPaidMinor, ticket.currency)}`
                            : "Paid"
                          : "Free"}
                        {ticket.redeemedAt
                          ? `, came in ${londonDate(ticket.redeemedAt)}`
                          : ticket.refundedAt
                            ? `, refunded ${londonDate(ticket.refundedAt)}`
                            : `, added ${londonDate(ticket.issuedAt)}`}
                      </p>
                    </div>
                    {ticket.activeExchange ? (
                      <p
                        role={ticket.activeExchange.errorMessage ? "alert" : "status"}
                        className={`mt-2 font-mono text-micro ${adminToneTextClass(
                          ticket.activeExchange.errorMessage ? "danger" : "attention",
                        )}`}
                      >
                        {ticket.activeExchange.errorMessage ??
                          `changing to ${ticket.activeExchange.toTicketTypeName}`}
                      </p>
                    ) : null}
                    <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-1">
                      {invited && invitation && permissions.manageTickets ? (
                        <>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              void runInvitationAction(invitation, "resend-invitation")
                            }
                            className={MAIN}
                          >
                            {invitation.status === "expired"
                              ? "send a new invite"
                              : "send it again"}
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              void runInvitationAction(invitation, "cancel-invitation")
                            }
                            className={DANGER}
                          >
                            cancel invite
                          </button>
                        </>
                      ) : null}
                      {live && !invited && permissions.manageTickets ? (
                        <>
                          {ticket.redeemedAt ? (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void runTicketAction(event.slug, ticket, "unredeem")}
                              className={QUIET}
                            >
                              not in after all
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void runTicketAction(event.slug, ticket, "redeem")}
                              className={MAIN}
                            >
                              let them in
                            </button>
                          )}
                          {ticket.email ? (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void runTicketAction(event.slug, ticket, "resend")}
                              className={QUIET}
                            >
                              email ticket again
                            </button>
                          ) : null}
                        </>
                      ) : null}
                      {!invited && permissions.manageTickets ? (
                        <>
                          <a
                            href={`/ticket/${ticket.id}?preview=1`}
                            target="_blank"
                            rel="noreferrer noopener"
                            className={`content-center ${QUIET}`}
                          >
                            see their ticket
                          </a>
                          {permissions.managePeople && ticket.email ? (
                            <Link
                              to="/admin"
                              search={{
                                view: "operations",
                                operationsTab: "people",
                                person: ticket.id,
                              }}
                              className={`content-center ${QUIET}`}
                            >
                              their page
                            </Link>
                          ) : null}
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              setExchangingTicket(null);
                              setEditingTicket((current) =>
                                current
                                  ? null
                                  : {
                                      id: ticket.id,
                                      name: ticket.holderName,
                                      email: ticket.email ?? "",
                                    },
                              );
                            }}
                            aria-expanded={editingTicket?.id === ticket.id}
                            className={QUIET}
                          >
                            edit
                          </button>
                        </>
                      ) : null}
                      {state === "to arrive" &&
                      permissions.manageTickets &&
                      !ticket.activeExchange &&
                      event.ticketTypes.length > 1 ? (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            setEditingTicket(null);
                            setExchangingTicket((current) =>
                              current
                                ? null
                                : {
                                    id: ticket.id,
                                    holderName: ticket.holderName,
                                    fromTicketTypeId: ticket.ticketTypeId,
                                    targetTicketTypeId: "",
                                  },
                            );
                          }}
                          aria-expanded={exchangingTicket?.id === ticket.id}
                          className={QUIET}
                        >
                          change ticket type
                        </button>
                      ) : null}
                      {live && paid && permissions.executeRefunds ? (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void runTicketAction(event.slug, ticket, "refund")}
                          className={DANGER}
                        >
                          refund ticket
                        </button>
                      ) : null}
                      {live && !paid && !invited && permissions.manageTickets ? (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void runTicketAction(event.slug, ticket, "void")}
                          className={DANGER}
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
                    {editingTicket?.id === ticket.id && (
                      <form
                        onSubmit={(formEvent) => {
                          formEvent.preventDefault();
                          void saveEditing();
                        }}
                        className="admin-form-row mt-2 grid gap-2 rounded border theme-border p-2 sm:grid-cols-[1fr_1fr_auto]"
                      >
                        <Field
                          label="name"
                          value={editingTicket.name}
                          onChange={(value) =>
                            setEditingTicket((current) =>
                              current ? { ...current, name: value } : current,
                            )
                          }
                        />
                        <Field
                          label="email"
                          type="email"
                          value={editingTicket.email}
                          onChange={(value) =>
                            setEditingTicket((current) =>
                              current ? { ...current, email: value } : current,
                            )
                          }
                          hint="blank removes the address"
                        />
                        <AdminFormAction>
                          <button
                            type="submit"
                            disabled={busy || !editingTicket.name.trim()}
                            className="min-h-11 rounded bg-foreground px-4 font-mono text-xs text-background disabled:opacity-50"
                          >
                            save
                          </button>
                        </AdminFormAction>
                      </form>
                    )}
                    {exchangingTicket?.id === ticket.id && (
                      <form
                        onSubmit={(formEvent) => {
                          formEvent.preventDefault();
                          void exchangeTicket();
                        }}
                        className="admin-form-row mt-2 grid gap-2 rounded border theme-border p-2 sm:grid-cols-[1fr_auto]"
                      >
                        <label className="admin-form-field block">
                          <span className="font-mono text-micro theme-muted tracking-wide">
                            change to
                          </span>
                          <AppSelect
                            value={exchangingTicket.targetTicketTypeId}
                            onValueChange={(value) =>
                              setExchangingTicket((current) =>
                                current ? { ...current, targetTicketTypeId: value } : current,
                              )
                            }
                            options={[
                              { value: "", label: "choose a ticket type" },
                              ...event.ticketTypes
                                .filter((type) => type.id !== ticket.ticketTypeId)
                                .map((type) => {
                                  const soldOut = (summary.byType[type.id]?.remaining ?? 0) === 0;
                                  return {
                                    value: type.id,
                                    label: `${type.name} — ${formatMoney(type.priceMinor, type.currency)}${soldOut ? " (sold out)" : ""}`,
                                    disabled: soldOut,
                                  };
                                }),
                            ]}
                            variant="field"
                            ariaLabel="Change ticket type"
                            className="mt-1"
                          />
                        </label>
                        <AdminFormAction>
                          <button
                            type="submit"
                            disabled={busy || !exchangingTicket.targetTicketTypeId}
                            className="min-h-11 rounded bg-foreground px-4 font-mono text-xs text-background disabled:opacity-50"
                          >
                            review change
                          </button>
                        </AdminFormAction>
                      </form>
                    )}
                    {exchangePaymentLink?.ticketId === ticket.id && (
                      <div className="mt-2 rounded border theme-border p-3">
                        <p className="font-mono text-micro theme-subtle leading-relaxed">
                          Send this Stripe link to the purchaser. Their ticket changes only after
                          the difference is paid.
                        </p>
                        <div className="mt-2 flex flex-wrap gap-3">
                          <a
                            href={exchangePaymentLink.url}
                            target="_blank"
                            rel="noreferrer noopener"
                            className="min-h-11 content-center font-mono text-micro underline hover:opacity-70"
                          >
                            open payment link ↗
                          </a>
                          <button
                            type="button"
                            onClick={() =>
                              void navigator.clipboard.writeText(exchangePaymentLink.url)
                            }
                            className="min-h-11 font-mono text-micro underline hover:opacity-70"
                          >
                            copy link
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      {matches.length > visible.length ? (
        <button type="button" onClick={() => setShowAll(true)} className={`mt-2 ${QUIET}`}>
          show all {matches.length}
        </button>
      ) : null}

      <div className="divide-y theme-divide">
        {summary.checkouts.length ? (
          <Disclosure>
            <DisclosureSummary className="min-h-11 cursor-pointer py-3 font-mono text-xs theme-muted">
              {summary.reserved} paying now
            </DisclosureSummary>
            <ul className="divide-y theme-divide">
              {summary.checkouts.map((checkout) => (
                <li key={checkout.id} className="py-3">
                  <p className="truncate font-mono text-sm text-foreground">
                    {checkout.holderName}
                  </p>
                  <p className="truncate font-mono text-micro theme-muted">
                    {checkout.email}, {checkout.quantity} × {checkout.ticketTypeName}
                  </p>
                  <AdminStatus
                    tone={checkout.status === "payment_mismatch" ? "danger" : "attention"}
                    className="mt-1 font-mono text-micro"
                  >
                    {checkout.status.replaceAll("_", " ")}, started{" "}
                    {new Date(checkout.createdAt).toLocaleString("en-GB", {
                      day: "numeric",
                      month: "short",
                      hour: "2-digit",
                      minute: "2-digit",
                      timeZone: SITE_TIME_ZONE,
                    })}
                  </AdminStatus>
                </li>
              ))}
            </ul>
          </Disclosure>
        ) : null}
        {permissions.manageEvents && event.waitlistEnabled ? (
          <Disclosure
            open={waitlistOpen}
            onToggle={(change) => setWaitlistOpen(change.currentTarget.open)}
          >
            <DisclosureSummary className="min-h-11 cursor-pointer py-3 font-mono text-xs theme-muted">
              waitlist
            </DisclosureSummary>
            {waitlistOpen ? <EventWaitlistPanel eventSlug={event.slug} onError={onError} /> : null}
          </Disclosure>
        ) : null}
        {permissions.viewFinance && summary.netMinor !== undefined && summary.currency ? (
          <div className="py-3">
            <TicketSalesBreakdown summary={summary} />
          </div>
        ) : null}
      </div>
    </div>
  );
}
