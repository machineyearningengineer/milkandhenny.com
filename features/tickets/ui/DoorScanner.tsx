"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useRouter } from "@tanstack/react-router";
import type { DoorDataResult } from "../tickets.functions";
import { CameraFeed } from "./CameraFeed";
import { ScannerPractice, usePractice } from "./ScannerPractice";
import {
  ScannerCompanion,
  ScannerHeader,
  ScannerMatches,
  ScannerResult,
  ScannerSearch,
  ScannerSlot,
  ScannerUndo,
} from "./ScannerChrome";
import { getDoorDataFn, redeemTicketFn, undoCheckInFn } from "../tickets.functions";
import { useVisibilityReconciler } from "@/hooks/useVisibilityReconciler";
import { playFeedback } from "@/lib/client/feedback";
import {
  guestRequestCancelFn,
  guestRequestDecideFn,
  guestRequestsFn,
  guestSubmitFn,
} from "../scanner.functions";
import {
  ROLE_DEFAULT_PERMISSIONS,
  type GuestRequestRecord,
  type ScannerPermissionSet,
  type ScannerRole,
} from "../checkpoint-types";
import {
  applyManifest,
  clearSynced,
  mergeRefreshedTickets,
  lateProblem,
  pendingCount,
  recordOfflineScan,
  undoOfflineScan,
  restoreDoorOfflineState,
  type ConfirmedCheckIn,
  type DoorOfflineState,
} from "../door-queue";
import {
  hashTicketIdInBrowser,
  isValidTicketId,
  parseTicketQrPayload,
  type DoorTicketView,
} from "../types";
import { searchDoorTickets } from "../door-search";

/**
 * The door.
 *
 * Scanner-first with search as the fallback — the old guest list was
 * search-first, which is the slow path when there is a queue outside.
 * Everything is sized to be read at arm's length in bad light by someone
 * holding a phone in one hand.
 *
 * Refreshing follows the rules from the guest-list KV postmortem: it pauses in
 * hidden tabs, coalesces reconnects, and keeps a hard floor between fetches.
 */

const MIN_REFRESH_GAP_MS = 15_000;
const REFRESH_INTERVAL_MS = 60_000;
const doorShiftStorageKey = (eventSlug: string) => `mah:door-shift:v1:${eventSlug}`;

function readStoredDoorShift(eventSlug: string): unknown {
  try {
    // On the phone rather than the tab: someone who closes it by mistake still has check-ins to send.
    const stored =
      localStorage.getItem(doorShiftStorageKey(eventSlug)) ??
      sessionStorage.getItem(doorShiftStorageKey(eventSlug));
    return stored ? JSON.parse(stored) : null;
  } catch {
    return null;
  }
}

/** Nobody waits at a door for venue wifi. Past this, the phone answers from its own list and tells the server later. */
const ANSWER_WITHIN_MS = 3_500;
/** Once the wifi has let them down, it gets less of a chance until it recovers. */
const ANSWER_WITHIN_OFFLINE_MS = 1_200;

function inTime<T>(answer: Promise<T>, within: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("The server took too long")), within);
  });
  return Promise.race([answer, late]).finally(() => clearTimeout(timer));
}

/** Long enough to read and wave them through. An answer nobody has to act on then clears for the next person. */
const CLEAR_AFTER_MS = 8_000;
/** How often check-ins kept on this phone are tried again. */
const RETRY_SYNC_MS = 5_000;
/** How long one of those, or anything else that holds up scanning, may take before it is given up on. */
const SYNC_WITHIN_MS = 6_000;
/** How much of the guest list shows before anyone asks for the rest. */
const LIST_FIRST = 5;
/** How long the second tap of an override stays available. */
const OVERRIDE_CONFIRM_MS = 5_000;
/** A second tap sooner than this is a double tap, not an answer. */
const DOUBLE_TAP_MS = 500;

const clockTime = (iso: string) =>
  new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

type Verdict =
  | { kind: "idle" }
  | { kind: "checking"; name: string; detail: string }
  | { kind: "admitted"; name: string; detail: string; ticketId?: string }
  | {
      kind: "already";
      name: string;
      detail: string;
      ticketId?: string;
      override?: { raw: string; ticketId: string };
    }
  | { kind: "rejected"; title: string; detail: string }
  | { kind: "queued"; name: string; detail: string; ticketId?: string }
  | { kind: "partial"; name: string; detail: string };

type ScanResult = "admitted" | "queued" | "already" | "rejected";

type PendingGroup = {
  raw: string;
  anchor: DoorTicketView;
  tickets: DoorTicketView[];
  selectedIds: string[];
};

/** Names asked for at the door. A helper sees how theirs are getting on; a manager answers them here. */
function GuestRequests({
  token,
  permissions,
  requests,
  onRequestsChanged,
  onGuestAdded,
}: {
  token: string;
  permissions: ScannerPermissionSet;
  requests: GuestRequestRecord[];
  onRequestsChanged: (requests: GuestRequestRecord[]) => void;
  onGuestAdded: () => void;
}) {
  const canApprove = permissions.approveRequests;
  const [busy, setBusy] = useState(false);
  /** Approve is two taps: the first arms it, the second commits. */
  const [confirmingId, setConfirmingId] = useState<number | null>(null);

  const refresh = useCallback(async () => {
    try {
      const result = await guestRequestsFn({ data: { token } });
      if (result.authorised) onRequestsChanged(result.requests);
    } catch {
      // The list refreshes again on the next action.
    }
  }, [token, onRequestsChanged]);

  const pending = requests.filter((request) => request.status === "pending");
  const recentlyDecided = requests
    .filter((request) => request.status === "approved" || request.status === "declined")
    .slice(0, 3);

  const cancel = async (id: number) => {
    setBusy(true);
    try {
      await guestRequestCancelFn({ data: { token, id } });
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  const decide = async (id: number, approve: boolean) => {
    setBusy(true);
    setConfirmingId(null);
    try {
      const result = await guestRequestDecideFn({ data: { token, id, approve } });
      if (result.authorised && result.ok && approve) onGuestAdded();
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {pending.length > 0 && (
        <ul className="mt-3 divide-y theme-border border-t theme-border">
          {pending.map((request) => (
            <li key={request.id} className="flex items-center justify-between gap-3 py-2">
              <div className="min-w-0">
                <p className="truncate font-mono text-xs text-foreground">{request.name}</p>
                <p className="font-mono text-micro theme-muted">
                  {canApprove ? `asked by ${request.requestedBy}` : "asked for, waiting on a yes"}
                </p>
              </div>
              {canApprove ? (
                <div className="flex shrink-0 gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      if (confirmingId === request.id) {
                        setConfirmingId(null);
                        void decide(request.id, true);
                      } else {
                        setConfirmingId(request.id);
                      }
                    }}
                    className={`min-h-11 rounded-lg px-3 font-mono text-micro disabled:opacity-50 ${
                      confirmingId === request.id
                        ? "bg-[var(--things-green)] text-black"
                        : "bg-foreground text-background"
                    }`}
                  >
                    {confirmingId === request.id ? "sure? tap again" : "approve"}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void decide(request.id, false)}
                    className="min-h-11 rounded-lg border theme-border-strong px-3 font-mono text-micro text-foreground disabled:opacity-50"
                  >
                    decline
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void cancel(request.id)}
                  className="shrink-0 min-h-11 px-2 font-mono text-micro theme-muted hover:text-foreground transition-colors disabled:opacity-50"
                >
                  cancel
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      {!canApprove && recentlyDecided.length > 0 && (
        <ul className="mt-2 border-t theme-border pt-2">
          {recentlyDecided.map((request) => (
            <li key={request.id} className="flex justify-between py-1 font-mono text-micro">
              <span className="truncate theme-muted">{request.name}</span>
              <span
                className={
                  request.status === "approved" ? "text-[var(--things-green)]" : "theme-faint"
                }
              >
                {request.status === "approved" ? "approved ✓" : "declined"}
              </span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** With no signal, an undone check-in looks the same as a used ticket, so staff decide. */
function OverrideCheckIn({ busy, onConfirm }: { busy: boolean; onConfirm: () => void }) {
  const [confirming, setConfirming] = useState(false);
  const firstTapRef = useRef(0);

  useEffect(() => {
    if (!confirming) return;
    const timer = window.setTimeout(() => setConfirming(false), OVERRIDE_CONFIRM_MS);
    return () => window.clearTimeout(timer);
  }, [confirming]);

  return (
    <>
      <p className="mt-3 font-mono text-xs leading-relaxed text-foreground">
        Can&apos;t check right now. Only let them in if you know their check-in was undone.
      </p>
      <button
        type="button"
        disabled={busy}
        onClick={() => {
          if (confirming) {
            if (Date.now() - firstTapRef.current >= DOUBLE_TAP_MS) onConfirm();
            return;
          }
          firstTapRef.current = Date.now();
          setConfirming(true);
        }}
        className="mt-3 min-h-12 rounded-lg border theme-border-strong px-4 font-mono text-xs text-foreground disabled:opacity-50"
      >
        {confirming ? "sure? tap again" : "let in anyway"}
      </button>
    </>
  );
}

/** Keep the camera, practice and offline shift completely unmounted for viewers. */
export function DoorGuestList({
  initial,
  token,
}: {
  initial: Extract<DoorDataResult, { authorised: true }>;
  token: string;
}) {
  const router = useRouter();
  const [data, setData] = useState(initial);
  const [query, setQuery] = useState("");
  const [stale, setStale] = useState(false);
  useVisibilityReconciler({
    enabled: true,
    intervalMs: REFRESH_INTERVAL_MS,
    minimumGapMs: MIN_REFRESH_GAP_MS,
    identity: `guest-list:${token}`,
    // The route just fetched the current list. Avoid duplicate reads and a
    // refresh cooldown on the first permission check after switching roles.
    reconcileOnEnable: false,
    reconcile: async (current) => {
      try {
        const next = await getDoorDataFn({
          data: { eventSlug: initial.eventSlug, scannerToken: token },
        });
        if (!current()) return;
        if (!next.authorised || next.checkIn) {
          await router.invalidate();
          return;
        }
        setData(next);
        setStale(false);
      } catch {
        if (current()) setStale(true);
      }
    },
  });
  const [filter, setFilter] = useState<"Confirmed" | "Pending approval" | "Inside">("Confirmed");
  const names = new Map(data.tickets.map((t) => [t.id, t.holderName]));
  const { pending, unanswered } = data.rsvps ?? { pending: [], unanswered: 0 };
  const { total, redeemed } = data.summary;
  const rows =
    filter === "Pending approval"
      ? pending.map((person, index) => ({
          id: `pending-${index}`,
          holderName: person.holderName,
          detail: person.inviter ? `+1 with ${person.inviter}` : "",
          status: "Pending approval",
        }))
      : data.tickets
          .filter((t) => filter !== "Inside" || t.redeemedAt)
          .map((t) => ({
            id: t.id,
            holderName: t.holderName,
            detail:
              t.ticketTypeName +
              (t.broughtBy
                ? ` · +1 with ${names.get(t.broughtBy) ?? "another guest"}`
                : t.isPlusOne
                  ? " · +1"
                  : ""),
            status: t.redeemedAt ? "Inside" : "Confirmed",
          }));
  const listed =
    query.trim().length > 1
      ? searchDoorTickets(rows, query, rows.length)
      : rows.sort((a, b) => a.holderName.localeCompare(b.holderName));
  return (
    <main id="main" className="mx-auto max-w-lg px-5 pb-16 pt-6 sm:px-6 sm:pt-10">
      <ScannerHeader title={initial.eventTitle} status={`${redeemed}/${total} inside`} />
      <p className="mt-4 font-mono text-xs theme-muted">Guest list · view only</p>
      <div role="group" aria-label="Filter guests" className="my-4 grid grid-cols-3 gap-2">
        {(
          [
            ["Confirmed", total],
            ["Pending approval", pending.length],
            ["Inside", redeemed],
          ] as const
        ).map(([label, count]) => (
          <button
            key={label}
            type="button"
            aria-pressed={filter === label}
            onClick={() => setFilter(label)}
            className="rounded-xl border theme-border px-1 py-3 font-mono text-xs transition-none aria-pressed:border-current aria-pressed:bg-foreground aria-pressed:text-background"
          >
            <span className="block text-xl tabular-nums">{count}</span>
            <span className="flex min-h-8 items-center justify-center">{label}</span>
          </button>
        ))}
      </div>
      <dl className="mb-4 space-y-1 font-mono text-sm">
        <div className="flex justify-between theme-muted">
          <dt>+1s awaiting RSVP</dt>
          <dd>{unanswered}</dd>
        </div>
        <div className="flex justify-between">
          <dt>Potential attendance</dt>
          <dd>{total + pending.length + unanswered}</dd>
        </div>
      </dl>
      {filter === "Pending approval" && (
        <p className="mb-3 font-mono text-xs">Waiting for approval. No entry without a ticket.</p>
      )}
      {stale && <p role="status">Couldn’t refresh. Showing the last guest list.</p>}
      <ScannerSearch id="door-search" label="Guest name" value={query} onChange={setQuery} />
      <section aria-label="Guest list">
        {listed.length === 0 && (
          <p role="status" className="mt-4">
            No guests found.
          </p>
        )}
        <ScannerMatches>
          {listed.map((ticket) => (
            <li
              key={ticket.id}
              className="flex min-h-16 items-center justify-between gap-4 border-b theme-border px-4 py-3 font-mono text-sm"
            >
              <div>
                {ticket.holderName}
                {ticket.detail && <div className="text-xs theme-muted">{ticket.detail}</div>}
              </div>
              <span className="max-w-24 shrink-0 text-right text-xs">{ticket.status}</span>
            </li>
          ))}
        </ScannerMatches>
      </section>
    </main>
  );
}

export function DoorScanner({
  eventSlug,
  eventTitle,
  scannerLabel,
  initialManifest,
  initialTickets,
  initialSummary,
  scannerToken,
  scannerRole = "scanner",
  scannerPermissions,
  initialRequests = [],
}: {
  eventSlug: string;
  eventTitle: string;
  scannerLabel?: string;
  initialManifest: string[];
  initialTickets: (DoorTicketView & { issuedAt: string })[];
  initialSummary: { total: number; redeemed: number };
  /** Revocable scanner-link credential for this device. */
  scannerToken?: string;
  scannerRole?: ScannerRole;
  scannerPermissions?: ScannerPermissionSet;
  initialRequests?: GuestRequestRecord[];
}) {
  const router = useRouter();
  const permissions = scannerPermissions ?? ROLE_DEFAULT_PERMISSIONS[scannerRole];
  const [offline, setOffline] = useState<DoorOfflineState>(() =>
    restoreDoorOfflineState(initialManifest, readStoredDoorShift(eventSlug)),
  );
  const [tickets, setTickets] = useState(initialTickets);
  const [summary, setSummary] = useState(initialSummary);
  const [verdict, setVerdict] = useState<Verdict>({ kind: "idle" });
  const [online, setOnline] = useState(true);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [pendingGroup, setPendingGroup] = useState<PendingGroup | null>(null);
  const [showEveryone, setShowEveryone] = useState(false);
  const [adding, setAdding] = useState(false);
  const [addNotice, setAddNotice] = useState("");
  /** Let in without signal, and refused by the server once it heard. */
  const [lateProblems, setLateProblems] = useState<string[]>([]);
  const [linkOff, setLinkOff] = useState(false);
  const [guestRequests, setGuestRequests] = useState<GuestRequestRecord[]>(initialRequests);

  /** Let in from the card on screen, so a wrong tap can be taken back right there. */
  const [justIn, setJustIn] = useState<string[]>([]);
  /** The kind of ticket only says something when there is more than one kind. */
  const manyTypes = new Set(tickets.map((ticket) => ticket.ticketTypeName)).size > 1;
  const typeOf = useCallback(
    (ticket: { ticketTypeName: string }) => (manyTypes ? ticket.ticketTypeName : ""),
    [manyTypes],
  );

  const lastScanRef = useRef<{ value: string; at: number } | null>(null);
  const lastRefreshRef = useRef(0);
  const appliedRefreshRef = useRef(0);
  const offlineRef = useRef(offline);
  const onlineRef = useRef(online);
  useEffect(() => {
    onlineRef.current = online;
  }, [online]);

  // Heard and felt, so whoever is on the door can keep looking at the people.
  useEffect(() => {
    if (verdict.kind === "admitted" || verdict.kind === "queued") playFeedback("check-in");
    else if (verdict.kind !== "idle" && verdict.kind !== "checking") playFeedback("refused");
  }, [verdict]);
  const confirmedRef = useRef(new Map<string, ConfirmedCheckIn>());

  /** Change both together: back-to-back scans read the ref before React has rendered. */
  const changeOffline = useCallback((change: (state: DoorOfflineState) => DoorOfflineState) => {
    offlineRef.current = change(offlineRef.current);
    setOffline(offlineRef.current);
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(
        doorShiftStorageKey(eventSlug),
        JSON.stringify({ admitted: offline.admitted, queue: offline.queue }),
      );
    } catch {
      // A private-browsing storage failure must not block the active shift.
    }
  }, [eventSlug, offline]);

  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);

  /** Refresh the manifest and counts. Rate-floored so it can never run hot. */
  const refresh = useCallback(
    async (isCurrent: () => boolean = () => true) => {
      const now = Date.now();
      if (now - lastRefreshRef.current < MIN_REFRESH_GAP_MS) return;
      lastRefreshRef.current = now;

      try {
        const data = await getDoorDataFn({ data: { eventSlug, scannerToken } });
        if (!isCurrent()) return;
        if (
          !data.authorised ||
          !data.checkIn ||
          data.permissions.approveRequests !== permissions.approveRequests ||
          data.permissions.requestGuests !== permissions.requestGuests ||
          data.permissions.addGuests !== permissions.addGuests
        ) {
          await router.invalidate();
          return;
        }
        if (navigator.onLine) setOnline(true);
        // Lists can arrive out of order on a slow connection; an older one has nothing to add.
        if (now < appliedRefreshRef.current) return;
        appliedRefreshRef.current = now;
        changeOffline((state) => applyManifest(state, data.manifestHashes));
        setTickets(mergeRefreshedTickets(data.tickets, confirmedRef.current, now));
        setSummary(data.summary);
        if (scannerToken && (permissions.requestGuests || permissions.approveRequests)) {
          const asked = await guestRequestsFn({ data: { token: scannerToken } });
          if (isCurrent() && asked.authorised) setGuestRequests(asked.requests);
        }
      } catch {
        // A failed refresh is survivable: the cached manifest still works.
      }
    },
    [
      changeOffline,
      router,
      eventSlug,
      permissions.addGuests,
      permissions.approveRequests,
      permissions.requestGuests,
      scannerToken,
    ],
  );

  useVisibilityReconciler({
    enabled: true,
    intervalMs: REFRESH_INTERVAL_MS,
    identity: `door:${eventSlug}:${scannerToken}`,
    minimumGapMs: MIN_REFRESH_GAP_MS,
    reconcile: refresh,
  });

  /** Replay anything admitted while offline, once the signal returns. */
  const syncingRef = useRef(false);
  const syncQueue = useCallback(async () => {
    const queue = offlineRef.current.queue;
    if (queue.length === 0 || !navigator.onLine || syncingRef.current) return;

    syncingRef.current = true;
    let synced = false;
    for (const entry of queue) {
      // A request sent just as the signal returns can hang without ever failing. Sending twice is safe.
      const giveUp = new AbortController();
      const timer = setTimeout(() => giveUp.abort(), SYNC_WITHIN_MS);
      try {
        const result = await redeemTicketFn({
          signal: giveUp.signal,
          data: {
            scanned: entry.ticketId,
            eventSlug,
            redeemedBy: "door-offline",
            offline: true,
            scannerToken,
          },
        });
        if (!result.authorised) {
          setLinkOff(true);
          break;
        }
        if ("unavailable" in result) {
          setOnline(false);
          break;
        }
        // One at a time, so a guest already sent does not wait on the rest of the queue.
        changeOffline((state) => clearSynced(state, [entry.ticketId]));
        synced = true;
        const problem = lateProblem(entry, result.outcome);
        if (problem) setLateProblems((current) => [...current, problem]);
      } catch {
        // Leave it queued; it is tried again shortly.
        setOnline(false);
        break;
      } finally {
        clearTimeout(timer);
      }
    }

    syncingRef.current = false;
    if (synced) {
      lastRefreshRef.current = 0;
      void refresh();
    }
  }, [changeOffline, eventSlug, refresh, scannerToken]);

  useEffect(() => {
    if (online) void syncQueue();
  }, [online, syncQueue]);

  // The first request after the signal returns often fails, and nothing else would send these for a minute.
  const waiting = offline.queue.length > 0;
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => void syncQueue(), RETRY_SYNC_MS);
    return () => clearInterval(timer);
  }, [syncQueue, waiting]);

  const handleScan = useCallback(
    async (
      raw: string,
      bypassGroup = false,
      override = false,
      quiet = false,
    ): Promise<ScanResult> => {
      // Letting a +1 in from somebody's card leaves that card, and every button on it, where it was.
      const show = (next: Verdict) => {
        if (!quiet || next.kind === "rejected") setVerdict(next);
      };
      if (!quiet) setJustIn([]);

      const now = Date.now();
      // Debounce: the camera fires many frames per second on one code.
      if (
        !bypassGroup &&
        lastScanRef.current &&
        lastScanRef.current.value === raw &&
        now - lastScanRef.current.at < 2_500
      ) {
        return "rejected";
      }
      lastScanRef.current = { value: raw, at: now };

      const parsed = parseTicketQrPayload(raw);
      const typedId = raw.trim().toUpperCase();
      const ticketId = parsed?.ticketId ?? (isValidTicketId(typedId) ? typedId : null);

      if (!ticketId) {
        show({ kind: "rejected", title: "Not a ticket", detail: "That code isn't ours." });
        return "rejected";
      }

      const known = tickets.find((ticket) => ticket.id === ticketId);
      const markCheckedIn = (redeemedAt: string) =>
        setTickets((current) =>
          current.map((entry) => (entry.id === ticketId ? { ...entry, redeemedAt } : entry)),
        );
      const confirmCheckedIn = (redeemedAt: string) => {
        confirmedRef.current.set(ticketId, { redeemedAt, confirmedAt: Date.now() });
        markCheckedIn(redeemedAt);
      };
      // Answer a waiting check-in from this phone: the server may not have it yet.
      const queuedHere = offlineRef.current.queue.some((entry) => entry.ticketId === ticketId);
      if (!queuedHere && !bypassGroup && known?.status === "valid" && !known.redeemedAt) {
        const queuedIds = new Set(offlineRef.current.queue.map((entry) => entry.ticketId));
        const availableGroup = tickets.filter(
          (ticket) =>
            ticket.orderId === known.orderId &&
            ticket.status === "valid" &&
            !ticket.redeemedAt &&
            !queuedIds.has(ticket.id),
        );
        if (availableGroup.length > 1) {
          const ordered = [known, ...availableGroup.filter((ticket) => ticket.id !== known.id)];
          setPendingGroup({ raw, anchor: known, tickets: ordered, selectedIds: [known.id] });
          show({ kind: "idle" });
          return "rejected";
        }
      }

      setBusy(true);
      // The name is already on this phone, so it shows before the server has answered.
      if (known) show({ kind: "checking", name: known.holderName, detail: typeOf(known) });
      try {
        if (navigator.onLine && !queuedHere) {
          try {
            const result = await inTime(
              redeemTicketFn({
                data: { scanned: raw, eventSlug, redeemedBy: "door", scannerToken },
              }),
              onlineRef.current ? ANSWER_WITHIN_MS : ANSWER_WITHIN_OFFLINE_MS,
            );

            if (!result.authorised) {
              show({
                kind: "rejected",
                title: scannerToken ? "Link no longer active" : "Signed out",
                detail: scannerToken
                  ? "This scanner link was turned off — ask the organiser for a fresh one."
                  : "Staff session expired — sign in again.",
              });
              return "rejected";
            }
            if ("unavailable" in result) {
              setOnline(false);
            } else {
              const outcome = result.outcome;
              switch (outcome.result) {
                case "admitted":
                  show({
                    kind: "admitted",
                    name: outcome.ticket.holderName,
                    detail: typeOf(outcome.ticket),
                    ticketId,
                  });
                  setSummary((prev) => ({ ...prev, redeemed: prev.redeemed + 1 }));
                  confirmCheckedIn(new Date().toISOString());
                  break;
                case "already-redeemed":
                  show({
                    kind: "already",
                    name: outcome.ticket.holderName,
                    detail: `Came in at ${clockTime(outcome.redeemedAt)}`,
                    ticketId,
                  });
                  confirmCheckedIn(outcome.redeemedAt);
                  break;
                case "wrong-event":
                  show({
                    kind: "rejected",
                    title: "Wrong event",
                    detail: "That ticket is for a different night.",
                  });
                  break;
                case "void":
                  show({
                    kind: "rejected",
                    title: "Not valid",
                    detail: "This ticket was cancelled or refunded.",
                  });
                  break;
                default:
                  show({
                    kind: "rejected",
                    title: "No ticket",
                    detail: "Nothing matches that code.",
                  });
              }
              return outcome.result === "admitted"
                ? "admitted"
                : outcome.result === "already-redeemed"
                  ? "already"
                  : "rejected";
            }
          } catch {
            // `navigator.onLine` also means captive portals and broken venue wifi. Fall through to
            // the downloaded manifest so a transport failure never leaves the door unresponsive.
            setOnline(false);
          }
        }

        // Offline: decide from the manifest and queue the redemption.
        const ticketHash = await hashTicketIdInBrowser(ticketId);
        // An overlapping scan of the same ticket may have been answered while this one waited.
        const confirmed = confirmedRef.current.get(ticketId);
        const redeemedAt =
          confirmed && confirmed.confirmedAt >= now ? confirmed.redeemedAt : known?.redeemedAt;
        const outcome = recordOfflineScan(offlineRef.current, {
          ticketId,
          ticketHash,
          scannedAt: new Date().toISOString(),
          redeemedAt,
          override,
        });
        changeOffline(() => outcome.state);

        if (outcome.result === "admitted-offline") {
          // An override is for someone the count already includes.
          if (!redeemedAt) {
            setSummary((prev) => ({ ...prev, redeemed: prev.redeemed + 1 }));
          }
          markCheckedIn(new Date().toISOString());
          show({
            kind: "queued",
            name: known?.holderName ?? ticketId,
            detail: "No signal. It sends itself later.",
            ticketId,
          });
          return "queued";
        } else if (outcome.result === "already-redeemed-offline") {
          show({
            kind: "already",
            name: known?.holderName ?? ticketId,
            detail: outcome.scannedAt
              ? `Came in at ${clockTime(outcome.scannedAt)}`
              : "Scanned on this phone.",
            ticketId,
            override: outcome.canOverride ? { raw, ticketId } : undefined,
          });
          return "already";
        } else {
          show({
            kind: "rejected",
            title: "Not on the list",
            detail: "This ticket isn't on this phone's list.",
          });
          return "rejected";
        }
      } finally {
        setBusy(false);
      }
    },
    [changeOffline, eventSlug, tickets, scannerToken, typeOf],
  );

  const letIn = async (ticketIds: string[]) => {
    setBulkBusy(true);
    const entered: string[] = [];
    try {
      for (const ticketId of ticketIds) {
        const result = await handleScan(ticketId, true, false, true);
        if (result === "admitted" || result === "queued") entered.push(ticketId);
      }
    } finally {
      setBulkBusy(false);
    }
    if (entered.length > 0) playFeedback("check-in");
    setJustIn((current) => [...current, ...entered]);
  };

  const undo = async (ticketId: string, anchor: boolean) => {
    setBusy(true);
    try {
      const waitingHere = offlineRef.current.queue.some((entry) => entry.ticketId === ticketId);
      if (!waitingHere) {
        const result = await inTime(
          undoCheckInFn({ data: { ticketId, eventSlug, scannerToken } }),
          SYNC_WITHIN_MS,
        );
        if (!result.ok) throw new Error("Not undone");
      }
      const ticketHash = await hashTicketIdInBrowser(ticketId);
      changeOffline((state) => undoOfflineScan(state, ticketId, ticketHash));
      confirmedRef.current.delete(ticketId);
      lastScanRef.current = null;
      setTickets((current) =>
        current.map((entry) =>
          entry.id === ticketId ? { ...entry, redeemedAt: undefined } : entry,
        ),
      );
      setSummary((prev) => ({ ...prev, redeemed: Math.max(0, prev.redeemed - 1) }));
      setJustIn((current) => current.filter((id) => id !== ticketId));
      if (anchor) setVerdict({ kind: "idle" });
    } catch {
      setVerdict((current) =>
        "detail" in current ? { ...current, detail: "Couldn't undo that. Try again." } : current,
      );
    } finally {
      setBusy(false);
    }
  };

  const admitPendingGroup = useCallback(async () => {
    const group = pendingGroup;
    if (!group) return;

    setPendingGroup(null);
    setBulkBusy(true);
    let admitted = 0;
    let queued = 0;
    const inside: string[] = [];
    const refused: string[] = [];
    const entered: string[] = [];
    const selected = group.tickets.filter((entry) => group.selectedIds.includes(entry.id));
    try {
      for (const ticket of selected) {
        const result = await handleScan(ticket.id, true);
        if (result === "admitted") admitted += 1;
        if (result === "queued") queued += 1;
        if (result === "admitted" || result === "queued") entered.push(ticket.holderName);
        if (result === "already") inside.push(ticket.holderName);
        if (result === "rejected") refused.push(ticket.holderName);
      }
    } finally {
      setBulkBusy(false);
    }

    const accepted = admitted + queued;
    // When nobody got in for the same kind of reason, the last scan's own message says more.
    if (selected.length > 1 && (inside.length > 0 || (accepted > 0 && refused.length > 0))) {
      setVerdict({
        kind: "partial",
        name: `${accepted} of ${selected.length} checked in`,
        detail: [
          inside.length > 0 && `Already inside: ${inside.join(", ")}.`,
          refused.length > 0 && `Could not check in: ${refused.join(", ")}.`,
          queued > 0 && "No signal. The rest send themselves later.",
        ]
          .filter(Boolean)
          .join(" "),
      });
    } else if (accepted > 1) {
      setVerdict({
        kind: queued > 0 ? "queued" : "admitted",
        name: `${accepted} guests`,
        detail: `${entered.join(", ")}.${queued > 0 ? " No signal. It sends itself later." : ""}`,
      });
    }
  }, [handleScan, pendingGroup]);

  /** Same answer as a scan, in the same place: the keyboard goes and the card is what they see. */
  const choose = (value: string) => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    setQuery("");
    setAdding(false);
    setAddNotice("");
    window.scrollTo({ top: 0 });
    void handleScan(value);
  };

  const matches = useMemo(() => searchDoorTickets(tickets, query), [query, tickets]);

  /** Who is still to come, then who is in with the latest first. */
  const everyone = useMemo(() => {
    const live = tickets.filter((ticket) => ticket.status === "valid");
    return [
      ...live
        .filter((ticket) => !ticket.redeemedAt)
        .sort((a, b) => a.holderName.localeCompare(b.holderName)),
      ...live
        .filter((ticket) => ticket.redeemedAt)
        .sort((a, b) => (b.redeemedAt ?? "").localeCompare(a.redeemedAt ?? "")),
    ];
  }, [tickets]);
  /** Two people with one name are told apart by the start of their code, which is on their ticket. */
  const sharedNames = useMemo(() => {
    const seen = new Set<string>();
    const shared = new Set<string>();
    for (const { holderName } of tickets) {
      const name = holderName.trim().toLowerCase();
      if (seen.has(name)) shared.add(name);
      seen.add(name);
    }
    return shared;
  }, [tickets]);
  const codeOf = (ticket: DoorTicketView) =>
    sharedNames.has(ticket.holderName.trim().toLowerCase()) ? `code ${ticket.id.slice(0, 4)}` : "";
  const searching = query.trim().length > 1;
  const listed = searching ? matches : showEveryone ? everyone : everyone.slice(0, LIST_FIRST);

  const canAdd = Boolean(scannerToken && (permissions.addGuests || permissions.requestGuests));
  const addGuest = async () => {
    const name = query.trim();
    if (!name || !scannerToken) return;
    setBusy(true);
    try {
      const result = await inTime(
        guestSubmitFn({ data: { token: scannerToken, name, direct: permissions.addGuests } }),
        SYNC_WITHIN_MS,
      );
      if (!result.authorised) return setAddNotice("This link is no longer active.");
      if (!result.ok) return setAddNotice(result.error);
      setQuery("");
      setAdding(false);
      if (result.mode === "added") {
        setAddNotice(`${result.holderName} is on the list.`);
        lastRefreshRef.current = 0;
        void refresh();
      } else {
        setAddNotice("");
      }
      const latest = await inTime(
        guestRequestsFn({ data: { token: scannerToken } }),
        SYNC_WITHIN_MS,
      );
      if (latest.authorised) setGuestRequests(latest.requests);
    } catch {
      setAddNotice("No signal. Try again in a moment.");
    } finally {
      setBusy(false);
    }
  };

  /** Everyone who came as one: who brought them, and anyone else that person brought. */
  const partyOf = (ticketId: string | undefined) => {
    const scanned = ticketId && tickets.find((ticket) => ticket.id === ticketId);
    if (!scanned) return [];
    const host = scanned.broughtBy ?? scanned.id;
    const others = tickets.filter(
      (ticket) => ticket.id !== scanned.id && ticket.status === "valid",
    );
    return [
      ...others.filter((ticket) => ticket.id === host),
      ...others.filter((ticket) => ticket.broughtBy === host),
    ];
  };
  const party = "ticketId" in verdict ? partyOf(verdict.ticketId) : [];
  const nameOf = (ticketId: string) => tickets.find((ticket) => ticket.id === ticketId)?.holderName;

  const outside = party.filter((ticket) => !ticket.redeemedAt);
  const done = (verdict.kind === "admitted" || verdict.kind === "queued") && outside.length === 0;
  useEffect(() => {
    if (!done) return;
    const timer = setTimeout(
      () => setVerdict((current) => (current === verdict ? { kind: "idle" } : current)),
      CLEAR_AFTER_MS,
    );
    return () => clearTimeout(timer);
  }, [done, verdict]);

  const pending = pendingCount(offline);

  const practice = usePractice("door");
  if (practice.open) return <ScannerPractice station="door" onClose={practice.close} />;

  return (
    <div className="min-h-dvh bg-background">
      <main id="main" className="mx-auto max-w-lg px-5 pb-16 pt-6 sm:px-6 sm:pt-10">
        <ScannerHeader
          title={eventTitle}
          eventTitle={scannerLabel}
          status={`${summary.redeemed}/${summary.total} inside`}
          action={practice.button}
        />

        {(!online || pending > 0) && (
          <p className="mt-3 rounded-lg border theme-border-strong px-3 py-2 font-mono text-micro text-foreground">
            {linkOff
              ? `This link has been turned off. ${pending} check-in${pending === 1 ? " hasn't" : "s haven't"} been sent. Keep this phone and ask for a new link.`
              : online
                ? `Sending ${pending} check-in${pending === 1 ? "" : "s"}…`
                : `No signal. Keep going${pending > 0 ? `, ${pending} will send later` : ""}.`}
          </p>
        )}

        {lateProblems.length > 0 && (
          <div
            role="alert"
            className="mt-3 rounded-lg border theme-border-strong px-3 py-2 font-mono text-xs text-foreground"
          >
            <p>Let in without signal, but:</p>
            <ul className="mt-1">
              {lateProblems.map((problem) => (
                <li key={problem}>{problem}</li>
              ))}
            </ul>
            <button
              type="button"
              onClick={() => setLateProblems([])}
              className="min-h-11 underline underline-offset-4"
            >
              ok
            </button>
          </div>
        )}

        {pendingGroup && (
          <section
            aria-labelledby="door-group-title"
            className="mt-4 rounded-2xl border theme-border-strong p-4"
          >
            <p id="door-group-title" className="font-serif text-xl text-foreground">
              Who&apos;s here?
            </p>
            <p className="mt-1 font-mono text-micro theme-muted">
              {pendingGroup.tickets.length} tickets were bought together. Tick everyone in front of
              you.
            </p>
            <ul className="mt-3 divide-y theme-border border-y theme-border">
              {pendingGroup.tickets.map((ticket) => {
                const anchor = ticket.id === pendingGroup.anchor.id;
                const selected = pendingGroup.selectedIds.includes(ticket.id);
                return (
                  <li key={ticket.id}>
                    <label className="flex min-h-14 cursor-pointer items-center gap-3 py-2 font-mono text-xs">
                      <input
                        type="checkbox"
                        checked={selected}
                        disabled={anchor}
                        onChange={() =>
                          setPendingGroup((current) => {
                            if (!current) return current;
                            const next = current.selectedIds.includes(ticket.id)
                              ? current.selectedIds.filter((id) => id !== ticket.id)
                              : [...current.selectedIds, ticket.id];
                            return { ...current, selectedIds: next };
                          })
                        }
                        className="size-5 shrink-0 accent-[var(--things-green)]"
                      />
                      <span className="min-w-0 flex-1 truncate text-foreground">
                        {ticket.holderName}
                      </span>
                      <span className="shrink-0 text-right theme-muted">
                        {anchor ? "scanned ✓" : ticket.ticketTypeName}
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
            <div className="mt-4 grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() =>
                  setPendingGroup((current) =>
                    current
                      ? { ...current, selectedIds: current.tickets.map((ticket) => ticket.id) }
                      : current,
                  )
                }
                className="min-h-12 rounded-lg border theme-border-strong px-3 font-mono text-micro text-foreground"
              >
                select everyone
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void admitPendingGroup()}
                className="min-h-12 rounded-lg bg-foreground px-4 font-mono text-xs text-background disabled:opacity-50"
              >
                check in {pendingGroup.selectedIds.length}
              </button>
              <button
                type="button"
                onClick={() => setPendingGroup(null)}
                className="col-span-2 min-h-11 font-mono text-micro theme-muted hover:text-foreground transition-colors"
              >
                cancel
              </button>
            </div>
          </section>
        )}

        {!pendingGroup && (
          <>
            <div className="mt-4">
              <CameraFeed
                onCode={(raw) => void handleScan(raw)}
                paused={busy || bulkBusy}
                startResting
              />
            </div>

            <ScannerSlot>
              {!query.trim() &&
                verdict.kind !== "idle" &&
                (verdict.kind === "rejected" ? (
                  <ScannerResult
                    tone="danger"
                    label="not checked in"
                    title={verdict.title}
                    detail={verdict.detail}
                  />
                ) : (
                  <ScannerResult
                    tone={
                      verdict.kind === "admitted" || verdict.kind === "queued"
                        ? "positive"
                        : verdict.kind === "checking"
                          ? "waiting"
                          : "attention"
                    }
                    label={
                      verdict.kind === "admitted"
                        ? "checked in"
                        : verdict.kind === "checking"
                          ? "checking"
                          : verdict.kind === "queued"
                            ? "Let them in"
                            : verdict.kind === "partial"
                              ? "not everyone checked in"
                              : "already checked in"
                    }
                    title={verdict.name}
                    detail={verdict.detail}
                    action={
                      (verdict.kind === "admitted" || verdict.kind === "queued") &&
                      verdict.ticketId ? (
                        <ScannerUndo
                          disabled={busy || bulkBusy}
                          onUndo={() => void undo(verdict.ticketId!, true)}
                        />
                      ) : null
                    }
                  >
                    {party.length > 0 && (
                      <div className="mt-4 border-t border-current/40 pt-3 font-mono text-foreground">
                        <p id="door-party" className="text-xs">
                          {party.some((ticket) => !ticket.broughtBy)
                            ? "Came with"
                            : `Their +1${party.length > 1 ? "s" : ""}`}
                        </p>
                        <ul aria-labelledby="door-party">
                          {party.map((ticket) => (
                            <ScannerCompanion
                              key={ticket.id}
                              name={ticket.holderName}
                              note={ticket.broughtBy ? undefined : "invited them"}
                              inside={Boolean(ticket.redeemedAt)}
                              disabled={busy || bulkBusy}
                              onLetIn={() => void letIn([ticket.id])}
                              onUndo={
                                justIn.includes(ticket.id)
                                  ? () => void undo(ticket.id, false)
                                  : undefined
                              }
                            />
                          ))}
                        </ul>
                        {outside.length > 1 && (
                          <button
                            type="button"
                            disabled={busy || bulkBusy}
                            onClick={() => void letIn(outside.map((ticket) => ticket.id))}
                            className="mt-2 min-h-12 w-full rounded-lg bg-foreground px-4 text-xs font-bold text-[var(--scanner-result-colour)] disabled:opacity-50"
                          >
                            let them all in
                          </button>
                        )}
                      </div>
                    )}
                    {verdict.kind === "already" &&
                      verdict.override && (
                        // Keyed so another ticket starts again, while a repeat read of this one does not.
                        <OverrideCheckIn
                          key={verdict.override.ticketId}
                          busy={busy || bulkBusy}
                          onConfirm={() => void handleScan(verdict.override!.raw, true, true)}
                        />
                      )}
                  </ScannerResult>
                ))}
            </ScannerSlot>

            <form
              onSubmit={(event) => {
                event.preventDefault();
                if (adding) return void addGuest();
                const value = query.trim();
                if (parseTicketQrPayload(value) || isValidTicketId(value.toUpperCase())) {
                  choose(value);
                } else if (matches.length === 1) {
                  choose(matches[0].id);
                }
              }}
              className="mt-4"
            >
              <ScannerSearch
                id="door-search"
                value={query}
                onChange={(value) => {
                  setQuery(value);
                  setAddNotice("");
                }}
                label={adding ? "New guest's name" : undefined}
                action={
                  !canAdd ? null : adding && query.trim() ? (
                    <button
                      key="add"
                      type="submit"
                      disabled={busy}
                      className="bg-foreground !text-background"
                    >
                      {permissions.addGuests ? "add" : "ask"}
                    </button>
                  ) : (
                    <button
                      key="mode"
                      type="button"
                      aria-label={adding ? "stop adding" : "add a guest"}
                      onClick={(event) => {
                        setAdding(!adding);
                        event.currentTarget.parentElement?.querySelector("input")?.focus();
                      }}
                    >
                      <span aria-hidden="true" className="text-xl leading-none">
                        {adding ? "×" : "+"}
                      </span>
                    </button>
                  )
                }
              />
            </form>

            {addNotice && (
              <p role="status" className="mt-2 font-mono text-xs text-foreground">
                {addNotice}
              </p>
            )}

            {scannerToken && (canAdd || permissions.approveRequests) && (
              <GuestRequests
                token={scannerToken}
                permissions={permissions}
                requests={guestRequests}
                onRequestsChanged={setGuestRequests}
                onGuestAdded={() => {
                  lastRefreshRef.current = 0;
                  void refresh();
                }}
              />
            )}

            {searching && !adding && matches.length === 0 && (
              <p className="mt-3 font-mono text-xs theme-muted">
                Nobody by that name or code.
                {canAdd ? ` Tap + to ${permissions.addGuests ? "add" : "ask for"} them.` : ""}
              </p>
            )}

            {listed.length > 0 && (
              <section aria-label={searching ? "Matching guests" : "Guest list"}>
                <ScannerMatches>
                  {listed.map((ticket) => (
                    <li key={ticket.id} className="border-b theme-border last:border-b-0">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => choose(ticket.id)}
                        className="flex min-h-16 w-full items-center justify-between gap-4 px-4 py-3 text-left transition-colors hover:bg-[var(--stone-100)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--prose-hashtag)] disabled:opacity-50"
                      >
                        <span className="min-w-0">
                          <span className="block truncate font-mono text-sm text-foreground">
                            {ticket.holderName}
                            {ticket.isPlusOne && !ticket.broughtBy && (
                              <span className="theme-muted"> +1</span>
                            )}
                          </span>
                          <span className="block font-mono text-micro theme-muted">
                            {[
                              codeOf(ticket),
                              ticket.broughtBy
                                ? `with ${nameOf(ticket.broughtBy) ?? "another guest"}`
                                : typeOf(ticket),
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                          </span>
                        </span>
                        <span className="shrink-0 font-mono text-xs text-foreground">
                          {ticket.redeemedAt ? `${clockTime(ticket.redeemedAt)} ✓` : "let in →"}
                        </span>
                      </button>
                    </li>
                  ))}
                </ScannerMatches>
                {!searching && everyone.length > LIST_FIRST && (
                  <button
                    type="button"
                    onClick={() => setShowEveryone((current) => !current)}
                    className="min-h-11 w-full font-mono text-xs theme-muted hover:text-foreground"
                  >
                    {showEveryone ? "show fewer" : `show all ${everyone.length}`}
                  </button>
                )}
              </section>
            )}
          </>
        )}
      </main>
    </div>
  );
}
