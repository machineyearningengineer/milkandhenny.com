import { Effect, Layer } from "effect";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

import { TransferOperationsService } from "@/features/transfers/transfer-operations-service.server";
import { appendFinalize } from "@/features/transfers/append.server";
import { getPostgresTransfer } from "@/features/transfers/catalogue-postgres.server";
import {
  createTransfer,
  getTransfer,
  listTransfers,
  validateDeleteToken,
} from "@/features/transfers/store.server";
import { ObjectStorageService, RedisService } from "@/lib/platform/provider-services.server";
import { r2ObjectStorageProvider } from "@/lib/platform/object-storage-provider-context.server";
import { query } from "@/lib/platform/postgres.server";
import { applySchema, closeDatabase, describeWithDatabase } from "../helpers/postgres";

const layer = TransferOperationsService.layer.pipe(
  Layer.provide(Layer.mergeAll(ObjectStorageService.layer, RedisService.layer)),
);

function run<A, E>(effect: Effect.Effect<A, E, TransferOperationsService>) {
  return Effect.runPromise(effect.pipe(Effect.provide(layer)));
}

describeWithDatabase("Postgres transfer upload workflow", () => {
  beforeAll(applySchema);
  afterAll(closeDatabase);
  beforeEach(async () => {
    vi.stubEnv("DATA_ENCRYPTION_KEY", "integration-data-encryption-root-at-least-32-characters");
    vi.stubEnv("AUTH_SECRET", "integration-test-transfer-secret-at-least-32-bytes");
    vi.stubEnv("TRANSFER_CATALOGUE_STORE", "postgres");
    vi.stubEnv("TRANSFER_MEDIA_JOB_STORE", "postgres");
    await query("truncate transfers cascade");
    await query("truncate media_object_operations");
    vi.spyOn(r2ObjectStorageProvider, "presignPutUrl").mockResolvedValue(
      "https://example.test/put",
    );
    vi.spyOn(r2ObjectStorageProvider, "headObject").mockResolvedValue({ exists: true, size: 123 });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it("commits upload metadata and its media job together without a Redis writer", async () => {
    const files = [{ mediaId: "photo", name: "photo.jpg", size: 123, type: "image/jpeg" }];
    const input = {
      transferId: "postgres-upload-one",
      deleteToken: "private-token",
      actorJti: "upload-session",
      expiresSeconds: 3600,
      files,
    };
    expect(
      await run(
        TransferOperationsService.use((service) =>
          service.presignUpload({ ...input, uploadUrlTtlSeconds: 3600 }),
        ),
      ),
    ).toMatchObject({ status: "ready" });
    const finalized = await run(
      TransferOperationsService.use((service) => service.finalizeUpload(input)),
    );
    expect(finalized).toMatchObject({ status: "completed", totalSize: 123 });
    expect((await getPostgresTransfer(input.transferId))?.files).toMatchObject([
      { id: "photo", processingStatus: "queued", processingRoute: "worker_image" },
    ]);
    expect((await getTransfer(input.transferId))?.id).toBe(input.transferId);
    expect((await listTransfers()).map((transfer) => transfer.id)).toContain(input.transferId);
    expect(await validateDeleteToken(input.transferId, input.deleteToken)).toBe(true);
    expect(await validateDeleteToken(input.transferId, "wrong")).toBe(false);
    await expect(createTransfer((await getTransfer(input.transferId))!, 3600)).rejects.toThrow(
      "Legacy transfer mutation is unavailable",
    );
    expect(
      await query<{ count: string }>(
        "select count(*)::text as count from transfer_media_jobs where transfer_id=$1",
        [input.transferId],
      ),
    ).toEqual([{ count: "1" }]);
    expect(
      await run(TransferOperationsService.use((service) => service.finalizeUpload(input))),
    ).toMatchObject({
      status: "completed",
      deduplicated: true,
    });
  });

  it("retains the reservation when the uploaded object is missing and allows retry", async () => {
    const input = {
      transferId: "postgres-upload-retry",
      deleteToken: "private-token",
      actorJti: "upload-session",
      expiresSeconds: 3600,
      files: [{ mediaId: "photo", name: "photo.jpg", size: 123 }],
    };
    await run(
      TransferOperationsService.use((service) =>
        service.presignUpload({ ...input, uploadUrlTtlSeconds: 3600 }),
      ),
    );
    vi.mocked(r2ObjectStorageProvider.headObject).mockResolvedValueOnce({ exists: false });
    expect(
      await run(TransferOperationsService.use((service) => service.finalizeUpload(input))),
    ).toMatchObject({
      status: "size-mismatch",
      filename: "photo.jpg",
    });
    expect(await getPostgresTransfer(input.transferId)).toBeNull();
    expect(
      await query<{ count: string }>(
        "select count(*)::text as count from transfer_upload_reservations where transfer_id=$1",
        [input.transferId],
      ),
    ).toEqual([{ count: "1" }]);
    expect(
      await run(TransferOperationsService.use((service) => service.finalizeUpload(input))),
    ).toMatchObject({
      status: "completed",
    });
  });

  it("reserves append capacity and commits a RAW pair with its job", async () => {
    const initial = {
      transferId: "postgres-append-one",
      deleteToken: "private-token",
      actorJti: "upload-session",
      expiresSeconds: 3600,
      files: [{ mediaId: "photo", name: "photo.jpg", size: 123 }],
    };
    await run(
      TransferOperationsService.use((service) =>
        service.presignUpload({ ...initial, uploadUrlTtlSeconds: 3600 }),
      ),
    );
    await run(TransferOperationsService.use((service) => service.finalizeUpload(initial)));
    const files = [{ mediaId: "raw", name: "photo.dng", size: 123 }];
    expect(
      await run(
        TransferOperationsService.use((service) =>
          service.presignAppend({
            transferId: initial.transferId,
            files,
            uploadUrlTtlSeconds: 3600,
            maxFiles: 2,
            maxTotalBytes: 246,
          }),
        ),
      ),
    ).toMatchObject({ status: "ready" });
    const appended = await run(
      TransferOperationsService.use((service) =>
        service.finalizeAppend({
          transferId: initial.transferId,
          files,
          maxFiles: 2,
          maxTotalBytes: 246,
        }),
      ),
    );
    expect(appended).toMatchObject({ status: "completed", addedCount: 1 });
    const transfer = await getPostgresTransfer(initial.transferId);
    expect(transfer?.groups).toMatchObject([
      { type: "raw_pair", members: [{ fileId: "photo" }, { fileId: "raw" }] },
    ]);
    expect(
      await query<{ count: string }>(
        "select count(*)::text as count from transfer_media_jobs where transfer_id=$1",
        [initial.transferId],
      ),
    ).toEqual([{ count: "2" }]);
  });

  it("accepts the same guest photo twice and never hands out the delete link", async () => {
    const initial = {
      transferId: "postgres-guest-album",
      deleteToken: "private-token",
      actorJti: "upload-session",
      expiresSeconds: 3600,
      files: [{ mediaId: "photo", name: "photo.jpg", size: 123 }],
    };
    await run(
      TransferOperationsService.use((service) =>
        service.presignUpload({ ...initial, uploadUrlTtlSeconds: 3600 }),
      ),
    );
    await run(TransferOperationsService.use((service) => service.finalizeUpload(initial)));
    const send = async () => {
      const response = await appendFinalize(
        new Request("http://localhost/api/drop/finalize", { method: "POST" }),
        initial.transferId,
        [{ name: "photo.jpg", size: 123 }],
        { hideOwnerLink: true },
      );
      return { status: response.status, body: await response.text() };
    };
    const again = await send();
    expect(again.status).toBe(200);
    expect(JSON.parse(again.body)).toMatchObject({ addedCount: 0, deduplicated: true });
    expect(again.body).not.toContain("private-token");
    expect(again.body).not.toContain("adminUrl");
    expect((await getPostgresTransfer(initial.transferId))?.files).toHaveLength(1);
  });

  it("tombstones on owner takedown and stages private-object deletion", async () => {
    const input = {
      transferId: "postgres-delete-one",
      deleteToken: "private-token",
      actorJti: "upload-session",
      expiresSeconds: 3600,
      files: [{ mediaId: "photo", name: "photo.jpg", size: 123 }],
    };
    await run(
      TransferOperationsService.use((service) =>
        service.presignUpload({ ...input, uploadUrlTtlSeconds: 3600 }),
      ),
    );
    await run(TransferOperationsService.use((service) => service.finalizeUpload(input)));
    expect(
      await run(
        TransferOperationsService.use((service) =>
          service.takedown({ id: input.transferId, token: input.deleteToken }),
        ),
      ),
    ).toEqual({ authorised: true, deletedFiles: 0, dataDeleted: true });
    expect(await getTransfer(input.transferId)).toBeNull();
    expect(
      await query<{ count: string }>(
        "select count(*)::text as count from media_object_operations where owner_kind='transfer' and owner_id=$1",
        [input.transferId],
      ),
    ).toEqual([{ count: "5" }]);
  });

  it("expires transfer rows through Postgres cleanup without a Redis index", async () => {
    const input = {
      transferId: "postgres-expire-one",
      deleteToken: "private-token",
      actorJti: "upload-session",
      expiresSeconds: 3600,
      files: [{ mediaId: "photo", name: "photo.jpg", size: 123 }],
    };
    await run(
      TransferOperationsService.use((service) =>
        service.presignUpload({ ...input, uploadUrlTtlSeconds: 3600 }),
      ),
    );
    await run(TransferOperationsService.use((service) => service.finalizeUpload(input)));
    await query(
      "update transfers set created_at=now()-interval '2 hours', expires_at=now()-interval '1 hour' where id=$1",
      [input.transferId],
    );
    expect(await run(TransferOperationsService.use((service) => service.cleanup("index")))).toEqual(
      {
        mode: "index",
        expiredIndexEntries: 1,
        scannedPrefixes: 0,
        deletedObjects: 0,
      },
    );
    expect(await getTransfer(input.transferId)).toBeNull();
  });

  it("stages old orphan R2 keys during deep cleanup", async () => {
    const orphanId = "postgres-orphan-one";
    const key = `transfers/${orphanId}/originals/late.jpg`;
    vi.spyOn(r2ObjectStorageProvider, "listPrefixes").mockResolvedValue([`transfers/${orphanId}/`]);
    vi.spyOn(r2ObjectStorageProvider, "listObjects").mockResolvedValue([
      { key, size: 1, lastModified: new Date("2026-09-20T00:00:00.000Z") },
    ]);
    expect(
      await run(TransferOperationsService.use((service) => service.cleanup("deep"))),
    ).toMatchObject({
      mode: "deep",
      scannedPrefixes: 1,
      stagedObjects: 1,
      deletedObjects: 0,
    });
    expect(
      await query<{ target_key: string }>(
        "select target_key from media_object_operations where owner_kind='transfer' and owner_id=$1",
        [orphanId],
      ),
    ).toEqual([{ target_key: key }]);
  });
});
