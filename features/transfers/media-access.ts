import type { TransferData } from "./types";

type TransferMediaVariant = "primary" | "original" | "thumb" | "full";

/** The part of a transfer that media signing reads. */
type TransferMediaSource = Pick<TransferData, "id" | "expiresAt" | "files">;

type TransferMediaTarget = {
  key: string;
  filename: string;
  contentType: string;
};

function resolveTransferMediaTarget(
  transfer: TransferMediaSource,
  fileId: string,
  variant: TransferMediaVariant,
): TransferMediaTarget | null {
  const file = transfer.files.find((candidate) => candidate.id === fileId);
  if (!file) return null;

  if (variant === "primary") {
    return { key: file.storageKey, filename: file.filename, contentType: file.mimeType };
  }

  if (variant === "original") {
    return {
      key: file.originalStorageKey ?? file.storageKey,
      filename: file.originalFilename ?? file.filename,
      contentType: file.originalMimeType ?? file.mimeType,
    };
  }

  if (file.previewStatus !== "ready") return null;
  if (file.derivativeGeneration && !file.derivativeClaimToken) return null;

  return {
    key: file.derivativeGeneration
      ? `transfers/${transfer.id}/${variant}/${file.id}/g${file.derivativeGeneration}/${file.derivativeClaimToken}.webp`
      : `transfers/${transfer.id}/${variant}/${file.id}.webp`,
    filename: `${file.id}.webp`,
    contentType: "image/webp",
  };
}

function isTransferMediaVariant(value: string): value is TransferMediaVariant {
  return value === "primary" || value === "original" || value === "thumb" || value === "full";
}

/** A derivative is fetched once and cached by the browser. */
const DERIVATIVE_MEDIA_URL_TTL_SECONDS = 60;

/**
 * Originals are streamed, not fetched: a `<video>` element re-requests byte
 * ranges whenever the viewer seeks or resumes, and a signed URL that expired
 * mid-playback answers those with a 403. Cover a long watch.
 */
const ORIGINAL_MEDIA_URL_TTL_SECONDS = 60 * 60;

function getTransferMediaUrlTtlSeconds(variant: TransferMediaVariant): number {
  return variant === "primary" || variant === "original"
    ? ORIGINAL_MEDIA_URL_TTL_SECONDS
    : DERIVATIVE_MEDIA_URL_TTL_SECONDS;
}

function transferContainsStorageKey(transfer: TransferData, key: string): boolean {
  if (!key.startsWith(`transfers/${transfer.id}/`)) return false;

  return transfer.files.some((file) => {
    if (key === file.storageKey || key === file.originalStorageKey) return true;
    if (file.previewStatus !== "ready") return false;
    if (file.derivativeGeneration && file.derivativeClaimToken)
      return (
        key ===
          `transfers/${transfer.id}/thumb/${file.id}/g${file.derivativeGeneration}/${file.derivativeClaimToken}.webp` ||
        key ===
          `transfers/${transfer.id}/full/${file.id}/g${file.derivativeGeneration}/${file.derivativeClaimToken}.webp`
      );
    if (file.derivativeGeneration) return false;
    return (
      key === `transfers/${transfer.id}/thumb/${file.id}.webp` ||
      key === `transfers/${transfer.id}/full/${file.id}.webp`
    );
  });
}

export {
  getTransferMediaUrlTtlSeconds,
  isTransferMediaVariant,
  resolveTransferMediaTarget,
  transferContainsStorageKey,
};
export type { TransferMediaSource, TransferMediaTarget, TransferMediaVariant };
