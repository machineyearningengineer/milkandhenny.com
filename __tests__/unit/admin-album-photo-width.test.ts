import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { AlbumPhotoGrid } from "@/features/admin/ui/components/AlbumPhotoGrid";
import type { Photo } from "@/features/media/albums";
import { GET } from "@/src/routes/api/admin/albums/$slug/photos/$photoId/media/route";

const photo: Photo = {
  id: "photo-one",
  width: 3000,
  height: 2000,
  version: "v1",
  widths: [480, 960, 1600],
  placeholder: { color: "#000000" },
};
const album = { slug: "summer", title: "Summer", date: "2026-07-01", cover: "", photos: [photo] };

vi.mock("@/features/auth/auth.server", () => ({ requireAuth: async () => null }));
vi.mock("@/features/media/album-repository.server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/media/album-repository.server")>()),
  readAlbumManifest: async () => album,
}));
vi.mock("@/lib/platform/r2.server", () => ({
  presignGetUrl: async (key: string) => `https://files.example/${key}`,
}));

async function servedFile(query = "") {
  const url = `https://site.example/api/admin/albums/summer/photos/photo-one/media${query}`;
  const response = await GET(new Request(url), "summer", "photo-one");
  return response.headers.get("Location")?.split("/").at(-1);
}

function renderGrid(photos: Photo[]) {
  const noop = () => {};
  return renderToStaticMarkup(
    createElement(AlbumPhotoGrid, {
      album,
      photos,
      selectedIds: new Set<string>(),
      editingId: null,
      photoDraft: { title: "", alt: "", caption: "", focalPoint: "" },
      busy: null,
      onToggle: noop,
      onSelectAll: noop,
      onClearSelection: noop,
      onSetCover: noop,
      onEdit: noop,
      onDraftChange: noop,
      onSavePhoto: noop,
      onCancelEdit: noop,
      onMove: noop,
      onDropBefore: noop,
      onDelete: noop,
      onCopy: noop,
    }),
  );
}

describe("admin album photo sizes", () => {
  it("serves a stored width when asked for one", async () => {
    expect(await servedFile("?width=480")).toBe("480.webp");
    expect(await servedFile("?width=960")).toBe("960.webp");
  });

  it("serves the largest file for links without a stored width", async () => {
    expect(await servedFile()).toBe("1600.webp");
    expect(await servedFile("?width=700")).toBe("1600.webp");
    expect(await servedFile("?width=x")).toBe("1600.webp");
  });

  it("offers every stored width to the browser", () => {
    const html = renderGrid([photo]);
    for (const width of photo.widths) expect(html).toContain(`media?width=${width} ${width}w`);
    expect(html).toContain('sizes="(min-width: 1280px) 28vw, (min-width: 640px) 42vw, 100vw"');
  });

  it("asks for a larger file when a wide photo is cropped to its tile", () => {
    expect(renderGrid([{ ...photo, width: 3000, height: 1000 }])).toContain(
      'sizes="(min-width: 1280px) 56vw, (min-width: 640px) 84vw, 200vw"',
    );
  });
});
