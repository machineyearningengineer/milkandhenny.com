"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";

import { Disclosure, DisclosureSummary } from "@/components/Disclosure";
import { SITE_TIME_ZONE } from "@/lib/shared/config";
import { useActionDialog } from "@/hooks/useActionDialog";
import type { GlobalAdminPermissionSet } from "@/features/attendee-operations/types";
import { adminEventOperationsQuery } from "@/features/event-operations/admin-event-read.queries";
import { adminEventsQuery } from "@/features/events/events.queries";
import { formatEventDateTime, type EventRecord } from "@/features/events/types";
import { homePageQuery } from "@/features/site/home.queries";
import type { AdminDestination } from "../admin-places";
import { useAdminDraftState } from "../hooks/useAdminDraftState";
import { AdminTabs } from "./AdminSectionNav";
import { AdminStatus } from "./AdminStatus";
import { EventDetailsForm } from "./EventDetailsForm";
import { EventTool } from "./EventOperationsPanel";
import { FooterPartyLinkSettings } from "./FooterPartyLinkSettings";
import { pickDefaultAdminEvent } from "./event-admin-selection";
import { EMPTY_DRAFT, draftToPayload, toDraft, type Draft } from "./event-editor-state";
import { eventTabs, openEventTab } from "./event-tabs";
import { readErrorMessage, type AuthFetch, type EventTicketSummary } from "./event-tools";
import { whenIsIt } from "./TodayPanel";

const EMPTY_EVENTS: EventRecord[] = [];
const NEW = "__new__";

type EventEdit = { draftFor: string | null; draft: Draft | null; changed: boolean };
const NO_EDIT: EventEdit = { draftFor: null, draft: null, changed: false };

/** The picture's size is measured when it loads, so it is not something a person changed. */
function sameDraft(left: Draft, right: Draft): boolean {
  const typed = (draft: Draft) =>
    JSON.stringify({ ...draft, heroImageWidth: undefined, heroImageHeight: undefined });
  return typed(left) === typed(right);
}

function waitlistRelevantEventChange(
  existing: EventRecord,
  payload: Record<string, unknown>,
): boolean {
  if (
    payload.status !== existing.status ||
    payload.capacity !== (existing.capacity ?? null) ||
    payload.waitlistEnabled !== existing.waitlistEnabled
  ) {
    return true;
  }
  const nextTypes = Array.isArray(payload.ticketTypes) ? payload.ticketTypes : [];
  const existingShape = existing.ticketTypes.map((type) => ({
    id: type.id,
    quantity: type.quantity,
    hidden: type.hidden,
    salesStart: type.salesStart ?? null,
    salesEnd: type.salesEnd ?? null,
  }));
  const nextShape = nextTypes.map((value) => {
    const type = value && typeof value === "object" && !Array.isArray(value) ? value : {};
    const record = type as Record<string, unknown>;
    return {
      id: record.id,
      quantity: record.quantity,
      hidden: record.hidden,
      salesStart: record.salesStart ?? null,
      salesEnd: record.salesEnd ?? null,
    };
  });
  return JSON.stringify(existingShape) !== JSON.stringify(nextShape);
}

/** What moving the day did to the emails planned around it. */
export function describeMovedSchedule(schedule: {
  moved: number;
  late: number;
  ownTime: number;
}): string {
  const emails = (count: number) => (count === 1 ? "1 email" : `${count} emails`);
  return [
    schedule.moved > 0 && `${emails(schedule.moved)} moved with it.`,
    schedule.late > 0 && `${emails(schedule.late)} would be late, so check messages.`,
    schedule.ownTime > 0 && `${emails(schedule.ownTime)} you timed yourself didn't move.`,
  ]
    .filter(Boolean)
    .join(" ");
}

/** One event at a time, with everything for it in one row of tabs. */
export function EventsPanel({
  authFetch,
  onError,
  onStatus,
  ensureStepUpToken,
  withStepUpHeaders,
  initialEventSlug,
  tab,
  onNavigate,
  permissions,
}: {
  authFetch: AuthFetch;
  onError: (message: string) => void;
  onStatus: (message: string) => void;
  ensureStepUpToken: () => Promise<
    { ok: true; token: string } | { ok: false; cancelled?: true; error?: string }
  >;
  withStepUpHeaders: (token: string, extra?: Record<string, string>) => Record<string, string>;
  initialEventSlug?: string;
  /** A tab of the event, or `all` for the list, or `new`. */
  tab?: string;
  onNavigate: (destination: AdminDestination) => void;
  permissions: GlobalAdminPermissionSet;
}) {
  const queryClient = useQueryClient();
  const eventQuery = useQuery(adminEventsQuery);
  const events = eventQuery.data ?? EMPTY_EVENTS;
  const loading = eventQuery.isFetching;
  const loadError = eventQuery.error?.message ?? null;
  const [saving, setSaving] = useState(false);
  const [editorError, setEditorError] = useState<string | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const focusHeading = useRef(false);
  const { confirm, prompt, dialog } = useActionDialog();

  // Tabs change at once. The address follows, so back and shared links still work.
  const [at, setAt] = useState({ slug: initialEventSlug, tab });
  useEffect(() => setAt({ slug: initialEventSlug, tab }), [initialEventSlug, tab]);

  const [editor, setEditor] = useAdminDraftState<EventEdit>(
    "event-details",
    NO_EDIT,
    (value) => value.changed,
  );

  const next = pickDefaultAdminEvent(events);
  const creating = at.tab === "new" && permissions.manageEvents;
  const listing = at.tab === "all";
  const selectedEvent =
    creating || listing ? undefined : (events.find((event) => event.slug === at.slug) ?? next);
  const draftKey = creating ? NEW : selectedEvent?.slug;
  const original = creating ? EMPTY_DRAFT : selectedEvent ? toDraft(selectedEvent) : null;
  const form = editor.draft && editor.draftFor === draftKey ? editor.draft : original;
  const changed = editor.changed && editor.draftFor === draftKey;

  const operationsQuery = useQuery({
    ...adminEventOperationsQuery(selectedEvent?.slug ?? ""),
    enabled: Boolean(selectedEvent),
  });
  const operations: EventTicketSummary | null = operationsQuery.data ?? null;
  const operationsError = operationsQuery.error?.message ?? null;

  const refreshEventViews = useCallback(
    () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: adminEventsQuery.queryKey }),
        queryClient.invalidateQueries({ queryKey: ["events"] }),
        queryClient.invalidateQueries({ queryKey: homePageQuery.queryKey }),
      ]),
    [queryClient],
  );

  const go = (slug: string | undefined, nextTab?: string) => {
    focusHeading.current = slug !== at.slug || nextTab === "all" || nextTab === "new";
    setAt({ slug, tab: nextTab });
    setEditorError(null);
    onNavigate({ section: "events", event: slug, tab: nextTab });
  };

  useEffect(() => {
    if (!focusHeading.current) return;
    focusHeading.current = false;
    headingRef.current?.focus({ preventScroll: true });
  }, [at]);

  /** Unsaved changes stay with their event, so only starting on another one can lose them. */
  const setDraft = (update: Draft | ((current: Draft) => Draft)) =>
    setEditor((current) => {
      const base = current.draft && current.draftFor === draftKey ? current.draft : original;
      if (!base || !draftKey) return current;
      const draft = typeof update === "function" ? update(base) : update;
      return { draftFor: draftKey, draft, changed: !original || !sameDraft(draft, original) };
    });

  const leave = async (slug: string | undefined, nextTab?: string) => {
    if (
      changed &&
      !(await confirm({
        title: "Leave without saving?",
        description: "What you changed on this event has not been saved.",
        confirmLabel: "leave",
        cancelLabel: "stay",
        intent: "danger",
      }))
    )
      return;
    if (changed) setEditor(NO_EDIT);
    go(slug, nextTab);
  };

  const save = async () => {
    if (!form) return;
    setSaving(true);
    setEditorError(null);
    onError("");
    try {
      const payload = draftToPayload(form);
      const existing = creating ? undefined : selectedEvent;
      const cancelling =
        !creating && existing?.status !== "cancelled" && payload.status === "cancelled";
      if (!creating && existing && !cancelling && waitlistRelevantEventChange(existing, payload)) {
        const previewResponse = await authFetch(
          `/api/admin/events/${selectedEvent?.slug}/waitlist`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "preview", event: payload }),
          },
        );
        const preview: unknown = await previewResponse.json().catch(() => null);
        if (!previewResponse.ok) {
          const message =
            preview &&
            typeof preview === "object" &&
            !Array.isArray(preview) &&
            "error" in preview &&
            typeof preview.error === "string"
              ? preview.error
              : "Could not check the waitlist impact";
          throw new Error(message);
        }
        const impact =
          preview &&
          typeof preview === "object" &&
          !Array.isArray(preview) &&
          "count" in preview &&
          typeof preview.count === "number"
            ? (preview as {
                count: number;
                scopes?: Array<{ label: string; count: number }>;
              })
            : null;
        if (impact && impact.count > 0) {
          const detail = (impact.scopes ?? [])
            .map((scope) => `${scope.count} for ${scope.label}`)
            .join(", ");
          const confirmed = await confirm({
            title: `Notify ${impact.count} waitlisted ${impact.count === 1 ? "person" : "people"}?`,
            description: `${detail ? `${detail}. ` : ""}Saving this availability change queues one email for each person. Tickets are not reserved for them.`,
            confirmLabel: "save and notify",
            intent: "default",
          });
          if (!confirmed) return;
        }
      }
      let headers: Record<string, string> = { "Content-Type": "application/json" };
      if (cancelling) {
        const cancellationReason = await prompt({
          title: `Cancel “${existing?.title ?? "this event"}”?`,
          description:
            "Paid orders are refunded. Everyone with a ticket, and everyone waiting for a yes, gets an email with your reason.",
          label: "Reason shown to attendees",
          confirmLabel: "cancel and refund",
          required: true,
        });
        if (!cancellationReason) return;
        const stepUp = await ensureStepUpToken();
        if (!stepUp.ok) {
          if (!stepUp.cancelled) onError(stepUp.error ?? "Step-up failed");
          return;
        }
        payload.cancellationReason = cancellationReason;
        headers = withStepUpHeaders(stepUp.token, headers);
      }
      const response = await authFetch(
        creating ? "/api/admin/events" : `/api/admin/events/${selectedEvent?.slug}`,
        {
          method: creating ? "POST" : "PATCH",
          headers,
          body: JSON.stringify(payload),
        },
      );
      const data: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        const message =
          data && typeof data === "object" && "error" in data && typeof data.error === "string"
            ? data.error
            : "Failed to save event";
        throw new Error(message);
      }
      const waitlistNotifications =
        data &&
        typeof data === "object" &&
        "waitlistNotifications" in data &&
        typeof data.waitlistNotifications === "number"
          ? data.waitlistNotifications
          : 0;
      const schedule =
        existing && data && typeof data === "object" && "schedule" in data
          ? (data.schedule as { moved: number; late: number; ownTime: number } | undefined)
          : undefined;
      const savedDay = (value: unknown) =>
        new Date(String(value)).toLocaleDateString("en-CA", { timeZone: SITE_TIME_ZONE });
      const dayMoved =
        existing !== undefined && savedDay(existing.startsAt) !== savedDay(payload.startsAt);
      const moved = dayMoved && schedule ? describeMovedSchedule(schedule) : "";
      onStatus(
        creating
          ? "Event created"
          : moved
            ? `Event saved. ${moved}`
            : waitlistNotifications > 0
              ? `Event saved, ${waitlistNotifications} waitlist ${waitlistNotifications === 1 ? "email" : "emails"} queued`
              : "Event saved",
      );
      const saved =
        data && typeof data === "object" && "event" in data
          ? (data.event as Partial<EventRecord> | null)
          : null;
      await refreshEventViews();
      setEditor(NO_EDIT);
      if (creating || (saved?.slug && saved.slug !== selectedEvent?.slug))
        go(saved?.slug, "details");
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to save event";
      setEditorError(message);
      onError(message);
    } finally {
      setSaving(false);
    }
  };

  const remove = async (event: EventRecord) => {
    const confirmed = await confirm({
      title: `Delete “${event.title}”?`,
      description: "It goes for good.",
      confirmLabel: "delete event",
      intent: "danger",
    });
    if (!confirmed) return;

    const stepUp = await ensureStepUpToken();
    if (!stepUp.ok) {
      if (!stepUp.cancelled) onError(stepUp.error ?? "Step-up failed");
      return;
    }

    try {
      const response = await authFetch(`/api/admin/events/${event.slug}`, {
        method: "DELETE",
        headers: withStepUpHeaders(stepUp.token),
      });
      if (!response.ok) throw new Error(await readErrorMessage(response, "Failed to delete event"));
      onStatus("Event deleted");
      setEditor(NO_EDIT);
      go(undefined, "all");
      await refreshEventViews();
    } catch (error) {
      onError(error instanceof Error ? error.message : "Failed to delete event");
    }
  };

  if (loadError && events.length === 0)
    return (
      <div role="alert">
        <p className="font-mono text-xs">{loadError}</p>
        <button
          type="button"
          onClick={() => void eventQuery.refetch()}
          disabled={loading}
          className="mt-2 min-h-11 font-mono text-xs underline underline-offset-4 disabled:opacity-50"
        >
          {loading ? "trying…" : "try again"}
        </button>
      </div>
    );

  if (!eventQuery.data)
    return (
      <p role="status" className="py-4 font-mono text-xs theme-muted">
        loading events…
      </p>
    );

  if (creating && form)
    return (
      <section aria-labelledby="event-heading">
        <BackToEvents onClick={() => void leave(undefined, "all")} />
        <h1
          id="event-heading"
          ref={headingRef}
          tabIndex={-1}
          className="mb-6 font-serif text-3xl focus:outline-none"
        >
          New event
        </h1>
        <EventDetailsForm
          draft={form}
          setDraft={setDraft}
          isNew
          saving={saving}
          error={editorError}
          onSave={() => void save()}
          onCancel={() => void leave(undefined, "all")}
        />
        {dialog}
      </section>
    );

  if (!selectedEvent)
    return (
      <section aria-labelledby="event-heading">
        <div className="mb-4 flex items-center justify-between gap-4">
          <h1
            id="event-heading"
            ref={headingRef}
            tabIndex={-1}
            className="font-serif text-3xl focus:outline-none"
          >
            Events
          </h1>
          {permissions.manageEvents ? (
            <button
              type="button"
              onClick={() => go(undefined, "new")}
              className="min-h-11 rounded border theme-border px-4 font-mono text-xs hover:opacity-70"
            >
              + new event
            </button>
          ) : null}
        </div>
        {events.length === 0 ? (
          <p className="py-4 font-mono text-xs theme-muted">no events yet</p>
        ) : (
          <ul className="divide-y theme-divide border-y theme-border">
            {events.map((event) => (
              <li key={event.slug}>
                <button
                  type="button"
                  onClick={() => go(event.slug)}
                  className="flex min-h-16 w-full items-center gap-4 py-3 text-left hover:opacity-70"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-serif text-lg">{event.title}</span>
                    <span className="block font-mono text-micro theme-muted">
                      {formatEventDateTime(event.startsAt, event.timezone)}
                    </span>
                  </span>
                  {event.slug === next?.slug ? (
                    <AdminStatus tone="attention" className="font-mono text-micro">
                      next
                    </AdminStatus>
                  ) : event.status !== "published" ? (
                    <AdminStatus tone="neutral" className="font-mono text-micro">
                      {event.status}
                    </AdminStatus>
                  ) : null}
                  <span aria-hidden="true" className="theme-muted">
                    ›
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {permissions.manageGlobalSettings ? (
          <Disclosure className="mt-2">
            <DisclosureSummary className="min-h-11 cursor-pointer py-3 font-mono text-xs theme-muted">
              the party link at the bottom of the site
            </DisclosureSummary>
            <FooterPartyLinkSettings events={events} onError={onError} onStatus={onStatus} />
          </Disclosure>
        ) : null}
        {dialog}
      </section>
    );

  const tabs = eventTabs(selectedEvent, permissions, selectedEvent.slug === next?.slug);
  const openTab = openEventTab(tabs, at.tab);
  const over = new Date(selectedEvent.endsAt ?? selectedEvent.startsAt) < new Date();
  const capacity =
    selectedEvent.capacity ??
    selectedEvent.ticketTypes.reduce((total, type) => total + type.quantity, 0);

  return (
    <section aria-labelledby="event-heading">
      <BackToEvents onClick={() => void leave(undefined, "all")} />
      <div className="flex flex-wrap items-baseline justify-between gap-x-6">
        <h1
          id="event-heading"
          ref={headingRef}
          tabIndex={-1}
          className="font-serif text-3xl focus:outline-none"
        >
          <Link
            to="/events/$slug"
            params={{ slug: selectedEvent.slug }}
            title="see its page"
            className="hover:underline hover:decoration-1 hover:underline-offset-[0.2em]"
          >
            {selectedEvent.title}{" "}
            <span aria-hidden="true" className="font-mono text-base theme-muted">
              ↗
            </span>
          </Link>
        </h1>
        {operations ? (
          <Fact onClick={() => go(selectedEvent.slug, "guests")} className="font-serif text-lg">
            {over
              ? `${operations.redeemed} / ${operations.valid} came`
              : operations.redeemed
                ? `${operations.redeemed} / ${operations.valid} in`
                : `${operations.valid} / ${capacity} coming`}
          </Fact>
        ) : null}
      </div>
      <Fact
        onClick={permissions.manageEvents ? () => go(selectedEvent.slug, "details") : undefined}
        className="font-mono text-xs theme-muted"
      >
        {formatEventDateTime(selectedEvent.startsAt, selectedEvent.timezone)}
        {over ? "" : `, ${whenIsIt(selectedEvent.startsAt)}`}
        {selectedEvent.status === "published" ? "" : ` (${selectedEvent.status})`}
      </Fact>
      <div className="mb-6 mt-3">
        <AdminTabs
          label={`${selectedEvent.title} tools`}
          tabs={tabs}
          active={openTab === "add" ? "guests" : openTab}
          onChange={(id) => go(selectedEvent.slug, id)}
        />
      </div>

      <div className="min-h-[60vh] [overflow-anchor:none]">
        {openTab === "details" && form ? (
          <>
            <EventDetailsForm
              draft={form}
              setDraft={setDraft}
              isNew={false}
              saving={saving}
              error={editorError}
              onSave={() => void save()}
              onCancel={changed ? () => setEditor(NO_EDIT) : undefined}
            />
            <button
              type="button"
              onClick={() => void remove(selectedEvent)}
              className="mt-10 min-h-11 font-mono text-xs text-[var(--status-danger)] underline underline-offset-4 hover:opacity-70"
            >
              delete this event
            </button>
          </>
        ) : operationsError ? (
          <div role="alert">
            <p className="font-mono text-xs">{operationsError}</p>
            <button
              type="button"
              onClick={() => void operationsQuery.refetch()}
              className="mt-2 min-h-11 font-mono text-xs underline underline-offset-4"
            >
              try again
            </button>
          </div>
        ) : operations ? (
          <EventTool
            key={`${selectedEvent.slug}:${openTab}`}
            tab={openTab}
            event={selectedEvent}
            summary={operations}
            authFetch={authFetch}
            onError={onError}
            onStatus={onStatus}
            reload={async () => {
              await queryClient.fetchQuery({
                ...adminEventOperationsQuery(selectedEvent.slug),
                staleTime: 0,
              });
            }}
            confirmAction={confirm}
            stepUp={{ ensureStepUpToken, withStepUpHeaders }}
            permissions={permissions}
          />
        ) : (
          <p role="status" className="py-4 font-mono text-xs theme-muted">
            loading guests…
          </p>
        )}
      </div>
      {dialog}
    </section>
  );
}

/** Something true about the event. Tapping it goes to where that is seen or changed. */
function Fact({
  onClick,
  className = "",
  children,
}: {
  onClick?: () => void;
  className?: string;
  children: ReactNode;
}) {
  return onClick ? (
    <button
      type="button"
      onClick={onClick}
      className={`block min-h-11 text-left hover:text-foreground hover:underline hover:underline-offset-4 ${className}`}
    >
      {children}
    </button>
  ) : (
    <span className={`flex min-h-11 items-center ${className}`}>{children}</span>
  );
}

function BackToEvents({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="mb-1 min-h-11 font-mono text-xs theme-muted hover:text-foreground"
    >
      ‹ all events
    </button>
  );
}
