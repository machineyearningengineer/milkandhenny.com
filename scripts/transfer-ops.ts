/**
 * Transfer media maintenance that needs the server's own environment.
 *
 * Everything with a site route (upload, append, list, delete, cleanup, retry) goes through that
 * route instead. These three have none, so they still connect to the database directly.
 */

import { Effect } from "effect";

import "./r2-client";
import { getTransferMediaQueueLength } from "../features/transfers/media-queue.server";
import { MediaWorkerService, runMediaEffect } from "../features/system/media-worker-runtime.server";
import { TransferMediaOperationsService } from "../features/transfers/transfer-media-operations-service.server";
import { getRedis } from "../lib/platform/redis.server";

/** Legacy stores fall back to memory without Redis, which would silently do nothing here. */
function requireRedis(): void {
  const redis = getRedis();
  if (!redis) {
    throw new Error(
      "Redis not configured. Transfer metadata requires Redis to persist.\n" +
        "Add REDIS_REST_URL and REDIS_REST_TOKEN to .env.local.",
    );
  }
}

type ReconcileTransferMediaResult = {
  scannedTransfers: number;
  updatedTransfers: number;
  queueLength: number;
};

type ClearTransferMediaQueueResult = {
  deletedKeys: number;
  queueLengthBefore: number;
  processingLengthBefore: number;
  cancelledJobs?: number;
};

async function drainTransferMediaQueue(limit = 8): Promise<{
  processedJobs: number;
  succeeded: number;
  failed: number;
  skipped: number;
  queueLength: number;
}> {
  if (process.env.TRANSFER_MEDIA_JOB_STORE !== "postgres") requireRedis();
  const result = await runMediaEffect(
    Effect.gen(function* () {
      return yield* (yield* MediaWorkerService).drain(limit);
    }),
  );
  return { ...result, queueLength: await getTransferMediaQueueLength() };
}

async function reconcileTransferMedia(
  onProgress?: (msg: string) => void,
): Promise<ReconcileTransferMediaResult> {
  if (process.env.TRANSFER_CATALOGUE_STORE !== "postgres") requireRedis();
  onProgress?.("Reconciling active transfers...");
  const result = await runMediaEffect(
    Effect.gen(function* () {
      const media = yield* TransferMediaOperationsService;
      const reconciled = yield* media.reconcile;
      const queueLength = yield* media.queueLength;
      return { reconciled, queueLength };
    }),
  );
  return {
    scannedTransfers: result.reconciled.transfersScanned,
    updatedTransfers: result.reconciled.transfersRepaired,
    queueLength: result.queueLength,
  };
}

async function clearTransferMediaQueue(): Promise<ClearTransferMediaQueueResult> {
  if (process.env.TRANSFER_MEDIA_JOB_STORE !== "postgres") requireRedis();
  return runMediaEffect(
    Effect.gen(function* () {
      return yield* (yield* TransferMediaOperationsService).clearQueue;
    }),
  );
}

export { drainTransferMediaQueue, clearTransferMediaQueue, reconcileTransferMedia };
