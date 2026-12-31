import { communicationsWorkspaceQuery } from "@/features/communications/admin-workspace.queries";
import { adminContentSummaryQuery } from "@/features/admin/content-summary.queries";
import { adminSystemHealthQuery } from "@/features/system/admin-health.queries";
import {
  adminCaseInboxQuery,
  adminOperationsInboxQuery,
} from "@/features/attendee-operations/admin-inbox.queries";
import { adminPeopleQuery } from "@/features/attendee-operations/admin-people.queries";
import { adminPollsQuery } from "@/features/polls/polls.queries";
import { adminCreditsQuery } from "@/features/credits/credits.queries";
import { adminEventsQuery } from "@/features/events/events.queries";
import { adminEventOperationsQuery } from "@/features/event-operations/admin-event-read.queries";
import { adminGuestRequestsQuery } from "@/features/tickets/admin-guest-requests.queries";
import { adminTransfersQuery } from "@/features/transfers/admin.queries";
import { adminUploadAccessQuery } from "@/features/auth/upload-access.queries";
import { adminGamePoolsQuery } from "@/features/things/pool/admin.queries";
import { adminBestDressedQuery } from "@/features/best-dressed/admin.queries";
import { adminSiteSettingsQuery } from "@/features/site/site-settings.queries";
import { adminTodayQuery } from "@/features/admin/today.queries";
import { adminAlbumsQuery } from "@/features/media/admin-albums.queries";
import {
  adminPitchRemindersQuery,
  adminPitchWorkspaceQuery,
} from "@/features/things/pitches/admin-workspace.queries";
import { adminAlertSettingsQuery } from "@/features/attendee-operations/admin-alerts.queries";
import { adminEmailLedgerQuery } from "@/features/email-operations/admin-ledger.queries";
import { isEmailOutboxStatus } from "@/lib/shared/email-operations";
import {
  adminOperationsSettingsQuery,
  namedAdminGrantsQuery,
} from "@/features/attendee-operations/admin-settings.queries";
import { createFileRoute, useLocation } from "@tanstack/react-router";
import { lazy, Suspense, useEffect } from "react";
import { AdminDraftProvider } from "@/features/admin/ui/hooks/useAdminDraftState";
import { SITE_NAME } from "@/lib/shared/config";
import {
  ADMIN_SECTIONS,
  OPERATIONS_TABS,
  isAdminSection,
  isCommunicationsTab,
  isOperationsTab,
  type AdminSection,
  type AdminDestination,
  type CommunicationsTab,
  type OperationsTab,
} from "@/features/admin/ui/admin-places";
import {
  canAccessAdminDestination,
  canAccessAdminSection,
  canAccessOperationsTab,
  firstAccessibleAdminSection,
  firstAccessibleOperationsTab,
} from "@/features/admin/ui/admin-permissions";
import {
  getAdminAccessFn,
  signInAdmin,
  signInAdminDevelopment,
} from "@/features/auth/auth.functions";
import { buildSeoHead } from "@/lib/shared/seo";
import { AdminPasskey } from "@/features/admin/ui/components/AdminPasskey";
import {
  isPlainAdminAddress,
  lastAdminLocation,
  rememberAdminLocation,
} from "@/features/admin/ui/admin-memory";
import {
  adminReturnTo,
  adminSignInMessage,
  parseAdminSignInState,
  type AdminSignInState,
} from "@/features/admin/ui/admin-auth-state";

const AdminDashboard = lazy(() =>
  import("@/features/admin/ui/AdminDashboard").then((module) => ({
    default: module.AdminDashboard,
  })),
);

export const Route = createFileRoute("/admin/")({
  validateSearch: (
    search: Record<string, unknown>,
  ): {
    /** Missing only on plain `/admin`, which goes to wherever this admin was last. */
    view?: AdminSection;
    communicationTab?: CommunicationsTab;
    communicationEvent?: string;
    operationsTab?: OperationsTab;
    eventWorkspace?: "events" | "pitches";
    tab?: string;
    event?: string;
    ticket?: string;
    person?: string;
    /** The game or event opened inside a page, so back and refresh keep it. */
    open?: string;
    emailStatus?: string;
    emailQuery?: string;
    auth?: AdminSignInState;
    next?: string;
  } => ({
    ...(isPlainAdminAddress(search)
      ? {}
      : { view: isAdminSection(search.view) ? search.view : "overview" }),
    ...(search.eventWorkspace === "pitches" || search.eventWorkspace === "events"
      ? { eventWorkspace: search.eventWorkspace }
      : {}),
    ...(isCommunicationsTab(search.communicationTab)
      ? { communicationTab: search.communicationTab }
      : {}),
    ...(typeof search.communicationEvent === "string" && search.communicationEvent.trim()
      ? { communicationEvent: search.communicationEvent }
      : {}),
    ...(isOperationsTab(search.operationsTab) ? { operationsTab: search.operationsTab } : {}),
    ...(typeof search.tab === "string" && /^[a-z-]{1,30}$/.test(search.tab)
      ? { tab: search.tab }
      : {}),
    ...(typeof search.event === "string" && search.event.trim()
      ? { event: search.event.trim().slice(0, 160) }
      : {}),
    ...(typeof search.ticket === "string" && search.ticket.trim()
      ? { ticket: search.ticket.trim().slice(0, 160) }
      : {}),
    ...(typeof search.person === "string" && search.person.trim()
      ? { person: search.person.trim().slice(0, 160) }
      : {}),
    ...(typeof search.open === "string" && /^[\w-]{1,160}$/.test(search.open)
      ? { open: search.open }
      : {}),
    ...(typeof search.emailStatus === "string" && search.emailStatus.trim()
      ? { emailStatus: search.emailStatus.trim().slice(0, 40) }
      : {}),
    ...(typeof search.emailQuery === "string" && search.emailQuery.trim()
      ? { emailQuery: search.emailQuery.trim().slice(0, 200) }
      : {}),
    ...(parseAdminSignInState(search.auth) ? { auth: parseAdminSignInState(search.auth) } : {}),
    ...(typeof search.next === "string" ? { next: adminReturnTo(search.next) } : {}),
  }),
  component: AdminPage,
  loaderDeps: ({ search }) => ({
    view: search.view,
    communicationTab: search.communicationTab,
    // An event reads everything its tabs need at once, so changing tab loads nothing new.
    tab: search.view === "events" ? undefined : search.tab,
    eventSlug: search.communicationEvent,
    eventWorkspace: search.eventWorkspace,
    emailStatus: search.emailStatus,
    emailQuery: search.emailQuery,
    operationsTab: search.operationsTab,
    person: search.person,
    ticket: search.ticket,
    event: search.event,
  }),
  loader: {
    handler: async ({ deps, context }) => {
      const access = await getAdminAccessFn();
      const communicationsPromise =
        access.isAuthed &&
        access.permissions?.manageCommunications &&
        deps.view === "communications"
          ? context.queryClient.prefetchQuery(
              communicationsWorkspaceQuery({
                tab: deps.communicationTab ?? "event-plan",
                eventSlug: deps.eventSlug ?? "",
                query: "",
              }),
            )
          : null;
      const pollsPromise =
        access.isAuthed &&
        access.permissions?.manageCommunications &&
        deps.view === "communications" &&
        deps.communicationTab === "polls"
          ? context.queryClient.prefetchQuery(adminPollsQuery)
          : null;
      const creditsPromise =
        access.isAuthed &&
        access.permissions?.manageCommunications &&
        deps.view === "communications" &&
        deps.communicationTab === "credits"
          ? context.queryClient.prefetchQuery(adminCreditsQuery)
          : null;
      const alertsPromise =
        access.isAuthed &&
        access.permissions?.manageGlobalSettings &&
        deps.view === "settings" &&
        deps.tab === "alerts"
          ? context.queryClient.prefetchQuery(adminAlertSettingsQuery)
          : null;
      const emailPromise =
        access.isAuthed &&
        access.permissions?.manageCommunications &&
        deps.view === "communications" &&
        deps.communicationTab === "delivery"
          ? context.queryClient.prefetchQuery(
              adminEmailLedgerQuery({
                page: 1,
                limit: 40,
                sort: "newest",
                ...(isEmailOutboxStatus(deps.emailStatus ?? null)
                  ? {
                      status: deps.emailStatus as NonNullable<
                        Parameters<typeof adminEmailLedgerQuery>[0]["status"]
                      >,
                    }
                  : {}),
                ...(deps.emailQuery ? { query: deps.emailQuery } : {}),
              }),
            )
          : null;
      const eventsPromise =
        access.isAuthed &&
        access.permissions?.viewOperations &&
        deps.view === "events" &&
        (!deps.eventWorkspace || deps.eventWorkspace === "events")
          ? context.queryClient.prefetchQuery(adminEventsQuery)
          : null;
      const eventOperationsPromise =
        access.isAuthed &&
        access.permissions?.viewOperations &&
        deps.view === "events" &&
        (!deps.eventWorkspace || deps.eventWorkspace === "events") &&
        deps.event
          ? context.queryClient.prefetchQuery(adminEventOperationsQuery(deps.event))
          : null;
      const guestRequestsPromise =
        access.isAuthed &&
        access.permissions?.manageEvents &&
        deps.view === "events" &&
        (!deps.eventWorkspace || deps.eventWorkspace === "events") &&
        deps.event
          ? context.queryClient.prefetchQuery(adminGuestRequestsQuery(deps.event))
          : null;
      const pitchesPromise =
        access.isAuthed &&
        access.permissions?.manageContent &&
        deps.view === "events" &&
        deps.eventWorkspace === "pitches"
          ? context.queryClient.prefetchQuery(adminPitchWorkspaceQuery)
          : null;
      const remindersPromise =
        access.isAuthed &&
        access.permissions?.manageContent &&
        deps.view === "events" &&
        deps.eventWorkspace === "pitches"
          ? context.queryClient.prefetchQuery(adminPitchRemindersQuery)
          : null;
      const siteSettingsPromise =
        access.isAuthed &&
        access.permissions?.manageGlobalSettings &&
        deps.view === "events" &&
        (!deps.eventWorkspace || deps.eventWorkspace === "events")
          ? context.queryClient.prefetchQuery(adminSiteSettingsQuery)
          : null;
      const transfersPromise =
        access.isAuthed && access.permissions?.manageContent && deps.view === "transfers"
          ? context.queryClient.prefetchQuery(adminTransfersQuery)
          : null;
      const uploadAccessPromise =
        access.isAuthed && access.permissions?.manageGlobalSettings && deps.view === "transfers"
          ? context.queryClient.prefetchQuery(adminUploadAccessQuery)
          : null;
      const gamePoolsPromise =
        access.isAuthed && access.permissions?.manageScoring && deps.view === "games"
          ? context.queryClient.prefetchQuery(adminGamePoolsQuery)
          : null;
      const bestDressedPromise =
        access.isAuthed && access.permissions?.manageScoring && deps.view === "best-dressed"
          ? context.queryClient.prefetchQuery(adminBestDressedQuery)
          : null;
      const settingsPromise =
        access.isAuthed &&
        access.permissions?.manageGlobalSettings &&
        deps.view === "settings" &&
        deps.tab === "guests"
          ? context.queryClient.prefetchQuery(adminOperationsSettingsQuery)
          : null;
      const adminGrantsPromise =
        access.isAuthed &&
        access.permissions?.manageGlobalSettings &&
        deps.view === "settings" &&
        (!deps.tab || deps.tab === "team")
          ? context.queryClient.prefetchQuery(namedAdminGrantsQuery)
          : null;
      const summaryPromise =
        access.isAuthed &&
        access.permissions?.manageContent &&
        deps.view === "content" &&
        deps.tab === "words"
          ? context.queryClient.prefetchQuery(adminContentSummaryQuery)
          : null;
      const albumsPromise =
        access.isAuthed &&
        access.permissions?.manageContent &&
        deps.view === "content" &&
        (!deps.tab || deps.tab === "albums")
          ? context.queryClient.prefetchQuery(adminAlbumsQuery)
          : null;
      const healthPromise =
        access.isAuthed && access.permissions?.viewOperations && deps.view === "system"
          ? context.queryClient.prefetchQuery(adminSystemHealthQuery)
          : null;
      const todayPromise =
        access.isAuthed && access.permissions?.viewOperations && deps.view === "overview"
          ? context.queryClient.prefetchQuery(adminTodayQuery)
          : null;
      const inboxPromise =
        access.isAuthed && access.permissions?.viewOperations && deps.view === "overview"
          ? context.queryClient.prefetchQuery(adminOperationsInboxQuery)
          : null;
      const requestedOperationsTab =
        deps.operationsTab ?? (deps.person || deps.ticket || deps.event ? "people" : "inbox");
      const caseInboxPromise =
        access.isAuthed &&
        access.permissions?.viewOperations &&
        deps.view === "operations" &&
        requestedOperationsTab === "inbox"
          ? context.queryClient.prefetchQuery(
              adminCaseInboxQuery({ status: "", severity: "", category: "", eventSlug: "" }),
            )
          : null;
      const peoplePromise =
        access.isAuthed &&
        access.permissions?.managePeople &&
        deps.view === "operations" &&
        requestedOperationsTab === "people"
          ? context.queryClient.prefetchQuery(
              adminPeopleQuery(deps.person ?? deps.ticket ?? deps.event ?? ""),
            )
          : null;
      await Promise.all([
        communicationsPromise,
        pollsPromise,
        creditsPromise,
        alertsPromise,
        emailPromise,
        eventsPromise,
        eventOperationsPromise,
        guestRequestsPromise,
        pitchesPromise,
        remindersPromise,
        siteSettingsPromise,
        transfersPromise,
        uploadAccessPromise,
        gamePoolsPromise,
        bestDressedPromise,
        settingsPromise,
        adminGrantsPromise,
        summaryPromise,
        albumsPromise,
        healthPromise,
        todayPromise,
        inboxPromise,
        caseInboxPromise,
        peoplePromise,
      ]);
      return access;
    },
    staleReloadMode: "blocking",
  },
  staleTime: 0,
  gcTime: 0,
  preload: false,
  head: () =>
    buildSeoHead({
      title: `Admin — ${SITE_NAME}`,
      description: "Private Milk & Henny administration.",
      path: "/admin",
      robots: "noindex, nofollow",
      referrer: "no-referrer",
    }),
});

function AdminPage() {
  const {
    isAuthed,
    draftScope,
    permissions,
    localDevBypassAvailable,
    namedAdminPasskeyRequired,
    namedAdminHasPasskey,
  } = Route.useLoaderData();
  const search = Route.useSearch();
  const {
    view,
    communicationTab,
    communicationEvent,
    operationsTab,
    event,
    eventWorkspace,
    tab,
    ticket,
    person,
    open,
    emailStatus,
    emailQuery,
    auth: signInState,
    next,
  } = search;
  const currentHref = useLocation({ select: (location) => location.href });
  const signInDestination = adminReturnTo(next ?? currentHref);
  const signInError = adminSignInMessage(signInState);
  const navigate = Route.useNavigate();

  useEffect(() => {
    if (!isAuthed || !permissions || !draftScope) return;
    const allowed = (section: AdminSection, tab?: OperationsTab) =>
      canAccessAdminDestination({ section, operationsTab: tab }, permissions);
    if (view) {
      if (allowed(view, operationsTab)) rememberAdminLocation(draftScope, search);
      return;
    }
    const last = lastAdminLocation(draftScope);
    if (last?.editor && permissions.manageContent) {
      void navigate({ to: "/admin/editor", search: {}, replace: true });
      return;
    }
    // Replaced, so Back leaves the admin and never lands on an address that moves on by itself.
    void navigate({
      search: last && allowed(last.view, last.operationsTab) ? last : { view: "overview" },
      replace: true,
    });
  }, [draftScope, isAuthed, navigate, operationsTab, permissions, search, view]);

  if (!isAuthed || !permissions) {
    return (
      <main id="main" className="min-h-dvh flex items-center justify-center px-6">
        <div className="w-full max-w-sm text-center">
          <h1 className="font-mono font-bold tracking-tighter text-lg">{SITE_NAME}</h1>
          <p className="font-mono text-sm theme-muted mt-1 mb-10">admin workspace</p>

          {namedAdminPasskeyRequired ? (
            <AdminPasskey
              returnTo={signInDestination}
              onTeam
              hasPasskey={Boolean(namedAdminHasPasskey)}
            />
          ) : null}

          <form action={signInAdmin.url} method="post" encType="multipart/form-data">
            <input type="hidden" name="next" value={signInDestination} />
            <label htmlFor="admin-password" className="sr-only">
              admin password
            </label>
            <input
              id="admin-password"
              name="password"
              type="password"
              placeholder="admin password"
              autoFocus={!namedAdminPasskeyRequired}
              required
              aria-invalid={signInError ? true : undefined}
              aria-describedby={signInError ? "admin-sign-in-error" : undefined}
              className="min-h-11 w-full bg-transparent border-b border-[var(--stone-200)] focus:border-[var(--foreground)] outline-none py-2 text-center font-mono text-base tracking-wider transition-colors placeholder:text-[var(--stone-400)] sm:text-sm"
            />

            {signInError ? (
              <p
                id="admin-sign-in-error"
                role="alert"
                className="mt-3 font-mono text-xs text-[var(--status-danger)]"
              >
                {signInError}
              </p>
            ) : null}

            <button
              type="submit"
              className="mt-6 min-h-12 w-full rounded-md bg-[var(--foreground)] px-4 py-2.5 font-mono text-sm lowercase tracking-wide text-[var(--background)] hover:opacity-90 transition-opacity"
            >
              unlock
            </button>
          </form>
          {namedAdminPasskeyRequired ? null : (
            <AdminPasskey returnTo={signInDestination} onTeam={false} hasPasskey />
          )}

          {localDevBypassAvailable ? (
            <div className="mt-8 border-t border-[var(--stone-200)] pt-6">
              <p className="font-mono text-[11px] uppercase tracking-[0.16em] theme-muted">
                local workspace
              </p>
              <p className="mt-2 font-mono text-xs leading-relaxed theme-muted">
                Skip the password while auditing the admin tools on this machine.
              </p>
              <form action={signInAdminDevelopment.url} method="post">
                <button
                  type="submit"
                  className="mt-4 min-h-12 w-full rounded-md border border-[var(--stone-300)] px-4 py-2.5 font-mono text-sm lowercase tracking-wide hover:opacity-70 transition-opacity"
                >
                  continue in local dev
                </button>
              </form>
            </div>
          ) : null}
        </div>
      </main>
    );
  }

  if (!view)
    return (
      <main id="main" className="min-h-dvh">
        <AdminDashboardFallback />
      </main>
    );

  const availableView = canAccessAdminSection(view, permissions)
    ? view
    : (firstAccessibleAdminSection(ADMIN_SECTIONS, permissions) ?? "overview");
  const requestedOperationsTab = operationsTab ?? (ticket || person || event ? "people" : "inbox");
  const availableOperationsTab = canAccessOperationsTab(requestedOperationsTab, permissions)
    ? requestedOperationsTab
    : (firstAccessibleOperationsTab(OPERATIONS_TABS, permissions) ?? "inbox");

  return (
    <main id="main" className="min-h-dvh">
      <AdminDraftProvider key={draftScope} scope={draftScope ?? "admin"}>
        <Suspense fallback={<AdminDashboardFallback />}>
          <AdminDashboard
            view={availableView}
            communicationTab={communicationTab ?? "event-plan"}
            communicationEvent={communicationEvent}
            operationsTab={availableOperationsTab}
            targetEvent={event}
            eventWorkspace={eventWorkspace ?? "events"}
            tab={tab}
            targetTicket={ticket}
            targetPerson={person}
            opened={open}
            emailStatus={emailStatus}
            emailQuery={emailQuery}
            permissions={permissions}
            onNavigate={(destination: AdminDestination) => {
              if (!canAccessAdminDestination(destination, permissions)) return;
              void navigate({
                search: {
                  view: destination.section,
                  communicationTab: destination.communicationTab,
                  communicationEvent: destination.communicationEvent,
                  operationsTab: destination.operationsTab,
                  eventWorkspace: destination.eventWorkspace,
                  tab: destination.tab,
                  event: destination.event,
                  ticket: destination.ticket,
                  person: destination.person,
                  open: destination.open,
                  emailStatus: destination.emailStatus,
                  emailQuery: destination.emailQuery,
                },
              });
            }}
            onCommunicationTabChange={(nextTab) =>
              void navigate({
                search: (current) => ({
                  ...current,
                  view: "communications",
                  communicationTab: nextTab,
                }),
                resetScroll: false,
              })
            }
            onCommunicationEventChange={(nextEvent) =>
              void navigate({
                search: (current) => ({
                  ...current,
                  view: "communications",
                  communicationEvent: nextEvent,
                }),
                resetScroll: false,
              })
            }
            onOpenedChange={(nextOpen, replace) =>
              void navigate({
                search: (current) => ({ ...current, open: nextOpen }),
                resetScroll: Boolean(nextOpen) && !replace,
                replace,
              })
            }
            onOperationsPersonChange={(nextPerson) =>
              void navigate({
                search: (current) => ({
                  ...current,
                  view: "operations",
                  operationsTab: "people",
                  person: nextPerson,
                  ticket: undefined,
                }),
                resetScroll: false,
              })
            }
          />
        </Suspense>
      </AdminDraftProvider>
    </main>
  );
}

function AdminDashboardFallback() {
  return (
    <div className="mx-auto max-w-7xl px-6 py-12 lg:px-8" role="status">
      <h1 className="font-serif text-4xl font-semibold tracking-tight">
        {SITE_NAME} <span className="font-normal theme-muted">admin</span>
      </h1>
      <p className="mt-8 border-y theme-border py-6 font-mono text-xs theme-muted">
        loading admin workspace…
      </p>
    </div>
  );
}
