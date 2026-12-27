import { Disclosure, DisclosureSummary } from "@/components/Disclosure";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { adminAlertSettingsQuery } from "@/features/attendee-operations/admin-alerts.queries";

import { AppSelect } from "@/components/AppSelect";
import { EmailAddressNotice } from "@/components/EmailAddressNotice";
import { ADMIN_ALERT_CATEGORIES } from "@/features/attendee-operations/alert-categories";
import { adminEventsQuery } from "@/features/events/events.queries";
import { useActionDialog } from "@/hooks/useActionDialog";
import { AddRow } from "./AddRow";
import {
  AdminStatus,
  adminToneForStatus,
  adminToneTextClass,
  type AdminStatusTone,
} from "./AdminStatus";

type AuthFetch = (input: string, init?: RequestInit) => Promise<Response>;
type Recipient = {
  id: string;
  emailHint: string;
  categories: string[];
  eventSlugs: string[];
  cadence: "immediate" | "digest";
  digestHour?: number;
  quietHours: { start?: number; end?: number };
  criticalOverride: boolean;
  fallback: boolean;
  status: string;
};

function deliveryTone(status: string): AdminStatusTone {
  switch (status.toLowerCase()) {
    case "bounced":
    case "complained":
    case "rejected":
      return "danger";
    case "deferred":
      return "attention";
    default:
      return adminToneForStatus(status);
  }
}

export function AlertSettings({
  authFetch,
  onError,
  onStatus,
  ensureStepUpToken,
  withStepUpHeaders,
}: {
  authFetch: AuthFetch;
  onError: (message: string) => void;
  onStatus: (message: string) => void;
  ensureStepUpToken: () => Promise<{ ok: true; token: string } | { ok: false }>;
  withStepUpHeaders: (token: string, headers?: Record<string, string>) => Record<string, string>;
}) {
  const queryClient = useQueryClient();
  const alertsQuery = useQuery(adminAlertSettingsQuery);
  const recipients = alertsQuery.data?.recipients ?? [];
  const deliveries = alertsQuery.data?.deliveries ?? [];
  const events = useQuery(adminEventsQuery).data ?? [];
  const [email, setEmail] = useState("");
  const [categories, setCategories] = useState<string[]>(["all"]);
  const [eventSlugs, setEventSlugs] = useState<string[]>([]);
  const [cadence, setCadence] = useState<Recipient["cadence"]>("immediate");
  const [digestHour, setDigestHour] = useState(9);
  const [quietStart, setQuietStart] = useState(22);
  const [quietEnd, setQuietEnd] = useState(7);
  const [criticalOverride, setCriticalOverride] = useState(true);
  const [fallback, setFallback] = useState(false);
  const [busy, setBusy] = useState(false);
  const loading = alertsQuery.isPending;
  const loadError = alertsQuery.error?.message ?? null;
  const { confirm, dialog } = useActionDialog();

  const hour = (value: number) => `${String(value).padStart(2, "0")}:00`;
  const summary = [
    categories.includes("all") ? "about everything" : `about ${categories.length} things`,
    eventSlugs.length
      ? `for ${eventSlugs.length} ${eventSlugs.length === 1 ? "event" : "events"}`
      : "",
    cadence === "immediate" ? "straight away" : `once a day at ${hour(digestHour)}`,
    `quiet ${hour(quietStart)} to ${hour(quietEnd)}`,
  ]
    .filter(Boolean)
    .join(", ");

  function toggleCategory(category: string) {
    setCategories((current) =>
      current.includes(category)
        ? current.filter((value) => value !== category)
        : [...current, category],
    );
  }

  async function save() {
    setBusy(true);
    try {
      const step = await ensureStepUpToken();
      if (!step.ok) return;
      const response = await authFetch("/api/admin/operations/alerts", {
        method: "POST",
        headers: withStepUpHeaders(step.token, { "content-type": "application/json" }),
        body: JSON.stringify({
          email,
          categories,
          eventSlugs,
          cadence,
          digestHour,
          quietHours: { start: quietStart, end: quietEnd },
          criticalOverride,
          fallback,
          reason: "Changed in settings",
        }),
      });
      const body = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) throw new Error(body.error ?? "Alert recipient could not be saved");
      onStatus("Added. They'll get alerts now");
      setEmail("");
      await queryClient.invalidateQueries({ queryKey: adminAlertSettingsQuery.queryKey });
    } catch (error) {
      onError(error instanceof Error ? error.message : "Alert recipient could not be saved");
    } finally {
      setBusy(false);
    }
  }

  async function test(recipientId: string) {
    setBusy(true);
    try {
      const response = await authFetch("/api/admin/operations/alerts", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ recipientId }),
      });
      const body = (await response.json().catch(() => ({}))) as {
        queued?: boolean;
        error?: string;
      };
      if (!response.ok) throw new Error(body.error ?? "Test alert could not be sent");
      onStatus(body.queued ? "Test on its way" : "Test alert failed; review delivery history.");
      await queryClient.invalidateQueries({ queryKey: adminAlertSettingsQuery.queryKey });
    } catch (error) {
      onError(error instanceof Error ? error.message : "Test alert could not be sent");
    } finally {
      setBusy(false);
    }
  }

  async function revoke(recipient: Recipient) {
    const confirmed = await confirm({
      title: `Remove ${recipient.emailHint}?`,
      description: "They stop getting alerts straight away.",
      confirmLabel: "remove",
      intent: "danger",
    });
    if (!confirmed) return;
    setBusy(true);
    try {
      const step = await ensureStepUpToken();
      if (!step.ok) return;
      const response = await authFetch("/api/admin/operations/alerts", {
        method: "DELETE",
        headers: withStepUpHeaders(step.token, { "content-type": "application/json" }),
        body: JSON.stringify({ id: recipient.id, reason: "Changed in settings" }),
      });
      const body = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) throw new Error(body.error ?? "Alert recipient could not be removed");
      onStatus("Removed");
      await queryClient.invalidateQueries({ queryKey: adminAlertSettingsQuery.queryKey });
    } catch (error) {
      onError(error instanceof Error ? error.message : "Alert recipient could not be removed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="alert-settings-heading">
      <h2 id="alert-settings-heading" className="sr-only">
        Alerts
      </h2>
      <p className="max-w-xl font-mono text-xs leading-relaxed theme-muted">
        They need to have signed in once.
      </p>
      <AddRow
        type="email"
        label="Their email"
        placeholder="their email"
        value={email}
        onChange={setEmail}
        onAdd={() => void save()}
        busy={busy || categories.length === 0}
        button="+ add"
        className="mt-4"
      />
      <EmailAddressNotice email={email} onAcceptSuggestion={setEmail} />
      <Disclosure className="mt-2 max-w-xl font-mono text-xs">
        <DisclosureSummary className="flex min-h-11 items-center theme-muted">
          {summary}
        </DisclosureSummary>
        <div className="space-y-6 pb-5">
          <fieldset>
            <legend className="font-serif text-xl">What about</legend>
            <Tick
              label="everything"
              checked={categories.includes("all")}
              onChange={(all) => setCategories(all ? ["all"] : [])}
            />
            {categories.includes("all")
              ? null
              : ADMIN_ALERT_CATEGORIES.map((category) => (
                  <Tick
                    key={category.id}
                    label={category.label}
                    note={category.description}
                    checked={categories.includes(category.id)}
                    onChange={() => toggleCategory(category.id)}
                  />
                ))}
          </fieldset>
          {events.length ? (
            <fieldset>
              <legend className="font-serif text-xl">Which events</legend>
              <Tick
                label="all of them"
                checked={!eventSlugs.length}
                onChange={(all) =>
                  setEventSlugs(all ? [] : events.slice(0, 1).map(({ slug }) => slug))
                }
              />
              {eventSlugs.length
                ? events.map((event) => (
                    <Tick
                      key={event.slug}
                      label={event.title}
                      checked={eventSlugs.includes(event.slug)}
                      onChange={(chosen) =>
                        setEventSlugs((current) =>
                          chosen
                            ? [...current, event.slug]
                            : current.filter((slug) => slug !== event.slug),
                        )
                      }
                    />
                  ))
                : null}
            </fieldset>
          ) : null}
          <fieldset>
            <legend className="font-serif text-xl">When</legend>
            <Tick
              label="straight away"
              checked={cadence === "immediate"}
              onChange={(now) => setCadence(now ? "immediate" : "digest")}
            />
            {cadence === "digest" ? (
              <Hour label="one email a day, at" value={digestHour} onChange={setDigestHour} />
            ) : null}
            <Hour label="quiet from" value={quietStart} onChange={setQuietStart} />
            <Hour label="until" value={quietEnd} onChange={setQuietEnd} />
            <Tick
              label="still send the serious ones then"
              checked={criticalOverride}
              onChange={setCriticalOverride}
            />
            <Tick
              label="send here if nobody else gets it"
              checked={fallback}
              onChange={setFallback}
            />
            <p className="mt-1 text-micro theme-muted">Times are UTC.</p>
          </fieldset>
        </div>
      </Disclosure>
      <ul className="mt-6 divide-y theme-divide border-y theme-border">
        {recipients.map((recipient) => (
          <li key={recipient.id} className="flex flex-wrap items-center gap-3 py-4">
            <div className="min-w-0 flex-1">
              <p className="font-serif">{recipient.emailHint}</p>
              <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-micro">
                <span className="theme-muted">
                  {recipient.cadence === "immediate" ? "straight away" : "once a day"},{" "}
                  {recipient.categories
                    .map((id) =>
                      id === "all"
                        ? "everything"
                        : (ADMIN_ALERT_CATEGORIES.find((item) => item.id === id)?.label ?? id),
                    )
                    .join(", ")}
                </span>
                <AdminStatus tone={adminToneForStatus(recipient.status)}>
                  {recipient.status}
                </AdminStatus>
              </div>
            </div>
            {recipient.status === "active" ? (
              <>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void test(recipient.id)}
                  className="min-h-11 font-mono text-xs underline hover:opacity-70 disabled:opacity-50"
                >
                  test
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void revoke(recipient)}
                  className="min-h-11 font-mono text-xs underline hover:opacity-70 disabled:opacity-50"
                >
                  remove
                </button>
              </>
            ) : null}
          </li>
        ))}
        {!loading && !loadError && recipients.length === 0 ? (
          <li className="py-4 font-mono text-xs theme-muted">Nobody yet.</li>
        ) : null}
      </ul>
      {loading ? (
        <p className="mt-3 font-mono text-xs theme-muted" role="status">
          loading alert recipients…
        </p>
      ) : null}
      {loadError ? (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3" role="alert">
          <p className={`font-mono text-xs ${adminToneTextClass("danger")}`}>error: {loadError}</p>
          <button
            type="button"
            onClick={() => void alertsQuery.refetch()}
            className="inline-flex min-h-11 items-center font-mono text-xs underline"
          >
            retry
          </button>
        </div>
      ) : null}
      <Disclosure className="mt-6">
        <DisclosureSummary className="flex min-h-11 items-center font-mono text-xs">
          what was sent
        </DisclosureSummary>
        <ul className="mt-3 divide-y theme-divide">
          {deliveries.map((delivery) => (
            <li key={delivery.id} className="py-3 font-mono text-micro">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <AdminStatus tone={deliveryTone(delivery.status)}>{delivery.status}</AdminStatus>
                <span className="theme-muted">
                  {delivery.recipientHint}, {delivery.subjectHint}
                </span>
                <span
                  className={
                    delivery.attempts > 1 ? adminToneTextClass("attention") : "theme-faint"
                  }
                >
                  {delivery.attempts} {delivery.attempts === 1 ? "attempt" : "attempts"}
                </span>
              </div>
              {delivery.lastError ? (
                <p className={`mt-1 text-balance ${adminToneTextClass("danger")}`}>
                  error: {delivery.lastError}
                </p>
              ) : null}
            </li>
          ))}
        </ul>
      </Disclosure>
      {dialog}
    </section>
  );
}

function Tick({
  label,
  note,
  checked,
  onChange,
}: {
  label: string;
  note?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex min-h-11 cursor-pointer items-center justify-between gap-4 py-1">
      <span>
        {label}
        {note ? <span className="block text-micro theme-muted">{note}</span> : null}
      </span>
      <input
        type="checkbox"
        className="shrink-0"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
      />
    </label>
  );
}

function Hour({
  label,
  value,
  onChange,
}: {
  label: string;
  value: number;
  onChange: (value: number) => void;
}) {
  return (
    <div className="flex min-h-11 items-center justify-between gap-4">
      <span>{label}</span>
      <AppSelect
        value={value}
        onValueChange={(next) => onChange(Number(next))}
        options={Array.from({ length: 24 }, (_, hour) => ({
          value: hour,
          label: `${String(hour).padStart(2, "0")}:00`,
        }))}
        ariaLabel={label}
      />
    </div>
  );
}
