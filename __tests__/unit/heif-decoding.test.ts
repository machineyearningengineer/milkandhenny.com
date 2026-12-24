import { readFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { expect, it } from "vitest";

import { resolveImageProcessingSource } from "@/features/media/processing.server";

it("decodes a HEIC photo to a JPEG with the installed decoder", async () => {
  const heic = await readFile(path.join(import.meta.dirname, "../fixtures/red-128x96.heic"));
  const { buffer } = await resolveImageProcessingSource(heic, ".heic");
  expect(await sharp(buffer).metadata()).toMatchObject({ format: "jpeg", width: 128, height: 96 });
});
