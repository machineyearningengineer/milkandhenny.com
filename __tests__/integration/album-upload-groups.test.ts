import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import sharp from "sharp";

import {
  deleteAlbumPhotos,
  finalizeAlbumUploads,
  prepareAlbumUploads,
  updateAlbumMetadata,
} from "@/features/media/admin-albums";
import { runAlbumObjectDeletionBatch } from "@/features/media/album-object-deletions.server";
import { readPostgresAlbum, writePostgresAlbum } from "@/features/media/album-postgres.server";
import type { Album } from "@/features/media/albums";
import {
  r2ObjectStorageProvider,
  withObjectStorageProvider,
  type ObjectStorageProvider,
} from "@/lib/platform/object-storage-provider-context.server";
import {
  currentOperationSignal,
  withOperationSignal,
} from "@/lib/platform/operation-context.server";
import { query } from "@/lib/platform/postgres.server";
import { applySchema, closeDatabase, describeWithDatabase } from "../helpers/postgres";

const slug = "upload-groups";
const draft: Album = {
  slug,
  title: "Upload groups",
  date: "2026-09-20",
  cover: "",
  status: "draft",
  photos: [],
};

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function memoryObjects(overrides: Partial<ObjectStorageProvider> = {}) {
  const objects = new Map<string, Buffer>();
  const provider: ObjectStorageProvider = {
    ...r2ObjectStorageProvider,
    headObject: async (key) => ({
      exists: objects.has(key),
      size: objects.get(key)?.byteLength,
    }),
    downloadBuffer: async (key) => {
      const body = objects.get(key);
      if (!body) throw new Error(`Missing object ${key}`);
      return body;
    },
    uploadBuffer: async (key, body) => {
      objects.set(key, Buffer.from(body));
    },
    deleteObject: async (key) => {
      objects.delete(key);
    },
    deleteObjects: async (keys) => keys.filter((key) => objects.delete(key)).length,
    presignPutUrl: async (key) => `https://storage.example/${key}`,
    ...overrides,
  };
  return { objects, provider };
}

/** Holds every object write until `release`, or until its signal aborts, as the R2 client does. */
function stallWrites(provider: ObjectStorageProvider) {
  const store = provider.uploadBuffer;
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  let started = 0;
  provider.uploadBuffer = async (...args) => {
    started += 1;
    const signal = currentOperationSignal();
    signal?.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      void released.then(resolve);
      signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
    await store(...args);
  };
  return { release: () => release(), started: () => started };
}

async function solid(red: number, green = 60, blue = 60): Promise<Buffer> {
  return sharp({
    create: { width: 80, height: 60, channels: 3, background: { r: red, g: green, b: blue } },
  })
    .jpeg({ quality: 100 })
    .toBuffer();
}

async function redOf(image: Buffer): Promise<number> {
  return (await sharp(image).stats()).channels[0]!.mean;
}

function upload(photoId: string, token = photoId) {
  return {
    original: `${photoId}.jpg`,
    photoId,
    uploadKey: `incoming/albums/${slug}/${token}.jpg`,
  };
}

async function failAlbumWritesOnce(run: () => Promise<unknown>) {
  await query(`create function reject_album_write() returns trigger language plpgsql as
    $$ begin raise exception 'album write failed'; end $$`);
  await query(`create trigger reject_album_write before insert or update on gallery_albums
    for each row execute function reject_album_write()`);
  try {
    await expect(run()).rejects.toThrow();
  } finally {
    await query("drop trigger reject_album_write on gallery_albums");
    await query("drop function reject_album_write()");
  }
}

describeWithDatabase("Album upload groups", () => {
  beforeAll(applySchema);
  afterAll(async () => {
    vi.unstubAllEnvs();
    await closeDatabase();
  });
  beforeEach(async () => {
    vi.stubEnv("ALBUM_STORE", "postgres");
    await query("truncate gallery_albums cascade");
    await query("truncate media_object_operations");
    await writePostgresAlbum(draft);
  });

  it("keeps the uploads when the album cannot be saved, then adds every photo on retry", async () => {
    const { objects, provider } = memoryObjects();
    const uploads = Array.from({ length: 20 }, (_, index) => upload(`photo-${index}`));
    for (const [index, file] of uploads.entries()) {
      objects.set(file.uploadKey, await solid(10 + index * 12));
    }
    await withObjectStorageProvider(provider, async () => {
      const groups = [0, 5, 10, 15].map((start) => uploads.slice(start, start + 5));
      await finalizeAlbumUploads(slug, groups[0]!);
      await finalizeAlbumUploads(slug, groups[1]!);
      await failAlbumWritesOnce(() => finalizeAlbumUploads(slug, groups[2]!));
      expect((await readPostgresAlbum(slug))?.photos).toHaveLength(10);
      expect([...objects.keys()].filter((key) => key.startsWith("incoming/"))).toHaveLength(10);

      await finalizeAlbumUploads(slug, groups[2]!);
      await finalizeAlbumUploads(slug, groups[3]!);
    });
    expect((await readPostgresAlbum(slug))?.photos.map((photo) => photo.id)).toEqual(
      uploads.map((file) => file.photoId),
    );
    expect([...objects.keys()].filter((key) => key.startsWith("incoming/"))).toEqual([]);
    for (const [index, file] of uploads.entries()) {
      const original = objects.get(`albums/${slug}/original/${file.photoId}.jpg`)!;
      expect(Math.abs((await redOf(original)) - (10 + index * 12))).toBeLessThan(3);
    }
  });

  it("saves earlier groups of a large request when a later photo cannot be read", async () => {
    const { objects, provider } = memoryObjects();
    const uploads = Array.from({ length: 12 }, (_, index) => upload(`photo-${index}`));
    const image = await solid(120);
    for (const file of uploads) objects.set(file.uploadKey, image);
    objects.set(uploads[11]!.uploadKey, Buffer.from("not an image"));

    await withObjectStorageProvider(provider, async () => {
      await expect(finalizeAlbumUploads(slug, uploads)).rejects.toThrow();
    });
    expect((await readPostgresAlbum(slug))?.photos).toHaveLength(10);
    expect([...objects.keys()].filter((key) => key.startsWith("incoming/"))).toEqual([
      uploads[10]!.uploadKey,
      uploads[11]!.uploadKey,
    ]);
  });

  it("refuses to add a group twice and leaves the saved photo alone", async () => {
    const { objects, provider } = memoryObjects();
    const file = upload("photo-1");
    objects.set(file.uploadKey, await solid(200));
    await withObjectStorageProvider(provider, async () => {
      await finalizeAlbumUploads(slug, [file]);
      const saved = objects.get(`albums/${slug}/original/photo-1.jpg`);
      await expect(finalizeAlbumUploads(slug, [file])).rejects.toThrow("already exists");
      expect(objects.get(`albums/${slug}/original/photo-1.jpg`)).toBe(saved);
    });
    expect((await readPostgresAlbum(slug))?.photos).toHaveLength(1);
  });

  it("adds one photo and keeps the other upload when two claim the same name at once", async () => {
    const { objects, provider } = memoryObjects();
    const store = provider.uploadBuffer;
    provider.uploadBuffer = async (...args) => {
      // Long enough for the other upload to finish decoding and reach the album.
      await wait(300);
      return store(...args);
    };
    const files = [upload("IMG_0001", "tab-one"), upload("IMG_0001", "tab-two")];
    const reds = [40, 220];
    objects.set(files[0]!.uploadKey, await solid(reds[0]!));
    objects.set(files[1]!.uploadKey, await solid(reds[1]!));

    const results = await withObjectStorageProvider(provider, () =>
      Promise.allSettled(files.map((file) => finalizeAlbumUploads(slug, [file]))),
    );
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const winner = results.findIndex((result) => result.status === "fulfilled");
    const original = objects.get(`albums/${slug}/original/IMG_0001.jpg`)!;
    expect(Math.abs((await redOf(original)) - reds[winner]!)).toBeLessThan(3);
    expect(objects.has(files[1 - winner]!.uploadKey)).toBe(true);
    expect(objects.has(files[winner]!.uploadKey)).toBe(false);
  });

  it("waits for every started object write before reporting a storage failure", async () => {
    const { objects, provider } = memoryObjects();
    const store = provider.uploadBuffer;
    let writing = 0;
    provider.uploadBuffer = async (...args) => {
      writing += 1;
      try {
        if (args[0].includes("/og/")) throw new Error("storage unavailable");
        await wait(150);
        await store(...args);
      } finally {
        writing -= 1;
      }
    };
    const file = upload("photo-1");
    objects.set(file.uploadKey, await solid(90));
    await withObjectStorageProvider(provider, async () => {
      await expect(finalizeAlbumUploads(slug, [file])).rejects.toThrow();
    });
    expect(writing).toBe(0);
    expect(objects.has(file.uploadKey)).toBe(true);
    expect((await readPostgresAlbum(slug))?.photos).toEqual([]);
  });

  it("gives a photo a new ID when its name was used by a deleted photo", async () => {
    const { objects, provider } = memoryObjects();
    const file = upload("photo-1");
    objects.set(file.uploadKey, await solid(90));
    await withObjectStorageProvider(provider, async () => {
      await finalizeAlbumUploads(slug, [file]);
      await deleteAlbumPhotos(slug, ["photo-1"]);
      const [prepared] = await prepareAlbumUploads(slug, [
        { name: "photo-1.jpg", size: 100, type: "image/jpeg" },
      ]);
      expect(prepared!.photoId).toBe("photo-1-2");

      objects.set(prepared!.uploadKey, await solid(200));
      await finalizeAlbumUploads(slug, [prepared!]);
      const saved = [...objects.keys()].filter((key) => key.includes("/photo-1-2"));
      expect(await runAlbumObjectDeletionBatch("upload-groups-test")).toMatchObject({ retried: 0 });
      expect([...objects.keys()].sort()).toEqual(saved.sort());
      expect(saved).toContain(`albums/${slug}/original/photo-1-2.jpg`);
    });
  });

  it(
    "stops storing when the album lock is lost, so a newer photo is not overwritten",
    { timeout: 20_000 },
    async () => {
      const { objects, provider } = memoryObjects();
      const stalled = { ...provider };
      const writes = stallWrites(stalled);
      const files = [upload("IMG_0001", "tab-one"), upload("IMG_0001", "tab-two")];
      objects.set(files[0]!.uploadKey, await solid(40));
      objects.set(files[1]!.uploadKey, await solid(220));

      const first = withObjectStorageProvider(stalled, () =>
        finalizeAlbumUploads(slug, [files[0]!]),
      ).then(
        () => "saved",
        () => "failed",
      );
      await vi.waitFor(() => expect(writes.started()).toBeGreaterThan(0), 10_000);
      const dropped = await query(
        `select pg_terminate_backend(pid) from pg_stat_activity
        where datname = current_database() and state = 'idle in transaction'`,
      );
      expect(dropped).toHaveLength(1);
      await withObjectStorageProvider(provider, () => finalizeAlbumUploads(slug, [files[1]!]));
      writes.release();

      expect(await first).toBe("failed");
      const original = objects.get(`albums/${slug}/original/IMG_0001.jpg`)!;
      expect(Math.abs((await redOf(original)) - 220)).toBeLessThan(3);
      expect((await readPostgresAlbum(slug))?.photos).toHaveLength(1);
      expect(objects.has(files[0]!.uploadKey)).toBe(true);
    },
  );

  it(
    "frees the album when storage stalls, and adds the photo on retry",
    { timeout: 20_000 },
    async () => {
      const { objects, provider } = memoryObjects();
      const stalled = { ...provider };
      const writes = stallWrites(stalled);
      const file = upload("photo-1");
      objects.set(file.uploadKey, await solid(90));
      const realTimeout = AbortSignal.timeout.bind(AbortSignal);
      const timeout = vi
        .spyOn(AbortSignal, "timeout")
        .mockImplementation((ms) => realTimeout(ms === 60_000 ? 500 : ms));
      const saving = withObjectStorageProvider(stalled, () =>
        finalizeAlbumUploads(slug, [file]),
      ).then(
        () => "saved",
        () => "failed",
      );
      try {
        await vi.waitFor(() => expect(writes.started()).toBeGreaterThan(0), 10_000);
        await updateAlbumMetadata(slug, { title: "Edited meanwhile" });
        expect(await saving).toBe("failed");
      } finally {
        timeout.mockRestore();
        writes.release();
        await saving;
      }
      expect(objects.has(file.uploadKey)).toBe(true);
      await withObjectStorageProvider(provider, () => finalizeAlbumUploads(slug, [file]));
      const saved = await readPostgresAlbum(slug);
      expect(saved?.title).toBe("Edited meanwhile");
      expect(saved?.photos.map((photo) => photo.id)).toEqual(["photo-1"]);
    },
  );

  it(
    "stops storing when the request is cancelled and keeps the upload",
    { timeout: 20_000 },
    async () => {
      const { objects, provider } = memoryObjects();
      const writes = stallWrites(provider);
      const file = upload("photo-1");
      objects.set(file.uploadKey, await solid(90));
      const request = new AbortController();
      const saving = withOperationSignal(request.signal, () =>
        withObjectStorageProvider(provider, () => finalizeAlbumUploads(slug, [file])),
      );
      const outcome = expect(saving).rejects.toThrow("tab closed");
      await vi.waitFor(() => expect(writes.started()).toBeGreaterThan(0), 10_000);
      request.abort(new Error("tab closed"));
      await outcome;
      expect(objects.has(file.uploadKey)).toBe(true);
      expect((await readPostgresAlbum(slug))?.photos).toEqual([]);
    },
  );

  it("stores an upright, high-quality original with full colour detail and no metadata", async () => {
    const width = 160;
    const height = 120;
    // Fine red and blue detail, which chroma subsampling and low quality both blur.
    const pixels = Buffer.from(
      Array.from({ length: width * height }, (_, index) =>
        (index % width) % 4 < 2 ? [190, 70, 60] : [60, 70, 190],
      ).flat(),
    );
    const source = await sharp(pixels, { raw: { width, height, channels: 3 } })
      .jpeg({ quality: 100, chromaSubsampling: "4:4:4" })
      .withMetadata({ orientation: 6 })
      .toBuffer();
    const { objects, provider } = memoryObjects();
    const file = upload("photo-1");
    objects.set(file.uploadKey, source);
    await withObjectStorageProvider(provider, () => finalizeAlbumUploads(slug, [file]));

    const original = objects.get(`albums/${slug}/original/photo-1.jpg`)!;
    const metadata = await sharp(original).metadata();
    expect(metadata).toMatchObject({ width: height, height: width, chromaSubsampling: "4:4:4" });
    expect(metadata.exif).toBeUndefined();
    const expected = await sharp(source).rotate().raw().toBuffer();
    const actual = await sharp(original).raw().toBuffer();
    const error =
      expected.reduce((sum, value, index) => sum + Math.abs(value - actual[index]!), 0) /
      expected.length;
    expect(error).toBeLessThan(2);
  });
});
