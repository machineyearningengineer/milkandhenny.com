"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { CameraFeed } from "./CameraFeed";
import { ScannerHeader, ScannerMatches, ScannerResult, ScannerSearch } from "./ScannerChrome";
import { getDoorDataFn, redeemTicketFn } from "../tickets.functions";
import { useVisibilityReconciler } from "@/hooks/useVisibilityReconciler";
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
  pendingCount,
  recordOfflineScan,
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
    const stored = sessionStorage.getItem(doorShiftStorageKey(eventSlug));
    return stored ? JSON.parse(stored) : null;
  } catch {
    return null;
  }
}

/** How long the second tap of an override stays available. */
const OVERRIDE_CONFIRM_MS = 5_000;
/** A second tap sooner than this is a double tap, not an answer. */
const DOUBLE_TAP_MS = 500;

const clockTime = (iso: string) =>
  new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

type Verdict =
  | { kind: "idle" }
  | { kind: "admitted"; name: string; detail: string }
  | { kind: "already"; name: string; detail: string; override?: { raw: string; ticketId: string } }
  | { kind: "rejected"; title: string; detail: string }
  | { kind: "queued"; name: string; detail: string }
  | { kind: "partial"; name: string; detail: string };

type ScanResult = "admitted" | "queued" | "already" | "rejected";

type PendingGroup = {
  raw: string;
  anchor: DoorTicketView;
  tickets: DoorTicketView[];
  selectedIds: string[];
};

/**
 * "(+) add guest" for shared-link doors.
 *
 * A scanner raises a request and quietly tracks it — amber count, tap to
 * see or withdraw. A manager adds instantly and decides everyone else's
 * requests from the same panel.
 */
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
  const canAdd = permissions.addGuests;
  const canApprove = permissions.approveRequests;
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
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

  const submit = async () => {
    if (!name.trim()) return;
    setBusy(true);
    setNotice(null);
    try {
      const result = await guestSubmitFn({ data: { token, name: name.trim() } });
      if (!result.authorised) {
        setNotice("This link is no longer active.");
        return;
      }
      if (!result.ok) {
        setNotice(result.error);
        return;
      }
      setName("");
      if (result.mode === "added") {
        setNotice(`${result.holderName} is on the list.`);
        onGuestAdded();
      } else {
        setNotice("Sent — the organiser will approve it.");
      }
      await refresh();
    } catch {
      setNotice("No signal — try again in a moment.");
    } finally {
      setBusy(false);
    }
  };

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
    <div className="mt-3">
      <div className="flex items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => setOpen((current) => !current)}
          aria-expanded={open}
          className="inline-flex min-h-11 items-center font-mono text-micro theme-muted hover:text-foreground transition-colors"
        >
          + add guest
        </button>
        {pending.length > 0 && (
          <button
            type="button"
            onClick={() => setOpen(true)}
            className="inline-flex min-h-11 items-center font-mono text-micro text-[var(--things-amber)]"
          >
            {canApprove ? `${pending.length} to approve` : `${pending.length} pending`}
          </button>
        )}
      </div>

      {open && (
        <div className="mt-2 rounded-2xl border theme-border p-3">
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
            className="flex gap-2"
          >
            <label htmlFor="guest-name" className="sr-only">
              Guest name
            </label>
            <input
              id="guest-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              autoComplete="off"
              placeholder="guest's name"
              className="min-h-11 min-w-0 flex-1 rounded-lg border theme-border-strong bg-transparent px-3 font-mono text-sm text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--prose-hashtag)]"
            />
            <button
              type="submit"
              disabled={busy || !name.trim()}
              className="min-h-11 shrink-0 rounded-lg bg-foreground px-3 font-mono text-micro text-background disabled:opacity-50"
            >
              {canAdd ? "add" : "request"}
            </button>
          </form>
          {notice && <p className="mt-2 font-mono text-micro theme-muted">{notice}</p>}

          {pending.length > 0 && (
            <ul className="mt-3 divide-y theme-border border-t theme-border">
              {pending.map((request) => (
                <li key={request.id} className="flex items-center justify-between gap-3 py-2">
                  <div className="min-w-0">
                    <p className="truncate font-mono text-xs text-foreground">{request.name}</p>
                    <p className="font-mono text-micro theme-muted">
                      {canApprove ? `asked by ${request.requestedBy}` : "waiting"}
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
        </div>
      )}
    </div>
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

export function DoorScanner({
  eventSlug,
  eventTitle,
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
  initialManifest: string[];
  initialTickets: (DoorTicketView & { issuedAt: string })[];
  initialSummary: { total: number; redeemed: number };
  /** Revocable scanner-link credential for this device. */
  scannerToken?: string;
  scannerRole?: ScannerRole;
  scannerPermissions?: ScannerPermissionSet;
  initialRequests?: GuestRequestRecord[];
}) {
  const permissions = scannerPermissions ?? ROLE_DEFAULT_PERMISSIONS[scannerRole];
  const [offline, setOffline] = useState<DoorOfflineState>(() =>
    restoreDoorOfflineState(initialManifest, readStoredDoorShift(eventSlug)),
  );
  const [tickets, setTickets] = useState(initialTickets);
  const [summary, setSummary] = useState(initialSummary);
  const [verdict, setVerdict] = useState<Verdict>({ kind: "idle" });
  const [online, setOnline] = useState(true);
  const [query, setQuery] = useState("");
  const [cameraOpen, setCameraOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [pendingGroup, setPendingGroup] = useState<PendingGroup | null>(null);
  const [showOccupancy, setShowOccupancy] = useState(false);
  const [guestRequests, setGuestRequests] = useState<GuestRequestRecord[]>(initialRequests);

  const lastScanRef = useRef<{ value: string; at: number } | null>(null);
  const lastRefreshRef = useRef(0);
  const appliedRefreshRef = useRef(0);
  const offlineRef = useRef(offline);
  const confirmedRef = useRef(new Map<string, ConfirmedCheckIn>());

  /** Change both together: back-to-back scans read the ref before React has rendered. */
  const changeOffline = useCallback((change: (state: DoorOfflineState) => DoorOfflineState) => {
    offlineRef.current = change(offlineRef.current);
    setOffline(offlineRef.current);
  }, []);

  useEffect(() => {
    try {
      sessionStorage.setItem(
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
        if (!isCurrent() || !data.authorised) return;
        if (navigator.onLine) setOnline(true);
        // Lists can arrive out of order on a slow connection; an older one has nothing to add.
        if (now < appliedRefreshRef.current) return;
        appliedRefreshRef.current = now;
        changeOffline((state) => applyManifest(state, data.manifestHashes));
        setTickets(mergeRefreshedTickets(data.tickets, confirmedRef.current, now));
        setSummary(data.summary);
      } catch {
        // A failed refresh is survivable: the cached manifest still works.
      }
    },
    [changeOffline, eventSlug, scannerToken],
  );

  useVisibilityReconciler({
    enabled: true,
    intervalMs: REFRESH_INTERVAL_MS,
    identity: `door:${eventSlug}:${scannerToken}`,
    minimumGapMs: MIN_REFRESH_GAP_MS,
    reconcile: refresh,
  });

  /** Replay anything admitted while offline, once the signal returns. */
  const syncQueue = useCallback(async () => {
    const queue = offlineRef.current.queue;
    if (queue.length === 0 || !navigator.onLine) return;

    let synced = false;
    for (const entry of queue) {
      try {
        const result = await redeemTicketFn({
          data: {
            scanned: entry.ticketId,
            eventSlug,
            redeemedBy: "door-offline",
            offline: true,
            scannerToken,
          },
        });
        if (!result.authorised) break;
        if ("unavailable" in result) {
          setOnline(false);
          break;
        }
        // One at a time, so a guest already sent does not wait on the rest of the queue.
        changeOffline((state) => clearSynced(state, [entry.ticketId]));
        synced = true;
      } catch {
        // Leave it queued; the next reconnect retries.
        setOnline(false);
        break;
      }
    }

    if (synced) {
      lastRefreshRef.current = 0;
      void refresh();
    }
  }, [changeOffline, eventSlug, refresh, scannerToken]);

  useEffect(() => {
    if (online) void syncQueue();
  }, [online, syncQueue]);

  const handleScan = useCallback(
    async (raw: string, bypassGroup = false, override = false): Promise<ScanResult> => {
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
        setVerdict({ kind: "rejected", title: "Not a ticket", detail: "That code isn't ours." });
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
          setVerdict({ kind: "idle" });
          return "rejected";
        }
      }

      setBusy(true);
      try {
        if (navigator.onLine && !queuedHere) {
          try {
            const result = await redeemTicketFn({
              data: { scanned: raw, eventSlug, redeemedBy: "door", scannerToken },
            });

            if (!result.authorised) {
              setVerdict({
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
                  setVerdict({
                    kind: "admitted",
                    name: outcome.ticket.holderName,
                    detail: outcome.ticket.ticketTypeName,
                  });
                  setSummary((prev) => ({ ...prev, redeemed: prev.redeemed + 1 }));
                  confirmCheckedIn(new Date().toISOString());
                  break;
                case "already-redeemed":
                  setVerdict({
                    kind: "already",
                    name: outcome.ticket.holderName,
                    detail: `Already scanned in at ${clockTime(outcome.redeemedAt)}`,
                  });
                  confirmCheckedIn(outcome.redeemedAt);
                  break;
                case "wrong-event":
                  setVerdict({
                    kind: "rejected",
                    title: "Wrong event",
                    detail: "That ticket is for a different night.",
                  });
                  break;
                case "void":
                  setVerdict({
                    kind: "rejected",
                    title: "Not valid",
                    detail: "This ticket was cancelled or refunded.",
                  });
                  break;
                default:
                  setVerdict({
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
          setVerdict({
            kind: "queued",
            name: known?.holderName ?? ticketId,
            detail: "Let them in — will sync when back online.",
          });
          return "queued";
        } else if (outcome.result === "already-redeemed-offline") {
          setVerdict({
            kind: "already",
            name: known?.holderName ?? ticketId,
            detail: outcome.scannedAt
              ? `Already scanned in at ${clockTime(outcome.scannedAt)}`
              : "Already scanned on this device.",
            override: outcome.canOverride ? { raw, ticketId } : undefined,
          });
          return "already";
        } else {
          setVerdict({
            kind: "rejected",
            title: "Not on the list",
            detail: "This ticket isn't in the downloaded list.",
          });
          return "rejected";
        }
      } finally {
        setBusy(false);
      }
    },
    [changeOffline, eventSlug, tickets, scannerToken],
  );

  const admitPendingGroup = useCallback(async () => {
    const group = pendingGroup;
    if (!group) return;

    setPendingGroup(null);
    setBulkBusy(true);
    let admitted = 0;
    let queued = 0;
    const inside: string[] = [];
    const refused: string[] = [];
    const selected = group.tickets.filter((entry) => group.selectedIds.includes(entry.id));
    try {
      for (const ticket of selected) {
        const result = await handleScan(ticket.id, true);
        if (result === "admitted") admitted += 1;
        if (result === "queued") queued += 1;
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
          queued > 0 && "The rest will sync when back online.",
        ]
          .filter(Boolean)
          .join(" "),
      });
    } else if (accepted > 0) {
      setVerdict({
        kind: queued > 0 ? "queued" : "admitted",
        name: `${accepted} guest${accepted === 1 ? "" : "s"}`,
        detail:
          queued > 0
            ? "Group checked in — will sync when back online."
            : `Group checked in · ${group.anchor.ticketTypeName}`,
      });
    }
  }, [handleScan, pendingGroup]);

  const matches = useMemo(() => searchDoorTickets(tickets, query), [query, tickets]);

  const occupancy = useMemo(() => {
    const live = tickets.filter((ticket) => ticket.status === "valid");
    const inside = live
      .filter((ticket) => ticket.redeemedAt)
      .sort((a, b) => (b.redeemedAt ?? "").localeCompare(a.redeemedAt ?? ""));
    const expected = live
      .filter((ticket) => !ticket.redeemedAt)
      .sort((a, b) => a.holderName.localeCompare(b.holderName));
    // Per-order tallies, so "how many of their lot are in?" reads at a glance.
    const orders = new Map<string, { inside: number; total: number }>();
    for (const ticket of live) {
      const entry = orders.get(ticket.orderId) ?? { inside: 0, total: 0 };
      entry.total += 1;
      if (ticket.redeemedAt) entry.inside += 1;
      orders.set(ticket.orderId, entry);
    }
    return { inside, expected, orders };
  }, [tickets]);

  const [occupancyQuery, setOccupancyQuery] = useState("");
  const occupancyFilter = occupancyQuery.trim().toLowerCase();
  const filterTickets = (list: (DoorTicketView & { issuedAt: string })[]) =>
    occupancyFilter
      ? list.filter((ticket) => ticket.holderName.toLowerCase().includes(occupancyFilter))
      : list;
  const groupChip = (ticket: DoorTicketView) => {
    const stats = occupancy.orders.get(ticket.orderId);
    return stats && stats.total > 1 ? `${stats.inside}/${stats.total} of group in` : null;
  };

  const pending = pendingCount(offline);

  return (
    <div className="min-h-dvh bg-background">
      <main id="main" className="mx-auto max-w-lg px-5 pb-16 pt-6 sm:px-6 sm:pt-10">
        <ScannerHeader
          mode="entry"
          title="Guest entry"
          eventTitle={eventTitle}
          status={
            <>
              <span className="block text-lg leading-none">
                {summary.redeemed}/{summary.total}
              </span>
              <span className="mt-1 block text-micro theme-muted">inside</span>
            </>
          }
          action={
            <button
              type="button"
              onClick={() => setShowOccupancy((current) => !current)}
              aria-expanded={showOccupancy}
              className="inline-flex min-h-11 items-center rounded-full border theme-border px-3 font-mono text-micro text-foreground transition-opacity hover:opacity-70"
            >
              guest list {showOccupancy ? "↑" : "↓"}
            </button>
          }
        />

        {showOccupancy && (
          <section aria-label="Who is inside" className="mt-3 rounded-2xl border theme-border p-4">
            <div className="grid grid-cols-3 gap-2 text-center">
              <div>
                <p className="font-mono text-xl text-foreground">{occupancy.inside.length}</p>
                <p className="font-mono text-micro theme-muted">inside</p>
              </div>
              <div>
                <p className="font-mono text-xl text-foreground">{occupancy.expected.length}</p>
                <p className="font-mono text-micro theme-muted">still to come</p>
              </div>
              <div>
                <p className="font-mono text-xl text-foreground">{summary.total}</p>
                <p className="font-mono text-micro theme-muted">expected</p>
              </div>
            </div>

            <label htmlFor="occupancy-filter" className="sr-only">
              Filter by name
            </label>
            <input
              id="occupancy-filter"
              type="search"
              value={occupancyQuery}
              onChange={(event) => setOccupancyQuery(event.target.value)}
              placeholder="filter by name…"
              className="mt-3 min-h-11 w-full rounded-lg border theme-border bg-transparent px-3 font-mono text-sm text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--prose-hashtag)]"
            />

            {(() => {
              const insideRows = filterTickets(occupancy.inside);
              const expectedRows = filterTickets(occupancy.expected);
              if (insideRows.length === 0 && expectedRows.length === 0) {
                return (
                  <p className="mt-3 font-mono text-micro theme-faint">nobody matches that name</p>
                );
              }
              return (
                <>
                  {insideRows.length > 0 && (
                    <>
                      <p className="mt-4 font-mono text-micro theme-muted tracking-wide">
                        inside · latest first
                      </p>
                      <ul className="mt-1 max-h-40 overflow-y-auto">
                        {insideRows.map((ticket) => (
                          <li
                            key={ticket.id}
                            className="flex items-baseline justify-between gap-3 py-1 font-mono text-xs"
                          >
                            <span className="min-w-0 truncate text-foreground">
                              {ticket.holderName}
                              {groupChip(ticket) && (
                                <span className="ml-2 theme-muted">· {groupChip(ticket)}</span>
                              )}
                            </span>
                            <span className="shrink-0 theme-muted">
                              {ticket.redeemedAt
                                ? new Date(ticket.redeemedAt).toLocaleTimeString("en-GB", {
                                    hour: "2-digit",
                                    minute: "2-digit",
                                  })
                                : ""}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </>
                  )}

                  {expectedRows.length > 0 && (
                    <>
                      <p className="mt-4 font-mono text-micro theme-muted tracking-wide">
                        still to come
                      </p>
                      <ul className="mt-1 max-h-40 overflow-y-auto">
                        {expectedRows.map((ticket) => (
                          <li
                            key={ticket.id}
                            className="truncate py-1 font-mono text-xs theme-muted"
                          >
                            {ticket.holderName}
                            {groupChip(ticket) && <span> · {groupChip(ticket)}</span>}
                          </li>
                        ))}
                      </ul>
                    </>
                  )}
                </>
              );
            })()}
          </section>
        )}

        {(!online || pending > 0) && (
          <p className="mt-3 rounded-lg border theme-border-strong px-3 py-2 font-mono text-micro text-foreground">
            {online
              ? `syncing ${pending} offline scan${pending === 1 ? "" : "s"}…`
              : `offline — scanning against the downloaded list${pending > 0 ? `, ${pending} queued` : ""}`}
          </p>
        )}

        {pendingGroup && (
          <section
            aria-labelledby="door-group-title"
            className="mt-4 rounded-2xl border theme-border-strong p-4"
          >
            <p id="door-group-title" className="font-serif text-xl text-foreground">
              {pendingGroup.tickets.length} people on this order
            </p>
            <p className="mt-1 font-mono text-micro theme-muted">
              The scanned ticket is selected. Tap anyone else arriving with them.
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
            <form
              onSubmit={(event) => {
                event.preventDefault();
                const value = query.trim();
                if (parseTicketQrPayload(value) || isValidTicketId(value.toUpperCase())) {
                  void handleScan(value);
                  setQuery("");
                } else if (matches.length === 1) {
                  void handleScan(matches[0].id);
                  setQuery("");
                }
              }}
              className="mt-6"
            >
              <ScannerSearch
                id="door-search"
                value={query}
                onChange={setQuery}
                cameraOpen={cameraOpen}
                onCameraToggle={() => setCameraOpen((current) => !current)}
              />
            </form>

            {cameraOpen && (
              <div id="door-search-camera" className="mt-4">
                <CameraFeed onCode={(raw) => void handleScan(raw)} paused={busy || bulkBusy} />
              </div>
            )}

            {verdict.kind !== "idle" &&
              (verdict.kind === "rejected" ? (
                <ScannerResult
                  tone="danger"
                  label="could not check in"
                  title={verdict.title}
                  detail={verdict.detail}
                />
              ) : (
                <ScannerResult
                  tone={verdict.kind === "admitted" ? "positive" : "attention"}
                  label={
                    verdict.kind === "admitted"
                      ? "checked in"
                      : verdict.kind === "queued"
                        ? "saved offline"
                        : verdict.kind === "partial"
                          ? "not everyone checked in"
                          : "already checked in"
                  }
                  title={verdict.name}
                  detail={verdict.detail}
                >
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

            {matches.length > 0 && (
              <section className="mt-4" aria-label="Matching guests">
                <ScannerMatches>
                  {matches.map((ticket) => (
                    <li key={ticket.id} className="border-b theme-border last:border-b-0">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          setQuery("");
                          void handleScan(ticket.id);
                        }}
                        className="flex min-h-16 w-full items-center justify-between gap-4 px-4 py-3 text-left transition-colors hover:bg-[var(--stone-100)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--prose-hashtag)] disabled:opacity-50"
                      >
                        <span className="min-w-0">
                          <span className="block truncate font-mono text-sm text-foreground">
                            {ticket.holderName}
                            {ticket.isPlusOne && <span className="theme-muted"> +1</span>}
                          </span>
                          <span className="block font-mono text-micro theme-muted">
                            {ticket.ticketTypeName}
                            {ticket.redeemedAt ? " · already inside" : ""}
                          </span>
                        </span>
                        <span className="shrink-0 font-mono text-xs text-foreground">
                          {ticket.redeemedAt ? "check →" : "let in →"}
                        </span>
                      </button>
                    </li>
                  ))}
                </ScannerMatches>
              </section>
            )}
          </>
        )}

        {scannerToken && (permissions.addGuests || permissions.requestGuests) && (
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
      </main>
    </div>
  );
}
