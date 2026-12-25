import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

import {
  createWord,
  deleteWord,
  getWord,
  getWordMeta,
  inspectWordPersistence,
  listAllWords,
  updateWord,
} from "@/features/words/store.server";
import { WordRevisionConflictError } from "@/features/words/word-postgres.server";
import { runWordMediaReconcileBatch } from "@/features/words/media-reconcile.server";
import { runWordMediaDeletionBatch } from "@/features/words/media-deletions.server";
import {
  r2ObjectStorageProvider,
  withObjectStorageProvider,
} from "@/lib/platform/object-storage-provider-context.server";
import { currentOperationSignal } from "@/lib/platform/operation-context.server";
import { query } from "@/lib/platform/postgres.server";
import { createObjectBuckets } from "../helpers/object-buckets";
import { applySchema, closeDatabase, describeWithDatabase } from "../helpers/postgres";

describeWithDatabase("Postgres words", () => {
  beforeAll(async () => {
    vi.stubEnv("WORD_STORE", "postgres");
    await applySchema();
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await closeDatabase();
  });
  beforeEach(async () => {
    await query("truncate words cascade");
  });

  it("stores Markdown and immutable revisions with the existing word shape", async () => {
    const created = await createWord({
      slug: "first-word",
      title: "First word",
      markdown: "A line\n\nSecond line",
      type: "note",
      visibility: "private",
      tags: [" Jazz ", "jazz"],
    });
    expect(created.meta.revision).toBe(1);
    expect(await getWord(created.meta.slug)).toEqual(created);
    expect((await getWordMeta(created.meta.slug))?.tags).toEqual(["jazz"]);

    const updated = await updateWord(created.meta.slug, {
      markdown: "Changed exactly",
      title: "Changed",
      expectedUpdatedAt: created.meta.updatedAt,
    });
    expect(updated?.meta.revision).toBe(2);
    expect(updated?.markdown).toBe("Changed exactly");
    const revisions = await query<{ revision: number; markdown: string }>(
      "select revision, markdown from word_revisions where slug = $1 order by revision",
      [created.meta.slug],
    );
    expect(revisions).toEqual([
      { revision: 1, markdown: "A line\n\nSecond line" },
      { revision: 2, markdown: "Changed exactly" },
    ]);
    expect((await listAllWords({ includeNonPublic: true })).map(({ slug }) => slug)).toEqual([
      created.meta.slug,
    ]);
    expect((await inspectWordPersistence()).missingBodies).toEqual([]);
    expect(await deleteWord(created.meta.slug)).toBe(true);
    expect(await getWord(created.meta.slug)).toBeNull();
  });

  it("refuses concurrent creates and stale edits without losing the winning revision", async () => {
    const input = { slug: "same-word", title: "Same", markdown: "Original" };
    const creates = await Promise.allSettled([createWord(input), createWord(input)]);
    expect(creates.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
    expect(creates.filter(({ status }) => status === "rejected")).toHaveLength(1);
    const original = await getWord(input.slug);
    if (!original) throw new Error("Expected word");
    const edits = await Promise.allSettled([
      updateWord(input.slug, { title: "One" }),
      updateWord(input.slug, { title: "Two" }),
    ]);
    expect(edits.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
    expect(
      edits.filter(
        (result) =>
          result.status === "rejected" && result.reason instanceof WordRevisionConflictError,
      ),
    ).toHaveLength(1);
    expect((await getWord(input.slug))?.meta.revision).toBe(2);
  });

  it("keeps a newly public word hidden until its media move is durable and retryable", async () => {
    const key = "words/media/moving-word/photo.webp";
    await createWord({
      slug: "moving-word",
      title: "Moving",
      markdown: "Body",
      visibility: "private",
    });
    const changed = await updateWord("moving-word", { visibility: "public" });
    expect(changed?.meta.mediaScopeDirty).toBe(true);
    expect((await listAllWords()).map((word) => word.slug)).not.toContain("moving-word");

    const source = [{ key, size: 1, lastModified: new Date() }];
    const listObjects = vi.fn(async (_prefix: string, options: { scope: string }) =>
      options.scope === "private" ? source : [],
    );
    const copyObject = vi
      .fn()
      .mockRejectedValueOnce(new Error("R2 unavailable"))
      .mockResolvedValue(undefined);
    const deleteObjects = vi.fn(async () => 1);
    const provider = { ...r2ObjectStorageProvider, listObjects, copyObject, deleteObjects };
    await expect(
      withObjectStorageProvider(provider, () => runWordMediaReconcileBatch(1, "moving-word")),
    ).rejects.toThrow("R2 unavailable");
    expect((await getWordMeta("moving-word"))?.mediaScopeDirty).toBe(true);

    expect(
      await withObjectStorageProvider(provider, () => runWordMediaReconcileBatch(1, "moving-word")),
    ).toBe(1);
    expect(copyObject).toHaveBeenCalledWith(key, key, {
      sourceScope: "private",
      destinationScope: "public",
    });
    expect(deleteObjects).toHaveBeenCalledWith([key], { scope: "private" });
    expect((await getWordMeta("moving-word"))?.mediaScopeDirty).toBe(false);
    expect((await listAllWords()).map((word) => word.slug)).toContain("moving-word");
  });

  it("records word media cleanup before deletion and blocks slug reuse until it completes", async () => {
    const slug = "deleting-word";
    const key = `words/media/${slug}/photo.webp`;
    await createWord({ slug, title: "Deleting", markdown: "Body", visibility: "private" });
    const listObjects = vi.fn(async (_prefix: string, options: { scope: string }) =>
      options.scope === "private" ? [{ key, size: 1, lastModified: new Date() }] : [],
    );
    const deleteObject = vi.fn(async () => undefined);
    const provider = {
      ...r2ObjectStorageProvider,
      isConfigured: () => true,
      listObjects,
      deleteObject,
    };
    expect(await withObjectStorageProvider(provider, () => deleteWord(slug))).toBe(true);
    expect(await getWord(slug)).toBeNull();
    await expect(
      createWord({ slug, title: "New", markdown: "New", visibility: "private" }),
    ).rejects.toThrow("Word media deletion is still in progress");
    const pending = await query<{ target_key: string; status: string }>(
      `select target_key,status from media_object_operations
         where owner_kind='word' and owner_id=$1`,
      [slug],
    );
    expect(pending).toEqual([{ target_key: key, status: "pending" }]);

    const result = await withObjectStorageProvider(provider, () =>
      runWordMediaDeletionBatch("word-delete-test"),
    );
    expect(result.completed).toBe(1);
    expect(deleteObject).toHaveBeenCalledWith(key, { scope: "private" });
    const recreated = await createWord({
      slug,
      title: "New",
      markdown: "New",
      visibility: "private",
    });
    expect(recreated.meta.revision).toBe(2);
  });

  it("moves the other words when one keeps failing", async () => {
    const slugs = ["a-stuck-0", "a-stuck-1", "b-fine"];
    const storage = createObjectBuckets({
      private: slugs.map((slug) => `words/media/${slug}/photo.webp`),
    });
    const { copyObject } = storage.provider;
    storage.provider.copyObject = async (source, destination, scopes) => {
      if (source.includes("/a-stuck-")) throw new Error("Storage unavailable");
      return copyObject(source, destination, scopes);
    };
    for (const slug of slugs) {
      await createWord({ slug, title: slug, markdown: "Body" });
      await updateWord(slug, { visibility: "public" });
    }

    // The broken words fill a batch of two, so allow a few batches for a different draw.
    const isWaiting = async () => (await getWordMeta("b-fine"))?.mediaScopeDirty;
    for (let batch = 0; batch < 20 && (await isWaiting()); batch += 1) {
      await expect(storage.run(() => runWordMediaReconcileBatch(2))).rejects.toThrow(
        "Storage unavailable",
      );
    }
    expect(await isWaiting()).toBe(false);
    expect(storage.keys("public")).toEqual(["words/media/b-fine/photo.webp"]);
    expect(storage.keys("private")).toHaveLength(2);
  });

  it("moves later words in the same batch as a broken one", async () => {
    const storage = createObjectBuckets({
      private: ["a-broken", "b-fine", "c-fine"].map((slug) => `words/media/${slug}/photo.webp`),
    });
    const { copyObject } = storage.provider;
    storage.provider.copyObject = async (source, destination, scopes) => {
      if (source.includes("/a-broken/")) throw new Error("Storage unavailable");
      return copyObject(source, destination, scopes);
    };
    for (const slug of ["a-broken", "b-fine", "c-fine"]) {
      await createWord({ slug, title: slug, markdown: "Body" });
      await updateWord(slug, { visibility: "public" });
    }

    await expect(storage.run(() => runWordMediaReconcileBatch())).rejects.toThrow(
      "Storage unavailable",
    );
    expect(storage.keys("public")).toEqual([
      "words/media/b-fine/photo.webp",
      "words/media/c-fine/photo.webp",
    ]);
    expect(storage.keys("private")).toEqual(["words/media/a-broken/photo.webp"]);
  });

  const photo = (slug: string, name: string | number = "photo") =>
    `words/media/${slug}/${name}.webp`;

  /** Makes calls for one file wait for `release`, or fail when their signal aborts. */
  function pauseCalls(
    storage: ReturnType<typeof createObjectBuckets>,
    call: "copyObject" | "deleteObjects",
    match: string,
  ) {
    let started = 0;
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    const original = storage.provider[call] as (...args: unknown[]) => Promise<unknown>;
    const paused = async (...args: unknown[]) => {
      if (String(args[0]).includes(match)) {
        started += 1;
        const signal = currentOperationSignal();
        await Promise.race([
          released,
          new Promise((_, reject) =>
            signal?.addEventListener("abort", () => reject(signal.reason), { once: true }),
          ),
        ]);
      }
      return original(...args);
    };
    Object.assign(storage.provider, { [call]: paused });
    return { release, started: () => started };
  }

  function shortenStorageLimit() {
    const realTimeout = AbortSignal.timeout.bind(AbortSignal);
    return vi
      .spyOn(AbortSignal, "timeout")
      .mockImplementation((ms) => realTimeout(ms === 60_000 ? 200 : ms));
  }

  const settledWithin = (ms: number, work: Promise<unknown>) =>
    Promise.race([work, new Promise((resolve) => setTimeout(resolve, ms, "still waiting"))]);

  it("moves the files it can and finishes the rest on the next run", async () => {
    const keys = [1, 2, 3].map((name) => photo("album", name));
    const storage = createObjectBuckets({ public: keys });
    const { copyObject } = storage.provider;
    storage.provider.copyObject = async (source, destination, scopes) => {
      if (source === keys[1]) throw new Error("Storage unavailable");
      return copyObject(source, destination, scopes);
    };
    await createWord({ slug: "album", title: "Album", markdown: "Body", visibility: "public" });
    await updateWord("album", { visibility: "private" });

    await expect(storage.run(() => runWordMediaReconcileBatch())).rejects.toThrow(
      "Storage unavailable",
    );
    expect(storage.keys("private")).toEqual([keys[0], keys[2]]);
    expect(storage.keys("public")).toEqual([keys[1]]);
    expect((await getWordMeta("album"))?.mediaScopeDirty).toBe(true);

    storage.provider.copyObject = copyObject;
    await storage.run(() => runWordMediaReconcileBatch());
    expect(storage.keys("private")).toEqual(keys);
    expect(storage.keys("public")).toEqual([]);
    expect((await getWordMeta("album"))?.mediaScopeDirty).toBe(false);
  });

  it("keeps a published word's files together until all of them are ready", async () => {
    const keys = [1, 2, 3].map((name) => photo("album", name));
    const storage = createObjectBuckets({ private: keys });
    const { copyObject } = storage.provider;
    storage.provider.copyObject = async (source, destination, scopes) => {
      if (source === keys[1]) throw new Error("Storage unavailable");
      return copyObject(source, destination, scopes);
    };
    await createWord({ slug: "album", title: "Album", markdown: "Body" });
    await updateWord("album", { visibility: "public" });
    await expect(storage.run(() => runWordMediaReconcileBatch())).rejects.toThrow();
    expect(storage.keys("private")).toEqual(keys);
  });

  it("moves other words when storage never answers for one", { timeout: 20_000 }, async () => {
    const stuck = ["a-stuck", "z-stuck"];
    const storage = createObjectBuckets({
      private: [...stuck, "m-fine"].map((slug) => photo(slug)),
    });
    for (const slug of [...stuck, "m-fine"]) {
      await createWord({ slug, title: slug, markdown: "Body" });
      await updateWord(slug, { visibility: "public" });
    }
    const copies = pauseCalls(storage, "copyObject", "-stuck/");
    const timeout = shortenStorageLimit();
    const batch = storage
      .run(() => runWordMediaReconcileBatch())
      .then(
        () => "finished",
        () => "failed",
      );
    try {
      expect(await settledWithin(4_000, batch)).toBe("failed");
      expect(storage.keys("public")).toEqual([photo("m-fine")]);
      expect((await updateWord("a-stuck", { title: "Edited" }))?.meta.title).toBe("Edited");
    } finally {
      timeout.mockRestore();
      copies.release();
      await batch;
    }
  });

  it("tries a deletion again when storage never answers", { timeout: 20_000 }, async () => {
    const key = photo("goodbye");
    await createWord({ slug: "goodbye", title: "Goodbye", markdown: "Body" });
    const storage = createObjectBuckets({ private: [key] });
    await storage.run(() => deleteWord("goodbye"));
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    storage.provider.deleteObject = async () => {
      const signal = currentOperationSignal();
      await Promise.race([
        released,
        new Promise((_, reject) =>
          signal?.addEventListener("abort", () => reject(signal.reason), { once: true }),
        ),
      ]);
    };
    const timeout = shortenStorageLimit();
    const batch = storage.run(() => runWordMediaDeletionBatch("words-test"));
    try {
      expect(await settledWithin(4_000, batch)).toMatchObject({ claimed: 1, retried: 1 });
    } finally {
      timeout.mockRestore();
      release();
      await batch;
    }
  });
});
