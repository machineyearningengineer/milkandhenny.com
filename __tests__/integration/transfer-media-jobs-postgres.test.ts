import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { Effect } from "effect";

import { createPostgresTransfer } from "@/features/transfers/catalogue-postgres.server";
import {
  clearPostgresTransferMediaQueue,
  cancelObsoletePostgresTransferMediaJobs,
  claimPostgresTransferMediaJobs,
  completePostgresTransferMediaJob,
  enqueueAbandonedPostgresTransferMediaOutputs,
  enqueuePostgresTransferMediaJob,
  failPostgresTransferMediaJob,
  getPostgresTransferMediaQueueSnapshot,
  renewPostgresTransferMediaJob,
  retryDeadPostgresTransferMediaJobs,
} from "@/features/transfers/media-jobs-postgres.server";
import type { TransferMediaJob } from "@/features/transfers/media-queue.server";
import {
  describeTransferMediaQueue,
  enqueueTransferMediaJob,
  getTransferMediaQueueLength,
  retryDeadTransferMediaJobs,
} from "@/features/transfers/media-queue.server";
import { getGenerationTransferAssetKeys } from "@/features/transfers/media-state";
import { reconcilePostgresTransferMedia } from "@/features/transfers/media-reconcile-postgres.server";
import { requeuePostgresTransferMediaFile } from "@/features/transfers/media-reprocess-postgres.server";
import type { TransferData } from "@/features/transfers/types";
import { query, transaction } from "@/lib/platform/postgres.server";
import { applySchema, closeDatabase, describeWithDatabase } from "../helpers/postgres";

const transfer: TransferData = {
  id: "queue-capability-one",
  title: "Queued transfer",
  deleteToken: "private-delete-token",
  createdAt: "2026-09-26T18:00:00.000Z",
  expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1_000).toISOString(),
  files: [
    {
      id: "raw-one",
      filename: "raw-one.dng",
      kind: "image",
      size: 100,
      mimeType: "image/x-adobe-dng",
      storageKey: "transfers/queue-capability-one/original/raw-one.dng",
      processingStatus: "queued",
    },
    {
      id: "raw-two",
      filename: "raw-two.dng",
      kind: "image",
      size: 100,
      mimeType: "image/x-adobe-dng",
      storageKey: "transfers/queue-capability-one/original/raw-two.dng",
      processingStatus: "queued",
    },
  ],
};

function job(id: string): TransferMediaJob {
  const expected = getGenerationTransferAssetKeys(transfer.id, `${id}.dng`, "worker_raw", id, 1);
  return {
    transferId: transfer.id,
    file: { name: `${id}.dng`, mediaId: id, size: 100 },
    mediaId: id,
    storageKey: `transfers/${transfer.id}/original/${id}.dng`,
    mimeType: "image/x-adobe-dng",
    processingRoute: "worker_raw",
    expectedThumbKey: expected.thumbKey,
    expectedFullKey: expected.fullKey,
    attempt: 1,
    enqueuedAt: "2026-09-26T18:01:00.000Z",
  };
}

async function claimFinalAttempt(id: string) {
  await query("update transfer_media_jobs set max_attempts=attempts+1 where id=$1", [id]);
  const claim = (await claimPostgresTransferMediaJobs("final-attempt"))[0];
  if (claim?.id !== id) throw new Error("Expected the final attempt");
  return claim;
}

async function fileState(id: string) {
  const [file] = await query<{
    processing_status: string;
    processing_error_code: string | null;
    processing_generation: number;
    retry_count: number | null;
  }>(
    `select processing_status,processing_error_code,processing_generation,retry_count
       from transfer_files where transfer_id=$1 and id=$2`,
    [transfer.id, id],
  );
  return file;
}

describeWithDatabase("Postgres transfer media jobs", () => {
  beforeAll(applySchema);
  afterAll(closeDatabase);
  afterEach(() => vi.unstubAllEnvs());
  beforeEach(async () => {
    vi.stubEnv("DATA_ENCRYPTION_KEY", "integration-data-encryption-root-at-least-32-characters");
    vi.stubEnv("AUTH_SECRET", "integration-test-transfer-secret-at-least-32-bytes");
    await query("truncate transfers cascade");
    await query("truncate media_object_operations");
    await createPostgresTransfer(transfer);
  });

  it("enqueues with source state and refuses a conflicting replay", async () => {
    await expect(
      transaction((client) =>
        enqueuePostgresTransferMediaJob(
          client,
          { ...job("raw-one"), expectedThumbKey: `transfers/${transfer.id}/thumb/raw-one.webp` },
          1,
        ),
      ),
    ).rejects.toThrow("Transfer media job output generation is invalid");
    await expect(
      transaction(async (client) => {
        await enqueuePostgresTransferMediaJob(client, job("raw-one"), 1);
        throw new Error("source rolled back");
      }),
    ).rejects.toThrow("source rolled back");
    expect(
      await query<{ count: string }>("select count(*)::text as count from transfer_media_jobs"),
    ).toEqual([{ count: "0" }]);
    const id = await transaction((client) =>
      enqueuePostgresTransferMediaJob(client, job("raw-one"), 1),
    );
    expect(
      await transaction((client) => enqueuePostgresTransferMediaJob(client, job("raw-one"), 1)),
    ).toBe(id);
    await expect(
      transaction((client) =>
        enqueuePostgresTransferMediaJob(client, { ...job("raw-one"), mimeType: "changed-type" }, 1),
      ),
    ).rejects.toThrow("Conflicting transfer media job identity");
  });

  it("cancels pending and claimed work while fencing a late completion", async () => {
    await transaction(async (client) => {
      await enqueuePostgresTransferMediaJob(client, job("raw-one"), 1);
      await enqueuePostgresTransferMediaJob(client, job("raw-two"), 1);
    });
    const claimed = await claimPostgresTransferMediaJobs("operator-clear-test", 1);
    expect(claimed).toHaveLength(1);
    expect(await clearPostgresTransferMediaQueue()).toEqual({
      cancelledJobs: 2,
      queueLengthBefore: 1,
      processingLengthBefore: 1,
    });
    expect(await clearPostgresTransferMediaQueue()).toEqual({
      cancelledJobs: 0,
      queueLengthBefore: 0,
      processingLengthBefore: 0,
    });
    expect(
      await transaction((client) =>
        completePostgresTransferMediaJob(client, claimed[0]!.id, claimed[0]!.claimToken, null),
      ),
    ).toBe(false);
    expect((await getPostgresTransferMediaQueueSnapshot()).cancelled).toBe(2);
  });

  it("routes operator queue clearing to Postgres without Redis configuration", async () => {
    vi.stubEnv("TRANSFER_MEDIA_JOB_STORE", "postgres");
    vi.stubEnv("REDIS_REST_URL", "");
    vi.stubEnv("REDIS_REST_TOKEN", "");
    await transaction((client) => enqueuePostgresTransferMediaJob(client, job("raw-one"), 1));
    const { runMediaEffect } = await import("@/features/system/media-worker-runtime.server");
    const { TransferMediaOperationsService } =
      await import("@/features/transfers/transfer-media-operations-service.server");
    const cleared = await runMediaEffect(
      Effect.gen(function* () {
        return yield* (yield* TransferMediaOperationsService).clearQueue;
      }),
    );
    expect(cleared).toEqual({
      deletedKeys: 0,
      cancelledJobs: 1,
      queueLengthBefore: 1,
      processingLengthBefore: 0,
    });
  });

  it("reprocesses a file atomically and fences a previous claimed generation", async () => {
    await transaction((client) => enqueuePostgresTransferMediaJob(client, job("raw-one"), 1));
    const previous = (await claimPostgresTransferMediaJobs("old-worker", 1))[0];
    if (!previous) throw new Error("Expected a claimed job");
    expect(
      await requeuePostgresTransferMediaFile({
        transferId: transfer.id,
        fileId: "raw-one",
        force: true,
      }),
    ).toBe("requeued");
    const rows = await query<{
      processing_generation: number;
      retry_count: number;
      processing_status: string;
    }>(
      "select processing_generation,retry_count,processing_status from transfer_files where transfer_id=$1 and id='raw-one'",
      [transfer.id],
    );
    expect(rows).toEqual([
      { processing_generation: 2, retry_count: 1, processing_status: "queued" },
    ]);
    expect(
      await transaction((client) =>
        completePostgresTransferMediaJob(client, previous.id, previous.claimToken, null),
      ),
    ).toBe(false);
    const next = (await claimPostgresTransferMediaJobs("new-worker", 1))[0];
    expect(next?.generation).toBe(2);
    expect(next?.job.expectedThumbKey).toContain("/g2/");
    expect((await getPostgresTransferMediaQueueSnapshot()).cancelled).toBe(1);
  });

  it("retries failed media but leaves fresh or exhausted work alone", async () => {
    await query(
      "update transfer_files set processing_status='failed',retry_count=2 where transfer_id=$1 and id='raw-one'",
      [transfer.id],
    );
    expect(
      await requeuePostgresTransferMediaFile({ transferId: transfer.id, fileId: "raw-one" }),
    ).toBe("requeued");
    expect(
      await requeuePostgresTransferMediaFile({ transferId: transfer.id, fileId: "raw-one" }),
    ).toBe("skipped");
    await query(
      "update transfer_files set processing_status='failed' where transfer_id=$1 and id='raw-one'",
      [transfer.id],
    );
    expect(
      await requeuePostgresTransferMediaFile({ transferId: transfer.id, fileId: "raw-one" }),
    ).toBe("skipped");
    expect((await getPostgresTransferMediaQueueSnapshot()).pending).toBe(1);
  });

  it("runs admin retry and reprocess through Postgres without Redis", async () => {
    vi.stubEnv("TRANSFER_CATALOGUE_STORE", "postgres");
    vi.stubEnv("TRANSFER_MEDIA_JOB_STORE", "postgres");
    vi.stubEnv("REDIS_REST_URL", "");
    vi.stubEnv("REDIS_REST_TOKEN", "");
    await query(
      "update transfer_files set processing_status='failed' where transfer_id=$1 and id='raw-one'",
      [transfer.id],
    );
    const { runMediaEffect } = await import("@/features/system/media-worker-runtime.server");
    const { TransferMediaOperationsService } =
      await import("@/features/transfers/transfer-media-operations-service.server");
    const retry = await runMediaEffect(
      Effect.gen(function* () {
        return yield* (yield* TransferMediaOperationsService).retry({
          transferId: transfer.id,
          mediaId: "raw-one",
        });
      }),
    );
    expect(retry).toMatchObject({ status: "completed", requeued: true, retryCount: 1 });
    const reprocess = await runMediaEffect(
      Effect.gen(function* () {
        return yield* (yield* TransferMediaOperationsService).reprocess({
          transferId: transfer.id,
          mediaId: "raw-one",
        });
      }),
    );
    expect(reprocess).toEqual({ status: "completed", requeued: ["raw-one"], skipped: [] });
    expect((await getPostgresTransferMediaQueueSnapshot()).pending).toBe(1);
    expect((await getPostgresTransferMediaQueueSnapshot()).cancelled).toBe(1);
  });

  it("reconciles stalled work without replacing a live queued job", async () => {
    vi.stubEnv("TRANSFER_CATALOGUE_STORE", "postgres");
    vi.stubEnv("TRANSFER_MEDIA_JOB_STORE", "postgres");
    vi.stubEnv("REDIS_REST_URL", "");
    vi.stubEnv("REDIS_REST_TOKEN", "");
    await query(
      `update transfer_files set enqueued_at=clock_timestamp()-interval '20 minutes',
                                 retry_count=0
        where transfer_id=$1`,
      [transfer.id],
    );
    await transaction((client) => enqueuePostgresTransferMediaJob(client, job("raw-two"), 1));
    const { runMediaEffect } = await import("@/features/system/media-worker-runtime.server");
    const { TransferMediaOperationsService } =
      await import("@/features/transfers/transfer-media-operations-service.server");
    const reconciled = await runMediaEffect(
      Effect.gen(function* () {
        return yield* (yield* TransferMediaOperationsService).reconcile;
      }),
    );
    expect(reconciled).toMatchObject({
      ran: true,
      transfersScanned: 1,
      transfersRepaired: 1,
      filesRepaired: 1,
    });
    const rows = await query<{ id: string; processing_generation: number }>(
      "select id,processing_generation from transfer_files where transfer_id=$1 order by id",
      [transfer.id],
    );
    expect(rows).toEqual([
      { id: "raw-one", processing_generation: 2 },
      { id: "raw-two", processing_generation: 1 },
    ]);
    expect((await getPostgresTransferMediaQueueSnapshot()).pending).toBe(2);
  });

  it("requeues failed media from the scheduled worker sweep", async () => {
    vi.stubEnv("MEDIA_PROCESSOR_MODE", "hybrid");
    vi.stubEnv("TRANSFER_CATALOGUE_STORE", "postgres");
    vi.stubEnv("TRANSFER_MEDIA_JOB_STORE", "postgres");
    vi.stubEnv("REDIS_REST_URL", "");
    vi.stubEnv("REDIS_REST_TOKEN", "");
    await query(
      "update transfer_files set processing_status='failed' where transfer_id=$1 and id='raw-one'",
      [transfer.id],
    );
    const { MediaWorkerService, runMediaEffect } =
      await import("@/features/system/media-worker-runtime.server");
    const reconciled = await runMediaEffect(
      Effect.gen(function* () {
        return yield* (yield* MediaWorkerService).reconcile;
      }),
    );
    expect(reconciled).toMatchObject({ ran: true, filesRepaired: 1 });
    expect(await fileState("raw-one")).toMatchObject({
      processing_status: "queued",
      processing_generation: 2,
      retry_count: 1,
    });
  });

  it("requeues a failed file once when sweeps overlap", async () => {
    vi.stubEnv("TRANSFER_CATALOGUE_STORE", "postgres");
    vi.stubEnv("TRANSFER_MEDIA_JOB_STORE", "postgres");
    const id = await transaction((client) =>
      enqueuePostgresTransferMediaJob(client, job("raw-one"), 1),
    );
    const claim = await claimFinalAttempt(id);
    await failPostgresTransferMediaJob(id, claim.claimToken, "processing_failed", 0);

    let sweeps: ReturnType<typeof reconcilePostgresTransferMedia>[] = [];
    await transaction(async (client) => {
      // Hold the file so every sweep selects it before any of them can requeue it.
      await client.query("select id from transfer_files where id='raw-one' for update");
      sweeps = Array.from({ length: 3 }, () => reconcilePostgresTransferMedia());
      await vi.waitFor(async () => {
        const [waiting] = await query<{ count: number }>(
          `select count(*)::int as count from pg_stat_activity
            where datname=current_database() and wait_event_type='Lock'
              and query like '%transfer_files%'`,
        );
        expect(waiting!.count).toBe(3);
      });
    });
    const results = await Promise.all(sweeps);
    expect(results.map(({ filesRepaired }) => filesRepaired).sort()).toEqual([0, 0, 1]);
    expect(await fileState("raw-one")).toMatchObject({ processing_generation: 2, retry_count: 1 });
    expect(
      await query("select generation,status from transfer_media_jobs order by generation"),
    ).toEqual([
      { generation: 1, status: "dead" },
      { generation: 2, status: "pending" },
    ]);
  });

  it("fails the file with its last attempt and leaves automatic retry available", async () => {
    const id = await transaction((client) =>
      enqueuePostgresTransferMediaJob(client, job("raw-one"), 1),
    );
    const early = (await claimPostgresTransferMediaJobs("worker-one"))[0]!;
    expect(await failPostgresTransferMediaJob(id, early.claimToken, "processing_failed", 0)).toBe(
      true,
    );
    expect(await fileState("raw-one")).toMatchObject({ processing_status: "queued" });

    const last = await claimFinalAttempt(id);
    expect(await failPostgresTransferMediaJob(id, last.claimToken, "processing_failed", 0)).toBe(
      true,
    );
    expect(await fileState("raw-one")).toMatchObject({
      processing_status: "failed",
      processing_error_code: "processing_failed",
    });
    expect(
      await requeuePostgresTransferMediaFile({ transferId: transfer.id, fileId: "raw-one" }),
    ).toBe("requeued");
  });

  it("fails the file when the lease on its last attempt expires", async () => {
    const id = await transaction((client) =>
      enqueuePostgresTransferMediaJob(client, job("raw-one"), 1),
    );
    await claimFinalAttempt(id);
    await query("update transfer_media_jobs set lease_until=now()-interval '1 second'");
    expect(await claimPostgresTransferMediaJobs("worker-two")).toEqual([]);
    expect(await fileState("raw-one")).toMatchObject({
      processing_status: "failed",
      processing_error_code: "worker_lease_expired",
    });
    expect((await getPostgresTransferMediaQueueSnapshot()).dead).toBe(1);
  });

  it("leaves a newer generation alone when an older lease expires", async () => {
    const id = await transaction((client) =>
      enqueuePostgresTransferMediaJob(client, job("raw-one"), 1),
    );
    await claimFinalAttempt(id);
    await query("update transfer_media_jobs set lease_until=now()-interval '1 second'");
    await query(
      "update transfer_files set processing_generation=2 where transfer_id=$1 and id='raw-one'",
      [transfer.id],
    );
    expect(await claimPostgresTransferMediaJobs("worker-two")).toEqual([]);
    expect((await getPostgresTransferMediaQueueSnapshot()).dead).toBe(1);
    expect(await fileState("raw-one")).toMatchObject({
      processing_status: "queued",
      processing_error_code: null,
    });
  });

  it("waits for a concurrent requeue instead of failing the newer generation", async () => {
    const id = await transaction((client) =>
      enqueuePostgresTransferMediaJob(client, job("raw-one"), 1),
    );
    const claim = await claimFinalAttempt(id);
    let settled = false;
    let failing: Promise<boolean> | undefined;
    await transaction(async (client) => {
      await client.query(
        "select id from transfer_files where transfer_id=$1 and id='raw-one' for update",
        [transfer.id],
      );
      failing = failPostgresTransferMediaJob(id, claim.claimToken, "processing_failed", 0).finally(
        () => {
          settled = true;
        },
      );
      await vi.waitFor(async () => {
        const [waiting] = await query<{ count: number }>(
          `select count(*)::int as count from pg_stat_activity
            where datname=current_database() and wait_event_type='Lock'
              and query like '%transfer_files%'`,
        );
        expect(settled || waiting!.count > 0).toBe(true);
      });
      await client.query(
        "update transfer_files set processing_generation=2 where transfer_id=$1 and id='raw-one'",
        [transfer.id],
      );
      await client.query(
        `update transfer_media_jobs
            set status='cancelled',claim_token=null,claim_owner=null,lease_until=null
          where id=$1 and status in ('pending','claimed')`,
        [id],
      );
    });
    expect(await failing).toBe(false);
    expect(await fileState("raw-one")).toMatchObject({
      processing_status: "queued",
      processing_generation: 2,
      processing_error_code: null,
    });
  });

  it("counts only live files with no automatic retry left as permanent failures", async () => {
    vi.stubEnv("MEDIA_PROCESSOR_MODE", "hybrid");
    vi.stubEnv("TRANSFER_MEDIA_JOB_STORE", "postgres");
    const id = await transaction((client) =>
      enqueuePostgresTransferMediaJob(client, job("raw-one"), 1),
    );
    const claim = await claimFinalAttempt(id);
    await failPostgresTransferMediaJob(id, claim.claimToken, "processing_failed", 0);
    const permanentFailures = async () => (await describeTransferMediaQueue()).permanentFailures;

    expect(await permanentFailures()).toBe(0);
    await query(
      "update transfer_files set processing_error_code='retries_exhausted' where id='raw-one'",
    );
    expect(await permanentFailures()).toBe(1);
    await query(
      "update transfer_files set processing_error_code=null,retry_count=3 where id='raw-one'",
    );
    expect(await describeTransferMediaQueue()).toMatchObject({
      permanentFailures: 1,
      latestPermanentFailureAt: expect.any(String),
      durableWork: { failed: 1 },
    });

    await query("update transfer_files set processing_generation=2 where id='raw-one'");
    expect(await permanentFailures()).toBe(0);
    await query("update transfer_files set processing_generation=1 where id='raw-one'");
    expect(await permanentFailures()).toBe(1);

    await query("update transfers set deleted_at=now()");
    expect(await permanentFailures()).toBe(0);
    await query("update transfers set deleted_at=null,expires_at=now()-interval '1 second'");
    expect(await permanentFailures()).toBe(0);
    expect((await describeTransferMediaQueue()).durableWork.failed).toBe(1);
  });

  it("claims disjoint jobs and fences an expired worker", async () => {
    await transaction(async (client) => {
      await enqueuePostgresTransferMediaJob(client, job("raw-one"), 1);
      await enqueuePostgresTransferMediaJob(client, job("raw-two"), 1);
    });
    const [first, second] = await Promise.all([
      claimPostgresTransferMediaJobs("worker-one"),
      claimPostgresTransferMediaJobs("worker-two"),
    ]);
    expect(first).toHaveLength(1);
    expect(second).toHaveLength(1);
    expect(first[0]?.id).not.toBe(second[0]?.id);
    expect(first[0]?.job.expectedThumbKey).toContain(`/${first[0]?.claimToken}.webp`);
    const old = first[0];
    if (!old) throw new Error("Expected first claim");
    await query(
      "update transfer_media_jobs set lease_until=now()-interval '1 second' where id=$1",
      [old.id],
    );
    const recovered = (await claimPostgresTransferMediaJobs("worker-three"))[0];
    expect(recovered?.id).toBe(old.id);
    expect(recovered?.claimToken).not.toBe(old.claimToken);
    expect(recovered?.job.expectedThumbKey).not.toBe(old.job.expectedThumbKey);
    expect(
      await query<{ count: string }>(
        "select count(*)::text as count from transfer_media_job_attempt_outputs where job_id=$1",
        [old.id],
      ),
    ).toEqual([{ count: "2" }]);
    expect(await renewPostgresTransferMediaJob(old.id, old.claimToken)).toBe(false);
    expect(
      await transaction((client) =>
        completePostgresTransferMediaJob(client, old.id, old.claimToken, null),
      ),
    ).toBe(false);
    const sourceFile = transfer.files.find((file) => file.id === recovered?.job.mediaId);
    if (!sourceFile) throw new Error("Expected source file");
    await expect(
      transaction((client) =>
        completePostgresTransferMediaJob(client, recovered!.id, recovered!.claimToken, {
          ...sourceFile,
          id: "wrong-file",
          processingStatus: "worker_done",
        }),
      ),
    ).rejects.toThrow("Transfer media result does not match claimed source");
    expect(
      await transaction((client) =>
        completePostgresTransferMediaJob(client, recovered!.id, recovered!.claimToken, {
          ...sourceFile,
          processingStatus: "worker_done",
          previewStatus: "ready",
          processingBackend: "worker",
        }),
      ),
    ).toBe(true);
    expect(
      await query<{
        processing_status: string;
        derivative_generation: number;
        derivative_claim_token: string;
      }>(
        "select processing_status,derivative_generation,derivative_claim_token from transfer_files where transfer_id=$1 and id=$2",
        [transfer.id, sourceFile.id],
      ),
    ).toEqual([
      {
        processing_status: "worker_done",
        derivative_generation: 1,
        derivative_claim_token: recovered!.claimToken,
      },
    ]);
  });

  it("dead-letters exhausted retries and cancels a superseded generation", async () => {
    const id = await transaction((client) =>
      enqueuePostgresTransferMediaJob(client, job("raw-one"), 1),
    );
    await query("update transfer_media_jobs set max_attempts=2 where id=$1", [id]);
    const first = (await claimPostgresTransferMediaJobs("worker-one"))[0];
    if (!first) throw new Error("Expected claim");
    expect(await failPostgresTransferMediaJob(id, first.claimToken, "processing_failed", 0)).toBe(
      true,
    );
    const second = (await claimPostgresTransferMediaJobs("worker-two"))[0];
    if (!second) throw new Error("Expected retry");
    expect(second.job.deliveryAttempt).toBe(1);
    expect(await failPostgresTransferMediaJob(id, second.claimToken, "processing_failed", 0)).toBe(
      true,
    );
    expect(await claimPostgresTransferMediaJobs("worker-three")).toEqual([]);
    expect(
      await query<{ status: string }>("select status from transfer_media_jobs where id=$1", [id]),
    ).toEqual([{ status: "dead" }]);

    await transaction((client) => enqueuePostgresTransferMediaJob(client, job("raw-two"), 1));
    const obsolete = (await claimPostgresTransferMediaJobs("worker-four"))[0];
    if (!obsolete) throw new Error("Expected obsolete claim");
    await query(
      "update transfer_files set processing_generation=2 where transfer_id=$1 and id='raw-two'",
      [transfer.id],
    );
    expect(
      await transaction((client) =>
        completePostgresTransferMediaJob(client, obsolete.id, obsolete.claimToken, null),
      ),
    ).toBe(false);
    expect(await cancelObsoletePostgresTransferMediaJobs()).toBe(1);
    expect(await claimPostgresTransferMediaJobs("worker-five")).toEqual([]);
  });

  it("reports queue states and grants one explicit retry to a live dead job", async () => {
    vi.stubEnv("MEDIA_PROCESSOR_MODE", "hybrid");
    vi.stubEnv("TRANSFER_MEDIA_JOB_STORE", "postgres");
    const id = await transaction((client) =>
      enqueuePostgresTransferMediaJob(client, job("raw-one"), 1),
    );
    expect(await getPostgresTransferMediaQueueSnapshot()).toMatchObject({
      pending: 1,
      claimed: 0,
      dead: 0,
      due: 1,
    });
    expect(await getTransferMediaQueueLength()).toBe(1);
    expect(await describeTransferMediaQueue()).toMatchObject({
      queued: 1,
      leased: 0,
      permanentFailures: 0,
      durableWork: { available: true, pending: 1, processing: 0, failed: 0 },
    });
    await query("update transfer_media_jobs set max_attempts=1 where id=$1", [id]);
    const first = (await claimPostgresTransferMediaJobs("worker-one"))[0];
    if (!first) throw new Error("Expected claim");
    expect(await failPostgresTransferMediaJob(id, first.claimToken, "processing_failed", 0)).toBe(
      true,
    );
    expect(await getPostgresTransferMediaQueueSnapshot()).toMatchObject({
      pending: 0,
      claimed: 0,
      dead: 1,
      due: 0,
    });
    expect(await fileState("raw-one")).toMatchObject({ processing_status: "failed" });
    expect(await retryDeadTransferMediaJobs()).toBe(1);
    expect(await fileState("raw-one")).toMatchObject({
      processing_status: "queued",
      processing_error_code: null,
    });
    expect((await describeTransferMediaQueue()).backlogAgeMs).toBeLessThan(60_000);
    const retried = (await claimPostgresTransferMediaJobs("worker-two"))[0];
    expect(retried?.job.deliveryAttempt).toBe(1);
    expect(retried?.claimToken).not.toBe(first.claimToken);
    expect(await retryDeadPostgresTransferMediaJobs()).toBe(0);
    expect(
      await query<{ attempts: number; max_attempts: number }>(
        "select attempts,max_attempts from transfer_media_jobs where id=$1",
        [id],
      ),
    ).toEqual([{ attempts: 2, max_attempts: 2 }]);
  });

  it("refuses Redis-era enqueue when the Postgres worker store is selected", async () => {
    vi.stubEnv("TRANSFER_MEDIA_JOB_STORE", "postgres");
    await expect(enqueueTransferMediaJob(job("raw-one"))).rejects.toThrow(
      "must enqueue with their file transaction",
    );
  });

  it("does not retry a dead job after its source generation changes", async () => {
    const id = await transaction((client) =>
      enqueuePostgresTransferMediaJob(client, job("raw-one"), 1),
    );
    await query("update transfer_media_jobs set status='dead' where id=$1", [id]);
    await query(
      "update transfer_files set processing_generation=2 where transfer_id=$1 and id='raw-one'",
      [transfer.id],
    );
    expect(await retryDeadPostgresTransferMediaJobs()).toBe(0);
    expect(await getPostgresTransferMediaQueueSnapshot()).toMatchObject({ dead: 1, due: 0 });
  });

  it("stages deletion of abandoned attempt keys but preserves the published winner", async () => {
    await transaction((client) => enqueuePostgresTransferMediaJob(client, job("raw-one"), 1));
    const old = (await claimPostgresTransferMediaJobs("worker-one"))[0];
    if (!old) throw new Error("Expected first claim");
    await query("update transfer_media_jobs set lease_until=now()-interval '1 second'");
    const winner = (await claimPostgresTransferMediaJobs("worker-two"))[0];
    if (!winner) throw new Error("Expected replacement claim");
    await query("update transfer_media_job_attempt_outputs set created_at=now()-interval '1 hour'");
    expect(await enqueueAbandonedPostgresTransferMediaOutputs()).toBe(1);
    expect(
      await query<{ target_key: string }>(
        "select target_key from media_object_operations order by target_key",
      ),
    ).toEqual(
      [old.job.expectedThumbKey, old.job.expectedFullKey]
        .filter((key): key is string => Boolean(key))
        .sort()
        .map((target_key) => ({ target_key })),
    );
    const file = transfer.files.find((entry) => entry.id === winner.job.mediaId);
    if (!file) throw new Error("Expected winner source file");
    expect(
      await transaction((client) =>
        completePostgresTransferMediaJob(client, winner.id, winner.claimToken, {
          ...file,
          previewStatus: "ready",
          processingStatus: "worker_done",
        }),
      ),
    ).toBe(true);
    expect(await enqueueAbandonedPostgresTransferMediaOutputs()).toBe(0);
    expect(
      await query<{ count: string }>("select count(*)::text as count from media_object_operations"),
    ).toEqual([{ count: "2" }]);
  });
});
