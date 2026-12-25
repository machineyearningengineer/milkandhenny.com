import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  deleteObject,
  deleteObjects,
  headObject,
  listObjects,
  listPrefixes,
  uploadBuffer,
} from "@/lib/platform/r2.server";

let storage: ChildProcess;

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

beforeAll(async () => {
  const port = await freePort();
  storage = spawn(process.execPath, ["scripts/test-s3-server.mjs"], {
    env: { ...process.env, TEST_S3_PORT: String(port) },
    stdio: ["ignore", "pipe", "inherit"],
  });
  await new Promise((resolve) => storage.stdout?.once("data", resolve));
  for (const [name, value] of Object.entries({
    R2_ACCOUNT_ID: "test",
    R2_PUBLIC_ACCESS_KEY: "key",
    R2_PUBLIC_SECRET_KEY: "secret",
    R2_PRIVATE_ACCESS_KEY: "key",
    R2_PRIVATE_SECRET_KEY: "secret",
    R2_PUBLIC_BUCKET: "public",
    R2_PRIVATE_BUCKET: "private",
    S3_ENDPOINT: `http://127.0.0.1:${port}`,
  })) {
    vi.stubEnv(name, value);
  }
});

afterAll(() => {
  vi.unstubAllEnvs();
  storage.kill();
});

describe("browser test storage", () => {
  const scope = "private" as const;
  const put = (key: string, inScope: "private" | "public" = scope) =>
    uploadBuffer(key, Buffer.from("12345"), "text/plain", { scope: inScope });

  it("lists and deletes like a real bucket", async () => {
    expect(await listObjects("", { scope })).toEqual([]);

    const startedAt = Date.now();
    await put("transfers/b/one & <two> é.txt");
    await put("transfers/a/file.txt");
    await put("words/file.txt");
    await put("transfers/public.txt", "public");

    const listed = await listObjects("transfers/", { scope });
    expect(listed.map(({ key, size }) => ({ key, size }))).toEqual([
      { key: "transfers/a/file.txt", size: 5 },
      { key: "transfers/b/one & <two> é.txt", size: 5 },
    ]);
    expect(listed[0].lastModified?.getTime()).toBeGreaterThanOrEqual(startedAt);
    expect(await listPrefixes("transfers/", { scope })).toEqual(["transfers/a/", "transfers/b/"]);

    await deleteObjects(["transfers/b/one & <two> é.txt"], { scope });
    await deleteObject("words/file.txt", { scope });
    expect((await listObjects("", { scope })).map(({ key }) => key)).toEqual([
      "transfers/a/file.txt",
    ]);
    expect((await headObject("transfers/public.txt", { scope: "public" })).exists).toBe(true);
  });
});
