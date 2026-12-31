"use client";

import { SITE_TIME_ZONE } from "@/lib/shared/config";
import { AdminTextField as Field } from "./AdminTextField";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";

import { AppSelect } from "@/components/AppSelect";
import { AppImage } from "@/components/AppImage";

import { useQrCode } from "@/hooks/useQrCode";
import type { GlobalAdminPermissionSet } from "@/features/attendee-operations/types";
import type { EventRecord } from "@/features/events/types";
import { type CheckpointRecord, type ScannerLinkRecord } from "@/features/tickets/checkpoint-types";
import { InvitationPanel } from "./InvitationPanel";
import { BestDressedPanel } from "./BestDressedPanel";
import { EventGuests } from "./EventGuests";
import type { EventTab } from "./event-tabs";
import {
  readErrorMessage,
  type AuthFetch,
  type ConfirmAction,
  type EventTicketSummary,
  type StepUpHelpers,
} from "./event-tools";
import { EventStaffAccessPanel } from "./EventStaffAccessPanel";
import type { AdminStaffAssignment, AdminStaffRole, StaffAccessAction } from "./staff-access-types";
import { DOOR, ScannerLinks } from "./ScannerLinks";
import { StationSettings } from "./StationSettings";
import { formatLondonDateTime } from "../format";
import { AddRow } from "./AddRow";
import { AdminStatus } from "./AdminStatus";

type DropStatus = {
  token: string;
  transferId: string;
  expiresAt: string;
  disabledAt?: string;
  live: boolean;
  fileCount: number;
};

type DropSchedule = {
  opensAt: string;
  durationSeconds: number;
  openedAt?: string;
  cancelledAt?: string;
};

/** Guest media uploads: one shared album per event behind a bearer link. */
function GuestUploadsSection({
  event,
  authFetch,
  onError,
  onStatus,
  confirmAction,
}: {
  event: EventRecord;
  authFetch: AuthFetch;
  onError: (message: string) => void;
  onStatus: (message: string) => void;
  confirmAction: ConfirmAction;
}) {
  const expiryId = useId();
  const [drop, setDrop] = useState<DropStatus | null>(null);
  const [schedule, setSchedule] = useState<DropSchedule | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [expiry, setExpiry] = useState("7d");
  const [copied, setCopied] = useState(false);
  const [showQr, setShowQr] = useState(false);
  const [dropUrl, setDropUrl] = useState<string | null>(null);
  const { dataUrl: qrDataUrl } = useQrCode(showQr ? dropUrl : null, 320);

  const load = useCallback(async () => {
    try {
      const response = await authFetch(`/api/admin/events/${event.slug}/drop`);
      const data: unknown = await response.json().catch(() => null);
      if (!response.ok) throw new Error("Failed to load guest uploads");
      const status =
        data && typeof data === "object" && "drop" in data && data.drop
          ? (data.drop as DropStatus)
          : null;
      setDrop(status);
      setSchedule(
        data && typeof data === "object" && "schedule" in data && data.schedule
          ? (data.schedule as DropSchedule)
          : null,
      );
      setDropUrl(status ? `${window.location.origin}/drop/${status.token}` : null);
      setLoaded(true);
    } catch (error) {
      onError(error instanceof Error ? error.message : "Failed to load guest uploads");
    }
  }, [authFetch, event.slug, onError]);

  useEffect(() => {
    void load();
  }, [load]);

  const enable = async (opensAt?: string) => {
    setBusy(true);
    onError("");
    try {
      const response = await authFetch(`/api/admin/events/${event.slug}/drop`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expiry, opensAt }),
      });
      if (!response.ok) {
        throw new Error(await readErrorMessage(response, "Failed to turn uploads on"));
      }
      onStatus(
        opensAt
          ? "Guest uploads will open at the event start"
          : "Guest uploads are on — share the link or QR",
      );
      await load();
    } catch (error) {
      onError(error instanceof Error ? error.message : "Failed to turn uploads on");
    } finally {
      setBusy(false);
    }
  };

  const disable = async () => {
    const confirmed = await confirmAction({
      title: "Turn guest uploads off?",
      description:
        "The link and QR stop working immediately. What guests already sent stays in the album until it expires.",
      confirmLabel: "turn off",
      intent: "danger",
    });
    if (!confirmed) return;

    setBusy(true);
    onError("");
    try {
      const response = await authFetch(`/api/admin/events/${event.slug}/drop`, {
        method: "DELETE",
      });
      if (!response.ok) {
        throw new Error(await readErrorMessage(response, "Failed to turn uploads off"));
      }
      onStatus("Guest uploads turned off");
      await load();
    } catch (error) {
      onError(error instanceof Error ? error.message : "Failed to turn uploads off");
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    if (!dropUrl) return;
    try {
      await navigator.clipboard.writeText(dropUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      onError("Couldn't copy — long-press the link text instead");
    }
  };

  if (!loaded) return null;

  return (
    <div>
      <h2 className="font-serif text-2xl">Guest photos</h2>
      {drop?.live ? (
        <div className="mt-3 rounded-lg border theme-border p-3">
          <AdminStatus tone="positive" className="font-mono text-sm">
            on: {drop.fileCount} file{drop.fileCount === 1 ? "" : "s"} so far
          </AdminStatus>
          <p className="font-mono text-micro theme-muted">
            closes{" "}
            {new Date(drop.expiresAt).toLocaleString("en-GB", {
              day: "numeric",
              month: "short",
              hour: "2-digit",
              minute: "2-digit",
              timeZone: SITE_TIME_ZONE,
            })}
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void copy()}
              className="min-h-10 rounded border theme-border-strong px-3 font-mono text-micro text-foreground"
            >
              {copied ? "copied ✓" : "copy upload link"}
            </button>
            <button
              type="button"
              onClick={() => setShowQr((current) => !current)}
              aria-expanded={showQr}
              className="min-h-10 rounded border theme-border-strong px-3 font-mono text-micro text-foreground"
            >
              qr
            </button>
            <a
              href={`/t/${drop.transferId}`}
              target="_blank"
              rel="noreferrer noopener"
              className="min-h-10 rounded border theme-border-strong px-3 py-2 font-mono text-micro text-foreground"
            >
              open album ↗
            </a>
            <button
              type="button"
              disabled={busy}
              onClick={() => void disable()}
              className="min-h-10 px-2 font-mono text-micro theme-muted hover:text-foreground transition-colors disabled:opacity-50"
            >
              turn off
            </button>
          </div>
          {showQr && qrDataUrl && (
            <div className="mt-3 text-center">
              <AppImage
                src={qrDataUrl}
                alt="Guest upload QR"
                width={320}
                height={320}
                className="mx-auto h-40 w-40 rounded bg-white p-1"
              />
            </div>
          )}
        </div>
      ) : (
        <div className="mt-3 flex flex-wrap items-end gap-2">
          <div>
            <label htmlFor={expiryId} className="font-mono text-micro theme-muted tracking-wide">
              uploads stay open for
            </label>
            <AppSelect
              id={expiryId}
              value={expiry}
              onValueChange={setExpiry}
              options={[
                { value: "1d", label: "1 day" },
                { value: "7d", label: "7 days" },
                { value: "14d", label: "14 days" },
                { value: "30d", label: "30 days" },
              ]}
              variant="field"
              className="mt-1 rounded text-sm"
            />
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() => void enable()}
            className="min-h-10 rounded bg-foreground px-4 font-mono text-xs text-background disabled:opacity-50"
          >
            {drop && !drop.live ? "turn uploads back on" : "turn uploads on"}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void enable(event.startsAt)}
            className="min-h-10 rounded border theme-border-strong px-4 font-mono text-xs disabled:opacity-50"
          >
            open at event start
          </button>
          {schedule && !schedule.openedAt && !schedule.cancelledAt ? (
            <p className="flex w-full items-center gap-4 font-mono text-micro theme-muted">
              <span role="status">opens {formatLondonDateTime(schedule.opensAt)}</span>
              <button
                type="button"
                disabled={busy}
                onClick={() => void disable()}
                className="min-h-11 underline underline-offset-4 disabled:opacity-50"
              >
                don&apos;t open
              </button>
            </p>
          ) : null}
        </div>
      )}
    </div>
  );
}

/** Compose, preview, and send a branded update to attendees. */
function MessageComposer({
  event,
  summary,
  authFetch,
  onError,
  onStatus,
  confirmAction,
}: {
  event: EventRecord;
  summary: EventTicketSummary;
  authFetch: AuthFetch;
  onError: (message: string) => void;
  onStatus: (message: string) => void;
  confirmAction: ConfirmAction;
}) {
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [mode, setMode] = useState<"all" | "selected">("all");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [personQuery, setPersonQuery] = useState("");
  const [lastPreview, setLastPreview] = useState<{
    draftKey: string;
    html: string | null;
    info: string;
  } | null>(null);
  // A preview only counts while the message and the people it goes to stay the same.
  const draftKey = JSON.stringify([subject, body, mode === "selected" ? [...selected] : mode]);
  const currentPreview = lastPreview?.draftKey === draftKey ? lastPreview : null;
  const previewHtml = currentPreview?.html ?? null;
  const previewInfo = currentPreview?.info ?? null;
  const [busy, setBusy] = useState(false);
  const campaignId = useRef(crypto.randomUUID().replaceAll("-", ""));

  const emailable = useMemo(
    () => summary.tickets.filter((ticket) => ticket.status === "valid" && ticket.email),
    [summary.tickets],
  );
  const personMatches = useMemo(() => {
    const term = personQuery.trim().toLowerCase();
    return emailable
      .filter(
        (ticket) =>
          !term ||
          ticket.holderName.toLowerCase().includes(term) ||
          ticket.email?.toLowerCase().includes(term),
      )
      .slice(0, 8);
  }, [emailable, personQuery]);

  const post = async (preview: boolean) => {
    const payload = {
      subject,
      body,
      preview,
      requestId: campaignId.current,
      ...(mode === "selected" ? { recipients: [...selected] } : {}),
    };
    const response = await authFetch(`/api/admin/events/${event.slug}/email`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const message =
        data && typeof data === "object" && "error" in data && typeof data.error === "string"
          ? data.error
          : "Email failed";
      throw new Error(message);
    }
    return data as Record<string, unknown>;
  };

  const preview = async () => {
    setBusy(true);
    onError("");
    try {
      const data = await post(true);
      const rendered = data.rendered as { html: string } | undefined;
      const names = Array.isArray(data.recipients) ? (data.recipients as string[]) : [];
      const count = typeof data.recipientCount === "number" ? data.recipientCount : names.length;
      const looks =
        data.designCounts && typeof data.designCounts === "object"
          ? Object.entries(data.designCounts)
              .map(([style, n]) => `${n} ${style}`)
              .join(", ")
          : "";
      setLastPreview({
        draftKey,
        html: rendered?.html ?? null,
        info: `${count} recipient${count === 1 ? "" : "s"}${
          count > 0 ? `: ${names.slice(0, 6).join(", ")}${count > 6 ? "…" : ""}` : ""
        }${looks ? `, Showing one example. Saved designs: ${looks}` : ""}${data.emailConfigured === false ? ", email is NOT configured — sending will fail" : ""}`,
      });
    } catch (error) {
      onError(error instanceof Error ? error.message : "Preview failed");
    } finally {
      setBusy(false);
    }
  };

  const send = async () => {
    const confirmed = await confirmAction({
      title: "Send this email?",
      description: previewInfo ?? "It goes to the selected attendees from the events address.",
      confirmLabel: "send",
      intent: "default",
    });
    if (!confirmed) return;

    setBusy(true);
    onError("");
    try {
      const data = await post(false);
      const queued = typeof data.queued === "number" ? data.queued : 0;
      onStatus(`Queued for ${queued} ${queued === 1 ? "person" : "people"}`);
      campaignId.current = crypto.randomUUID().replaceAll("-", "");
      setSubject("");
      setBody("");
      setLastPreview(null);
      setSelected(new Set());
    } catch (error) {
      onError(error instanceof Error ? error.message : "Sending failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-4">
      <div className="space-y-4">
        <Field label="subject" value={subject} onChange={setSubject} />
        <label className="block">
          <span className="font-mono text-micro theme-muted tracking-wide">message</span>
          <textarea
            value={body}
            onChange={(event) => setBody(event.target.value)}
            rows={6}
            placeholder="Doors open at 8. Bring ID. The door code is in your ticket."
            className="mt-1 w-full rounded border theme-border bg-transparent px-3 py-2 font-mono text-sm text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--prose-hashtag)]"
          />
          <span className="mt-1 block font-mono text-micro theme-muted">
            Plain text; blank lines start new paragraphs. Sent in the same style as ticket emails.
          </span>
        </label>

        <div className="flex flex-wrap items-center gap-3">
          <span className="font-mono text-micro theme-muted">to:</span>
          <button
            type="button"
            onClick={() => setMode("all")}
            aria-pressed={mode === "all"}
            className={`min-h-9 rounded border px-3 font-mono text-micro ${mode === "all" ? "border-transparent bg-foreground text-background" : "theme-border-strong text-foreground"}`}
          >
            everyone with an email ({emailable.length})
          </button>
          <button
            type="button"
            onClick={() => setMode("selected")}
            aria-pressed={mode === "selected"}
            className={`min-h-9 rounded border px-3 font-mono text-micro ${mode === "selected" ? "border-transparent bg-foreground text-background" : "theme-border-strong text-foreground"}`}
          >
            pick people{selected.size > 0 ? ` (${selected.size})` : ""}
          </button>
        </div>

        {mode === "selected" && (
          <div>
            <input
              type="search"
              value={personQuery}
              onChange={(event) => setPersonQuery(event.target.value)}
              placeholder="find someone…"
              className="min-h-10 w-full rounded border theme-border bg-transparent px-3 font-mono text-sm text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--prose-hashtag)]"
            />
            <ul className="mt-1 divide-y theme-divide">
              {personMatches.map((ticket) => (
                <li key={ticket.id}>
                  <label className="flex min-h-10 cursor-pointer items-center gap-2 py-1">
                    <input
                      type="checkbox"
                      checked={selected.has(ticket.id)}
                      onChange={(event) => {
                        setSelected((current) => {
                          const next = new Set(current);
                          if (event.target.checked) next.add(ticket.id);
                          else next.delete(ticket.id);
                          return next;
                        });
                      }}
                    />
                    <span className="truncate font-mono text-xs text-foreground">
                      {ticket.holderName}
                    </span>
                    <span className="truncate font-mono text-micro theme-muted">
                      {ticket.email}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="flex items-center gap-3">
          <button
            type="button"
            disabled={busy || !subject.trim() || !body.trim()}
            onClick={() => void preview()}
            className="min-h-10 rounded border theme-border-strong px-4 font-mono text-xs text-foreground disabled:opacity-50"
          >
            preview
          </button>
          <button
            type="button"
            disabled={
              busy ||
              !subject.trim() ||
              !body.trim() ||
              previewHtml === null ||
              (mode === "selected" && selected.size === 0)
            }
            onClick={() => void send()}
            className="min-h-10 rounded bg-foreground px-4 font-mono text-xs text-background disabled:opacity-50"
          >
            send
          </button>
          {previewHtml === null && (
            <span className="font-mono text-micro theme-muted">preview before sending</span>
          )}
        </div>

        {previewInfo && <p className="font-mono text-micro theme-muted">{previewInfo}</p>}
        {previewHtml && (
          <iframe
            title="Email preview"
            sandbox=""
            srcDoc={previewHtml}
            className="h-80 w-full rounded border theme-border bg-white"
          />
        )}
      </div>
    </div>
  );
}

/**
 * QR of a scanner link, for handing access to someone standing next to you:
 * they point their camera at your screen instead of waiting on a message.
 */
/** Checkpoints and scanner links: who can scan, and what each scan means. */
function ScanningSection({
  event,
  authFetch,
  onError,
  onStatus,
  confirmAction,
  stepUp,
}: {
  event: EventRecord;
  authFetch: AuthFetch;
  onError: (message: string) => void;
  onStatus: (message: string) => void;
  confirmAction: ConfirmAction;
  stepUp: StepUpHelpers;
}) {
  const [checkpoints, setCheckpoints] = useState<CheckpointRecord[]>([]);
  const [usage, setUsage] = useState<Record<string, { unitsUsed: number; ticketsServed: number }>>(
    {},
  );
  const [links, setLinks] = useState<ScannerLinkRecord[]>([]);
  const [closesAt, setClosesAt] = useState<string>();
  const refreshPhones = useCallback(async () => {
    const response = await authFetch(`/api/admin/events/${event.slug}/scanner-links`);
    if (!response.ok) throw Error("Could not refresh phones");
    const data = await response.json();
    setClosesAt(data.closesAt);
    setLinks(data.links);
    setDevices(data.devices);
  }, [authFetch, event.slug]);
  const [devices, setDevices] = useState<Record<string, { count: number; lastSeen?: string }>>({});
  const [staffAccess, setStaffAccess] = useState<EventStaffAccessData | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [stationId, setStationId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [newStation, setNewStation] = useState("");
  const savedCheckpoints = useRef<CheckpointRecord[]>([]);
  const checkpointSaves = useRef(Promise.resolve());

  const showCheckpoints = useCallback((next: CheckpointRecord[]) => {
    savedCheckpoints.current = next;
    setCheckpoints(next);
  }, []);

  const load = useCallback(async () => {
    try {
      const [checkpointsRes, linksRes, staffRes] = await Promise.all([
        authFetch(`/api/admin/events/${event.slug}/checkpoints`),
        authFetch(`/api/admin/events/${event.slug}/scanner-links`),
        authFetch(`/api/admin/events/${event.slug}/staff-access`),
      ]);
      const checkpointsData: unknown = await checkpointsRes.json().catch(() => null);
      const linksData: unknown = await linksRes.json().catch(() => null);
      const staffData: unknown = await staffRes.json().catch(() => null);
      if (!checkpointsRes.ok || !linksRes.ok || !staffRes.ok) {
        throw new Error("Failed to load entry, checkpoint, and staff access setup");
      }

      const nextCheckpoints =
        checkpointsData &&
        typeof checkpointsData === "object" &&
        "checkpoints" in checkpointsData &&
        Array.isArray(checkpointsData.checkpoints)
          ? (checkpointsData.checkpoints as CheckpointRecord[])
          : [];
      showCheckpoints(nextCheckpoints);

      const summaries =
        checkpointsData &&
        typeof checkpointsData === "object" &&
        "summaries" in checkpointsData &&
        Array.isArray(checkpointsData.summaries)
          ? (checkpointsData.summaries as {
              checkpointId: string;
              unitsUsed: number;
              ticketsServed: number;
            }[])
          : [];
      const nextUsage: Record<string, { unitsUsed: number; ticketsServed: number }> = {};
      for (const entry of summaries) {
        nextUsage[entry.checkpointId] = {
          unitsUsed: entry.unitsUsed,
          ticketsServed: entry.ticketsServed,
        };
      }
      setUsage(nextUsage);

      setClosesAt(
        linksData &&
          typeof linksData === "object" &&
          "closesAt" in linksData &&
          typeof linksData.closesAt === "string"
          ? linksData.closesAt
          : undefined,
      );
      setLinks(
        linksData &&
          typeof linksData === "object" &&
          "links" in linksData &&
          Array.isArray(linksData.links)
          ? (linksData.links as ScannerLinkRecord[])
          : [],
      );
      setDevices(
        linksData &&
          typeof linksData === "object" &&
          "devices" in linksData &&
          linksData.devices &&
          typeof linksData.devices === "object"
          ? (linksData.devices as Record<string, { count: number; lastSeen?: string }>)
          : {},
      );
      if (!staffData || typeof staffData !== "object") {
        throw new Error("Staff access data was unavailable");
      }
      const staffRecord = staffData as Record<string, unknown>;
      setStaffAccess({
        staff: Array.isArray(staffRecord.assignments)
          ? (staffRecord.assignments as AdminStaffAssignment[])
          : [],
        staffRoles: Array.isArray(staffRecord.roles) ? (staffRecord.roles as AdminStaffRole[]) : [],
      });
      setLoaded(true);
    } catch (error) {
      onError(error instanceof Error ? error.message : "Failed to load staff access setup");
    }
  }, [authFetch, event.slug, onError, showCheckpoints]);

  useEffect(() => {
    void load();
  }, [load]);

  const performStaffAction: StaffAccessAction = async (body) => {
    const token = await stepUp.ensureStepUpToken();
    if (!token.ok) {
      if (!token.cancelled) onError(token.error ?? "Step-up failed");
      return null;
    }
    setBusy(true);
    onError("");
    try {
      const response = await authFetch(`/api/admin/events/${event.slug}/staff-access`, {
        method: "POST",
        headers: stepUp.withStepUpHeaders(token.token, { "Content-Type": "application/json" }),
        body: JSON.stringify(body),
      });
      const result = (await response.json().catch(() => null)) as
        | (Record<string, unknown> & { error?: string })
        | null;
      if (!response.ok) throw new Error(result?.error ?? "Staff access change failed");
      await load();
      // An invite says who it went to, next to the button that sent it.
      if (body.action !== "assign-staff-role" && body.action !== "create-staff-role")
        onStatus("Helpers updated");
      return result ?? {};
    } catch (error) {
      onError(error instanceof Error ? error.message : "Staff access change failed");
      return null;
    } finally {
      setBusy(false);
    }
  };

  const addStation = async () => {
    const name = newStation.trim();
    if (!name) return;
    setBusy(true);
    onError("");
    try {
      const response = await authFetch(`/api/admin/events/${event.slug}/checkpoints`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, defaultAllowance: 1, allowances: {}, multiScan: false }),
      });
      if (!response.ok) throw new Error(await readErrorMessage(response, "That couldn't be added"));
      const added = (await response.json()) as { checkpoint?: CheckpointRecord };
      onStatus(`${name} added`);
      setNewStation("");
      setAdding(false);
      await load();
      if (added.checkpoint) setStationId(added.checkpoint.id);
    } catch (error) {
      onError(error instanceof Error ? error.message : "That couldn't be added");
    } finally {
      setBusy(false);
    }
  };

  /**
   * The route stores the whole checkpoint, so changes run one at a time and each is applied to what
   * the one before it left. Fields stay enabled: allowances save on blur, while the next field is
   * taking focus. A removal waits its turn too, or a save still waiting would add the row back.
   */
  const queueCheckpointChange = (
    id: string,
    failure: string,
    apply: (saved: CheckpointRecord) => Promise<void>,
  ) => {
    checkpointSaves.current = checkpointSaves.current.then(async () => {
      try {
        const saved = savedCheckpoints.current.find((entry) => entry.id === id);
        if (saved) await apply(saved);
      } catch (error) {
        onError(error instanceof Error ? error.message : failure);
      }
    });
  };

  const saveCheckpoint = (
    id: string,
    change: (saved: CheckpointRecord) => Partial<CheckpointRecord>,
    failure: string,
    success?: string,
  ) =>
    queueCheckpointChange(id, failure, async (saved) => {
      const next = { ...saved, ...change(saved) };
      const response = await authFetch(`/api/admin/events/${event.slug}/checkpoints`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(next),
      });
      if (!response.ok) throw new Error(await readErrorMessage(response, failure));
      showCheckpoints(savedCheckpoints.current.map((entry) => (entry.id === id ? next : entry)));
      if (success) onStatus(success);
    });

  const removeCheckpoint = async (checkpoint: CheckpointRecord) => {
    const confirmed = await confirmAction({
      title: `Remove ${checkpoint.name}?`,
      description: "Its QR stops working, and nobody can scan for it any more.",
      confirmLabel: "remove it",
      intent: "danger",
    });
    if (!confirmed) return;
    // Lock from the click: a checkpoint added again under this name would be removed instead.
    setBusy(true);
    onError("");
    queueCheckpointChange(checkpoint.id, "Failed to remove checkpoint", async () => {
      const response = await authFetch(`/api/admin/events/${event.slug}/checkpoints`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: checkpoint.id }),
      });
      if (!response.ok) {
        throw new Error(await readErrorMessage(response, "Failed to remove checkpoint"));
      }
      showCheckpoints(savedCheckpoints.current.filter((entry) => entry.id !== checkpoint.id));
      onStatus(`${checkpoint.name} removed`);
      setStationId(null);
      await load();
    });
    // A step of its own, so it also runs when the checkpoint was already gone.
    checkpointSaves.current = checkpointSaves.current.then(() => setBusy(false));
  };

  if (!loaded) {
    return <p className="mt-4 font-mono text-xs theme-muted">loading staff access…</p>;
  }

  // Every event has a door. Anywhere else is whatever this event was given.
  const places = [DOOR, ...checkpoints.map(({ id, name }) => ({ id, name }))];
  const station = checkpoints.find((entry) => entry.id === stationId);
  const place = places.find((entry) => entry.id === stationId) ?? DOOR;

  return (
    <div className="space-y-10">
      <section aria-labelledby="scanner-links-heading" className="space-y-4">
        <h2 id="scanner-links-heading" className="font-serif text-2xl">
          Scan tickets
        </h2>
        <div role="group" aria-label="Where" className="flex flex-wrap items-center gap-x-5">
          {places.map((entry) => (
            <button
              key={entry.id ?? "door"}
              type="button"
              aria-pressed={entry.id === place.id}
              onClick={() => setStationId(entry.id)}
              className={`min-h-11 font-mono text-xs hover:opacity-70 ${
                entry.id === place.id
                  ? "font-bold text-foreground underline decoration-[var(--prose-hashtag)] decoration-2 underline-offset-8"
                  : "theme-muted"
              }`}
            >
              {entry.name}
            </button>
          ))}
          {adding ? (
            <AddRow
              // It opens because they tapped to add one.
              // oxlint-disable-next-line jsx-a11y/no-autofocus
              autoFocus
              label="What they collect"
              placeholder="like Welcome drink"
              maxLength={60}
              value={newStation}
              onChange={setNewStation}
              onKeyDown={(key) => {
                if (key.key === "Escape") setAdding(false);
              }}
              onAdd={() => void addStation()}
              busy={busy}
              button="add"
            />
          ) : (
            <button
              type="button"
              onClick={() => setAdding(true)}
              className="min-h-11 font-mono text-xs theme-muted hover:text-foreground"
            >
              + drinks or food
            </button>
          )}
        </div>
        <ScannerLinks
          key={place.id ?? "door"}
          event={event}
          place={place}
          closesAt={closesAt}
          refreshPhones={refreshPhones}
          links={links}
          devices={devices}
          authFetch={authFetch}
          onError={onError}
          onStatus={onStatus}
          confirmAction={confirmAction}
          stepUp={stepUp}
          onChanged={load}
        />
        {station ? (
          <StationSettings
            event={event}
            station={station}
            usage={usage[station.id]}
            busy={busy}
            onSave={(change, success) =>
              saveCheckpoint(station.id, change, "That couldn't be saved", success)
            }
            onRemove={() => void removeCheckpoint(station)}
          />
        ) : null}
      </section>
      {staffAccess && (
        <EventStaffAccessPanel
          eventSlug={event.slug}
          checkpoints={checkpoints.map(({ id, name }) => ({ id, name }))}
          roles={staffAccess.staffRoles}
          staff={staffAccess.staff}
          onAction={performStaffAction}
          defaultPreset="door-scanner"
        />
      )}
    </div>
  );
}

/** The open tab of an event. */
export function EventTool({
  tab,
  event,
  summary,
  authFetch,
  onError,
  onStatus,
  reload,
  confirmAction,
  stepUp,
  permissions,
}: {
  tab: EventTab;
  event: EventRecord;
  summary: EventTicketSummary;
  authFetch: AuthFetch;
  onError: (message: string) => void;
  onStatus: (message: string) => void;
  reload: () => Promise<void>;
  confirmAction: ConfirmAction;
  stepUp: StepUpHelpers;
  permissions: GlobalAdminPermissionSet;
}) {
  const shared = { event, authFetch, onError, onStatus, confirmAction };
  switch (tab) {
    case "guests":
    case "add":
      return (
        <EventGuests
          {...shared}
          summary={summary}
          reload={reload}
          stepUp={stepUp}
          permissions={permissions}
          startAdding={tab === "add"}
        />
      );
    case "invitation":
      return (
        <InvitationPanel
          eventSlug={event.slug}
          authFetch={authFetch}
          stepUp={stepUp}
          onError={onError}
          onStatus={onStatus}
        />
      );
    case "door":
      return <ScanningSection {...shared} stepUp={stepUp} />;
    case "messages":
      return <MessageComposer {...shared} summary={summary} />;
    case "photos":
      return <GuestUploadsSection {...shared} />;
    case "best-dressed":
      return (
        <BestDressedPanel
          authFetch={authFetch}
          onError={onError}
          onStatus={onStatus}
          ensureStepUpToken={async () => {
            const result = await stepUp.ensureStepUpToken();
            if (result.ok) return result.token;
            if (!result.cancelled) onError(result.error ?? "Step-up failed");
            return null;
          }}
        />
      );
    case "details":
      return null;
  }
}

type EventStaffAccessData = {
  staff: AdminStaffAssignment[];
  staffRoles: AdminStaffRole[];
};
