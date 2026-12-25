import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

import {
  deleteAlbumManifest,
  listAlbumManifests,
  listAlbumSummaries,
  readAlbumManifest,
  writeAlbumManifest,
} from "@/features/media/album-repository.server";
import { AlbumWriteConflictError } from "@/features/media/album-postgres.server";
import type { Photo } from "@/features/media/albums";
import { getAlbumSummaries, getAllAlbums } from "@/features/media/albums.server";
import { query } from "@/lib/platform/postgres.server";
import { applySchema, closeDatabase, describeWithDatabase } from "../helpers/postgres";

const photo: Photo = {
  id: "photo-1",
  width: 1600,
  height: 1067,
  version: "version-1",
  widths: [480, 960, 1600],
  placeholder: { color: "#5b4636", blurDataUrl: "data:image/jpeg;base64,abc" },
  alt: "A musician on stage",
};

describeWithDatabase("Postgres album manifests", () => {
  beforeAll(async () => {
    vi.stubEnv("ALBUM_STORE", "postgres");
    await applySchema();
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await closeDatabase();
  });
  beforeEach(async () => {
    await query("truncate gallery_albums cascade");
  });

  it("stores ordered photos and an owned cover while preserving the public shape", async () => {
    const draft = await writeAlbumManifest({
      slug: "jazz-night",
      title: "Jazz Night",
      date: "2026-08-24",
      cover: "",
      photos: [],
      status: "draft",
    });
    expect(draft.revision).toBe(1);
    const published = await writeAlbumManifest({
      ...draft,
      photos: [photo],
      cover: photo.id,
      status: "published",
    });
    expect(published.revision).toBe(2);
    expect(await readAlbumManifest("jazz-night")).toEqual(published);
    expect(await listAlbumManifests()).toEqual([published]);
    await deleteAlbumManifest("jazz-night");
    expect(await readAlbumManifest("jazz-night")).toBeNull();
  });

  it("saves every photo of an album in one statement without losing a detail", async () => {
    const detailed: Photo = {
      ...photo,
      id: "photo-2",
      title: "Encore",
      caption: 'Quotes " and a \\ backslash',
      size: 5_000_000_000,
      takenAt: "2026-08-24T21:00:00.000Z",
      focalPoint: "top",
      autoFocal: { x: 41.5, y: 20 },
    };
    const album = {
      slug: "many-photos",
      title: "Many photos",
      date: "2026-08-24",
      photos: [detailed, photo, { ...photo, id: "photo-0", widths: [480] }],
      cover: photo.id,
      status: "published" as const,
    };
    const statements = vi.spyOn(Client.prototype, "query");
    try {
      await writeAlbumManifest(album);
      const inserts = statements.mock.calls.filter(([text]) =>
        /insert into gallery_album_photos/.test(String(text)),
      );
      expect(inserts).toHaveLength(1);
    } finally {
      statements.mockRestore();
    }
    expect(await readAlbumManifest(album.slug)).toMatchObject({ photos: album.photos });
  });

  it("summarises published albums with their cover and photo count only", async () => {
    const album = { slug: "a-night", title: "A Night", date: "2026-08-24" };
    const cover = { ...photo, id: "photo-2", focalPoint: "top" as const };
    await writeAlbumManifest({
      ...album,
      photos: [photo, cover],
      cover: cover.id,
      status: "published",
    });
    await writeAlbumManifest({
      ...album,
      slug: "b-draft",
      photos: [photo],
      cover: photo.id,
      status: "draft",
    });
    expect(await listAlbumSummaries()).toEqual([{ ...album, photoCount: 2, cover }]);
  });

  it("lists album summaries in the same order as the full albums", async () => {
    for (const [slug, date] of [
      ["c-same-day", "2026-08-24"],
      ["a-same-day", "2026-08-24"],
      ["b-oldest", "2025-01-02"],
      ["d-newest", "2026-09-01"],
    ])
      await writeAlbumManifest({
        slug,
        title: slug,
        date,
        photos: [photo],
        cover: photo.id,
        status: "published",
      });
    const summaries = (await getAlbumSummaries()).map(({ slug }) => slug);
    expect(summaries).toEqual(["d-newest", "a-same-day", "c-same-day", "b-oldest"]);
    expect(summaries).toEqual((await getAllAlbums()).map(({ slug }) => slug));
  });

  it("rejects stale edits and two concurrent creates of one slug", async () => {
    const initial = {
      slug: "same-slug",
      title: "First",
      date: "2026-08-24",
      cover: "",
      photos: [],
      status: "draft" as const,
    };
    const created = await Promise.allSettled([
      writeAlbumManifest(initial),
      writeAlbumManifest({ ...initial, title: "Second" }),
    ]);
    expect(created.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(
      created.filter(
        (result) =>
          result.status === "rejected" && result.reason instanceof AlbumWriteConflictError,
      ),
    ).toHaveLength(1);
    const current = await readAlbumManifest("same-slug");
    if (!current) throw new Error("Expected album");
    const outcomes = await Promise.allSettled([
      writeAlbumManifest({ ...current, title: "Third" }),
      writeAlbumManifest({ ...current, title: "Fourth" }),
    ]);
    expect(outcomes.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(
      outcomes.filter(
        (result) =>
          result.status === "rejected" && result.reason instanceof AlbumWriteConflictError,
      ),
    ).toHaveLength(1);
  });

  it("rejects a cover outside its album", async () => {
    const draft = await writeAlbumManifest({
      slug: "cover-owner",
      title: "Cover Owner",
      date: "2026-08-24",
      cover: "",
      photos: [],
      status: "draft",
    });
    await expect(
      writeAlbumManifest({
        ...draft,
        cover: "someone-else",
        photos: [photo],
        status: "published",
      }),
    ).rejects.toThrow("Invalid album");
    await expect(
      query("update gallery_albums set status = 'published', cover_photo_id = $2 where slug = $1", [
        draft.slug,
        "someone-else",
      ]),
    ).rejects.toThrow();
  });
});
