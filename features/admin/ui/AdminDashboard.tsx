"use client";

import { resetAdminMemory } from "./admin-memory";
import { useAdminScope } from "./hooks/useAdminDraftState";
import { Disclosure, DisclosureSummary } from "@/components/Disclosure";
import { lazy, Suspense, useCallback, useEffect, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { GlobalAdminPermissionSet } from "@/features/attendee-operations/types";
import { SITE_BRAND } from "@/lib/shared/config";
import { AdminCommandPalette } from "./components/AdminCommandPalette";
import { AdminAreaHeader, AdminAreaNav } from "./components/AdminSectionNav";
import {
  adminPlaceFor,
  type AdminDestination,
  type AdminSection,
  type CommunicationsTab,
  type OperationsTab,
} from "./admin-places";
import { getAdminAttentionItems } from "./admin-attention";
import { adminTodayQuery } from "../today.queries";
import { useAdminAuth } from "@/features/auth/useAdminAuth";
import { useActionDialog } from "@/hooks/useActionDialog";
import { useAdminAutoRefresh } from "./hooks/useAdminAutoRefresh";
import { formatRemaining } from "./format";
import { AdminToast } from "./components/AdminToast";
import { AdminStatus } from "./components/AdminStatus";
import { canAccessAdminDestination } from "./admin-permissions";
import { adminContentSummaryQuery } from "../content-summary.queries";
import { homePageQuery } from "@/features/site/home.queries";
import { adminSystemHealthQuery } from "@/features/system/admin-health.queries";
import { adminOperationsInboxQuery } from "@/features/attendee-operations/admin-inbox.queries";

const TokenSessionsPanel = lazy(() =>
  import("./components/TokenSessionsPanel").then((module) => ({
    default: module.TokenSessionsPanel,
  })),
);
const ContentPanel = lazy(() =>
  import("./components/ContentPanel").then((module) => ({ default: module.ContentPanel })),
);
const TransfersPanel = lazy(() =>
  import("./components/TransfersPanel").then((module) => ({ default: module.TransfersPanel })),
);
const EventsPanel = lazy(() =>
  import("./components/EventsPanel").then((module) => ({ default: module.EventsPanel })),
);
const PitchesPanel = lazy(() =>
  import("./components/PitchesPanel").then((module) => ({ default: module.PitchesPanel })),
);
const GamePoolsPanel = lazy(() =>
  import("./components/GamePoolsPanel").then((module) => ({ default: module.GamePoolsPanel })),
);
const HotAndColdReviewPanel = lazy(() =>
  import("./components/HotAndColdReviewPanel").then((module) => ({
    default: module.HotAndColdReviewPanel,
  })),
);
const BestDressedPanel = lazy(() =>
  import("./components/BestDressedPanel").then((module) => ({
    default: module.BestDressedPanel,
  })),
);
const TodayPanel = lazy(() =>
  import("./components/TodayPanel").then((module) => ({ default: module.TodayPanel })),
);
const AlertSettings = lazy(() =>
  import("./components/AlertSettings").then((module) => ({ default: module.AlertSettings })),
);
const AdminAccessSettings = lazy(() =>
  import("./components/AdminAccessSettings").then((module) => ({
    default: module.AdminAccessSettings,
  })),
);
const SystemHealthPanel = lazy(() =>
  import("./components/SystemHealthPanel").then((module) => ({
    default: module.SystemHealthPanel,
  })),
);
const CommunicationsPanel = lazy(() =>
  import("./components/CommunicationsPanel").then((module) => ({
    default: module.CommunicationsPanel,
  })),
);
const PeoplePanel = lazy(() =>
  import("./components/PeoplePanel").then((module) => ({ default: module.PeoplePanel })),
);
const AttendeeOperationsPanel = lazy(() =>
  import("./components/AttendeeOperationsPanel").then((module) => ({
    default: module.AttendeeOperationsPanel,
  })),
);
const AttendeeSettingsPanel = lazy(() =>
  import("./components/AttendeeSettingsPanel").then((module) => ({
    default: module.AttendeeSettingsPanel,
  })),
);

type SessionRevokeResponse = {
  error?: string;
  revoked?: Array<{ role?: string; tokenVersion?: number }>;
};

type EventWorkspace = "events" | "pitches";

export function AdminDashboard({
  view,
  communicationTab,
  communicationEvent,
  operationsTab,
  targetEvent,
  eventWorkspace = "events",
  tab,
  targetTicket,
  targetPerson,
  opened,
  emailStatus,
  emailQuery,
  onNavigate,
  onCommunicationTabChange,
  onCommunicationEventChange,
  onOpenedChange,
  onOperationsPersonChange,
  permissions,
}: {
  view: AdminSection;
  communicationTab: CommunicationsTab;
  communicationEvent?: string;
  operationsTab: OperationsTab;
  targetEvent?: string;
  eventWorkspace?: EventWorkspace;
  /** Which tab of the event, the site or the settings is open. */
  tab?: string;
  targetTicket?: string;
  targetPerson?: string;
  /** The game or event opened inside this page. */
  opened?: string;
  emailStatus?: string;
  emailQuery?: string;
  onNavigate: (destination: AdminDestination) => void;
  onCommunicationTabChange: (tab: CommunicationsTab) => void;
  onCommunicationEventChange: (eventSlug: string) => void;
  onOpenedChange: (opened?: string, replace?: boolean) => void;
  onOperationsPersonChange: (personId?: string) => void;
  permissions: GlobalAdminPermissionSet;
}) {
  const queryClient = useQueryClient();
  const [systemRefreshHalted, setSystemRefreshHalted] = useState(false);
  const [inboxRefreshHalted, setInboxRefreshHalted] = useState(false);
  const contentQuery = useQuery({
    ...adminContentSummaryQuery,
    enabled:
      permissions.manageContent && (view === "overview" || (view === "content" && tab === "words")),
  });
  const content = contentQuery.data ?? null;
  const systemQuery = useQuery({
    ...adminSystemHealthQuery,
    enabled:
      permissions.viewOperations &&
      !systemRefreshHalted &&
      (view === "overview" || view === "system"),
  });
  const debugData = systemQuery.data ?? null;
  const refetchSystem = systemQuery.refetch;
  const inboxQuery = useQuery({
    ...adminOperationsInboxQuery,
    enabled: permissions.viewOperations && !inboxRefreshHalted,
  });
  const refetchInbox = inboxQuery.refetch;
  const todayQuery = useQuery({ ...adminTodayQuery, enabled: permissions.viewOperations });
  const inboxItems = inboxQuery.data?.items ?? [];
  const loading = contentQuery.isFetching || systemQuery.isFetching;
  const preferenceScope = useAdminScope();
  const { confirm: confirmAction, dialog: actionDialog } = useActionDialog();
  const [statusMessage, setStatusMessage] = useState("");
  const [errorMessage, setErrorMessage] = useState("");
  const clearStatus = useCallback(() => setStatusMessage(""), []);
  const clearError = useCallback(() => setErrorMessage(""), []);
  const loadProblem = contentQuery.isError
    ? "The list of what's on the site couldn't be loaded"
    : systemQuery.isError
      ? "The health check couldn't be loaded"
      : inboxQuery.isError
        ? "Today's list couldn't be loaded"
        : "";
  useEffect(() => {
    if (loadProblem) setErrorMessage(loadProblem);
  }, [loadProblem]);
  const [revokeLoading, setRevokeLoading] = useState<"admin" | "all" | null>(null);
  const [sessionsOpen, setSessionsOpen] = useState(false);
  const [qualityReviewOpen, setQualityReviewOpen] = useState(false);
  useEffect(() => {
    const status = (systemQuery.error as { status?: number } | null)?.status;
    if (status && status >= 400 && status < 500) setSystemRefreshHalted(true);
  }, [systemQuery.error]);

  useEffect(() => {
    const status = (inboxQuery.error as { status?: number } | null)?.status;
    if (status && status >= 400 && status < 500) setInboxRefreshHalted(true);
  }, [inboxQuery.error]);

  const {
    authFetch,
    ensureStepUpToken: ensureStepUpTokenResult,
    withStepUpHeaders,
    authDialog,
  } = useAdminAuth();

  const refreshContentSummary = useCallback(
    () => queryClient.invalidateQueries({ queryKey: adminContentSummaryQuery.queryKey }),
    [queryClient],
  );

  const refreshPublishedContent = useCallback(
    () =>
      Promise.all([
        refreshContentSummary(),
        queryClient.invalidateQueries({ queryKey: homePageQuery.queryKey }),
        queryClient.invalidateQueries({ queryKey: ["words", "public"] }),
        queryClient.invalidateQueries({ queryKey: ["albums", "public"] }),
      ]),
    [queryClient, refreshContentSummary],
  );

  useEffect(() => {
    setStatusMessage("");
    setErrorMessage("");
  }, [view, tab, communicationTab, operationsTab]);

  const refreshSystemSnapshot = useCallback(async () => {
    const result = await refetchSystem();
    if (result.isError) {
      const status = (result.error as { status?: number })?.status;
      if (status && status >= 400 && status < 500) setSystemRefreshHalted(true);
      throw result.error;
    }
    setSystemRefreshHalted(false);
  }, [refetchSystem]);

  useAdminAutoRefresh({
    enabled: view === "system" && !systemRefreshHalted,
    cadence: "monitoring",
    identity: "admin-system",
    refreshOnEnable: false,
    refresh: () => refreshSystemSnapshot(),
  });

  const refreshOperationsInbox = useCallback(async () => {
    const result = await refetchInbox();
    if (result.isError) {
      const status = (result.error as { status?: number })?.status;
      if (status && status >= 400 && status < 500) setInboxRefreshHalted(true);
      throw result.error;
    }
    setInboxRefreshHalted(false);
  }, [refetchInbox]);

  useAdminAutoRefresh({
    // Elsewhere the menu only needs the number it already has.
    enabled: view === "overview" && permissions.viewOperations && !inboxRefreshHalted,
    cadence: "monitoring",
    identity: "admin-operations-inbox",
    refreshOnEnable: false,
    refresh: async () => {
      await Promise.all([
        refreshOperationsInbox(),
        queryClient.invalidateQueries({ queryKey: adminTodayQuery.queryKey }),
      ]);
    },
  });

  const handleAttendeeOperationsStatus = useCallback(
    (message: string) => {
      setStatusMessage(message);
      void refreshOperationsInbox().catch(() => undefined);
    },
    [refreshOperationsInbox],
  );

  const handleNavigate = useCallback(
    (destination: AdminDestination) => {
      setStatusMessage("");
      setErrorMessage("");
      onNavigate(destination);
    },
    [onNavigate],
  );

  const ensureStepUpToken = async (): Promise<string | null> => {
    const result = await ensureStepUpTokenResult();
    if (!result.ok) {
      // A dismissed dialog is a decision; a failed verification is news. The
      // panels consuming this wrapper bail out silently on null, so a real
      // failure must surface here or the click does nothing at all.
      if (!("cancelled" in result)) setErrorMessage(result.error);
      return null;
    }
    return result.token;
  };

  const handleRevokeSessions = async (role: "admin" | "all") => {
    const label = role === "admin" ? "admin sessions" : "all sessions";
    if (
      !(await confirmAction({
        title: `Revoke ${label}?`,
        description: "This immediately invalidates every affected active token.",
        confirmLabel: "revoke sessions",
        intent: "danger",
      }))
    ) {
      return;
    }
    setRevokeLoading(role);
    setErrorMessage("");
    setStatusMessage("");
    try {
      const stepToken = await ensureStepUpToken();
      if (!stepToken) return;
      const res = await authFetch("/api/admin/tokens/revoke", {
        method: "POST",
        headers: withStepUpHeaders(stepToken, { "Content-Type": "application/json" }),
        body: JSON.stringify({ role }),
      });
      const data = (await res.json().catch(() => ({}))) as SessionRevokeResponse;
      if (!res.ok) {
        throw new Error((data.error as string) || "Failed to revoke sessions");
      }

      const revoked = Array.isArray(data.revoked)
        ? (data.revoked as Array<{ role?: string; tokenVersion?: number }>)
        : [];
      const summary = revoked
        .map((item) =>
          typeof item?.role === "string" ? `${item.role}@v${item.tokenVersion ?? "?"}` : null,
        )
        .filter(Boolean)
        .join(", ");

      if (role === "admin" || role === "all") {
        // Admin session was revoked; reload to force the server auth gate.
        window.location.assign("/admin");
      } else {
        setStatusMessage(`Revoked sessions: ${summary || role}`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to revoke sessions";
      setErrorMessage(msg);
    } finally {
      setRevokeLoading(null);
    }
  };

  const activeEventWorkspace: EventWorkspace =
    (eventWorkspace === "pitches" || !permissions.viewOperations) && permissions.manageContent
      ? "pitches"
      : "events";
  const place = adminPlaceFor({
    section: view,
    operationsTab,
    communicationTab,
    eventWorkspace: activeEventWorkspace,
    tab,
  });
  // The inbox already lists each failed email, so the system check does not repeat them.
  const attention = getAdminAttentionItems(content, debugData).filter((item) =>
    canAccessAdminDestination(item.destination, permissions),
  );
  const ownHeading = view === "overview" || place.area === "events";
  const stepUpProps = {
    authFetch,
    onError: setErrorMessage,
    onStatus: setStatusMessage,
    ensureStepUpToken: ensureStepUpTokenResult,
    withStepUpHeaders,
  };

  return (
    <div className="mx-auto max-w-5xl accent-[var(--foreground)] px-4 pt-4 pb-32 sm:px-6 sm:pb-24 sm:pt-8 lg:px-8">
      <header className="mb-8 flex flex-wrap items-center gap-x-8 pr-14">
        {/* The lamp cord hangs in the right-hand corner, so nothing is put under it. */}
        <Link to="/" className="mr-auto font-serif text-lg font-semibold hover:opacity-70 md:mr-0">
          {SITE_BRAND}
        </Link>
        <AdminAreaNav
          active={place.area}
          permissions={permissions}
          waiting={
            (inboxQuery.data?.unresolved ?? 0) +
            attention.length +
            (permissions.manageEvents
              ? Number(Boolean(todayQuery.data?.askedFor)) +
                Number(Boolean(todayQuery.data?.waiting))
              : 0)
          }
          onNavigate={handleNavigate}
        />
        <div className="md:ml-auto">
          <AdminCommandPalette onNavigate={handleNavigate} permissions={permissions} />
        </div>
      </header>

      <AdminToast
        status={statusMessage}
        error={errorMessage}
        onClearStatus={clearStatus}
        onClearError={clearError}
      />

      {ownHeading ? null : (
        <AdminAreaHeader place={place} permissions={permissions} onNavigate={handleNavigate} />
      )}

      {view === "events" ? (
        <section aria-label={place.label}>
          <PanelBoundary label="event tools">
            <div className="min-h-[75vh] [overflow-anchor:none]">
              {activeEventWorkspace === "events" && permissions.viewOperations ? (
                <EventsPanel
                  tab={tab}
                  onNavigate={handleNavigate}
                  authFetch={authFetch}
                  onError={setErrorMessage}
                  onStatus={setStatusMessage}
                  ensureStepUpToken={ensureStepUpTokenResult}
                  withStepUpHeaders={withStepUpHeaders}
                  initialEventSlug={targetEvent}
                  permissions={permissions}
                />
              ) : null}
              {activeEventWorkspace === "pitches" && permissions.manageContent ? (
                <PitchesPanel
                  authFetch={authFetch}
                  onError={setErrorMessage}
                  onStatus={setStatusMessage}
                  ensureStepUpToken={ensureStepUpTokenResult}
                  withStepUpHeaders={withStepUpHeaders}
                />
              ) : null}
            </div>
          </PanelBoundary>
        </section>
      ) : null}

      {view === "communications" ? (
        <section aria-label="Communications" className="space-y-10">
          <PanelBoundary label="communications">
            <CommunicationsPanel
              authFetch={authFetch}
              onError={setErrorMessage}
              onStatus={setStatusMessage}
              communicationTab={communicationTab}
              communicationEvent={communicationEvent}
              onCommunicationTabChange={onCommunicationTabChange}
              onCommunicationEventChange={onCommunicationEventChange}
              ensureStepUpToken={ensureStepUpTokenResult}
              withStepUpHeaders={withStepUpHeaders}
              initialEmailStatus={emailStatus}
              initialEmailQuery={emailQuery}
            />
          </PanelBoundary>
        </section>
      ) : null}

      {view === "games" ? (
        <section aria-label="Games" className="space-y-10">
          <PanelBoundary label="game operations">
            <GamePoolsPanel
              expanded={opened}
              onExpand={onOpenedChange}
              authFetch={authFetch}
              onError={setErrorMessage}
              onStatus={setStatusMessage}
            />
            <Disclosure
              className="max-w-2xl"
              open={qualityReviewOpen}
              onToggle={(event) => setQualityReviewOpen(event.currentTarget.open)}
            >
              <DisclosureSummary className="flex min-h-11 cursor-pointer items-center font-mono text-xs">
                hot and cold: check the coming puzzles
              </DisclosureSummary>
              {qualityReviewOpen ? <HotAndColdReviewPanel onError={setErrorMessage} /> : null}
            </Disclosure>
          </PanelBoundary>
        </section>
      ) : null}

      {view === "operations" ? (
        <PanelBoundary label="people and support">
          {operationsTab === "people" ? (
            <PeoplePanel
              {...stepUpProps}
              onStatus={handleAttendeeOperationsStatus}
              personId={targetPerson ?? targetTicket}
              initialSearch={targetEvent}
              onPersonChange={onOperationsPersonChange}
              onNavigate={handleNavigate}
              permissions={permissions}
            />
          ) : (
            <AttendeeOperationsPanel
              authFetch={authFetch}
              onError={setErrorMessage}
              onStatus={handleAttendeeOperationsStatus}
              tab={operationsTab}
            />
          )}
        </PanelBoundary>
      ) : null}

      {view === "settings" ? (
        <PanelBoundary label="settings">
          {place.id === "guest-options" ? (
            <>
              <AttendeeSettingsPanel
                {...stepUpProps}
                chosenSlug={opened}
                onChoose={(slug) => onOpenedChange(slug, true)}
              />
              <button
                type="button"
                onClick={() => handleNavigate({ section: "operations", operationsTab: "preview" })}
                className="mt-8 flex min-h-11 w-full max-w-xl items-center justify-between border-t theme-border font-mono text-xs theme-muted hover:text-foreground"
              >
                see the ticket pages as a guest does <span aria-hidden="true">›</span>
              </button>
            </>
          ) : place.id === "alerts" ? (
            <AlertSettings {...stepUpProps} />
          ) : (
            <AdminAccessSettings {...stepUpProps} />
          )}
        </PanelBoundary>
      ) : null}

      {place.area === "settings" ? (
        <div className="mt-8 border-t theme-border pt-4 font-mono text-xs theme-muted">
          <p>this browser remembers your tabs, filters, sort order and display choices.</p>
          <button
            type="button"
            className="min-h-11 underline underline-offset-4 hover:text-foreground"
            onClick={async () => {
              if (
                !(await confirmAction({
                  title: "Reset your admin views?",
                  description:
                    "This clears your remembered pages, filters and display choices in this browser. Your drafts, named views and event settings stay as they are.",
                  confirmLabel: "reset views",
                }))
              )
                return;
              if (resetAdminMemory(preferenceScope))
                setStatusMessage("Your admin views have been reset.");
              else setErrorMessage("Views reset for this tab. Browser storage is unavailable.");
            }}
          >
            reset my admin views
          </button>
        </div>
      ) : null}
      <section className="space-y-10">
        {view === "overview" ? (
          <PanelBoundary label="today">
            <TodayPanel
              authFetch={authFetch}
              onError={setErrorMessage}
              onStatus={setStatusMessage}
              inbox={inboxItems}
              inboxLoaded={inboxQuery.isFetched}
              attention={attention}
              permissions={permissions}
              onNavigate={handleNavigate}
              onInboxChanged={() => refreshOperationsInbox()}
            />
          </PanelBoundary>
        ) : null}

        {view === "system" ? (
          <>
            <PanelBoundary label="system health">
              <SystemHealthPanel
                snapshot={debugData}
                loading={loading}
                onRefresh={() => void refreshSystemSnapshot()}
              />
            </PanelBoundary>

            {permissions.manageGlobalSettings ? (
              <button
                type="button"
                onClick={() => handleNavigate({ section: "content", tab: "maintenance" })}
                className="flex min-h-11 w-full items-center justify-between border-t theme-border font-mono text-xs theme-muted hover:text-foreground"
              >
                tidy up broken links and unused files <span aria-hidden="true">›</span>
              </button>
            ) : null}
            <Disclosure className="border-t theme-border">
              <DisclosureSummary className="min-h-11 cursor-pointer py-3 font-mono text-xs theme-muted">
                games, in technical detail
              </DisclosureSummary>
              <div className="space-y-3 pb-4">
                <div className="flex items-center justify-between gap-4">
                  <p className="font-mono text-xs theme-muted">multiplayer runtime</p>
                  <p className="font-mono text-micro theme-faint truncate">
                    {debugData?.multiplayer.backplane.mode ?? "—"} fan-out, replica{" "}
                    {debugData?.multiplayer.replica ?? "not checked"}
                  </p>
                </div>
                <div className="grid sm:grid-cols-2 gap-3 font-mono text-sm">
                  {debugData
                    ? Object.entries(debugData.multiplayer.games).map(([game, metrics]) => (
                        <div key={game} className="border theme-border rounded-md p-3 space-y-1">
                          <div className="flex items-center justify-between gap-3">
                            <p className="theme-muted text-xs">{game}</p>
                            <p className="text-xs">
                              <AdminStatus
                                tone={metrics.activeSockets > 0 ? "positive" : "neutral"}
                              >
                                {metrics.activeSockets} active
                              </AdminStatus>{" "}
                              , {metrics.unauthenticatedSockets} pending
                            </p>
                          </div>
                          <p className="text-lg">{metrics.operations} operations</p>
                          <p className="theme-faint text-micro">
                            {metrics.operationFailures > 0 ? (
                              <AdminStatus tone="danger">
                                {metrics.operationFailures} failed
                              </AdminStatus>
                            ) : (
                              <span>0 failed</span>
                            )}{" "}
                            ,{" "}
                            {metrics.rateLimited > 0 ? (
                              <AdminStatus tone="attention">
                                {metrics.rateLimited} rate limited
                              </AdminStatus>
                            ) : (
                              <span>0 rate limited</span>
                            )}
                          </p>
                          <p className="theme-faint text-micro">
                            {metrics.connections} socket connections, {metrics.reconnects}{" "}
                            reconnects
                          </p>
                          <p className="theme-faint text-micro">
                            reconciliation {metrics.reconciliation.averageMs ?? "—"}ms avg,{" "}
                            {metrics.reconciliation.maxMs ?? "—"}ms max
                          </p>
                          <p className="theme-faint text-micro">
                            socket closes{" "}
                            {Object.entries(metrics.socketTerminations)
                              .map(([reason, count]) => `${reason} ${count}`)
                              .join(", ") || "none"}
                          </p>
                        </div>
                      ))
                    : null}
                  <div className="border theme-border rounded-md p-3 space-y-1">
                    <p className="theme-muted text-xs">room locks</p>
                    <p className="text-lg">
                      {debugData?.multiplayer.roomLock.acquisitions ?? "—"} acquisitions
                    </p>
                    <p className="theme-faint text-micro">
                      {(debugData?.multiplayer.roomLock.contention ?? 0) > 0 ? (
                        <AdminStatus tone="attention">
                          {debugData?.multiplayer.roomLock.contention} contended
                        </AdminStatus>
                      ) : (
                        <span>{debugData?.multiplayer.roomLock.contention ?? "—"} contended</span>
                      )}{" "}
                      ,{" "}
                      {(debugData?.multiplayer.roomLock.failures ?? 0) > 0 ? (
                        <AdminStatus tone="danger">
                          {debugData?.multiplayer.roomLock.failures} failed
                        </AdminStatus>
                      ) : (
                        <span>{debugData?.multiplayer.roomLock.failures ?? "—"} failed</span>
                      )}
                    </p>
                    <p className="theme-faint text-micro">
                      wait {debugData?.multiplayer.roomLock.wait.averageMs ?? "—"}ms avg,{" "}
                      {debugData?.multiplayer.roomLock.wait.maxMs ?? "—"}ms max
                    </p>
                  </div>
                </div>
                <p className="font-mono text-micro theme-faint">
                  Backplane {debugData?.multiplayer.backplane.published ?? "—"} published,{" "}
                  {debugData?.multiplayer.backplane.received ?? "—"} received,{" "}
                  {(debugData?.multiplayer.backplane.failures ?? 0) > 0 ? (
                    <AdminStatus tone="danger">
                      {debugData?.multiplayer.backplane.failures} failed
                    </AdminStatus>
                  ) : (
                    <span>{debugData?.multiplayer.backplane.failures ?? "—"} failed</span>
                  )}
                  . Per-replica counters reset on deploy; Railway logs retain operational history.
                </p>
                <p className="font-mono text-micro theme-faint">
                  Pools {debugData?.gamePools.openRuns ?? "—"} open runs,{" "}
                  {debugData?.gamePools.openRooms ?? "—"} rooms,{" "}
                  {debugData?.gamePools.activeAssignments ?? "—"} assignments, allocation{" "}
                  {debugData?.gamePools.allocation.averageMs ?? "—"}ms average,{" "}
                  {(debugData?.gamePools.allocation.contention ?? 0) > 0 ? (
                    <AdminStatus tone="attention">
                      {debugData?.gamePools.allocation.contention} contended
                    </AdminStatus>
                  ) : (
                    <span>{debugData?.gamePools.allocation.contention ?? "—"} contended</span>
                  )}
                </p>
              </div>
            </Disclosure>

            {permissions.manageGlobalSettings ? (
              <Disclosure
                className="border-t theme-border"
                open={sessionsOpen}
                onToggle={(event) => setSessionsOpen(event.currentTarget.open)}
              >
                <DisclosureSummary className="min-h-11 cursor-pointer py-3 font-mono text-xs theme-muted">
                  who is signed in
                </DisclosureSummary>
                {sessionsOpen ? (
                  <div className="space-y-3 pb-4">
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                      <p className="font-mono text-xs theme-muted">sign people out</p>
                      <div className="flex flex-wrap items-center gap-3">
                        <button
                          type="button"
                          disabled={revokeLoading !== null}
                          onClick={() => void handleRevokeSessions("admin")}
                          className="inline-flex min-h-11 items-center font-mono text-xs text-[var(--prose-hashtag)] hover:opacity-80 transition-opacity disabled:opacity-50"
                          title="Invalidates every active admin token immediately."
                        >
                          {revokeLoading === "admin" ? "revoking..." : "everyone in the admin"}
                        </button>
                        <button
                          type="button"
                          disabled={revokeLoading !== null}
                          onClick={() => void handleRevokeSessions("all")}
                          className="inline-flex min-h-11 items-center font-mono text-xs text-[var(--prose-hashtag)] hover:opacity-80 transition-opacity disabled:opacity-50"
                          title="Invalidates upload and admin tokens globally."
                        >
                          {revokeLoading === "all" ? "revoking..." : "everyone, uploads too"}
                        </button>
                      </div>
                    </div>
                    <PanelBoundary label="token sessions">
                      <TokenSessionsPanel
                        isAuthed={true}
                        authFetch={authFetch}
                        formatRemaining={formatRemaining}
                        ensureStepUpToken={ensureStepUpToken}
                        onError={(msg) => setErrorMessage(msg)}
                        onStatus={(msg) => setStatusMessage(msg)}
                      />
                    </PanelBoundary>
                    {debugData?.securityWarnings.length ? (
                      <ul className="space-y-1">
                        {debugData.securityWarnings.map((warning) => (
                          <li key={warning} className="font-mono text-xs">
                            <AdminStatus tone="danger">{warning}</AdminStatus>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="font-mono text-xs theme-muted">
                        No critical auth-secret warnings detected.
                      </p>
                    )}
                  </div>
                ) : null}
              </Disclosure>
            ) : null}
          </>
        ) : null}

        {view === "content" ? (
          <PanelBoundary label="content tools">
            <ContentPanel
              authFetch={authFetch}
              ensureStepUpToken={ensureStepUpTokenResult}
              withStepUpHeaders={withStepUpHeaders}
              onError={setErrorMessage}
              onStatus={setStatusMessage}
              content={content}
              workspace={
                place.id === "words" ? "words" : place.id === "tidy" ? "maintenance" : "albums"
              }
              onContentChanged={() => void refreshPublishedContent()}
            />
          </PanelBoundary>
        ) : null}

        {view === "transfers" ? (
          <PanelBoundary label="file delivery">
            <TransfersPanel
              authFetch={authFetch}
              ensureStepUpToken={ensureStepUpToken}
              withStepUpHeaders={withStepUpHeaders}
              onError={setErrorMessage}
              onStatus={setStatusMessage}
              canShareUploadAccess={permissions.manageGlobalSettings}
              canSeePeople={permissions.managePeople}
              opened={opened}
              onOpen={onOpenedChange}
              onNavigate={handleNavigate}
            />
          </PanelBoundary>
        ) : null}

        {view === "best-dressed" ? (
          <PanelBoundary label="best dressed voting">
            <BestDressedPanel
              authFetch={authFetch}
              ensureStepUpToken={ensureStepUpToken}
              onError={setErrorMessage}
              onStatus={setStatusMessage}
            />
          </PanelBoundary>
        ) : null}
      </section>
      {actionDialog}
      {authDialog}
    </div>
  );
}

function PanelBoundary({ children, label }: { children: ReactNode; label: string }) {
  return <Suspense fallback={<PanelFallback label={label} />}>{children}</Suspense>;
}

function PanelFallback({ label }: { label: string }) {
  return (
    <p className="border-y theme-border py-6 font-mono text-xs theme-muted" role="status">
      loading {label}…
    </p>
  );
}
