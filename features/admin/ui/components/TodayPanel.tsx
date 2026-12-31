"use client";

import { useAdminToggle } from "../hooks/useAdminChoice";
import { SITE_TIME_ZONE } from "@/lib/shared/config";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Disclosure, DisclosureSummary } from "@/components/Disclosure";
import { adminTodayQuery } from "@/features/admin/today.queries";
import type { AdminToday } from "@/features/admin/today.server";
import type { AdminInboxItem } from "@/features/attendee-operations/notifications.server";
import type { GlobalAdminPermissionSet } from "@/features/attendee-operations/types";
import { formatEventDateTime } from "@/features/events/types";
import type { AttentionItem } from "../admin-attention";
import { adminPlaceFor, type AdminDestination } from "../admin-places";
import { ReportsPanel } from "./ReportsPanel";

type AuthFetch = (url: string, options?: RequestInit) => Promise<Response>;

const VISIBLE = 6;
const button =
  "min-h-11 rounded border theme-border px-3 font-mono text-xs hover:opacity-70 sm:px-4";

export function whenIsIt(startsAt: string, now = new Date()): string {
  const start = new Date(startsAt);
  const day = (value: Date) =>
    Date.parse(value.toLocaleDateString("en-CA", { timeZone: SITE_TIME_ZONE }));
  const days = Math.round((day(start) - day(now)) / 86_400_000);
  if (days < 0) return "on now";
  if (days === 0) return start > now ? "today" : "on now";
  if (days === 1) return "tomorrow";
  return `in ${days} days`;
}

const people = (count: number) => (count === 1 ? "1 person" : `${count} people`);

type Need = {
  id: string;
  title: string;
  detail?: string;
  urgent?: boolean;
  /** Missing when this person's role can't open where it leads. */
  action?: string;
  open: () => void;
  done?: () => void;
};

export function TodayPanel({
  authFetch,
  onError,
  onStatus,
  inbox,
  inboxLoaded,
  attention,
  permissions,
  onNavigate,
  onInboxChanged,
}: {
  authFetch: AuthFetch;
  onError: (message: string) => void;
  onStatus: (message: string) => void;
  inbox: readonly AdminInboxItem[];
  inboxLoaded: boolean;
  attention: readonly AttentionItem[];
  permissions: GlobalAdminPermissionSet;
  onNavigate: (destination: AdminDestination) => void;
  onInboxChanged: () => Promise<void>;
}) {
  const queryClient = useQueryClient();
  const todayQuery = useQuery(adminTodayQuery);
  const event = todayQuery.data ?? null;
  const [busy, setBusy] = useState<string>();
  const [showAll, setShowAll] = useAdminToggle("today-all");
  const [reportsOpen, setReportsOpen] = useAdminToggle("today-reports");

  const change = async (item: AdminInboxItem, body: Record<string, unknown>) => {
    const response = await authFetch("/api/admin/operations/inbox", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: item.id, ...body }),
    });
    if (response.ok) return;
    const data = (await response.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error ?? "That didn't save. Try again.");
  };

  const finish = async (item: AdminInboxItem) => {
    setBusy(item.id);
    try {
      await change(item, { status: "resolved", reason: "Marked done on Today" });
      onStatus(`Done: ${item.title}`);
      await onInboxChanged();
    } catch (error) {
      onError(error instanceof Error ? error.message : "That didn't save. Try again.");
    } finally {
      setBusy(undefined);
    }
  };

  const open = async (item: AdminInboxItem) => {
    if (item.unread) await change(item, { read: true }).catch(() => undefined);
    window.location.assign(linkFor(item) ?? item.deepLink);
  };

  /** The alert's own page, or the guests of its event for someone who can't open that page. */
  const linkFor = (item: AdminInboxItem): string | undefined => {
    const search = new URL(item.deepLink, "https://admin.invalid").searchParams;
    const place = adminPlaceFor({
      section: (search.get("view") ?? "overview") as AdminDestination["section"],
      operationsTab: (search.get("operationsTab") ??
        undefined) as AdminDestination["operationsTab"],
      communicationTab: (search.get("communicationTab") ??
        undefined) as AdminDestination["communicationTab"],
    });
    if (!item.deepLink.startsWith("/admin") || permissions[place.needs]) return item.deepLink;
    return item.eventSlug && permissions.viewOperations
      ? `/admin?view=events&event=${encodeURIComponent(item.eventSlug)}&tab=guests`
      : undefined;
  };

  const needs: Need[] = [
    ...(event && permissions.manageEvents && event.askedFor
      ? [
          {
            id: "asked-for",
            title: `${people(event.askedFor)} asked for at the door`,
            action: "answer",
            open: () => onNavigate({ section: "events", event: event.slug, tab: "guests" }),
          },
        ]
      : []),
    ...(event && permissions.manageEvents && event.waiting
      ? [
          {
            id: "waiting",
            title: `${people(event.waiting)} waiting to be let in`,
            detail: `They answered the ${event.title} invitation.`,
            action: "answer",
            open: () => onNavigate({ section: "events", event: event.slug, tab: "invitation" }),
          },
        ]
      : []),
    ...inbox.map((item) => ({
      id: item.id,
      title: item.title,
      detail: item.body,
      urgent: item.severity === "critical",
      action: linkFor(item) ? "open" : undefined,
      open: () => void open(item),
      done: () => void finish(item),
    })),
    ...attention.map((item) => ({
      id: item.id,
      title: item.title,
      detail: item.detail,
      action: "open",
      open: () => onNavigate(item.destination),
    })),
  ];
  const shown = showAll ? needs : needs.slice(0, VISIBLE);
  const ready = inboxLoaded && todayQuery.isFetched;

  return (
    <div className="space-y-10">
      {event ? <NextEvent event={event} permissions={permissions} onNavigate={onNavigate} /> : null}

      <section aria-labelledby="needs-heading">
        <h2 id="needs-heading" className="font-serif text-2xl">
          {!ready
            ? "Checking…"
            : needs.length === 0
              ? "Nothing needs you"
              : needs.length === 1
                ? "One thing needs you"
                : `${needs.length} things need you`}
        </h2>
        {needs.length ? (
          <ul className="mt-3 divide-y theme-divide border-y theme-border">
            {shown.map((need) => (
              <li key={need.id} className="flex items-center gap-3 py-3">
                <div className="min-w-0 flex-1">
                  <p className="font-serif text-lg leading-snug">
                    {need.urgent ? (
                      <span className="text-[var(--status-danger)]">{need.title}</span>
                    ) : (
                      need.title
                    )}
                  </p>
                  {need.detail ? (
                    <p className="mt-0.5 font-mono text-micro leading-relaxed theme-muted">
                      {need.detail}
                    </p>
                  ) : null}
                </div>
                {need.done ? (
                  <button
                    type="button"
                    disabled={busy === need.id}
                    onClick={need.done}
                    aria-label={`Mark “${need.title}” done`}
                    className="min-h-11 shrink-0 px-2 font-mono text-xs theme-muted hover:text-foreground disabled:opacity-50"
                  >
                    done
                  </button>
                ) : null}
                {need.action ? (
                  <button
                    type="button"
                    onClick={need.open}
                    aria-label={`${need.action}: ${need.title}`}
                    className={`${button} shrink-0`}
                  >
                    {need.action}
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
        <div className="flex flex-wrap gap-x-5">
          {needs.length > VISIBLE ? (
            <button
              type="button"
              onClick={() => setShowAll((current) => !current)}
              className="min-h-11 font-mono text-xs underline underline-offset-4 hover:opacity-70"
            >
              {showAll ? "show fewer" : `show all ${needs.length}`}
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => onNavigate({ section: "operations", operationsTab: "inbox" })}
            className="min-h-11 font-mono text-xs theme-muted hover:text-foreground"
          >
            see past ones
          </button>
        </div>
      </section>

      {permissions.viewAudit ? (
        <Disclosure
          open={reportsOpen}
          onToggle={(change) => setReportsOpen(change.currentTarget.open)}
          className="border-t theme-border"
        >
          <DisclosureSummary className="min-h-11 cursor-pointer py-3 font-mono text-xs theme-muted">
            problems people reported on the site
          </DisclosureSummary>
          {reportsOpen ? (
            <ReportsPanel
              authFetch={authFetch}
              onError={onError}
              onStatus={(message) => {
                onStatus(message);
                void queryClient.invalidateQueries({ queryKey: ["admin", "reports"] });
              }}
            />
          ) : null}
        </Disclosure>
      ) : null}
    </div>
  );
}

function NextEvent({
  event,
  permissions,
  onNavigate,
}: {
  event: AdminToday;
  permissions: GlobalAdminPermissionSet;
  onNavigate: (destination: AdminDestination) => void;
}) {
  const go = (tab: string) => () => onNavigate({ section: "events", event: event.slug, tab });
  return (
    <section aria-labelledby="next-event-heading">
      <div className="flex flex-wrap items-baseline justify-between gap-x-6">
        <h1 id="next-event-heading" className="font-serif text-4xl">
          {event.title}
        </h1>
        <button
          type="button"
          onClick={go("guests")}
          className="min-h-11 font-serif text-xl underline decoration-1 underline-offset-4 [text-decoration-color:var(--stone-400)] hover:[text-decoration-color:currentColor]"
        >
          {event.arrived > 0
            ? `${event.arrived} / ${event.coming} in`
            : `${event.coming} / ${event.places} coming`}
        </button>
      </div>
      <p className="mt-1 font-mono text-xs theme-muted">
        {formatEventDateTime(event.startsAt, event.timezone)}, {whenIsIt(event.startsAt)}
      </p>
      <div className="mt-4 flex flex-wrap gap-2">
        {permissions.manageTickets ? (
          <button
            type="button"
            onClick={go("add")}
            className="min-h-11 rounded bg-foreground px-3 sm:px-4 font-mono text-xs text-background hover:opacity-80"
          >
            add a guest
          </button>
        ) : null}
        {permissions.manageEvents ? (
          <button type="button" onClick={go("door")} className={button}>
            door
          </button>
        ) : null}
        {permissions.manageCommunications ? (
          <button type="button" onClick={go("messages")} className={button}>
            message
          </button>
        ) : null}
      </div>
    </section>
  );
}
