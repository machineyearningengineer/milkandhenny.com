import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

const email = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock("@/lib/platform/email.server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/platform/email.server")>()),
  sendEmail: email.send,
}));

import { updateAdminNotification } from "@/features/attendee-operations/notifications.server";
import { monitorMediaWorkerHealth } from "@/features/system/media-worker-monitor.server";
import {
  startMediaWorkerLoop,
  stopMediaWorkerLoop,
} from "@/features/system/media-worker-runtime.server";
import { createPostgresTransfer } from "@/features/transfers/catalogue-postgres.server";
import {
  claimPostgresTransferMediaJobs,
  enqueuePostgresTransferMediaJob,
  failPostgresTransferMediaJob,
  type ClaimedPostgresTransferMediaJob,
} from "@/features/transfers/media-jobs-postgres.server";
import { reconcilePostgresTransferMedia } from "@/features/transfers/media-reconcile-postgres.server";
import { getGenerationTransferAssetKeys } from "@/features/transfers/media-state";
import { updateTransferMediaWorkerStatus } from "@/features/transfers/media-worker-status.server";
import { getPool, query, transaction } from "@/lib/platform/postgres.server";
import { applySchema, closeDatabase, describeWithDatabase, truncateAll } from "../helpers/postgres";

const TRANSFER_ID = "worker-monitor-one";
const heartbeat = () =>
  updateTransferMediaWorkerStatus({ lastHeartbeatAt: new Date().toISOString() });

/** Move the clock on by moving every stored time back, so the SQL keeps using the real clock. */
async function advance(minutes: number): Promise<void> {
  await transaction(async (client) => {
    const shift = async (table: string, columns: string[]) => {
      await client.query(
        `update ${table} set ${columns.map((column) => `${column}=${column}-$1*interval '1 minute'`).join(",")}`,
        [minutes],
      );
    };
    await shift("transfers", ["created_at", "expires_at"]);
    await shift("transfer_files", [
      "enqueued_at",
      "processing_started_at",
      "processing_completed_at",
    ]);
    await shift("transfer_media_jobs", [
      "available_at",
      "enqueued_at",
      "lease_until",
      "completed_at",
    ]);
    await shift("media_worker_instances", [
      "started_at",
      "last_heartbeat_at",
      "last_processed_at",
      "last_error_at",
    ]);
  });
}

async function activeKinds(): Promise<string[]> {
  const rows = await query<{ kind: string }>(
    `select e.kind from admin_notifications n join attendee_domain_events e on e.id=n.source_event_id
      where n.status in ('new','in-progress') order by e.kind`,
  );
  return rows.map(({ kind }) => kind);
}

async function enqueue(id: string): Promise<void> {
  const keys = getGenerationTransferAssetKeys(TRANSFER_ID, `${id}.dng`, "worker_raw", id, 1);
  await transaction((client) =>
    enqueuePostgresTransferMediaJob(
      client,
      {
        transferId: TRANSFER_ID,
        file: { name: `${id}.dng`, mediaId: id, size: 100 },
        mediaId: id,
        storageKey: `transfers/${TRANSFER_ID}/original/${id}.dng`,
        mimeType: "image/x-adobe-dng",
        processingRoute: "worker_raw",
        expectedThumbKey: keys.thumbKey,
        expectedFullKey: keys.fullKey,
        attempt: 1,
        enqueuedAt: new Date().toISOString(),
      },
      1,
    ),
  );
}

/** Fail real attempts, with a sweep between jobs, until only the last attempt of all is left. */
async function claimLastAttempt(id: string): Promise<ClaimedPostgresTransferMediaJob> {
  await enqueue(id);
  for (let attempt = 1; attempt <= 20; attempt += 1) {
    const [claim] = await claimPostgresTransferMediaJobs("monitor-test");
    if (claim?.job.mediaId !== id) throw new Error("Expected the next attempt");
    if (attempt === 20) return claim;
    await fail(claim);
    if (attempt % 5 === 0)
      expect(await reconcilePostgresTransferMedia()).toMatchObject({ filesRepaired: 1 });
  }
  throw new Error("Expected a last attempt");
}

async function fail(claim: ClaimedPostgresTransferMediaJob): Promise<void> {
  expect(
    await failPostgresTransferMediaJob(claim.id, claim.claimToken, "worker_processing_failed", 0),
  ).toBe(true);
}

async function failPermanently(id: string): Promise<void> {
  await fail(await claimLastAttempt(id));
}

/** Wait until the worker's current queries finish; only the suite lock keeps a connection. */
async function settle(): Promise<void> {
  for (let quiet = 0; quiet < 10;) {
    await new Promise<void>((resolve) => setImmediate(resolve));
    const pool = getPool()!;
    quiet = pool.totalCount - pool.idleCount === 1 && pool.waitingCount === 0 ? quiet + 1 : 0;
  }
}

describeWithDatabase("media worker alerts", () => {
  beforeAll(applySchema);
  afterAll(async () => {
    vi.unstubAllEnvs();
    await closeDatabase();
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  beforeEach(async () => {
    vi.stubEnv("APP_BASE_URL", "https://milkandhenny.com");
    vi.stubEnv("DATA_ENCRYPTION_KEY", "integration-data-encryption-root-at-least-32-characters");
    vi.stubEnv("AUTH_SECRET", "integration-test-transfer-secret-at-least-32-bytes");
    vi.stubEnv("MEDIA_PROCESSOR_MODE", "hybrid");
    vi.stubEnv("TRANSFER_CATALOGUE_STORE", "postgres");
    vi.stubEnv("TRANSFER_MEDIA_JOB_STORE", "postgres");
    vi.stubEnv("MEDIA_WORKER_STATUS_STORE", "postgres");
    await truncateAll();
    await query("truncate transfers cascade");
    await query("truncate media_worker_instances");
    await createPostgresTransfer({
      id: TRANSFER_ID,
      title: "Monitored transfer",
      deleteToken: "private-delete-token",
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60_000).toISOString(),
      files: ["raw-one", "raw-two"].map((id) => ({
        id,
        filename: `${id}.dng`,
        kind: "image",
        size: 100,
        mimeType: "image/x-adobe-dng",
        storageKey: `transfers/${TRANSFER_ID}/original/${id}.dng`,
        processingStatus: "queued",
      })),
    });
    await query(
      `insert into admin_alert_recipients
         (id,email_address,email_hash,email_hint,categories,cadence,verified_at)
       values ('operator','operator@example.com',repeat('a',64),'o***','{all}','immediate',now())`,
    );
    email.send.mockReset();
  });

  it("alerts once when every file keeps failing under a live worker", async () => {
    // Without storage credentials every download fails, as in a storage outage.
    vi.stubEnv("R2_ACCOUNT_ID", "");
    vi.stubEnv("S3_ENDPOINT", "");
    vi.stubEnv("MEDIA_RECONCILE_INTERVAL_MS", "");
    vi.stubEnv("MEDIA_WORKER_HEARTBEAT_INTERVAL_MS", "");
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await enqueue("raw-one");
    await enqueue("raw-two");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    let alertedAfter: number | null = null;
    await startMediaWorkerLoop({ concurrency: 1 });
    try {
      for (let minute = 1; minute <= 90; minute += 1) {
        await settle();
        await advance(1);
        await vi.advanceTimersByTimeAsync(60_000);
        await settle();
        const { state } = await monitorMediaWorkerHealth();
        if (state === "alerted") alertedAfter ??= minute;
      }
    } finally {
      vi.useRealTimers();
      await stopMediaWorkerLoop();
    }

    expect(
      await query(
        `select f.retry_count,f.processing_status,count(j.id)::int as jobs,
                sum(j.attempts)::int as attempts
           from transfer_files f join transfer_media_jobs j on j.file_id=f.id
          group by f.id,f.retry_count,f.processing_status`,
      ),
    ).toEqual(
      Array.from({ length: 2 }, () => ({
        retry_count: 3,
        processing_status: "failed",
        jobs: 4,
        attempts: 20,
      })),
    );
    expect(alertedAfter).toBeGreaterThanOrEqual(45);
    expect(alertedAfter).toBeLessThanOrEqual(65);
    expect(await activeKinds()).toEqual(["media.worker.permanent-failure"]);
    expect(await query("select title from admin_notifications")).toEqual([
      { title: "Media files could not be processed" },
    ]);
    expect(email.send).toHaveBeenCalledTimes(1);
  }, 60_000);

  it("reports every outage while an older permanent failure stays open", async () => {
    await failPermanently("raw-one");
    await heartbeat();
    await monitorMediaWorkerHealth();
    expect(await activeKinds()).toEqual(["media.worker.permanent-failure"]);
    expect(email.send).toHaveBeenCalledTimes(1);

    await advance(20);
    await monitorMediaWorkerHealth();
    expect(await activeKinds()).toEqual([
      "media.worker.heartbeat",
      "media.worker.permanent-failure",
    ]);
    expect(email.send).toHaveBeenCalledTimes(2);
    const titles = await query<{ title: string }>("select title from admin_notifications");
    expect(new Set(titles.map(({ title }) => title)).size).toBe(2);
    await advance(5);
    await monitorMediaWorkerHealth();
    expect(email.send).toHaveBeenCalledTimes(2);

    await heartbeat();
    await monitorMediaWorkerHealth();
    expect(await activeKinds()).toEqual(["media.worker.permanent-failure"]);
    expect(email.send).toHaveBeenCalledTimes(2);

    await advance(20);
    await monitorMediaWorkerHealth();
    expect(await activeKinds()).toEqual([
      "media.worker.heartbeat",
      "media.worker.permanent-failure",
    ]);
    expect(email.send).toHaveBeenCalledTimes(3);
  });

  it("reports a permanent failure while a backlog alert is open", async () => {
    const lastAttempt = await claimLastAttempt("raw-one");
    await enqueue("raw-two");
    await advance(20);
    await heartbeat();
    await monitorMediaWorkerHealth();
    expect(await activeKinds()).toEqual(["media.worker.backlog"]);

    await fail(lastAttempt);
    await monitorMediaWorkerHealth();
    expect(await activeKinds()).toEqual(["media.worker.backlog", "media.worker.permanent-failure"]);

    // A stopped worker cannot prove that the backlog has cleared.
    await advance(20);
    await monitorMediaWorkerHealth();
    expect(await activeKinds()).toEqual([
      "media.worker.backlog",
      "media.worker.heartbeat",
      "media.worker.permanent-failure",
    ]);
    expect(email.send).toHaveBeenCalledTimes(3);
  });

  it("reports a later failure after an operator resolves the first alert", async () => {
    await failPermanently("raw-one");
    await heartbeat();
    await monitorMediaWorkerHealth();
    const [notice] = await query<{ id: string }>("select id from admin_notifications");
    await updateAdminNotification({
      id: notice!.id,
      status: "resolved",
      actorId: "root-owner",
      actorType: "root-owner",
      reason: "Known corrupt file",
    });
    await monitorMediaWorkerHealth();
    expect(email.send).toHaveBeenCalledTimes(1);

    await failPermanently("raw-two");
    await monitorMediaWorkerHealth();
    expect(email.send).toHaveBeenCalledTimes(2);
  });
});
