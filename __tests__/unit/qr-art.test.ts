import jsQR from "jsqr";
import sharp from "sharp";
import { describe, expect, it } from "vitest";

import { qrArtSvg } from "@/lib/shared/qr-art";

const URLS = [
  "https://milkandhenny.com/hi",
  "https://milkandhenny.com/scan/pair#pair=abcdefghijklmnopqrstuvwxyz012345",
  "otpauth://totp/Milk%20%26%20Henny:guest%40example.com?secret=JBSWY3DPEHPK3PXP&issuer=Milk%20%26%20Henny&algorithm=SHA1&digits=6&period=30",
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
