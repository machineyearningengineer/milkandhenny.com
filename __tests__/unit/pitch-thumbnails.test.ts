import { beforeEach, expect, it, vi } from "vitest";

const storage = vi.hoisted(() => ({ headObject: vi.fn(), downloadBuffer: vi.fn() }));
const getReadyPitchAsset = vi.hoisted(() => vi.fn());
vi.mock("@/lib/platform/object-storage-provider-context.server", () => storage);
vi.mock("@/features/things/pitches/store.server", () => ({ getReadyPitchAsset }));

import { signedPitchThumbnail } from "@/features/things/pitches/assets.server";

const metadata = {
  width: 960,
  height: 540,
  widths: [480, 960],
  version: "cover",
  placeholder: { color: "#000000", blurDataUrl: "data:image/webp;base64,AA==" },
};

beforeEach(() => {
  vi.resetAllMocks();
  getReadyPitchAsset.mockImplementation(async (deckId: string, id: string) => ({
    id,
    deck_id: deckId,
    kind: "thumbnail",
    object_key: `private/${id}`,
  }));
  storage.headObject.mockResolvedValue({ exists: true });
  storage.downloadBuffer.mockResolvedValue(Buffer.from(JSON.stringify(metadata)));
});

it("reads a cover's stored details once, however often the wall is opened", async () => {
  const first = await signedPitchThumbnail("deck", "repeat");
  expect(first).toMatchObject({ width: 960, version: "cover" });
  expect(await signedPitchThumbnail("deck", "repeat")).toEqual(first);
  expect(storage.headObject).toHaveBeenCalledTimes(1);
  expect(storage.downloadBuffer).toHaveBeenCalledTimes(1);
});

it("stops showing a cover once its record is gone", async () => {
  expect(await signedPitchThumbnail("deck", "removed")).not.toBeNull();
  getReadyPitchAsset.mockResolvedValue(null);
  expect(await signedPitchThumbnail("deck", "removed")).toBeNull();
});

it("tries again after a failed or missing read", async () => {
  storage.downloadBuffer.mockRejectedValueOnce(new Error("storage is down"));
  await expect(signedPitchThumbnail("deck", "failed")).rejects.toThrow("storage is down");
  storage.headObject.mockResolvedValueOnce({ exists: false }).mockResolvedValueOnce({
    exists: false,
  });
  expect(await signedPitchThumbnail("deck", "failed")).toBeNull();
  expect(await signedPitchThumbnail("deck", "failed")).not.toBeNull();
});
