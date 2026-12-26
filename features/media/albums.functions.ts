import { notFound } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";

import { getAlbumBySlug, getAlbumSummaries, getAllAlbums } from "./albums.server";

/** Unused by this version. Tabs opened before it still call this name, so keep it for one release. */
export const getAlbumsPageFn = createServerFn({ method: "GET" }).handler(() => getAllAlbums());

export const getAlbumSummariesPageFn = createServerFn({ method: "GET" }).handler(() =>
  getAlbumSummaries(),
);

export const getAlbumPageFn = createServerFn({ method: "GET" })
  .validator((data: { album: string }) => data)
  .handler(async ({ data }) => {
    const album = await getAlbumBySlug(data.album);
    if (!album) throw notFound();
    const albums = await getAlbumSummaries();
    const currentIndex = albums.findIndex((item) => item.slug === album.slug);
    const olderAlbum = albums[currentIndex + 1];
    const newerAlbum = currentIndex > 0 ? albums[currentIndex - 1] : undefined;
    return {
      album,
      olderAlbum: olderAlbum ? { slug: olderAlbum.slug, title: olderAlbum.title } : null,
      newerAlbum: newerAlbum ? { slug: newerAlbum.slug, title: newerAlbum.title } : null,
    };
  });
