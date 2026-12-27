import sharp from "sharp";
import { describe, expect, it } from "vitest";

import { processImageVariants } from "@/features/media/processing.server";

function makeImage(width: number, height: number) {
  return sharp({
    create: { width, height, channels: 3, background: { r: 220, g: 140, b: 40 } },
  });
}

async function sizeOf(buffer: Buffer) {
  const { format, width, height } = await sharp(buffer).metadata();
  return { format, width, height };
}

describe("transfer image sizes", () => {
  it("makes only the two sizes a transfer shows", async () => {
    const photo = await makeImage(2000, 1000).jpeg().toBuffer();

    const result = await processImageVariants(photo, "holiday.jpg");

    expect(Object.keys(result).sort()).toEqual(["full", "height", "takenAt", "thumb", "width"]);
    expect(await sizeOf(result.thumb.buffer)).toEqual({ format: "webp", width: 600, height: 300 });
    expect(await sizeOf(result.full.buffer)).toEqual({ format: "webp", width: 1600, height: 800 });
  });

  it("enlarges a small image to both sizes, so it stays sharp on dense screens", async () => {
    const photo = await makeImage(400, 300).png().toBuffer();

    const result = await processImageVariants(photo, "small.png");

    expect(await sizeOf(result.thumb.buffer)).toEqual({ format: "webp", width: 600, height: 450 });
    expect(await sizeOf(result.full.buffer)).toEqual({ format: "webp", width: 1600, height: 1200 });
  });

  it.each([".jpg", "IMG.0001.JPG"])("keeps rotation and date taken for %s", async (name) => {
    const photo = await makeImage(2000, 1000)
      .withMetadata({ orientation: 6 })
      .withExifMerge({ IFD2: { DateTimeOriginal: "2026:07:26 20:37:45" } })
      .jpeg()
      .toBuffer();

    const result = await processImageVariants(photo, name);

    expect(result).toMatchObject({
      width: 1000,
      height: 2000,
      takenAt: "2026-07-26T20:37:45.000Z",
    });
    expect(await sizeOf(result.thumb.buffer)).toMatchObject({ width: 600, height: 1200 });
    expect(await sizeOf(result.full.buffer)).toMatchObject({ width: 1600, height: 3200 });
  });
});
