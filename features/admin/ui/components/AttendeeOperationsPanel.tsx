import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { adminCaseInboxQuery } from "@/features/attendee-operations/admin-inbox.queries";

import { Disclosure, DisclosureSummary } from "@/components/Disclosure";
import { AppSelect } from "@/components/AppSelect";
import { useActionDialog } from "@/hooks/useActionDialog";
import { useHasMounted } from "@/hooks/useHasMounted";
import type { OperationsTab } from "../admin-places";
import { useAdminChoice, useAdminFilterKey } from "../hooks/useAdminChoice";
import { AttendeePreviewMatrix } from "./AttendeePreviewMatrix";
import { parseSavedInboxViews, type StoredInboxView } from "../admin-inbox-views";
import { AdminStatus } from "./AdminStatus";
import { AdminLoadError, AdminLoading } from "./AdminLoadState";

type AuthFetch = (input: string, init?: RequestInit) => Promise<Response>;
type InboxItem = {
  id: string;
  caseId?: string;
  title: string;
  body: string;
  eventSlug?: string;
  category: string;
  severity: "info" | "prompt" | "warning" | "critical";
  assigneePersonId?: string;
  assigneeName?: string;
  privateNote?: { body?: string; actorId?: string; updatedAt?: string };
  resolutionReason?: string;
  deepLink: string;
  status: "new" | "in-progress" | "resolved" | "dismissed";
  unread: boolean;
  readAt?: string;
  createdAt: string;
};
type Administrator = { personId: string; name: string };
type CaseEditor = { itemId: string; mode: "private-note" | "resolve"; value: string };
const INBOX_STATUSES = ["new", "in-progress", "resolved", "dismissed"] as const;
const INBOX_SEVERITIES = ["critical", "warning", "prompt", "info"] as const;
const EMPTY_ITEMS: InboxItem[] = [];
const EMPTY_ADMINS: Administrator[] = [];

export function AttendeeOperationsPanel({
  authFetch,
  onError,
  onStatus,
  tab,
}: {
  authFetch: AuthFetch;
  onError: (message: string) => void;
  onStatus: (message: string) => void;
  tab: Exclude<OperationsTab, "people">;
}) {
  const queryClient = useQueryClient();
  const hydrated = useHasMounted();
  const [statusFilter, setStatusFilter] = useAdminChoice<string>(
    "inbox-status",
    "",
    INBOX_STATUSES,
  );
  const [severityFilter, setSeverityFilter] = useAdminChoice<string>(
    "inbox-severity",
    "",
    INBOX_SEVERITIES,
  );
  const [categoryFilter, setCategoryFilter] = useAdminFilterKey("inbox-category");
  const [eventFilter, setEventFilter] = useAdminFilterKey("inbox-event");
  const inboxFilters = useMemo(
    () => ({
      status: statusFilter,
      severity: severityFilter,
      category: categoryFilter.trim(),
      eventSlug: eventFilter.trim(),
    }),
    [statusFilter, severityFilter, categoryFilter, eventFilter],
  );
  const filtersOn = Object.values(inboxFilters).filter(Boolean).length;
  const inboxQuery = useQuery({ ...adminCaseInboxQuery(inboxFilters), enabled: tab === "inbox" });
  const items: InboxItem[] = inboxQuery.data?.items ?? EMPTY_ITEMS;
  const administrators: Administrator[] = inboxQuery.data?.administrators ?? EMPTY_ADMINS;
  const inboxLoaded = Boolean(inboxQuery.data);
  const inboxLoadError = inboxQuery.error?.message ?? null;
  const loading = inboxQuery.isFetching;
  const [savedViews, setSavedViews] = useState<StoredInboxView[]>([]);
  const [inboxBusy, setInboxBusy] = useState<string>();
  const [caseEditor, setCaseEditor] = useState<CaseEditor>();
  const { prompt, dialog } = useActionDialog();

  const loadInbox = useCallback(async () => {
    try {
      await queryClient.fetchQuery({ ...adminCaseInboxQuery(inboxFilters), staleTime: 0 });
      await queryClient.invalidateQueries({ queryKey: ["admin", "operations", "inbox", "active"] });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Inbox could not be loaded";
      onError(message);
    }
  }, [queryClient, inboxFilters, onError]);

  useEffect(() => {
    try {
      setSavedViews(
        parseSavedInboxViews(window.localStorage.getItem("attendee-operations-inbox-views")),
      );
    } catch {
      setSavedViews([]);
    }
  }, []);

  async function updateItem(
    item: InboxItem,
    status: InboxItem["status"],
    extra: { assigneePersonId?: string | null; privateNote?: string; reason?: string } = {},
  ): Promise<boolean> {
    setInboxBusy(item.id);
    try {
      const response = await authFetch("/api/admin/operations/inbox", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: item.id, status, ...extra }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? "Inbox item could not be updated");
      }
      if (status === "in-progress" && item.unread) {
        await setItemRead(item, true, false);
      }
      onStatus(
        status === "resolved"
          ? "Case resolved."
          : extra.privateNote
            ? "Private note saved."
            : "Inbox updated.",
      );
      await loadInbox();
      return true;
    } catch (error) {
      onError(error instanceof Error ? error.message : "Inbox item could not be updated");
      return false;
    } finally {
      setInboxBusy(undefined);
    }
  }

  async function submitCaseEditor(event: FormEvent, item: InboxItem) {
    event.preventDefault();
    if (!caseEditor || caseEditor.itemId !== item.id) return;
    const value = caseEditor.value.trim();
    if (!value) return;
    const saved = await updateItem(
      item,
      caseEditor.mode === "resolve" ? "resolved" : item.status,
      caseEditor.mode === "resolve" ? { reason: value } : { privateNote: value },
    );
    if (saved) setCaseEditor(undefined);
  }

  async function setItemRead(item: InboxItem, read: boolean, reload = true) {
    const response = await authFetch("/api/admin/operations/inbox", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: item.id, read }),
    });
    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as { error?: string };
      onError(body.error ?? "Notification read state could not be updated");
      return false;
    }
    if (reload) await loadInbox();
    return true;
  }

  async function openItem(item: InboxItem) {
    if (item.unread) await setItemRead(item, true, false);
    window.location.assign(item.deepLink);
  }

  async function saveView() {
    const name = (
      await prompt({
        title: "Save this view",
        description: "The current filters will be kept on this device.",
        label: "view name",
        required: true,
        confirmLabel: "save view",
        validate: (value) =>
          value.trim().length > 80 ? "Keep the name under 80 characters." : null,
      })
    )?.trim();
    if (!name) return;
    const next = [
      ...savedViews.filter((view) => view.name !== name),
      {
        name,
        status: statusFilter,
        severity: severityFilter,
        category: categoryFilter,
        event: eventFilter,
      },
    ];
    try {
      window.localStorage.setItem("attendee-operations-inbox-views", JSON.stringify(next));
      setSavedViews(next);
      onStatus("Inbox view saved on this device.");
    } catch {
      onError("This browser could not save the inbox view.");
    }
  }

  return (
    <section aria-label={tab} inert={!hydrated}>
      {tab === "inbox" ? (
        <div className="mt-5">
          <Disclosure className="mb-2">
            <DisclosureSummary className="min-h-11 cursor-pointer py-3 font-mono text-xs theme-muted">
              {filtersOn ? `filter, ${filtersOn} on` : "filter"}
            </DisclosureSummary>
            <div className="mb-5 grid gap-3 pb-4 sm:grid-cols-2 lg:grid-cols-5">
              <AppSelect
                value={statusFilter}
                onValueChange={setStatusFilter}
                options={[
                  { value: "", label: "all statuses" },
                  ...INBOX_STATUSES.map((status) => ({
                    value: status,
                    label: status,
                  })),
                ]}
                variant="field"
                ariaLabel="Filter by status"
              />
              <AppSelect
                value={severityFilter}
                onValueChange={setSeverityFilter}
                options={[
                  { value: "", label: "all severities" },
                  ...INBOX_SEVERITIES.map((severity) => ({
                    value: severity,
                    label: severity,
                  })),
                ]}
                variant="field"
                ariaLabel="Filter by severity"
              />
              <input
                value={categoryFilter}
                onChange={(event) => setCategoryFilter(event.target.value)}
                placeholder="category"
                aria-label="filter by category"
                className="min-h-11 border theme-border bg-background px-2 font-mono text-xs"
              />
              <input
                value={eventFilter}
                onChange={(event) => setEventFilter(event.target.value)}
                placeholder="event slug"
                aria-label="filter by event"
                className="min-h-11 border theme-border bg-background px-2 font-mono text-xs"
              />
              <button
                type="button"
                onClick={() => void saveView()}
                className="min-h-11 border theme-border px-3 font-mono text-xs"
              >
                save view
              </button>
            </div>
          </Disclosure>
          {filtersOn ? (
            <button
              type="button"
              onClick={() => {
                setStatusFilter("");
                setSeverityFilter("");
                setCategoryFilter("");
                setEventFilter("");
              }}
              className="mb-2 min-h-11 font-mono text-xs underline underline-offset-4 hover:opacity-70"
            >
              clear filters
            </button>
          ) : null}
          {savedViews.length ? (
            <div className="mb-4 flex flex-wrap gap-2">
              {savedViews.map((view) => (
                <button
                  key={view.name}
                  type="button"
                  onClick={() => {
                    setStatusFilter(view.status);
                    setSeverityFilter(view.severity);
                    setCategoryFilter(view.category);
                    setEventFilter(view.event);
                  }}
                  className="min-h-11 px-2 font-mono text-micro underline"
                >
                  {view.name}
                </button>
              ))}
            </div>
          ) : null}
          {inboxLoadError ? (
            <AdminLoadError
              message={inboxLoadError}
              retry={() => void loadInbox()}
              retrying={loading}
            />
          ) : !inboxLoaded ? (
            <AdminLoading label="Loading…" />
          ) : items.length === 0 ? (
            <p className="border-y theme-border py-5 font-mono text-xs theme-muted">
              Nothing here.
            </p>
          ) : (
            <ol className="divide-y theme-divide border-y theme-border">
              {items.map((item) => (
                <li key={item.id} className="py-5">
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div className="max-w-2xl">
                      <div className="flex flex-wrap items-center gap-x-2 font-mono text-micro theme-muted">
                        <AdminStatus
                          tone={
                            item.severity === "critical"
                              ? "danger"
                              : item.status === "resolved"
                                ? "positive"
                                : item.status === "in-progress" ||
                                    item.unread ||
                                    item.severity === "warning" ||
                                    item.severity === "prompt"
                                  ? "attention"
                                  : "neutral"
                          }
                        >
                          {item.status}
                          {item.unread ? ", unread" : ""}
                        </AdminStatus>
                        <span>
                          , {item.severity}, {item.category}
                        </span>
                        {item.eventSlug ? <span>{item.eventSlug}</span> : null}
                      </div>
                      <h3 className="mt-1 font-serif text-xl">{item.title}</h3>
                      <p className="mt-2 font-mono text-xs leading-relaxed theme-muted">
                        {item.body}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                      <div
                        role="group"
                        aria-label="Notification actions"
                        className="flex flex-wrap items-center gap-x-4 gap-y-1"
                      >
                        <a
                          href={item.deepLink}
                          onClick={(event) => {
                            if (!item.unread) return;
                            event.preventDefault();
                            void openItem(item);
                          }}
                          className="min-h-11 py-3 font-mono text-xs underline hover:opacity-70"
                        >
                          open relevant page
                        </a>
                        <button
                          type="button"
                          onClick={() => void setItemRead(item, item.unread)}
                          className="min-h-11 font-mono text-xs underline"
                        >
                          {item.unread ? "mark read" : "mark unread"}
                        </button>
                      </div>
                      {item.caseId ? (
                        <div
                          role="group"
                          aria-label="Case actions"
                          className="flex flex-wrap items-center gap-x-4 gap-y-1 border-l theme-border pl-4"
                        >
                          {item.status === "new" ? (
                            <button
                              type="button"
                              onClick={() => void updateItem(item, "in-progress")}
                              disabled={inboxBusy === item.id}
                              className="min-h-11 font-mono text-xs underline disabled:opacity-50"
                            >
                              start work
                            </button>
                          ) : null}
                          {administrators.length > 0 || item.assigneePersonId !== undefined ? (
                            <AppSelect
                              value={item.assigneePersonId ?? ""}
                              onValueChange={(value) =>
                                void updateItem(item, item.status, {
                                  assigneePersonId: value || null,
                                })
                              }
                              disabled={inboxBusy === item.id}
                              options={[
                                { value: "", label: "unassigned" },
                                ...(item.assigneePersonId &&
                                !administrators.some(
                                  (administrator) =>
                                    administrator.personId === item.assigneePersonId,
                                )
                                  ? [
                                      {
                                        value: item.assigneePersonId,
                                        label: item.assigneeName ?? "current assignee",
                                      },
                                    ]
                                  : []),
                                ...administrators.map((administrator) => ({
                                  value: administrator.personId,
                                  label: administrator.name,
                                })),
                              ]}
                              ariaLabel={`Assign ${item.title}`}
                            />
                          ) : null}
                          <button
                            type="button"
                            onClick={() =>
                              setCaseEditor((current) =>
                                current?.itemId === item.id && current.mode === "private-note"
                                  ? undefined
                                  : {
                                      itemId: item.id,
                                      mode: "private-note",
                                      value: item.privateNote?.body ?? "",
                                    },
                              )
                            }
                            disabled={inboxBusy === item.id}
                            aria-expanded={
                              caseEditor?.itemId === item.id && caseEditor.mode === "private-note"
                            }
                            aria-controls={`case-editor-${item.id}`}
                            className="min-h-11 font-mono text-xs underline disabled:opacity-50"
                          >
                            {item.privateNote?.body ? "edit private note" : "add private note"}
                          </button>
                          {!(["resolved", "dismissed"] as string[]).includes(item.status) ? (
                            <button
                              type="button"
                              onClick={() =>
                                setCaseEditor((current) =>
                                  current?.itemId === item.id && current.mode === "resolve"
                                    ? undefined
                                    : { itemId: item.id, mode: "resolve", value: "" },
                                )
                              }
                              disabled={inboxBusy === item.id}
                              aria-expanded={
                                caseEditor?.itemId === item.id && caseEditor.mode === "resolve"
                              }
                              aria-controls={`case-editor-${item.id}`}
                              className="min-h-11 font-mono text-xs underline disabled:opacity-50"
                            >
                              resolve
                            </button>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  </div>
                  {caseEditor?.itemId === item.id ? (
                    <form
                      id={`case-editor-${item.id}`}
                      onSubmit={(event) => void submitCaseEditor(event, item)}
                      className="mt-4 max-w-2xl border-t theme-border pt-4"
                    >
                      <label
                        htmlFor={`case-editor-value-${item.id}`}
                        className="font-mono text-xs font-bold"
                      >
                        {caseEditor.mode === "resolve" ? "resolution note" : "private note"}
                      </label>
                      <p
                        id={`case-editor-help-${item.id}`}
                        className="mt-1 font-mono text-micro theme-muted"
                      >
                        {caseEditor.mode === "resolve"
                          ? "Record what resolved the case. This is kept in the audit history."
                          : "Visible only to administrators. Saving replaces the previous private note."}
                      </p>
                      <textarea
                        id={`case-editor-value-${item.id}`}
                        value={caseEditor.value}
                        onChange={(event) =>
                          setCaseEditor((current) =>
                            current?.itemId === item.id
                              ? { ...current, value: event.target.value }
                              : current,
                          )
                        }
                        rows={3}
                        required
                        maxLength={2000}
                        autoFocus
                        aria-describedby={`case-editor-help-${item.id}`}
                        className="mt-3 w-full resize-y rounded border theme-border bg-transparent px-3 py-2 font-mono text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--prose-hashtag)]"
                      />
                      <div className="mt-3 flex flex-wrap gap-4">
                        <button
                          type="submit"
                          disabled={inboxBusy === item.id || !caseEditor.value.trim()}
                          className="min-h-11 rounded border theme-border-strong px-4 font-mono text-xs font-bold disabled:opacity-50"
                        >
                          {inboxBusy === item.id
                            ? "saving…"
                            : caseEditor.mode === "resolve"
                              ? "resolve case"
                              : "save private note"}
                        </button>
                        <button
                          type="button"
                          onClick={() => setCaseEditor(undefined)}
                          disabled={inboxBusy === item.id}
                          className="min-h-11 font-mono text-xs underline disabled:opacity-50"
                        >
                          cancel
                        </button>
                      </div>
                    </form>
                  ) : null}
                  {item.assigneeName || item.privateNote?.body || item.resolutionReason ? (
                    <div className="mt-3 border-t theme-border pt-3 font-mono text-micro theme-muted">
                      {item.assigneeName ? <p>assigned to {item.assigneeName}</p> : null}
                      {item.privateNote?.body ? <p>private note: {item.privateNote.body}</p> : null}
                      {item.resolutionReason ? <p>resolution: {item.resolutionReason}</p> : null}
                    </div>
                  ) : null}
                </li>
              ))}
            </ol>
          )}
        </div>
      ) : (
        <div className="mt-5">
          <AttendeePreviewMatrix />
        </div>
      )}
      {dialog}
    </section>
  );
}
