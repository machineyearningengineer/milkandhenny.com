declare module "qrcode" {
  type ToDataURLOpts = {
    margin?: number;
    width?: number;
  };

  const QRCode: {
    /** `get` is 1 for a dark module. */
    create: (
      text: string,
      opts?: { errorCorrectionLevel?: "L" | "M" | "Q" | "H" },
    ) => { modules: { size: number; get: (row: number, column: number) => number } };
    toDataURL: (text: string, opts?: ToDataURLOpts) => Promise<string>;
  };

  export default QRCode;
}
