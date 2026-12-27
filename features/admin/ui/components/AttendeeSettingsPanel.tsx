import { SITE_TIME_ZONE } from "@/lib/shared/config";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { AppSelect } from "@/components/AppSelect";
import { Disclosure, DisclosureSummary } from "@/components/Disclosure";
import type { getAdminOperationsSettings } from "@/features/attendee-operations/admin-settings.server";
import { adminOperationsSettingsQuery } from "@/features/attendee-operations/admin-settings.queries";
import {
  ATTENDEE_CAPABILITIES,
  type AttendeeCapability,
  type CapabilityMap,
} from "@/features/attendee-operations/types";
import {
  eventLocalInputToIso,
  isoToEventLocalInput,
} from "@/features/event-operations/night-schedule";
import { AdminLoadError, AdminLoading } from "./AdminLoadState";
import { AdminStatus } from "./AdminStatus";

type AuthFetch = (input: string, init?: RequestInit) => Promise<Response>;
type SettingsEvent = Awaited<ReturnType<typeof getAdminOperationsSettings>>["events"][number];
type Save = (body: Record<string, unknown>, done: string) => Promise<boolean>;

const SAVE =
  "mt-4 min-h-11 rounded bg-foreground px-4 font-mono text-xs text-background hover:opacity-80 disabled:opacity-50";
const FOLD = "flex min-h-12 cursor-pointer items-center font-mono text-xs";
const LABELS: Record<AttendeeCapability, string> = {
  scoring: "points",
  publicLeaderboard: "leaderboard everyone can see",
  manualStaffAwards: "helpers can give points",
  discoveries: "clues to find",
  guestPhotos: "guests can add photos",
  transfers: "give a ticket to someone else",
  onwardTransfers: "give it on again after that",
  complimentaryTransfers: "give away free tickets too",
};

const differs = (left: CapabilityMap, right: CapabilityMap) =>
  ATTENDEE_CAPABILITIES.some((capability) => left[capability] !== right[capability]);

/** What guests can do with their tickets: one event first, then the rules for all of them. */
export function AttendeeSettingsPanel({
  chosenSlug,
  onChoose,
  authFetch,
  onError,
  onStatus,
  ensureStepUpToken,
  withStepUpHeaders,
}: {
  chosenSlug?: string;
  onChoose: (slug: string) => void;
  authFetch: AuthFetch;
  onError: (message: string) => void;
  onStatus: (message: string) => void;
  ensureStepUpToken: () => Promise<{ ok: true; token: string } | { ok: false }>;
  withStepUpHeaders: (token: string, headers?: Record<string, string>) => Record<string, string>;
}) {
  const queryClient = useQueryClient();
  const settingsQuery = useQuery(adminOperationsSettingsQuery);
  const data = settingsQuery.data;
  const [busy, setBusy] = useState(false);

  const save: Save = async (body, done) => {
    const step = await ensureStepUpToken();
    if (!step.ok) return false;
    setBusy(true);
    onError("");
    try {
      const response = await authFetch("/api/admin/operations/settings", {
        method: "PATCH",
        headers: withStepUpHeaders(step.token, { "content-type": "application/json" }),
        body: JSON.stringify({ ...body, reason: "Changed in guest options" }),
      });
      const result = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) throw new Error(result.error ?? "That could not be saved");
      await queryClient.invalidateQueries({ queryKey: adminOperationsSettingsQuery.queryKey });
      onStatus(done);
      return true;
    } catch (error) {
      onError(error instanceof Error ? error.message : "That could not be saved");
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (!data)
    return settingsQuery.error ? (
      <AdminLoadError
        message={settingsQuery.error.message}
        retry={() => void settingsQuery.refetch()}
      />
    ) : (
      <AdminLoading label="Loading guest options…" />
    );

  const event = data.events.find((entry) => entry.slug === chosenSlug) ?? nextEvent(data.events);
  const paused = ATTENDEE_CAPABILITIES.filter(
    (capability) => data.global.emergencyPaused[capability],
  );

  return (
    <section aria-label="Guest options" className="max-w-xl">
      {event ? (
        <>
          <AppSelect
            value={event.slug}
            onValueChange={onChoose}
            options={data.events.map((entry) => ({ value: entry.slug, label: entry.title }))}
            variant="field"
            ariaLabel="Event"
          />
          <EventOptions
            key={`${event.slug}:${event.policy.policyVersion}`}
            event={event}
            events={data.events}
            busy={busy}
            save={save}
          />
        </>
      ) : (
        <p className="font-serif text-lg">No events yet.</p>
      )}

      <h2 className="mt-12 font-serif text-2xl">Every event</h2>
      <div className="mt-2 divide-y theme-divide">
        <Disclosure>
          <DisclosureSummary className={FOLD}>
            stop something right now
            {paused.length ? (
              <AdminStatus tone="attention" className="ml-3">
                {paused.length} stopped
              </AdminStatus>
            ) : null}
          </DisclosureSummary>
          <OptionList
            key={JSON.stringify(data.global.emergencyPaused)}
            note="Ticked things stop at every event."
            values={data.global.emergencyPaused}
            busy={busy}
            onSave={(values) =>
              save({ scope: "global", section: "emergencyPaused", values }, "Saved for every event")
            }
          />
        </Disclosure>
        <Disclosure>
          <DisclosureSummary className={FOLD}>what any event can use</DisclosureSummary>
          <OptionList
            key={JSON.stringify(data.global.globalAvailability)}
            note="Unticked is off everywhere."
            values={data.global.globalAvailability}
            impact={data.impact}
            busy={busy}
            onSave={(values) =>
              save(
                { scope: "global", section: "globalAvailability", values },
                "Saved for every event",
              )
            }
          />
        </Disclosure>
        <Disclosure>
          <DisclosureSummary className={FOLD}>what a new event starts with</DisclosureSummary>
          <OptionList
            key={JSON.stringify(data.global.newEventDefaults)}
            values={data.global.newEventDefaults}
            busy={busy}
            onSave={(values) =>
              save({ scope: "global", section: "newEventDefaults", values }, "Saved for new events")
            }
          />
        </Disclosure>
      </div>
    </section>
  );
}

/** The event people are most likely here for: the soonest still to come, else the latest. */
function nextEvent(events: SettingsEvent[]) {
  const byStart = [...events].sort(
    (left, right) => Date.parse(left.startsAt) - Date.parse(right.startsAt),
  );
  const dayAgo = Date.now() - 24 * 60 * 60_000;
  return byStart.find((event) => Date.parse(event.startsAt) > dayAgo) ?? byStart.at(-1);
}

function EventOptions({
  event,
  events,
  busy,
  save,
}: {
  event: SettingsEvent;
  events: SettingsEvent[];
  busy: boolean;
  save: Save;
}) {
  const savedOpens = isoToEventLocalInput(event.policy.transferOpensAt, SITE_TIME_ZONE);
  const savedCloses = isoToEventLocalInput(event.policy.transferClosesAt, SITE_TIME_ZONE);
  const [values, setValues] = useState(event.policy.capabilities);
  const [opens, setOpens] = useState(savedOpens);
  const [closes, setCloses] = useState(savedCloses);
  const [copyTo, setCopyTo] = useState<string[]>([]);
  const others = events.filter((entry) => entry.slug !== event.slug);
  const changed =
    differs(values, event.policy.capabilities) || opens !== savedOpens || closes !== savedCloses;

  return (
    <>
      <OptionTicks
        values={values}
        onChange={setValues}
        renderNote={(capability) =>
          values[capability] &&
          event.policy.capabilities[capability] &&
          !event.effective[capability] ? (
            <AdminStatus tone="attention">off at every event</AdminStatus>
          ) : null
        }
      />
      <div className="divide-y theme-divide border-t theme-border">
        <Disclosure>
          <DisclosureSummary className={FOLD}>
            when tickets can be given away
            {savedOpens || savedCloses ? null : (
              <span className="ml-3 theme-muted">no set times</span>
            )}
          </DisclosureSummary>
          <div className="grid gap-4 pb-5 sm:grid-cols-2">
            <TimeField label="from" value={opens} onChange={setOpens} />
            <TimeField label="until" value={closes} onChange={setCloses} />
          </div>
        </Disclosure>
        {others.length ? (
          <Disclosure>
            <DisclosureSummary className={FOLD}>copy these to another event</DisclosureSummary>
            <div className="pb-5">
              {others.map((entry) => (
                <label
                  key={entry.slug}
                  className="flex min-h-11 cursor-pointer items-center justify-between gap-4 font-mono text-xs"
                >
                  {entry.title}
                  <input
                    type="checkbox"
                    checked={copyTo.includes(entry.slug)}
                    onChange={(change) =>
                      setCopyTo((current) =>
                        change.target.checked
                          ? [...current, entry.slug]
                          : current.filter((slug) => slug !== entry.slug),
                      )
                    }
                  />
                </label>
              ))}
              <button
                type="button"
                disabled={busy || changed || !copyTo.length}
                onClick={() =>
                  void save(
                    {
                      scope: "event-bulk",
                      eventSlugs: copyTo,
                      capabilities: event.policy.capabilities,
                      transferOpensAt: event.policy.transferOpensAt ?? null,
                      transferClosesAt: event.policy.transferClosesAt ?? null,
                    },
                    `Copied to ${copyTo.length} ${copyTo.length === 1 ? "event" : "events"}`,
                  ).then((saved) => {
                    if (saved) setCopyTo([]);
                  })
                }
                className={SAVE}
              >
                {busy ? "copying…" : "copy"}
              </button>
              {changed ? (
                <p className="mt-2 font-mono text-micro theme-muted">Save your changes first.</p>
              ) : null}
            </div>
          </Disclosure>
        ) : null}
      </div>
      {changed ? (
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            void save(
              {
                scope: "event",
                eventSlug: event.slug,
                capabilities: values,
                transferOpensAt: opens ? eventLocalInputToIso(opens, SITE_TIME_ZONE) : null,
                transferClosesAt: closes ? eventLocalInputToIso(closes, SITE_TIME_ZONE) : null,
              },
              `Saved for ${event.title}`,
            )
          }
          className={SAVE}
        >
          {busy ? "saving…" : "save"}
        </button>
      ) : null}
    </>
  );
}

function TimeField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="font-mono text-xs theme-muted">
      {label}
      <input
        type="datetime-local"
        value={value}
        onChange={(change) => onChange(change.target.value)}
        className="mt-2 min-h-11 w-full rounded border theme-border bg-transparent px-3 text-foreground"
      />
    </label>
  );
}

function OptionList({
  note,
  values,
  impact,
  busy,
  onSave,
}: {
  note?: string;
  values: CapabilityMap;
  impact?: Record<AttendeeCapability, number>;
  busy: boolean;
  onSave: (values: CapabilityMap) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState(values);
  return (
    <div className="pb-5">
      {note ? <p className="font-mono text-micro theme-muted">{note}</p> : null}
      <OptionTicks
        values={draft}
        onChange={setDraft}
        renderNote={(capability) =>
          impact && values[capability] && !draft[capability] && impact[capability] ? (
            <AdminStatus tone="attention">
              turns off at {impact[capability]} {impact[capability] === 1 ? "event" : "events"}
            </AdminStatus>
          ) : null
        }
      />
      {differs(draft, values) ? (
        <button type="button" disabled={busy} onClick={() => void onSave(draft)} className={SAVE}>
          {busy ? "saving…" : "save"}
        </button>
      ) : null}
    </div>
  );
}

function OptionTicks({
  values,
  onChange,
  renderNote,
}: {
  values: CapabilityMap;
  onChange: (values: CapabilityMap) => void;
  renderNote: (capability: AttendeeCapability) => React.ReactNode;
}) {
  return (
    <div className="my-3">
      {ATTENDEE_CAPABILITIES.map((capability) => (
        <label
          key={capability}
          className="flex min-h-11 cursor-pointer items-center gap-4 font-mono text-xs"
        >
          <span className="mr-auto">{LABELS[capability]}</span>
          {renderNote(capability)}
          <input
            type="checkbox"
            aria-label={LABELS[capability]}
            checked={values[capability]}
            onChange={(change) => onChange({ ...values, [capability]: change.target.checked })}
          />
        </label>
      ))}
    </div>
  );
}
