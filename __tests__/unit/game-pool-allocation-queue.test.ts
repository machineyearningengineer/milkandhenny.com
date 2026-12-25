import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fakes = vi.hoisted(() => ({
  contention: vi.fn(),
  transaction: vi.fn(),
}));

vi.mock("@/lib/platform/postgres-provider-context.server", () => ({
  query: vi.fn(),
  queryOne: vi.fn(),
  transaction: fakes.transaction,
}));
vi.mock("@/features/things/pool/operations.server", () => ({
  recordGamePoolAllocationContention: fakes.contention,
}));

import { withGamePoolAllocation } from "@/features/things/pool/store.server";

function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
}

describe("game-pool allocation queue", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    fakes.transaction.mockImplementation(async (use: (client: unknown) => unknown) =>
      use({ query: async () => ({ rows: [{ acquired: true }] }) }),
    );
  });
  afterEach(() => vi.useRealTimers());

  it("starts each allocation when it is the caller's turn", async () => {
    const first = gate();
    const order: string[] = [];
    const one = withGamePoolAllocation("run-turns", async () => {
      await first.opened;
      order.push("one");
    });
    const two = withGamePoolAllocation("run-turns", async () => order.push("two"));
    const elsewhere = withGamePoolAllocation("run-other", async () => order.push("elsewhere"));

    await elsewhere;
    expect(fakes.transaction).toHaveBeenCalledTimes(2);
    first.open();
    await Promise.all([one, two]);
    expect(order).toEqual(["elsewhere", "one", "two"]);
    expect(fakes.contention).toHaveBeenCalledTimes(1);
  });

  it("lets the next caller in after a failure", async () => {
    const failed = withGamePoolAllocation("run-failure", async () => {
      throw new Error("room not available");
    });
    const next = withGamePoolAllocation("run-failure", async () => "seated");

    await expect(failed).rejects.toThrow("room not available");
    await expect(next).resolves.toBe("seated");
  });

  it("gives every caller a turn when some of them fail", async () => {
    let running = 0;
    let mostRunning = 0;
    const results = await Promise.allSettled(
      Array.from({ length: 40 }, (_, index) =>
        withGamePoolAllocation("run-many", async () => {
          running += 1;
          mostRunning = Math.max(mostRunning, running);
          await Promise.resolve();
          running -= 1;
          if (index % 5 === 4) throw new Error("room not available");
        }),
      ),
    );
    expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(32);
    expect(results.filter(({ status }) => status === "rejected")).toHaveLength(8);
    expect(mostRunning).toBe(1);

    // Nobody is left in the queue, so the next caller does not wait.
    fakes.contention.mockClear();
    await expect(withGamePoolAllocation("run-many", async () => "seated")).resolves.toBe("seated");
    expect(fakes.contention).not.toHaveBeenCalled();
  });

  it("asks a caller to try again after a long wait without letting others past", async () => {
    const first = gate();
    const order: string[] = [];
    const one = withGamePoolAllocation("run-wait", async () => {
      await first.opened;
      order.push("one");
    });
    const gaveUp = expect(
      withGamePoolAllocation("run-wait", async () => order.push("two")),
    ).rejects.toThrow("Try again");
    await vi.advanceTimersByTimeAsync(5_000);
    await gaveUp;

    const three = withGamePoolAllocation("run-wait", async () => order.push("three"));
    const patient = withGamePoolAllocation("run-wait", async () => order.push("patient"), null);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(fakes.transaction).toHaveBeenCalledTimes(1);
    first.open();
    await Promise.all([one, three, patient]);
    expect(order).toEqual(["one", "three", "patient"]);
  });

  it("keeps waiting when the caller has already left their room", async () => {
    const first = gate();
    const one = withGamePoolAllocation("run-release", () => first.opened);
    const release = withGamePoolAllocation("run-release", async () => "released", null);
    await vi.advanceTimersByTimeAsync(60_000);
    first.open();
    await one;
    await expect(release).resolves.toBe("released");
  });
});
