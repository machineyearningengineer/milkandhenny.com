import QRCode from "qrcode";

/**
 * Milk & Henny's QR code: joined, rounded dots, round-cornered corner marks with a brandy-coloured
 * middle, and the milk and the henny in the centre. It stays an ordinary QR code to a scanner.
 *
 * The bottles cover about 3% of the code and level Q repairs 25%, so a crease or a thumb is still fine.
 */
const INK = "#17120d";
const BRANDY = "#a8480c";
const PAPER = "#ffffff";
/** Quiet space around the code, in dots. Scanners want four; three plus a white card reads the same. */
const QUIET = 3;

export type QrArtOptions = {
  /** Printed size in pixels. Leave out to fill whatever holds it. */
  size?: number;
  /** A round sticker with loose dots around the edge, for posters and screens. */
  round?: boolean;
};

const n = (value: number) => Math.round(value * 100) / 100;

/** Drawn on a 24 by 24 grid: a milk bottle standing next to a squat bottle of henny. */
const BOTTLES = `<path d="M4 2.6h4.6v2.2c0 1.7 2 2.7 2 5.2v10.2a1.4 1.4 0 0 1-1.4 1.4H3.4A1.4 1.4 0 0 1 2 20.2V10c0-2.5 2-3.5 2-5.2z" fill="${PAPER}" stroke="${INK}" stroke-width="1.3" stroke-linejoin="round"/><path d="M3.4 1.9h5.8v2.6H3.4z" fill="${INK}"/><path d="M4.6 14.3h3.4M4.6 17h3.4" stroke="${INK}" stroke-width="1.2"/><path d="M16.3 2.6h2.8v5.2c0 1.5 3.3 2.4 3.3 6.2v6.2a1.4 1.4 0 0 1-1.4 1.4h-6.6a1.4 1.4 0 0 1-1.4-1.4V14c0-3.8 3.3-4.7 3.3-6.2z" fill="${BRANDY}" stroke="${BRANDY}" stroke-width="1.3" stroke-linejoin="round"/><path d="M14.8 14.3h5.8v4.2h-5.8z" fill="${PAPER}"/>`;

export function qrArtSvg(value: string, options: QrArtOptions = {}): string {
  const { modules } = QRCode.create(value, { errorCorrectionLevel: "Q" });
  const { size } = modules;
  const middle = (size - 1) / 2;
  // Odd, so it sits on whole dots.
  const hole = Math.max(5, Math.round(size * 0.18) | 1);
  const inHole = (row: number, column: number) =>
    Math.abs(row - middle) < hole / 2 && Math.abs(column - middle) < hole / 2;
  const inCorner = (row: number, column: number) =>
    (row < 7 && (column < 7 || column >= size - 7)) || (row >= size - 7 && column < 7);
  const dark = (row: number, column: number) =>
    row >= 0 &&
    column >= 0 &&
    row < size &&
    column < size &&
    !inHole(row, column) &&
    !inCorner(row, column) &&
    modules.get(row, column) === 1;

  let dots = "";
  for (let row = 0; row < size; row++) {
    for (let column = 0; column < size; column++) {
      if (!dark(row, column)) continue;
      const [up, right, down, left] = [
        dark(row - 1, column),
        dark(row, column + 1),
        dark(row + 1, column),
        dark(row, column - 1),
      ];
      // A corner is round only where neither neighbour carries on, which is what joins them up.
      const r = [up || left, up || right, down || right, down || left].map((join) =>
        join ? 0 : 0.5,
      );
      dots += `M${column + r[0]} ${row}H${column + 1 - r[1]}${r[1] ? "a.5.5 0 0 1 .5.5" : ""}V${row + 1 - r[2]}${r[2] ? "a.5.5 0 0 1-.5.5" : ""}H${column + r[3]}${r[3] ? "a.5.5 0 0 1-.5-.5" : ""}V${row + r[0]}${r[0] ? "a.5.5 0 0 1 .5-.5" : ""}z`;
    }
  }

  const corners = [
    [0, 0],
    [size - 7, 0],
    [0, size - 7],
  ]
    .map(
      ([x, y]) =>
        `<rect x="${x + 0.5}" y="${y + 0.5}" width="6" height="6" rx="2" fill="none" stroke="${INK}"/><rect x="${x + 2}" y="${y + 2}" width="3" height="3" rx=".95" fill="${BRANDY}"/>`,
    )
    .join("");
  const bottles = `<g transform="translate(${n(size / 2 - hole / 2 + 0.3)} ${n(size / 2 - hole / 2 + 0.3)}) scale(${n((hole - 0.6) / 24)})">${BOTTLES}</g>`;

  // A round one has to clear the code's corners, so its card is wider than the code by root two.
  const quiet = options.round ? Math.ceil((size * (Math.SQRT2 - 1)) / 2) + QUIET : QUIET;
  const box = size + quiet * 2;
  const card = options.round
    ? `<circle cx="${size / 2}" cy="${size / 2}" r="${box / 2}" fill="${PAPER}"/><path d="${looseDots(size, quiet)}" fill="${BRANDY}" opacity=".38"/>`
    : `<rect x="${-quiet}" y="${-quiet}" width="${box}" height="${box}" fill="${PAPER}"/>`;
  const dimensions = options.size ? ` width="${options.size}" height="${options.size}"` : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${-quiet} ${-quiet} ${box} ${box}"${dimensions}>${card}<path d="${dots}" fill="${INK}"/>${corners}${bottles}</svg>`;
}

/** Decoration in the four slivers between a square code and a round card. Kept clear of both. */
function looseDots(size: number, quiet: number): string {
  let path = "";
  const radius = size / 2 + quiet - 1.4;
  for (let row = -quiet; row < size + quiet; row++) {
    for (let column = -quiet; column < size + quiet; column++) {
      const clear =
        row < -QUIET || column < -QUIET || row >= size + QUIET || column >= size + QUIET;
      const away = Math.hypot(row + 0.5 - size / 2, column + 0.5 - size / 2);
      const noise = Math.sin(row * 127.1 + column * 311.7) * 43758.5453;
      if (clear && away < radius && noise - Math.floor(noise) > 0.52) {
        path += `M${column + 0.1} ${row + 0.5}a.4.4 0 1 0 .8 0a.4.4 0 1 0-.8 0`;
      }
    }
  }
  return path;
}

export const svgDataUrl = (svg: string) => `data:image/svg+xml,${encodeURIComponent(svg)}`;
