import type Redis from "ioredis";
import { randomUUID } from "node:crypto";
import { Cause, Context, Data, Deferred, Effect, Fiber, Layer, Ref, Schedule } from "effect";

import { AlbumOperationsService } from "@/features/media/album-operations-service.server";
import { runAlbumObjectOperationBatch } from "@/features/media/album-object-deletions.server";
import { getMediaProcessorMode } from "@/features/media/config.server";
import { getWorkerProcessingTimeoutMs } from "@/features/transfers/media-processing-config.server";
import { runPostgresTransferMediaBatch } from "@/features/transfers/media-job-executor-postgres.server";
import {
  cancelObsoletePostgresTransferMediaJobs,
  enqueueAbandonedPostgresTransferMediaOutputs,
} from "@/features/transfers/media-jobs-postgres.server";
import { runTransferObjectDeletionBatch } from "@/features/transfers/object-deletions.server";
import {
  markWorkerJobTimedOut,
  processWorkerJob,
} from "@/features/transfers/media-backends/worker.server";
import {
  ackTransferMediaJob,
  claimTransferMediaJobBlocking,
  recoverTransferMediaProcessingJobs,
  requeueTransferMediaJob,
} from "@/features/transfers/media-queue.server";
import { reconcileTransferMedia } from "@/features/transfers/media-reconcile.server";
import { reconcilePostgresTransferMedia } from "@/features/transfers/media-reconcile-postgres.server";
import {
  stopTransferMediaWorkerStatus,
  updateTransferMediaWorkerStatus,
} from "@/features/transfers/media-worker-status.server";
import { summarizeMediaWorkerError } from "@/features/transfers/media-worker-health";
import { TransferOperationsService } from "@/features/transfers/transfer-operations-service.server";
import { TransferMediaOperationsService } from "@/features/transfers/transfer-media-operations-service.server";
import { closeTransferMediaEventSubscriber } from "@/features/transfers/media-events.server";
import { MediaMaintenanceService } from "./media-maintenance-service.server";
import { WordMediaService } from "@/features/words/word-media-service.server";
import { WordOperationsService } from "@/features/words/word-operations-service.server";
import { runWordMediaReconcileBatch } from "@/features/words/media-reconcile.server";
import { runWordMediaDeletionBatch } from "@/features/words/media-deletions.server";
import { ObjectStorageService, RedisService } from "@/lib/platform/provider-services.server";
import { createBlockingRedisClient } from "@/lib/platform/redis-direct.server";
import { describeError } from "@/lib/platform/error-details.server";
import { log } from "@/lib/platform/logger.server";
import { makeManagedRuntimeHost } from "@/lib/platform/managed-runtime.server";
import { withOperationSignal } from "@/lib/platform/operation-context.server";
import {
  withObjectStorageProvider,
  type ObjectStorageProvider,
} from "@/lib/platform/object-storage-provider-context.server";

interface DrainMediaQueuesResult {
  disabled: boolean;
  recoveredTransferJobs: number;
  processedJobs: number;
  succeeded: number;
  failed: number;
  skipped: number;
}

interface DrainMediaQueuesOptions {
  concurrency?: number;
  transferClaimTimeoutSeconds?: number;
  errorBackoffMs?: number;
  /**
   * Requeue jobs whose processing lease has expired after a crashed run.
   */
  recoverStuckJobs?: boolean;
}

type ConsumeResult = Pick<
  DrainMediaQueuesResult,
  "processedJobs" | "succeeded" | "failed" | "skipped"
>;

const DEFAULT_TRANSFER_CLAIM_TIMEOUT_SECONDS = 10;
const transferDeletionOwner = `transfer-delete:${randomUUID()}`;
const albumDeletionOwner = `album-delete:${randomUUID()}`;
const wordDeletionOwner = `word-delete:${randomUUID()}`;

function positiveInteger(value: number, fallback: number): number {
  return Number.isFinite(value) && value >= 1 ? Math.floor(value) : fallback;
}

const DEFAULT_WORKER_CONCURRENCY = positiveInteger(
  Number(process.env.MEDIA_WORKER_CONCURRENCY ?? "1"),
  1,
);
const DEFAULT_ERROR_BACKOFF_MS = positiveInteger(
  Number(process.env.MEDIA_WORKER_ERROR_BACKOFF_MS ?? "15000"),
  15_000,
);

function getReconcileTimer(): { intervalMs: number; cleanup: boolean } {
  // Failed-file alerts wait for the requeue sweep, so it always runs. Cleanup deletes stored
  // previews, so it runs only when an interval is set.
  const raw = Number(process.env.MEDIA_RECONCILE_INTERVAL_MS ?? "");
  const cleanup = Number.isFinite(raw) && raw > 0;
  return { intervalMs: cleanup ? raw : 15 * 60_000, cleanup };
}

function getHeartbeatIntervalMs(): number {
  const raw = Number(process.env.MEDIA_WORKER_HEARTBEAT_INTERVAL_MS ?? "");
  return Number.isFinite(raw) && raw > 0 ? Math.max(30_000, raw) : 5 * 60_000;
}

function getErrorDetail(error: unknown): string {
  const { message, stack } = describeError(error);
  return (stack ? `${message}\n${stack}` : message).slice(0, 4_000);
}

async function heartbeat(): Promise<void> {
  await updateTransferMediaWorkerStatus({ lastHeartbeatAt: new Date().toISOString() });
}

async function markMediaJobProcessed(): Promise<void> {
  const timestamp = new Date().toISOString();
  await updateTransferMediaWorkerStatus({
    lastHeartbeatAt: timestamp,
    lastProcessedAt: timestamp,
  });
}

async function recordWorkerError(error: unknown): Promise<void> {
  const timestamp = new Date().toISOString();
  const errorDetail = getErrorDetail(error);
  const errorSummary = summarizeMediaWorkerError(errorDetail);
  console.error(`[media-worker] error\n${errorDetail}`);
  try {
    await updateTransferMediaWorkerStatus({
      lastHeartbeatAt: timestamp,
      lastErrorAt: timestamp,
      lastErrorMessage: errorSummary,
    });
  } catch (statusError) {
    console.error(`[media-worker] could not persist error status\n${getErrorDetail(statusError)}`);
  }
}

function createBlockingClients(concurrency: number): Redis[] {
  return Array.from({ length: concurrency }, () => createBlockingRedisClient());
}

const disconnectedBlockingClients = new WeakSet<Redis>();

function disconnectBlockingClient(client: Redis): void {
  if (disconnectedBlockingClients.has(client)) return;
  disconnectedBlockingClients.add(client);
  client.disconnect();
}

async function closeBlockingClients(clients: Redis[]): Promise<void> {
  await Promise.all(
    clients.map(async (client) => {
      try {
        await client.quit();
      } catch {
        client.disconnect();
      }
    }),
  );
}

export class MediaWorkerError extends Data.TaggedError("MediaWorkerError")<{
  readonly cause: unknown;
  readonly operation: string;
}> {}

function workerAttempt<A>(operation: string, run: (signal: AbortSignal) => Promise<A>) {
  return Effect.tryPromise({
    try: (signal) => withOperationSignal(signal, () => run(signal)),
    catch: (cause) => new MediaWorkerError({ cause, operation }),
  }).pipe(Effect.withSpan(`media.worker.${operation}`, { attributes: { operation } }));
}

function claimJob(client: Redis, timeoutSeconds = 0) {
  return workerAttempt("claim", async (signal) => {
    const disconnect = () => disconnectBlockingClient(client);
    signal.addEventListener("abort", disconnect, { once: true });
    try {
      // Worker clients have no command deadline, so an empty queue stays blocked.
      return await claimTransferMediaJobBlocking(client, timeoutSeconds);
    } finally {
      signal.removeEventListener("abort", disconnect);
    }
  });
}

function consumeClaim(
  claimed: NonNullable<Awaited<ReturnType<typeof claimTransferMediaJobBlocking>>>,
  errorBackoffMs: number,
  storage: ObjectStorageProvider,
) {
  const processing = workerAttempt("process", (signal) =>
    withObjectStorageProvider(storage, () => processWorkerJob(claimed.job, signal)),
  );
  const timeoutMs = getWorkerProcessingTimeoutMs();
  const settle = (outcome: "succeeded" | "failed" | "skipped") =>
    workerAttempt("ack", () => ackTransferMediaJob(claimed.raw)).pipe(
      Effect.andThen(workerAttempt("status", () => markMediaJobProcessed())),
      Effect.as(outcome),
    );
  const requeue = (error: unknown) => {
    const deliveryAttempt = claimed.job.deliveryAttempt ?? 0;
    const backoffMs = Math.min(120_000, errorBackoffMs * 2 ** deliveryAttempt);
    return Effect.sleep(backoffMs).pipe(
      Effect.andThen(workerAttempt("requeue", () => requeueTransferMediaJob(claimed.raw))),
      Effect.andThen(workerAttempt("record_error", () => recordWorkerError(error))),
      Effect.as(null),
    );
  };
  return (timeoutMs > 0 ? processing.pipe(Effect.timeout(timeoutMs)) : processing).pipe(
    Effect.flatMap(settle),
    Effect.tap((outcome) =>
      Effect.sync(() =>
        log.info("media.worker", "Transfer media job completed", {
          outcome,
          deliveryAttempt: claimed.job.deliveryAttempt ?? 0,
        }),
      ),
    ),
    Effect.catch((error) => {
      if (!Cause.isTimeoutError(error)) return requeue(error);
      return workerAttempt("record_timeout", () =>
        withObjectStorageProvider(storage, () => markWorkerJobTimedOut(claimed.job, timeoutMs)),
      ).pipe(
        Effect.flatMap((outcome) =>
          settle(outcome).pipe(
            Effect.andThen(workerAttempt("record_timeout_error", () => recordWorkerError(error))),
            Effect.as(outcome),
          ),
        ),
        Effect.catch(() => requeue(error)),
      );
    }),
  );
}

function workerSlot(client: Redis, errorBackoffMs: number, storage: ObjectStorageProvider) {
  return Effect.forever(
    claimJob(client).pipe(
      Effect.flatMap((claimed) =>
        claimed ? consumeClaim(claimed, errorBackoffMs, storage).pipe(Effect.asVoid) : Effect.void,
      ),
      Effect.catch((error) =>
        workerAttempt("record_claim_error", () => recordWorkerError(error)).pipe(
          Effect.andThen(Effect.sleep(errorBackoffMs)),
        ),
      ),
    ),
  );
}

function postgresWorkerSlot(errorBackoffMs: number, storage: ObjectStorageProvider) {
  const owner = `transfer-media:${randomUUID()}`;
  const timeoutMs = getWorkerProcessingTimeoutMs();
  const claim = workerAttempt("postgres_claim", (signal) =>
    withObjectStorageProvider(storage, () => runPostgresTransferMediaBatch(owner, 1, signal)),
  );
  return Effect.forever(
    (timeoutMs > 0 ? claim.pipe(Effect.timeout(timeoutMs)) : claim).pipe(
      Effect.flatMap((result) =>
        result.claimed > 0
          ? workerAttempt("status", () => markMediaJobProcessed())
          : Effect.sleep(1_000),
      ),
      Effect.catch((error) =>
        workerAttempt("record_postgres_claim_error", () => recordWorkerError(error)).pipe(
          Effect.andThen(Effect.sleep(errorBackoffMs)),
        ),
      ),
    ),
  );
}

function requirePostgresWorkerStatus(): void {
  if (process.env.MEDIA_WORKER_STATUS_STORE !== "postgres")
    throw new Error("Postgres transfer media jobs require MEDIA_WORKER_STATUS_STORE=postgres");
}

function drainPostgresMediaQueues(
  concurrency: number,
  storage: ObjectStorageProvider,
  maxJobs?: number,
): Effect.Effect<DrainMediaQueuesResult, MediaWorkerError> {
  requirePostgresWorkerStatus();
  return Effect.gen(function* () {
    const remaining =
      maxJobs === undefined ? undefined : yield* Ref.make(Math.max(0, Math.floor(maxJobs)));
    yield* workerAttempt("heartbeat", () => heartbeat());
    const results = yield* Effect.forEach(
      Array.from({ length: concurrency }),
      () =>
        Effect.gen(function* () {
          const owner = `transfer-media-drain:${randomUUID()}`;
          const summary: ConsumeResult = {
            processedJobs: 0,
            succeeded: 0,
            failed: 0,
            skipped: 0,
          };
          while (true) {
            if (remaining) {
              const allowed = yield* Ref.modify(remaining, (count) =>
                count > 0 ? [true, count - 1] : [false, 0],
              );
              if (!allowed) return summary;
            }
            const result = yield* workerAttempt("postgres_drain", (signal) =>
              withObjectStorageProvider(storage, () =>
                runPostgresTransferMediaBatch(owner, 1, signal),
              ),
            ).pipe((effect) => {
              const timeoutMs = getWorkerProcessingTimeoutMs();
              return timeoutMs > 0
                ? effect.pipe(
                    Effect.timeout(timeoutMs),
                    Effect.mapError((cause) =>
                      cause instanceof MediaWorkerError
                        ? cause
                        : new MediaWorkerError({ cause, operation: "postgres_drain_timeout" }),
                    ),
                  )
                : effect;
            });
            if (result.claimed === 0) return summary;
            summary.processedJobs += result.claimed;
            summary.succeeded += result.completed;
            summary.failed += result.retried;
            summary.skipped += result.obsolete + result.lostClaim;
            yield* workerAttempt("status", () => markMediaJobProcessed());
          }
        }),
      { concurrency },
    );
    return {
      disabled: false,
      recoveredTransferJobs: 0,
      processedJobs: results.reduce((sum, result) => sum + result.processedJobs, 0),
      succeeded: results.reduce((sum, result) => sum + result.succeeded, 0),
      failed: results.reduce((sum, result) => sum + result.failed, 0),
      skipped: results.reduce((sum, result) => sum + result.skipped, 0),
    };
  });
}

function drainWorkerSlot(
  client: Redis,
  claimTimeoutSeconds: number,
  errorBackoffMs: number,
  storage: ObjectStorageProvider,
  remaining?: Ref.Ref<number>,
) {
  return Effect.gen(function* () {
    const summary: ConsumeResult = { processedJobs: 0, succeeded: 0, failed: 0, skipped: 0 };
    while (true) {
      if (remaining) {
        const allowed = yield* Ref.modify(remaining, (count) =>
          count > 0 ? [true, count - 1] : [false, 0],
        );
        if (!allowed) return summary;
      }
      const claimed = yield* claimJob(client, claimTimeoutSeconds);
      if (!claimed) return summary;
      const outcome = yield* consumeClaim(claimed, errorBackoffMs, storage);
      if (!outcome) continue;
      summary.processedJobs += 1;
      summary[outcome] += 1;
    }
  });
}

function drainMediaQueues(
  options: DrainMediaQueuesOptions,
  storage: ObjectStorageProvider,
  maxJobs?: number,
): Effect.Effect<DrainMediaQueuesResult, MediaWorkerError, never> {
  if (getMediaProcessorMode() === "local") {
    return Effect.succeed({
      disabled: true,
      recoveredTransferJobs: 0,
      processedJobs: 0,
      succeeded: 0,
      failed: 0,
      skipped: 0,
    });
  }

  const concurrency = positiveInteger(
    options.concurrency ?? DEFAULT_WORKER_CONCURRENCY,
    DEFAULT_WORKER_CONCURRENCY,
  );
  if (process.env.TRANSFER_MEDIA_JOB_STORE === "postgres")
    return drainPostgresMediaQueues(concurrency, storage, maxJobs);
  const claimTimeoutSeconds = Math.max(
    1,
    options.transferClaimTimeoutSeconds ?? DEFAULT_TRANSFER_CLAIM_TIMEOUT_SECONDS,
  );
  const errorBackoffMs = positiveInteger(
    options.errorBackoffMs ?? DEFAULT_ERROR_BACKOFF_MS,
    DEFAULT_ERROR_BACKOFF_MS,
  );
  return Effect.scoped(
    Effect.gen(function* () {
      const remaining =
        maxJobs === undefined ? undefined : yield* Ref.make(Math.max(0, Math.floor(maxJobs)));
      const clients = yield* Effect.acquireRelease(
        Effect.sync(() => createBlockingClients(concurrency)),
        (active) =>
          workerAttempt("close_clients", () => closeBlockingClients(active)).pipe(Effect.orDie),
      );
      const recoveredTransferJobs =
        options.recoverStuckJobs === false
          ? 0
          : yield* workerAttempt("recover", () => recoverTransferMediaProcessingJobs());
      yield* workerAttempt("heartbeat", () => heartbeat());
      const results = yield* Effect.forEach(
        clients,
        (client) =>
          drainWorkerSlot(client, claimTimeoutSeconds, errorBackoffMs, storage, remaining),
        { concurrency },
      );
      return {
        disabled: false,
        recoveredTransferJobs,
        processedJobs: results.reduce((sum, result) => sum + result.processedJobs, 0),
        succeeded: results.reduce((sum, result) => sum + result.succeeded, 0),
        failed: results.reduce((sum, result) => sum + result.failed, 0),
        skipped: results.reduce((sum, result) => sum + result.skipped, 0),
      };
    }),
  );
}

function maintenance(recoverStuckJobs: boolean, storage: ObjectStorageProvider) {
  const heartbeatLoop = Effect.repeat(
    workerAttempt("heartbeat", () => heartbeat()).pipe(
      Effect.catch((error) =>
        workerAttempt("record_heartbeat_error", () => recordWorkerError(error)),
      ),
    ),
    Schedule.spaced(getHeartbeatIntervalMs()),
  );
  const { intervalMs: reconcileIntervalMs, cleanup } = getReconcileTimer();
  const reconcileLoop =
    process.env.TRANSFER_MEDIA_JOB_STORE !== "postgres" && !cleanup
      ? Effect.never
      : process.env.TRANSFER_MEDIA_JOB_STORE === "postgres"
        ? workerAttempt("postgres_reconcile", async () => {
            const swept =
              process.env.TRANSFER_CATALOGUE_STORE === "postgres"
                ? await reconcilePostgresTransferMedia()
                : null;
            const repairedFiles = swept?.filesRepaired ?? 0;
            const cancelled = cleanup ? await cancelObsoletePostgresTransferMediaJobs() : 0;
            const abandonedOutputs = cleanup
              ? await enqueueAbandonedPostgresTransferMediaOutputs()
              : 0;
            if (repairedFiles > 0 || cancelled > 0 || abandonedOutputs > 0)
              log.info("media.worker", "Postgres media reconciliation completed", {
                repairedFiles,
                cancelled,
                abandonedOutputs,
              });
          }).pipe(
            Effect.catch((error) =>
              workerAttempt("record_postgres_reconcile_error", () => recordWorkerError(error)),
            ),
            Effect.repeat(Schedule.spaced(reconcileIntervalMs)),
          )
        : Effect.gen(function* () {
            const recovered = recoverStuckJobs
              ? yield* workerAttempt("recover", () => recoverTransferMediaProcessingJobs())
              : 0;
            const swept = yield* workerAttempt("reconcile", () =>
              withObjectStorageProvider(storage, reconcileTransferMedia),
            );
            if (recovered > 0 || swept.transfersRepaired > 0) {
              yield* Effect.sync(() =>
                log.info("media.worker", "Media queue recovery completed", {
                  recoveredJobs: recovered,
                  repairedFiles: swept.filesRepaired,
                  repairedTransfers: swept.transfersRepaired,
                }),
              );
            }
          }).pipe(
            Effect.catch((error) =>
              workerAttempt("record_reconcile_error", () => recordWorkerError(error)),
            ),
            Effect.repeat(Schedule.spaced(reconcileIntervalMs)),
          );
  const transferDeletionLoop =
    process.env.TRANSFER_OBJECT_DELETION_RUNNER === "postgres"
      ? Effect.repeat(
          workerAttempt("transfer_object_deletions", () =>
            withObjectStorageProvider(storage, () =>
              runTransferObjectDeletionBatch(transferDeletionOwner),
            ),
          ).pipe(
            Effect.tap((result) =>
              Effect.sync(() => {
                if (result.claimed > 0)
                  log.info("media.worker", "Transfer object deletion batch completed", result);
              }),
            ),
            Effect.catch((error) =>
              workerAttempt("record_transfer_deletion_error", () => recordWorkerError(error)),
            ),
          ),
          Schedule.spaced(30_000),
        )
      : Effect.never;
  const albumDeletionLoop =
    process.env.ALBUM_OBJECT_DELETION_RUNNER === "postgres"
      ? Effect.repeat(
          workerAttempt("album_object_operations", () =>
            withObjectStorageProvider(storage, () =>
              runAlbumObjectOperationBatch(albumDeletionOwner),
            ),
          ).pipe(
            Effect.tap((result) =>
              Effect.sync(() => {
                if (result.claimed > 0)
                  log.info("media.worker", "Album object operation batch completed", result);
              }),
            ),
            Effect.catch((error) =>
              workerAttempt("record_album_operation_error", () => recordWorkerError(error)),
            ),
          ),
          Schedule.spaced(30_000),
        )
      : Effect.never;
  const wordMediaLoop =
    process.env.WORD_STORE === "postgres"
      ? Effect.repeat(
          workerAttempt("word_media_reconcile", () =>
            withObjectStorageProvider(storage, () => runWordMediaReconcileBatch()),
          ).pipe(
            Effect.catch((error) =>
              workerAttempt("record_word_media_error", () => recordWorkerError(error)),
            ),
          ),
          Schedule.spaced(30_000),
        )
      : Effect.never;
  const wordDeletionLoop =
    process.env.WORD_STORE === "postgres"
      ? Effect.repeat(
          workerAttempt("word_media_deletions", () =>
            withObjectStorageProvider(storage, () => runWordMediaDeletionBatch(wordDeletionOwner)),
          ).pipe(
            Effect.catch((error) =>
              workerAttempt("record_word_deletion_error", () => recordWorkerError(error)),
            ),
          ),
          Schedule.spaced(30_000),
        )
      : Effect.never;
  return Effect.all(
    [
      heartbeatLoop,
      reconcileLoop,
      transferDeletionLoop,
      albumDeletionLoop,
      wordMediaLoop,
      wordDeletionLoop,
    ],
    {
      concurrency: 6,
      discard: true,
    },
  );
}

export class MediaWorkerService extends Context.Service<
  MediaWorkerService,
  {
    readonly drain: (limit?: number) => Effect.Effect<DrainMediaQueuesResult, MediaWorkerError>;
    readonly reconcile: Effect.Effect<Awaited<ReturnType<typeof reconcileTransferMedia>>, unknown>;
    readonly start: Effect.Effect<void>;
    readonly stop: Effect.Effect<void>;
  }
>()("MediaWorkerService") {
  static layer(options: DrainMediaQueuesOptions = {}) {
    return Layer.effect(
      this,
      Effect.gen(function* () {
        const storage = yield* ObjectStorageService;
        const concurrency = positiveInteger(
          options.concurrency ?? DEFAULT_WORKER_CONCURRENCY,
          DEFAULT_WORKER_CONCURRENCY,
        );
        const errorBackoffMs = positiveInteger(
          options.errorBackoffMs ?? DEFAULT_ERROR_BACKOFF_MS,
          DEFAULT_ERROR_BACKOFF_MS,
        );
        const startGate = yield* Deferred.make<void>();
        const stopGate = yield* Deferred.make<void>();
        const active = Deferred.await(startGate).pipe(
          Effect.andThen(
            Effect.scoped(
              Effect.gen(function* () {
                if (process.env.TRANSFER_MEDIA_JOB_STORE === "postgres") {
                  requirePostgresWorkerStatus();
                  return yield* Effect.all(
                    [
                      ...Array.from({ length: concurrency }, () =>
                        postgresWorkerSlot(errorBackoffMs, storage.port),
                      ),
                      maintenance(options.recoverStuckJobs !== false, storage.port),
                    ],
                    { concurrency: "unbounded", discard: true },
                  );
                }
                const clients = yield* Effect.acquireRelease(
                  Effect.sync(() => createBlockingClients(concurrency)),
                  (active) => Effect.sync(() => active.forEach(disconnectBlockingClient)),
                );
                return yield* Effect.all(
                  [
                    ...clients.map((client) => workerSlot(client, errorBackoffMs, storage.port)),
                    maintenance(options.recoverStuckJobs !== false, storage.port),
                  ],
                  { concurrency: "unbounded", discard: true },
                );
              }),
            ),
          ),
        );
        const fiber = yield* Effect.race(Deferred.await(stopGate), active).pipe(Effect.forkScoped);
        return {
          drain: (limit) => drainMediaQueues(options, storage.port, limit),
          reconcile: workerAttempt("reconcile", () =>
            process.env.TRANSFER_CATALOGUE_STORE === "postgres"
              ? reconcilePostgresTransferMedia()
              : withObjectStorageProvider(storage.port, reconcileTransferMedia),
          ),
          start:
            getMediaProcessorMode() === "local"
              ? Effect.void
              : Deferred.succeed(startGate, undefined).pipe(Effect.asVoid),
          stop: Deferred.succeed(stopGate, undefined).pipe(
            Effect.andThen(Fiber.await(fiber)),
            Effect.asVoid,
          ),
        };
      }),
    );
  }
}

const transferInfrastructureLayer = Layer.mergeAll(ObjectStorageService.layer, RedisService.layer);

function makeMediaLayer(options: DrainMediaQueuesOptions = {}) {
  return Layer.mergeAll(
    AlbumOperationsService.layer.pipe(Layer.provide(ObjectStorageService.layer)),
    MediaWorkerService.layer(options).pipe(Layer.provide(transferInfrastructureLayer)),
    MediaMaintenanceService.layer.pipe(Layer.provide(transferInfrastructureLayer)),
    TransferOperationsService.layer.pipe(Layer.provide(transferInfrastructureLayer)),
    TransferMediaOperationsService.layer.pipe(Layer.provide(transferInfrastructureLayer)),
    WordMediaService.layer.pipe(Layer.provide(ObjectStorageService.layer)),
    WordOperationsService.layer.pipe(Layer.provide(ObjectStorageService.layer)),
  );
}

export type MediaServices =
  | AlbumOperationsService
  | MediaMaintenanceService
  | MediaWorkerService
  | TransferOperationsService
  | TransferMediaOperationsService
  | WordMediaService
  | WordOperationsService;

let mediaWorkerRuntime = makeManagedRuntimeHost(makeMediaLayer(), "Media and transfers");

export function runMediaEffect<A, E>(
  effect: Effect.Effect<A, E, MediaServices>,
  signal?: AbortSignal,
) {
  return mediaWorkerRuntime.run(effect, signal);
}

async function startMediaWorkerLoop(options: DrainMediaQueuesOptions = {}): Promise<void> {
  if (getMediaProcessorMode() === "local") return;
  if (
    process.env.ALBUM_STORE === "postgres" &&
    process.env.ALBUM_OBJECT_DELETION_RUNNER !== "postgres"
  )
    throw new Error("Postgres albums require ALBUM_OBJECT_DELETION_RUNNER=postgres");
  if (
    process.env.ALBUM_OBJECT_DELETION_RUNNER === "postgres" &&
    process.env.ALBUM_STORE !== "postgres"
  )
    throw new Error("Postgres album deletion runner requires ALBUM_STORE=postgres");
  if (process.env.TRANSFER_MEDIA_JOB_STORE === "postgres") requirePostgresWorkerStatus();
  if (options.concurrency !== undefined || options.errorBackoffMs !== undefined) {
    // Custom startup settings are used by isolated worker hosts and tests. Release the existing
    // scoped runtime before replacing it so there is still exactly one Media runtime and no idle
    // provider resources are left behind.
    await mediaWorkerRuntime.dispose();
    mediaWorkerRuntime = makeManagedRuntimeHost(makeMediaLayer(options), "Media and transfers");
  }
  await mediaWorkerRuntime.run(
    Effect.gen(function* () {
      yield* (yield* MediaWorkerService).start;
    }),
  );
}

async function stopMediaWorkerLoop(): Promise<void> {
  try {
    await mediaWorkerRuntime.run(
      Effect.gen(function* () {
        yield* (yield* MediaWorkerService).stop;
      }),
    );
  } finally {
    await stopTransferMediaWorkerStatus();
  }
}

async function disposeMediaWorkerRuntime(): Promise<void> {
  try {
    await mediaWorkerRuntime.dispose();
  } finally {
    // SSE can acquire its subscriber even when no media workflow has built the lazy Layer.
    await closeTransferMediaEventSubscriber({ permanent: true });
  }
}

function drainMediaQueuesUntilIdle(): Promise<DrainMediaQueuesResult> {
  return runMediaEffect(
    Effect.gen(function* () {
      return yield* (yield* MediaWorkerService).drain();
    }),
  );
}

export {
  disposeMediaWorkerRuntime,
  drainMediaQueuesUntilIdle,
  startMediaWorkerLoop,
  stopMediaWorkerLoop,
};
export type { DrainMediaQueuesOptions, DrainMediaQueuesResult };
