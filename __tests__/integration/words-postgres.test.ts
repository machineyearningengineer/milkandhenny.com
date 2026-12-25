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
import {
  cleanupOrphanWordMediaFolders,
  scanOrphanWordMediaFolders,
} from "@/features/words/media-maintenance";
import { runWordMediaDeletionBatch } from "@/features/words/media-deletions.server";
import {
  r2ObjectStorageProvider,
  withObjectStorageProvider,
} from "@/lib/platform/object-storage-provider-context.server";
import {
  currentOperationSignal,
  withOperationSignal,
} from "@/lib/platform/operation-context.server";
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

  it("keeps images that are still waiting to follow a visibility change", async () => {
    const keys = ["a", "b", "c"].map((name) => `words/media/waiting-word/${name}.webp`);
    const storage = createObjectBuckets({ private: keys });
    const { copyObject } = storage.provider;
    storage.provider.copyObject = async () => {
      throw new Error("Storage unavailable");
    };
    await createWord({ slug: "waiting-word", title: "Waiting", markdown: "Body" });
    await storage.run(() => updateWord("waiting-word", { visibility: "public" }));
    expect((await getWordMeta("waiting-word"))?.mediaScopeDirty).toBe(true);

    await expect(storage.run(() => cleanupOrphanWordMediaFolders())).rejects.toThrow(
      "Storage unavailable",
    );
    expect(storage.keys("private")).toEqual(keys);
    expect((await storage.run(() => scanOrphanWordMediaFolders())).orphanFolders).toBe(0);

    storage.provider.copyObject = copyObject;
    await storage.run(() => runWordMediaReconcileBatch());
    expect(storage.keys("public")).toEqual(keys);
    expect(storage.keys("private")).toEqual([]);
  });

  it("checks each word again before deleting its folder", async () => {
    const late = "words/media/late-word/photo.webp";
    const storage = createObjectBuckets({
      private: ["words/media/gone/1.webp", "words/media/gone/2.webp", late],
    });
    const { deleteObjects } = storage.provider;
    storage.provider.deleteObjects = async (keys, options) => {
      // Created after the scan, while an earlier folder is being cleaned up.
      if (keys.some((key) => key.includes("/gone/")))
        await createWord({ slug: "late-word", title: "Late", markdown: "Body" });
      return deleteObjects(keys, options);
    };

    const result = await storage.run(() => cleanupOrphanWordMediaFolders());
    expect(storage.keys("private")).toEqual([late]);
    expect(result).toMatchObject({ targetFolders: 2, deletedFolders: 1, deletedObjects: 2 });
  });

  it("removes a stray copy only when the word has the file in the right place", async () => {
    const file = (slug: string, name: string) => `words/media/${slug}/${name}.webp`;
    await createWord({ slug: "open", title: "Open", markdown: "Body", visibility: "public" });
    await createWord({ slug: "closed", title: "Closed", markdown: "Body" });
    const storage = createObjectBuckets({
      public: [file("open", "both"), file("closed", "both"), file("closed", "only")],
      private: [file("open", "both"), file("open", "only"), file("closed", "both")],
    });

    const result = await storage.run(() => cleanupOrphanWordMediaFolders());
    expect(storage.keys("public")).toEqual([file("open", "both")]);
    expect(storage.keys("private")).toEqual([
      file("closed", "both"),
      file("closed", "only"),
      file("open", "only"),
    ]);
    expect(result).toMatchObject({ deletedFolders: 2, deletedObjects: 3, deletedBytes: 3 });
  });

  it("cleans the remaining folders when one fails, and still reports the failure", async () => {
    const storage = createObjectBuckets({
      private: ["words/media/stuck/1.webp", "words/media/stuck/2.webp", "words/media/gone/1.webp"],
    });
    const { deleteObjects } = storage.provider;
    storage.provider.deleteObjects = async (keys, options) => {
      if (keys.some((key) => key.includes("/stuck/"))) throw new Error("Storage unavailable");
      return deleteObjects(keys, options);
    };

    await expect(storage.run(() => cleanupOrphanWordMediaFolders())).rejects.toThrow(
      "Storage unavailable",
    );
    expect(storage.keys("private")).toEqual([
      "words/media/stuck/1.webp",
      "words/media/stuck/2.webp",
    ]);
  });

  it.each(["public", "private"] as const)(
    "finishes a waiting move to %s during clean-up",
    async (visibility) => {
      const before = visibility === "public" ? "private" : "public";
      const storage = createObjectBuckets({ [before]: [photo("moving")] });
      await createWord({ slug: "moving", title: "Moving", markdown: "Body", visibility: before });
      await updateWord("moving", { visibility });

      await storage.run(() => cleanupOrphanWordMediaFolders());
      expect(storage.keys(visibility)).toEqual([photo("moving")]);
      expect(storage.keys(before)).toEqual([]);
      expect((await getWordMeta("moving"))?.mediaScopeDirty).toBe(false);
    },
  );

  it("cleans up the other files in a folder when one cannot be copied", async () => {
    await createWord({ slug: "closed", title: "Closed", markdown: "Body" });
    const [failing, copied, missing] = ["a", "b", "c"].map((name) => photo("closed", name));
    const storage = createObjectBuckets({ public: [failing, copied, missing], private: [copied] });
    const { copyObject } = storage.provider;
    storage.provider.copyObject = async (source, destination, scopes) => {
      if (source === failing) throw new Error("Storage unavailable");
      return copyObject(source, destination, scopes);
    };

    await expect(storage.run(() => cleanupOrphanWordMediaFolders())).rejects.toThrow(
      "Storage unavailable",
    );
    expect(storage.keys("public")).toEqual([failing]);
    expect(storage.keys("private")).toEqual([copied, missing]);
  });

  it("makes a save wait until clean-up has finished with the word", async () => {
    await createWord({ slug: "open", title: "Open", markdown: "Body", visibility: "public" });
    const storage = createObjectBuckets({ public: [photo("open")], private: [photo("open")] });
    const deletes = pauseCalls(storage, "deleteObjects", "/open/");
    const cleaning = storage.run(() => cleanupOrphanWordMediaFolders());
    await vi.waitFor(() => expect(deletes.started()).toBe(1));

    let saved = false;
    const saving = updateWord("open", { title: "Edited" }).then((word) => {
      saved = true;
      return word;
    });
    await new Promise((resolve) => setTimeout(resolve, 400));
    const savedEarly = saved;
    deletes.release();
    await cleaning;
    expect(savedEarly).toBe(false);
    expect((await saving)?.meta.title).toBe("Edited");
  });

  it("stops deleting when the database connection drops", { timeout: 20_000 }, async () => {
    await createWord({ slug: "open", title: "Open", markdown: "Body", visibility: "public" });
    const storage = createObjectBuckets({ public: [photo("open")], private: [photo("open")] });
    const other = { ...storage.provider };
    const deletes = pauseCalls(storage, "deleteObjects", "/open/");
    const cleaning = storage
      .run(() => cleanupOrphanWordMediaFolders())
      .then(
        () => "finished",
        () => "failed",
      );
    await vi.waitFor(() => expect(deletes.started()).toBe(1));
    const dropped = await query(
      `select pg_terminate_backend(pid) from pg_stat_activity
        where datname = current_database() and state = 'idle in transaction'`,
    );
    expect(dropped).toHaveLength(1);

    // The lock is free again, so the word can move while the old delete is still waiting.
    await withObjectStorageProvider(other, async () => {
      await updateWord("open", { visibility: "private" });
      await runWordMediaReconcileBatch();
    });
    deletes.release();
    expect(await cleaning).toBe("failed");
    expect(storage.keys("private")).toEqual([photo("open")]);
  });

  it("starts nothing new once clean-up is cancelled", async () => {
    const storage = createObjectBuckets({ private: [photo("gone-1"), photo("gone-2")] });
    const { deleteObjects } = storage.provider;
    const cancel = new AbortController();
    const deletes = vi.fn(async (keys: string[], options: Parameters<typeof deleteObjects>[1]) => {
      cancel.abort(new Error("Cancelled"));
      return deleteObjects(keys, options);
    });
    storage.provider.deleteObjects = deletes;
    await expect(
      withOperationSignal(cancel.signal, () => storage.run(cleanupOrphanWordMediaFolders)),
    ).rejects.toThrow("Cancelled");
    expect(deletes).toHaveBeenCalledTimes(1);
  });
});
