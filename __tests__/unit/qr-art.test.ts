import jsQR from "jsqr";
import sharp from "sharp";
import { describe, expect, it } from "vitest";

import { qrArtSvg } from "@/lib/shared/qr-art";

const URLS = [
  "https://milkandhenny.com/note/nte_abcdefghijklmnop",
  "https://milkandhenny.com/tickets/0123456789ABCDEF?sig=abcdefghijklmnopqrstuvwxyz0123456789",
];

async function scan(svg: string, size: number) {
  const { data, info } = await sharp(Buffer.from(svg))
    .resize(size, size)
    .flatten({ background: "#ffffff" })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return jsQR(new Uint8ClampedArray(data), info.width, info.height)?.data;
}

describe("the Milk & Henny QR code", () => {
  for (const round of [false, true]) {
    for (const url of URLS) {
      it(`scans as a ${round ? "round sticker" : "square"}: ${url.length} characters`, async () => {
        expect(await scan(qrArtSvg(url, { size: 600, round }), 600)).toBe(url);
      });
    }
  }
});
