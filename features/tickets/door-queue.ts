/**
 * Offline door state.
 *
 * Pure reducer so the behaviour that matters at a door — admit once, reject
 * anything not on the manifest, replay cleanly when the signal comes back —
 * is testable without a browser or a camera.
 *
 * The manifest holds truncated hashes rather than ticket ids, so a device
 * left in a taxi cannot be turned into a ticket forgery kit.
 */

export type QueuedRedemption = {
  ticketId: string;
  scannedAt: string;
};

export type DoorOfflineState = {
  /** Truncated SHA-256 hashes of valid ticket ids, from the server. */
  manifest: readonly string[];
  /** Hashes admitted on this device while offline. */
  admitted: readonly string[];
  /** Redemptions awaiting sync, oldest first. */
  queue: readonly QueuedRedemption[];
};

export type OfflineScanOutcome =
  | { result: "admitted-offline"; state: DoorOfflineState }
  | {
      result: "already-redeemed-offline";
      state: DoorOfflineState;
      /** Missing when this device admitted the ticket but no longer holds the time. */
      scannedAt?: string;
      /** False while the check-in is still waiting to be sent from this device. */
      canOverride: boolean;
    }
  | { result: "not-on-manifest"; state: DoorOfflineState };

export const EMPTY_DOOR_STATE: DoorOfflineState = { manifest: [], admitted: [], queue: [] };

const MANIFEST_HASH_PATTERN = /^[a-f0-9]{24}$/;
const TICKET_REFERENCE_PATTERN = /^[0-9A-HJKMNP-TV-Z]{16}$/;
const MAX_OFFLINE_ADMISSIONS = 5_000;

/**
 * Restore the reload-safe part of a door shift. The manifest always comes from the current server
 * response; only admissions and unsynced work are trusted from this phone's storage.
 */
export function restoreDoorOfflineState(
  manifest: readonly string[],
  stored: unknown,
): DoorOfflineState {
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) {
    return { ...EMPTY_DOOR_STATE, manifest };
  }
  const value = stored as { admitted?: unknown; queue?: unknown };
  const admitted = Array.isArray(value.admitted)
    ? [
        ...new Set(
          value.admitted
            .filter(
              (entry): entry is string =>
                typeof entry === "string" && MANIFEST_HASH_PATTERN.test(entry),
            )
            .slice(-MAX_OFFLINE_ADMISSIONS),
        ),
      ]
    : [];
  const queue: QueuedRedemption[] = [];
  const queued = new Set<string>();
  if (Array.isArray(value.queue)) {
    for (const entry of value.queue.slice(-MAX_OFFLINE_ADMISSIONS)) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      const candidate = entry as { ticketId?: unknown; scannedAt?: unknown };
      if (
        typeof candidate.ticketId !== "string" ||
        !TICKET_REFERENCE_PATTERN.test(candidate.ticketId) ||
        typeof candidate.scannedAt !== "string" ||
        !Number.isFinite(Date.parse(candidate.scannedAt)) ||
        queued.has(candidate.ticketId)
      )
        continue;
      queued.add(candidate.ticketId);
      queue.push({ ticketId: candidate.ticketId, scannedAt: candidate.scannedAt });
    }
  }
  return { manifest, admitted, queue };
}

/**
 * Decide an offline scan.
 *
 * A ticket whose hash is absent from the manifest is refused rather than
 * waved through: the manifest is downloaded when the door opens, so absence
 * means the ticket was not valid at that point.
 *
 * `redeemedAt` is the check-in this device last heard about from the server. It
 * may since have been undone elsewhere, so staff can override it.
 */
export function recordOfflineScan(
  state: DoorOfflineState,
  input: {
    ticketId: string;
    ticketHash: string;
    scannedAt: string;
    redeemedAt?: string;
    override?: boolean;
  },
): OfflineScanOutcome {
  if (!state.manifest.includes(input.ticketHash)) {
    return { result: "not-on-manifest", state };
  }

  const queued = state.queue.find((entry) => entry.ticketId === input.ticketId);
  const admittedHere = state.admitted.includes(input.ticketHash);
  if (queued || ((admittedHere || input.redeemedAt) && !input.override)) {
    return {
      result: "already-redeemed-offline",
      state,
      scannedAt: queued?.scannedAt ?? input.redeemedAt,
      canOverride: !queued,
    };
  }

  return {
    result: "admitted-offline",
    state: {
      manifest: state.manifest,
      admitted: admittedHere ? state.admitted : [...state.admitted, input.ticketHash],
      queue: [...state.queue, { ticketId: input.ticketId, scannedAt: input.scannedAt }],
    },
  };
}

/** Forget a check-in this device made, as if the ticket had never been scanned. */
export function undoOfflineScan(
  state: DoorOfflineState,
  ticketId: string,
  ticketHash: string,
): DoorOfflineState {
  return {
    ...state,
    admitted: state.admitted.filter((hash) => hash !== ticketHash),
    queue: state.queue.filter((entry) => entry.ticketId !== ticketId),
  };
}

/** Drop entries the server has now accepted, preserving anything still pending. */
export function clearSynced(
  state: DoorOfflineState,
  syncedTicketIds: readonly string[],
): DoorOfflineState {
  const synced = new Set(syncedTicketIds);
  return {
    ...state,
    queue: state.queue.filter((entry) => !synced.has(entry.ticketId)),
  };
}

/**
 * Replace the manifest after a refresh.
 *
 * Offline admissions are kept even if the incoming manifest no longer lists
 * them: those people are already inside, and forgetting that would let the
 * same ticket admit twice.
 */
export function applyManifest(
  state: DoorOfflineState,
  manifest: readonly string[],
): DoorOfflineState {
  return { ...state, manifest };
}

/** A check-in the server confirmed to this device, and when the answer arrived. */
export type ConfirmedCheckIn = { redeemedAt: string; confirmedAt: number };

/**
 * Take a refreshed guest list without losing check-ins confirmed while it was loading.
 *
 * On a slow connection the list can be read before a scan and arrive after it. Anything confirmed
 * before the request began is left to the server, so a check-in undone elsewhere still clears.
 */
export function mergeRefreshedTickets<T extends { id: string; redeemedAt?: string }>(
  refreshed: readonly T[],
  confirmed: ReadonlyMap<string, ConfirmedCheckIn>,
  requestedAt: number,
): T[] {
  return refreshed.map((ticket) => {
    const checkIn = confirmed.get(ticket.id);
    return !ticket.redeemedAt && checkIn && checkIn.confirmedAt >= requestedAt
      ? { ...ticket, redeemedAt: checkIn.redeemedAt }
      : ticket;
  });
}

export function pendingCount(state: DoorOfflineState): number {
  return state.queue.length;
}

/**
 * What to tell the door when a check-in made without signal is refused later. The same check-in may
 * be sent twice, so "already in" only counts when it happened well before this phone let them in.
 */
export function lateProblem(
  entry: QueuedRedemption,
  answer: { result: string; redeemedAt?: string; ticket?: { holderName: string } },
): string | null {
  const who = answer.ticket?.holderName ?? `Ticket ending ${entry.ticketId.slice(-4)}`;
  if (answer.result === "already-redeemed") {
    const earlier = Date.parse(entry.scannedAt) - Date.parse(answer.redeemedAt ?? "");
    return earlier > 60_000 ? `${who} was already in` : null;
  }
  if (answer.result === "void") return `${who}'s ticket had been cancelled`;
  if (answer.result === "invalid" || answer.result === "not-found")
    return `${who}'s ticket isn't valid`;
  return null;
}
