import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

import { disposeMediaWorkerRuntime } from "@/features/system/media-worker-runtime.server";
import { getPostgresTransfer } from "@/features/transfers/catalogue-postgres.server";
import { r2ObjectStorageProvider } from "@/lib/platform/object-storage-provider-context.server";
import { query } from "@/lib/platform/postgres.server";
import { POST as abandon } from "@/src/routes/api/upload/transfer/abandon/route";
import { POST as appendFinalize } from "@/src/routes/api/upload/transfer/append/finalize/route";
import { POST as appendPresign } from "@/src/routes/api/upload/transfer/append/presign/route";
import { POST as finalize } from "@/src/routes/api/upload/transfer/finalize/route";
import { POST as presign } from "@/src/routes/api/upload/transfer/presign/route";
import { POST as resume } from "@/src/routes/api/upload/transfer/resume/route";
import { AdminApiError } from "../../scripts/admin-control";
import {
  appendTransfer,
  uploadTransfer,
  type TransferRequest,
} from "../../scripts/transfers-remote";
import { applySchema, closeDatabase, describeWithDatabase } from "../helpers/postgres";

const session = vi.hoisted(() => ({ jti: "session-one" }));

vi.mock("@/features/auth/auth.server", () => ({
  requireAuthWithPayload: async () => ({
    error: null,
    payload: { role: "admin", jti: session.jti },
    actorId: "root-owner",
    actorType: "root-owner",
  }),
}));
vi.mock("@/lib/platform/r2.server", async (original) => ({
  ...(await original<typeof import("@/lib/platform/r2.server")>()),
  isTransferStorageConfigured: () => true,
}));

const baseUrl = "https://milkandhenny.test";
const routes: Record<string, (request: Request) => Promise<Response>> = {
  "/api/upload/transfer/abandon": abandon,
  "/api/upload/transfer/append/finalize": appendFinalize,
  "/api/upload/transfer/append/presign": appendPresign,
  "/api/upload/transfer/finalize": finalize,
  "/api/upload/transfer/presign": presign,
  "/api/upload/transfer/resume": resume,
};

/** The site as the CLI sees it: real handlers and Postgres, with object storage in memory. */
const request: TransferRequest = async (_method, route, body) => {
  const response = await routes[route](
    new Request(new URL(route, baseUrl), { method: "POST", body: JSON.stringify(body) }),
  );
  const data = (await response.json()) as { error?: string };
  if (!response.ok) throw new AdminApiError(data.error ?? "failed", response.status);
  return data;
};

describeWithDatabase("transfer uploads through the site", () => {
  let dir: string;
  let stored: Map<string, Buffer>;
  let failUploadsFor: string | null;
  const checkpoint = () => path.join(dir, ".mah-transfer-upload.checkpoint.json");
  const write = (name: string, contents: string) =>
    fs.writeFileSync(path.join(dir, name), contents);
  const upload = (options: { title?: string; expires?: string; send?: TransferRequest } = {}) =>
    uploadTransfer({
      baseUrl,
      dir,
      title: options.title ?? "Contract",
      expires: options.expires ?? "7d",
      request: options.send ?? request,
    });

  beforeAll(applySchema);
  afterAll(async () => {
    await disposeMediaWorkerRuntime();
    await closeDatabase();
  });
  beforeEach(async () => {
    vi.stubEnv("DATA_ENCRYPTION_KEY", "integration-data-encryption-root-at-least-32-characters");
    vi.stubEnv("AUTH_SECRET", "integration-test-transfer-secret-at-least-32-bytes");
    vi.stubEnv("TRANSFER_CATALOGUE_STORE", "postgres");
    vi.stubEnv("TRANSFER_MEDIA_JOB_STORE", "postgres");
    await query("truncate transfers cascade");
    await query("truncate transfer_upload_reservations");
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "mah-transfer-cli-"));
    stored = new Map();
    failUploadsFor = null;
    session.jti = "session-one";
    vi.spyOn(r2ObjectStorageProvider, "presignPutUrl").mockImplementation(
      async (key) => `https://storage.test/${key}`,
    );
    vi.spyOn(r2ObjectStorageProvider, "headObject").mockImplementation(async (key) => {
      const object = stored.get(key);
      return object ? { exists: true, size: object.byteLength } : { exists: false };
    });
    vi.spyOn(r2ObjectStorageProvider, "listObjects").mockResolvedValue([]);
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      const key = decodeURIComponent(new URL(url).pathname.slice(1));
      const bytes = Buffer.from(await new Response(init.body).arrayBuffer());
      if (failUploadsFor && key.endsWith(failUploadsFor))
        return new Response(null, { status: 500 });
      stored.set(key, bytes);
      return new Response(null, { status: 200 });
    });
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("uploads a folder with its title and expiry, then appends to it", async () => {
    write("agreement.pdf", "agreement");
    write("invoice.pdf", "invoice");
    write("empty.txt", "");
    write(".DS_Store", "ignored");
    const created = await upload();

    expect(created.shareUrl).toMatch(new RegExp(`/t/${created.transfer.id}$`));
    const saved = await getPostgresTransfer(created.transfer.id);
    expect(saved?.title).toBe("Contract");
    expect(saved?.files.map((file) => file.filename).toSorted()).toEqual([
      "agreement.pdf",
      "empty.txt",
      "invoice.pdf",
    ]);
    const days = (Date.parse(created.transfer.expiresAt) - Date.now()) / 86_400_000;
    expect(days).toBeCloseTo(7, 2);
    expect(fs.existsSync(checkpoint())).toBe(false);

    for (const name of ["agreement.pdf", "invoice.pdf", "empty.txt"])
      fs.rmSync(path.join(dir, name));
    write("receipt.pdf", "receipt");
    const appended = await appendTransfer({ request, dir, id: created.transfer.id });
    expect(appended).toMatchObject({ addedCount: 1, transfer: { fileCount: 4 } });
    // The same file again is refused rather than overwritten.
    await expect(appendTransfer({ request, dir, id: created.transfer.id })).rejects.toThrow(
      "Filename already exists",
    );
  });

  it("resumes after a new sign-in and sends only the missing file", async () => {
    write("a.pdf", "first");
    write("b.pdf", "second");
    failUploadsFor = "b.pdf";
    await expect(upload()).rejects.toThrow("Object upload failed for b.pdf");
    const saved = JSON.parse(fs.readFileSync(checkpoint(), "utf8")) as { transferId: string };
    expect(fs.statSync(checkpoint()).mode & 0o777).toBe(0o600);

    failUploadsFor = "a.pdf";
    session.jti = "session-two";
    const result = await upload();
    expect(result.transfer).toMatchObject({ id: saved.transferId, fileCount: 2 });
    expect(fs.existsSync(checkpoint())).toBe(false);
  });

  it("recovers the finished transfer when the final response was lost", async () => {
    write("a.pdf", "first");
    const dropFinalResponse: TransferRequest = async (method, route, body) => {
      const result = await request(method, route, body);
      if (route.endsWith("/finalize")) throw new Error("socket hang up");
      return result;
    };
    await expect(upload({ send: dropFinalResponse })).rejects.toThrow("socket hang up");
    const result = await upload();
    expect(result.transfer.fileCount).toBe(1);
    expect(await query("select id from transfers")).toHaveLength(1);
  });

  it("never finishes an interrupted upload with a file edited since", async () => {
    write("a.pdf", "total 100");
    write("b.pdf", "second");
    failUploadsFor = "b.pdf";
    await expect(upload()).rejects.toThrow("Object upload failed");
    const interrupted = JSON.parse(fs.readFileSync(checkpoint(), "utf8")) as { transferId: string };

    failUploadsFor = null;
    write("a.pdf", "total 999");
    fs.utimesSync(path.join(dir, "a.pdf"), new Date(), new Date(Date.now() + 5_000));
    const result = await upload();
    expect(result.transfer.id).not.toBe(interrupted.transferId);
    expect(stored.get(`transfers/${result.transfer.id}/originals/a.pdf`)?.toString()).toBe(
      "total 999",
    );
  });

  it("will not resume an upload against a different site", async () => {
    write("a.pdf", "first");
    failUploadsFor = "a.pdf";
    await expect(upload()).rejects.toThrow("Object upload failed");
    await expect(
      uploadTransfer({ request, dir, title: "Contract", baseUrl: "http://127.0.0.1:3000" }),
    ).rejects.toThrow(`unfinished upload to ${baseUrl}`);
  });
});
