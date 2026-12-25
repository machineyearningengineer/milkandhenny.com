import sharp from "sharp";

import type { InvitationSignature } from "./types";

/**
 * A drawn signature as a transparent PNG, for emails that cannot show SVG.
 * Typed signatures return null: the email sets those as text, so they never
 * depend on which fonts the server has installed.
 */
export async function renderSignaturePng(
  signature: InvitationSignature,
  colour: string,
): Promise<{ png: Buffer; width: number; height: number } | null> {
  if (!("strokes" in signature)) return null;
  const scale = 400;
  const strokes = signature.strokes.map((stroke) =>
    stroke.map(([x, y]) => [x * signature.aspect * scale, y * scale] as const),
  );
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of strokes.flat()) {
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  // Fit the ink, not the pad, so a small signature is as legible as a big one.
  const fit = Math.min(480 / Math.max(right - left, 1), 200 / Math.max(bottom - top, 1), 4);
  const pad = 10;
  const width = Math.ceil((right - left) * fit + pad * 2);
  const height = Math.ceil((bottom - top) * fit + pad * 2);
  const path = strokes
    .map((stroke) => {
      const points = stroke.map(
        ([x, y]) => `${((x - left) * fit + pad).toFixed(1)} ${((y - top) * fit + pad).toFixed(1)}`,
      );
      // A dot is a zero-length line; round caps still draw it.
      return `M${points[0]}L${(points.length > 1 ? points.slice(1) : points).join("L")}`;
    })
    .join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><path d="${path}" fill="none" stroke="${colour}" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  return { png: await sharp(Buffer.from(svg)).png().toBuffer(), width, height };
}
