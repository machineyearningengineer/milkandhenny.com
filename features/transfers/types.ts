import type { FileKind } from "@/features/media/file-kinds";
import type {
  PreviewStatus,
  ProcessingBackend,
  ProcessingRoute,
  ProcessingStatus,
} from "./media-state";

type ConvertedFrom = "browser_image";

type AssetGroupMember = {
  fileId: string;
  role: "primary" | "raw" | "motion";
  mimeType: string;
};

type AssetGroup = {
  id: string;
  type: "live_photo" | "raw_pair";
  capturedAt?: string;
  members: AssetGroupMember[];
};

type TransferFile = {
  id: string;
  filename: string;
  kind: FileKind;
  size: number;
  /** Primary plus separately archived original bytes used for transfer quotas. */
  storedBytes?: number;
  mimeType: string;
  storageKey: string;
  originalStorageKey?: string;
  originalFilename?: string;
  originalMimeType?: string;
  convertedFrom?: ConvertedFrom;
  previewSource?: "server_raw";
  width?: number;
  height?: number;
  takenAt?: string;
  livePhotoContentId?: string;
  groupId?: string;
  groupRole?: AssetGroupMember["role"];
  previewStatus?: PreviewStatus;
  processingStatus?: ProcessingStatus;
  processingBackend?: ProcessingBackend;
  processingRoute?: ProcessingRoute;
  enqueuedAt?: string;
  processingStartedAt?: string;
  processingCompletedAt?: string;
  processingErrorCode?: string;
  processingErrorDetail?: string;
  retryCount?: number;
  /** Published Postgres worker output; absent for legacy fixed-key derivatives. */
  derivativeGeneration?: number;
  derivativeClaimToken?: string;
};

type TransferData = {
  id: string;
  title: string;
  files: TransferFile[];
  groups?: AssetGroup[];
  createdAt: string;
  expiresAt: string;
  deleteToken: string;
  /** Verified account that created this transfer; never exposed publicly. */
  ownerPersonId?: string;
};

type TransferSummary = {
  id: string;
  title: string;
  fileCount: number;
  createdAt: string;
  expiresAt: string;
  remainingSeconds: number;
  totalBytes?: number;
  /** Whose it is, when someone sent it from their own account. */
  owner?: { personId: string; name: string };
};

export type {
  AssetGroup,
  AssetGroupMember,
  ConvertedFrom,
  FileKind,
  TransferData,
  TransferFile,
  TransferSummary,
};
