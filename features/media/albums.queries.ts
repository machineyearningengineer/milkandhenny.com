import { queryOptions } from "@tanstack/react-query";
import { getAlbumPageFn, getAlbumSummariesPageFn } from "./albums.functions";

export const albumsPageQuery = queryOptions({
  queryKey: ["albums", "public", "index"] as const,
  queryFn: () => getAlbumSummariesPageFn(),
  staleTime: 15_000,
});

export const albumPageQuery = (album: string) =>
  queryOptions({
    queryKey: ["albums", "public", "detail", album] as const,
    queryFn: () => getAlbumPageFn({ data: { album } }),
    staleTime: 15_000,
  });
