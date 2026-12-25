export interface QrCodeOptions {
  width: number;
}

type QrArtModule = typeof import("@/lib/shared/qr-art");

let qrArtModule: Promise<QrArtModule> | null = null;

/** The code as an SVG data URL. The generator loads with the first code anyone asks for. */
export async function generateQrCode(value: string, options: QrCodeOptions): Promise<string> {
  qrArtModule ??= import("@/lib/shared/qr-art");
  const { qrArtSvg, svgDataUrl } = await qrArtModule;
  return svgDataUrl(qrArtSvg(value, { size: options.width }));
}
