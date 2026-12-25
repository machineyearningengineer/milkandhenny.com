import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => {
  const pendingClaims = new Map<object, (error: Error) => void>();
  const clients: Array<{ disconnect: ReturnType<typeof vi.fn> }> = [];
  const claim = vi.fn((client: object, timeoutSeconds: number) => {
    void timeoutSeconds;
    return new Promise<null>((_resolve, reject) => pendingClaims.set(client, reject));
  });
  return {
    ack: vi.fn().mockResolvedValue(undefined),
    claim,
    clients,
    markTimedOut: vi.fn().mockResolvedValue("failed"),
    pendingClaims,
    process: vi.fn(),
    requeue: vi.fn().mockResolvedValue({ permanent: false }),
    postgresBatch: vi.fn().mockResolvedValue({
      claimed: 0,
      completed: 0,
      retried: 0,
      obsolete: 0,
      lostClaim: 0,
    }),
    cancelObsolete: vi.fn().mockResolvedValue(0),
    enqueueAbandonedOutputs: vi.fn().mockResolvedValue(0),
    postgresSweep: vi.fn(),
    updateStatus: vi.fn().mockResolvedValue(undefined),
  };
});

vi.mock("@/features/transfers/media-job-executor-postgres.server", () => ({
  runPostgresTransferMediaBatch: state.postgresBatch,
}));

vi.mock("@/features/transfers/media-jobs-postgres.server", () => ({
  cancelObsoletePostgresTransferMediaJobs: state.cancelObsolete,
  enqueueAbandonedPostgresTransferMediaOutputs: state.enqueueAbandonedOutputs,
}));

vi.mock("@/features/media/config.server", () => ({
  getMediaProcessorMode: () => "hybrid",
}));

vi.mock("@/features/transfers/media-backends/worker.server", () => ({
  forceReprocessTransferFiles: vi.fn(),
  getTransferMediaQueueLength: vi.fn().mockResolvedValue(0),
  markWorkerJobTimedOut: state.markTimedOut,
  processWorkerJob: state.process,
}));

vi.mock("@/features/transfers/media-queue.server", () => ({
  ackTransferMediaJob: state.ack,
  claimTransferMediaJobBlocking: state.claim,
  recoverTransferMediaProcessingJobs: vi.fn().mockResolvedValue(0),
  requeueTransferMediaJob: state.requeue,
  retryDeadTransferMediaJobs: vi.fn(),
}));

vi.mock("@/features/transfers/media-reconcile.server", () => ({
  reconcileTransferMedia: vi.fn().mockResolvedValue({ filesRepaired: 0, transfersRepaired: 0 }),
}));

vi.mock("@/features/transfers/media-reconcile-postgres.server", () => ({
  reconcilePostgresTransferMedia: state.postgresSweep,
}));

vi.mock("@/features/transfers/media-worker-status.server", () => ({
  stopTransferMediaWorkerStatus: vi.fn().mockResolvedValue(undefined),
  updateTransferMediaWorkerStatus: state.updateStatus,
}));

vi.mock("@/lib/platform/redis-direct.server", () => ({
  createBlockingRedisClient: vi.fn(() => {
    const client = {
      disconnect: vi.fn(() => {
        state.pendingClaims.get(client)?.(new Error("connection closed"));
        state.pendingClaims.delete(client);
      }),
    };
    state.clients.push(client);
    return client;
  }),
}));

beforeEach(() => {
  state.ack.mockClear();
  state.claim.mockClear();
  state.markTimedOut.mockClear();
  state.process.mockReset();
  state.requeue.mockClear();
  state.postgresBatch.mockClear();
  state.cancelObsolete.mockClear();
  state.enqueueAbandonedOutputs.mockClear();
  state.postgresSweep.mockReset().mockResolvedValue({ filesRepaired: 0, transfersRepaired: 0 });
  state.updateStatus.mockClear();
});

afterEach(async () => {
  const { stopMediaWorkerLoop } = await import("@/features/system/media-worker-runtime.server");
  await stopMediaWorkerLoop();
  state.clients.length = 0;
  state.pendingClaims.clear();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("long-running media worker", () => {
  it("uses Postgres claims without Redis blocking clients in opt-in mode", async () => {
    vi.stubEnv("TRANSFER_MEDIA_JOB_STORE", "postgres");
    vi.stubEnv("MEDIA_WORKER_STATUS_STORE", "postgres");
    vi.stubEnv("MEDIA_RECONCILE_INTERVAL_MS", "0");
    const { startMediaWorkerLoop, stopMediaWorkerLoop } =
      await import("@/features/system/media-worker-runtime.server");

    await startMediaWorkerLoop({ concurrency: 2 });
    await vi.waitFor(() => expect(state.postgresBatch).toHaveBeenCalledTimes(2));
    expect(state.clients).toHaveLength(0);
    expect(state.claim).not.toHaveBeenCalled();

    await stopMediaWorkerLoop();
  });

  it("refuses Postgres queue mode without Postgres worker status", async () => {
    vi.stubEnv("TRANSFER_MEDIA_JOB_STORE", "postgres");
    const { startMediaWorkerLoop } = await import("@/features/system/media-worker-runtime.server");
    await expect(startMediaWorkerLoop()).rejects.toThrow("MEDIA_WORKER_STATUS_STORE=postgres");
    expect(state.postgresBatch).not.toHaveBeenCalled();
  });

  it("drains Postgres jobs and reports their outcomes", async () => {
    vi.stubEnv("TRANSFER_MEDIA_JOB_STORE", "postgres");
    vi.stubEnv("MEDIA_WORKER_STATUS_STORE", "postgres");
    state.postgresBatch.mockResolvedValueOnce({
      claimed: 1,
      completed: 1,
      retried: 0,
      obsolete: 0,
      lostClaim: 0,
    });
    const { drainMediaQueuesUntilIdle } =
      await import("@/features/system/media-worker-runtime.server");

    await expect(drainMediaQueuesUntilIdle()).resolves.toMatchObject({
      disabled: false,
      recoveredTransferJobs: 0,
      processedJobs: 1,
      succeeded: 1,
      failed: 0,
      skipped: 0,
    });
    expect(state.claim).not.toHaveBeenCalled();
  });

  it("schedules abandoned output cleanup during Postgres reconciliation", async () => {
    vi.stubEnv("TRANSFER_MEDIA_JOB_STORE", "postgres");
    vi.stubEnv("MEDIA_WORKER_STATUS_STORE", "postgres");
    vi.stubEnv("MEDIA_RECONCILE_INTERVAL_MS", "1000");
    const { startMediaWorkerLoop, stopMediaWorkerLoop } =
      await import("@/features/system/media-worker-runtime.server");

    await startMediaWorkerLoop({ concurrency: 1 });
    await vi.waitFor(() => expect(state.enqueueAbandonedOutputs).toHaveBeenCalled());
    expect(state.claim).not.toHaveBeenCalled();
    await stopMediaWorkerLoop();
  });

  it.each([
    { catalogue: "postgres", sweeps: true },
    { catalogue: "redis", sweeps: false },
  ])("requeues failed files only with a Postgres catalogue: $catalogue", async (scenario) => {
    vi.stubEnv("TRANSFER_CATALOGUE_STORE", scenario.catalogue);
    vi.stubEnv("TRANSFER_MEDIA_JOB_STORE", "postgres");
    vi.stubEnv("MEDIA_WORKER_STATUS_STORE", "postgres");
    vi.stubEnv("MEDIA_RECONCILE_INTERVAL_MS", "900000");
    const { startMediaWorkerLoop } = await import("@/features/system/media-worker-runtime.server");

    await startMediaWorkerLoop({ concurrency: 1 });
    await vi.waitFor(() => expect(state.enqueueAbandonedOutputs).toHaveBeenCalled());
    expect(state.postgresSweep).toHaveBeenCalledTimes(scenario.sweeps ? 1 : 0);
  });

  it.each([
    { setting: undefined, label: "unset", minutes: 15, cleans: false },
    { setting: "", label: "empty", minutes: 15, cleans: false },
    { setting: "0", label: "0", minutes: 15, cleans: false },
    { setting: "300000", label: "5 minutes", minutes: 5, cleans: true },
  ])("requeues on a timer and cleans up only when an interval is set: $label", async (scenario) => {
    vi.stubEnv("TRANSFER_CATALOGUE_STORE", "postgres");
    vi.stubEnv("TRANSFER_MEDIA_JOB_STORE", "postgres");
    vi.stubEnv("MEDIA_WORKER_STATUS_STORE", "postgres");
    vi.stubEnv("MEDIA_RECONCILE_INTERVAL_MS", scenario.setting);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { startMediaWorkerLoop } = await import("@/features/system/media-worker-runtime.server");
    const advance = async (seconds: number) => {
      for (let second = 0; second < seconds; second += 1) {
        await vi.advanceTimersByTimeAsync(1_000);
        for (let turn = 0; turn < 3; turn += 1)
          await new Promise<void>((resolve) => setImmediate(resolve));
      }
    };

    await startMediaWorkerLoop({ concurrency: 1 });
    await advance(scenario.minutes * 60 - 30);
    expect(state.postgresSweep).toHaveBeenCalledTimes(1);
    await advance(60);
    expect(state.postgresSweep).toHaveBeenCalledTimes(2);
    expect(state.cancelObsolete).toHaveBeenCalledTimes(scenario.cleans ? 2 : 0);
    expect(state.enqueueAbandonedOutputs).toHaveBeenCalledTimes(scenario.cleans ? 2 : 0);
  });

  it("keeps claiming, sweeping and reporting while the requeue sweep fails", async () => {
    vi.stubEnv("TRANSFER_CATALOGUE_STORE", "postgres");
    vi.stubEnv("TRANSFER_MEDIA_JOB_STORE", "postgres");
    vi.stubEnv("MEDIA_WORKER_STATUS_STORE", "postgres");
    state.postgresSweep.mockRejectedValue(new Error("sweep unavailable"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { startMediaWorkerLoop } = await import("@/features/system/media-worker-runtime.server");
    const heartbeats = () =>
      state.updateStatus.mock.calls.filter(([patch]) => Object.keys(patch).length === 1).length;
    const advance = async (minutes: number) => {
      for (let second = 0; second < minutes * 60; second += 1) {
        await vi.advanceTimersByTimeAsync(1_000);
        for (let turn = 0; turn < 3; turn += 1)
          await new Promise<void>((resolve) => setImmediate(resolve));
      }
    };

    await startMediaWorkerLoop({ concurrency: 1 });
    await advance(1);
    expect(state.postgresSweep).toHaveBeenCalledTimes(1);
    const claims = state.postgresBatch.mock.calls.length;
    const reported = heartbeats();

    await advance(30);
    expect(state.postgresSweep.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(state.postgresBatch.mock.calls.length).toBeGreaterThan(claims + 60);
    expect(heartbeats()).toBeGreaterThanOrEqual(reported + 5);
  });

  it("holds one indefinite blocking claim per concurrency slot while idle", async () => {
    const { startMediaWorkerLoop, stopMediaWorkerLoop } =
      await import("@/features/system/media-worker-runtime.server");

    await startMediaWorkerLoop({ concurrency: 2 });

    await vi.waitFor(() => expect(state.claim).toHaveBeenCalledTimes(2));
    expect(state.clients).toHaveLength(2);
    expect(state.claim.mock.calls.map(([, timeout]) => timeout)).toEqual([0, 0]);
    expect(new Set(state.claim.mock.calls.map(([client]) => client)).size).toBe(2);

    await stopMediaWorkerLoop();

    expect(state.claim).toHaveBeenCalledTimes(2);
    expect(state.clients.every((client) => client.disconnect.mock.calls.length === 1)).toBe(true);
  });

  it("records and acknowledges a timed-out job without starting a duplicate attempt", async () => {
    vi.stubEnv("MEDIA_WORKER_JOB_TIMEOUT_MS", "10");
    const job = {
      transferId: "transfer-1",
      file: { name: "clip.mov", size: 10, type: "video/quicktime" },
      storageKey: "transfers/transfer-1/original/clip.mov",
      mimeType: "video/quicktime",
      processingRoute: "worker_video",
      attempt: 1,
      enqueuedAt: new Date().toISOString(),
    };
    state.claim.mockResolvedValueOnce({ raw: "claimed-job", job, lockedUntil: "later" } as never);
    state.process.mockImplementationOnce(
      (_job: unknown, signal: AbortSignal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        }),
    );
    const { startMediaWorkerLoop, stopMediaWorkerLoop } =
      await import("@/features/system/media-worker-runtime.server");

    await startMediaWorkerLoop({ concurrency: 1, errorBackoffMs: 1 });
    await vi.waitFor(() => expect(state.markTimedOut).toHaveBeenCalledWith(job, 10));
    await vi.waitFor(() => expect(state.ack).toHaveBeenCalledWith("claimed-job"));

    expect(state.process).toHaveBeenCalledOnce();
    expect(state.requeue).not.toHaveBeenCalled();
    await stopMediaWorkerLoop();
  });
});
