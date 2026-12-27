import sharp from "sharp";

import { qrArtSvg, type QrArtOptions } from "@/lib/shared/qr-art";

/** The same code as the site draws, as a PNG: email clients do not show SVG. */
export function qrPng(value: string, size: number, options: QrArtOptions = {}): Promise<Buffer> {
  return sharp(Buffer.from(qrArtSvg(value, { ...options, size })))
    .png()
    .toBuffer();
}
