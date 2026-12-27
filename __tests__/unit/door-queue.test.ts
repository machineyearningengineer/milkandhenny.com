import { describe, it, expect } from "vitest";

/**
 * Unit tests for the offline door reducer.
 *
 * This is the code path that runs when the venue wifi drops and there is a
 * queue outside, so the properties are asserted directly rather than left to
 * a manual test on the night.
 */

import {
  EMPTY_DOOR_STATE,
  applyManifest,
  clearSynced,
  lateProblem,
  mergeRefreshedTickets,
  pendingCount,
  recordOfflineScan,
  restoreDoorOfflineState,
  type DoorOfflineState,
} from "@/features/tickets/door-queue";

const HASH_A = "aaaaaaaaaaaaaaaaaaaaaaaa";
const HASH_B = "bbbbbbbbbbbbbbbbbbbbbbbb";
const HASH_UNKNOWN = "cccccccccccccccccccccccc";
const NOW = "2026-09-12T20:00:00.000Z";

function stateWith(manifest: string[]): DoorOfflineState {
  return applyManifest(EMPTY_DOOR_STATE, manifest);
}

describe("offline scanning", () => {
  it("admits a ticket present on the manifest", () => {
    const outcome = recordOfflineScan(stateWith([HASH_A]), {
      ticketId: "TICKET0000000001",
      ticketHash: HASH_A,
      scannedAt: NOW,
    });

    expect(outcome.result).toBe("admitted-offline");
    expect(pendingCount(outcome.state)).toBe(1);
    expect(outcome.state.queue[0]).toEqual({ ticketId: "TICKET0000000001", scannedAt: NOW });
  });

  it("refuses a ticket absent from the manifest rather than waving it through", () => {
    const outcome = recordOfflineScan(stateWith([HASH_A]), {
      ticketId: "TICKET0000000002",
      ticketHash: HASH_UNKNOWN,
      scannedAt: NOW,
    });

    expect(outcome.result).toBe("not-on-manifest");
    expect(pendingCount(outcome.state)).toBe(0);
  });

  it("admits the same ticket only once while offline", () => {
    const first = recordOfflineScan(stateWith([HASH_A]), {
      ticketId: "TICKET0000000001",
      ticketHash: HASH_A,
      scannedAt: NOW,
    });
    const second = recordOfflineScan(first.state, {
      ticketId: "TICKET0000000001",
      ticketHash: HASH_A,
      scannedAt: "2026-09-12T21:00:00.000Z",
    });

    expect(second.result).toBe("already-redeemed-offline");
    // Reports the original admission time, not the re-scan.
    if (second.result === "already-redeemed-offline") expect(second.scannedAt).toBe(NOW);
    expect(pendingCount(second.state)).toBe(1);
  });

  it("keeps separate tickets independent", () => {
    const first = recordOfflineScan(stateWith([HASH_A, HASH_B]), {
      ticketId: "TICKET0000000001",
      ticketHash: HASH_A,
      scannedAt: NOW,
    });
    const second = recordOfflineScan(first.state, {
      ticketId: "TICKET0000000002",
      ticketHash: HASH_B,
      scannedAt: NOW,
    });

    expect(second.result).toBe("admitted-offline");
    expect(pendingCount(second.state)).toBe(2);
  });

  it("does not mutate the state it was given", () => {
    const initial = stateWith([HASH_A]);
    recordOfflineScan(initial, {
      ticketId: "TICKET0000000001",
      ticketHash: HASH_A,
      scannedAt: NOW,
    });
    expect(pendingCount(initial)).toBe(0);
    expect(initial.admitted).toHaveLength(0);
  });
});

describe("guests the server says are already inside", () => {
  const scan = { ticketId: "TICKET0000000001", ticketHash: HASH_A, scannedAt: NOW };
  const EARLIER = "2026-09-12T19:30:00.000Z";

  it("reports the known check-in time and leaves the queue alone", () => {
    const outcome = recordOfflineScan(stateWith([HASH_A]), { ...scan, redeemedAt: EARLIER });

    expect(outcome).toMatchObject({
      result: "already-redeemed-offline",
      scannedAt: EARLIER,
      canOverride: true,
    });
    expect(pendingCount(outcome.state)).toBe(0);
  });

  it("queues one admission when staff override it", () => {
    const outcome = recordOfflineScan(stateWith([HASH_A]), {
      ...scan,
      redeemedAt: EARLIER,
      override: true,
    });
    expect(outcome.result).toBe("admitted-offline");
    expect(outcome.state.queue).toEqual([{ ticketId: "TICKET0000000001", scannedAt: NOW }]);

    const again = recordOfflineScan(outcome.state, { ...scan, redeemedAt: NOW, override: true });
    expect(again).toMatchObject({ result: "already-redeemed-offline", canOverride: false });
    expect(pendingCount(again.state)).toBe(1);
  });

  it("can override a synced admission without listing it twice, and gives no made-up time", () => {
    const admitted = recordOfflineScan(stateWith([HASH_A]), scan).state;
    const synced = clearSynced(admitted, ["TICKET0000000001"]);

    const rescan = recordOfflineScan(synced, scan);
    expect(rescan).toMatchObject({ result: "already-redeemed-offline", canOverride: true });
    if (rescan.result === "already-redeemed-offline") expect(rescan.scannedAt).toBeUndefined();

    const override = recordOfflineScan(synced, { ...scan, override: true });
    expect(override.result).toBe("admitted-offline");
    expect(override.state.admitted).toEqual([HASH_A]);
    expect(pendingCount(override.state)).toBe(1);
  });

  it("does not let an override admit a ticket missing from the manifest", () => {
    const outcome = recordOfflineScan(stateWith([HASH_B]), { ...scan, override: true });
    expect(outcome.result).toBe("not-on-manifest");
  });
});

describe("refreshing the guest list", () => {
  const confirmed = new Map([["a", { redeemedAt: NOW, confirmedAt: 1_000 }]]);

  it("keeps a check-in confirmed while the list was loading", () => {
    expect(mergeRefreshedTickets([{ id: "a" }, { id: "b" }], confirmed, 900)).toEqual([
      { id: "a", redeemedAt: NOW },
      { id: "b" },
    ]);
  });

  it("clears a check-in the server no longer has", () => {
    expect(mergeRefreshedTickets([{ id: "a" }], confirmed, 1_001)).toEqual([{ id: "a" }]);
  });

  it("prefers the server's check-in time", () => {
    const server = { id: "a", redeemedAt: "2026-09-12T19:59:59.000Z" };
    expect(mergeRefreshedTickets([server], confirmed, 900)).toEqual([server]);
  });
});

describe("syncing", () => {
  it("clears only the entries the server accepted", () => {
    let state = stateWith([HASH_A, HASH_B]);
    state = recordOfflineScan(state, {
      ticketId: "TICKET0000000001",
      ticketHash: HASH_A,
      scannedAt: NOW,
    }).state;
    state = recordOfflineScan(state, {
      ticketId: "TICKET0000000002",
      ticketHash: HASH_B,
      scannedAt: NOW,
    }).state;

    const synced = clearSynced(state, ["TICKET0000000001"]);
    expect(pendingCount(synced)).toBe(1);
    expect(synced.queue[0].ticketId).toBe("TICKET0000000002");
  });

  it("is a no-op when nothing matches", () => {
    const state = recordOfflineScan(stateWith([HASH_A]), {
      ticketId: "TICKET0000000001",
      ticketHash: HASH_A,
      scannedAt: NOW,
    }).state;

    expect(pendingCount(clearSynced(state, ["TICKET0000009999"]))).toBe(1);
  });
});

describe("reload recovery", () => {
  it("restores queued admissions against the fresh server manifest", () => {
    const restored = restoreDoorOfflineState([HASH_A, HASH_B], {
      admitted: [HASH_A],
      queue: [{ ticketId: "0123456789ABCDEF", scannedAt: NOW }],
    });

    expect(restored).toEqual({
      manifest: [HASH_A, HASH_B],
      admitted: [HASH_A],
      queue: [{ ticketId: "0123456789ABCDEF", scannedAt: NOW }],
    });
    expect(
      recordOfflineScan(restored, {
        ticketId: "0123456789ABCDEF",
        ticketHash: HASH_A,
        scannedAt: "2026-09-12T21:00:00.000Z",
      }).result,
    ).toBe("already-redeemed-offline");
  });

  it("drops malformed or duplicated session data", () => {
    const restored = restoreDoorOfflineState([HASH_A], {
      admitted: [HASH_A, "not-a-hash", HASH_A],
      queue: [
        { ticketId: "0123456789ABCDEF", scannedAt: NOW },
        { ticketId: "0123456789ABCDEF", scannedAt: NOW },
        { ticketId: "not-a-ticket", scannedAt: NOW },
        { ticketId: "0123456789ABCDEG", scannedAt: "not-a-date" },
      ],
    });

    expect(restored.admitted).toEqual([HASH_A]);
    expect(restored.queue).toEqual([{ ticketId: "0123456789ABCDEF", scannedAt: NOW }]);
  });
});

describe("manifest refresh", () => {
  it("remembers offline admissions even if the new manifest drops them", () => {
    const admitted = recordOfflineScan(stateWith([HASH_A]), {
      ticketId: "TICKET0000000001",
      ticketHash: HASH_A,
      scannedAt: NOW,
    }).state;

    // The refreshed manifest no longer lists that ticket — but the person is
    // already inside, so a re-scan must not admit them a second time.
    const refreshed = applyManifest(admitted, [HASH_B]);
    expect(refreshed.admitted).toContain(HASH_A);
    expect(pendingCount(refreshed)).toBe(1);

    const rescan = recordOfflineScan(refreshed, {
      ticketId: "TICKET0000000001",
      ticketHash: HASH_A,
      scannedAt: NOW,
    });
    expect(rescan.result).toBe("not-on-manifest");
  });

  it("picks up newly issued tickets", () => {
    const refreshed = applyManifest(stateWith([HASH_A]), [HASH_A, HASH_B]);
    const outcome = recordOfflineScan(refreshed, {
      ticketId: "TICKET0000000002",
      ticketHash: HASH_B,
      scannedAt: NOW,
    });
    expect(outcome.result).toBe("admitted-offline");
  });
});

describe("a check-in refused after signal came back", () => {
  const entry = { ticketId: "TICKET0000000001", ticketHash: HASH_A, scannedAt: NOW };
  const ticket = { holderName: "Ada" };
  const minutesBefore = (minutes: number) =>
    new Date(Date.parse(NOW) - minutes * 60_000).toISOString();

  it("names somebody who was already in", () => {
    const answer = { result: "already-redeemed", ticket, redeemedAt: minutesBefore(5) };
    expect(lateProblem(entry, answer)).toBe("Ada was already in");
  });

  it("stays quiet when the same check-in was only sent twice", () => {
    const answer = { result: "already-redeemed", ticket, redeemedAt: NOW };
    expect(lateProblem(entry, answer)).toBeNull();
    expect(lateProblem(entry, { result: "admitted", ticket })).toBeNull();
  });

  it("says when the ticket was cancelled or unknown", () => {
    expect(lateProblem(entry, { result: "void", ticket })).toBe("Ada's ticket had been cancelled");
    expect(lateProblem(entry, { result: "not-found" })).toBe(
      "Ticket ending 0001's ticket isn't valid",
    );
  });
});
