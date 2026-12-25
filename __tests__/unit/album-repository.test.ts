import { afterEach, describe, expect, it, vi } from "vitest";

import { parseAlbumManifest } from "@/features/media/album-repository.server";
import { getAlbumBySlug, getAlbumSummaries, getAllAlbums } from "@/features/media/albums.server";
import {
  r2ObjectStorageProvider,
  withObjectStorageProvider,
} from "@/lib/platform/object-storage-provider-context.server";

const photo = {
  id: "photo-1",
  width: 1600,
  height: 1067,
  version: "version-1",
  widths: [480, 960, 1600],
  placeholder: { color: "#5b4636", blurDataUrl: "data:image/jpeg;base64,abc" },
};

describe("album manifest parsing", () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each([undefined, "published", "draft", "publishing"] as const)(
    "should preserve public visibility for manifest status %s",
    async (status) => {
      vi.stubEnv("ALBUM_STORE", "");
      const manifest = {
        slug: "jazz-night",
        title: "Jazz Night",
        date: "2026-08-24",
        cover: photo.id,
        photos: [photo],
        ...(status ? { status } : {}),
      };
      await withObjectStorageProvider(
        {
          ...r2ObjectStorageProvider,
          isConfigured: () => true,
          headObject: async () => ({ exists: true }),
          downloadBuffer: async () => Buffer.from(JSON.stringify(manifest)),
          listObjects: async () => [
            { key: "albums/_manifests/jazz-night.json", size: 1, lastModified: new Date() },
          ],
        },
        async () => {
          const published = status === undefined || status === "published";
          expect((await getAlbumBySlug(manifest.slug))?.status ?? null).toBe(
            published ? "published" : null,
          );
          expect((await getAllAlbums()).map(({ slug }) => slug)).toEqual(
            published ? [manifest.slug] : [],
          );
          expect(await getAlbumSummaries()).toEqual(
            published
              ? [
                  {
                    slug: manifest.slug,
                    title: manifest.title,
                    date: manifest.date,
                    photoCount: 1,
                    cover: photo,
                  },
                ]
              : [],
          );
        },
      );
    },
  );

  it("accepts a complete responsive album manifest", () => {
    const album = parseAlbumManifest(
      JSON.stringify({
        slug: "jazz-night",
        title: "Jazz Night",
        date: "2026-08-24",
        description: "A warm room.",
        cover: photo.id,
        photos: [{ ...photo, alt: "A musician on stage", focalPoint: "top" }],
        status: "published",
      }),
      "jazz-night",
    );

    expect(album?.photos[0]?.placeholder.color).toBe("#5b4636");
  });

  it.each([
    ["wrong object key", { slug: "another-night" }],
    ["rollover date", { date: "2026-02-31" }],
    ["missing dominant colour", { photos: [{ ...photo, placeholder: {} }] }],
    ["duplicate photo IDs", { photos: [photo, photo] }],
    ["storage-unsafe photo ID", { cover: "photo..1", photos: [{ ...photo, id: "photo..1" }] }],
    ["missing cover photo", { cover: "absent" }],
    ["empty published album", { cover: "", photos: [] }],
  ])("rejects %s", (_label, override) => {
    const raw = JSON.stringify({
      slug: "jazz-night",
      title: "Jazz Night",
      date: "2026-08-24",
      cover: photo.id,
      photos: [photo],
      status: "published",
      ...override,
    });

    expect(parseAlbumManifest(raw, "jazz-night")).toBeNull();
  });
});
