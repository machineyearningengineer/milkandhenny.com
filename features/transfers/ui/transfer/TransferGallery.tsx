import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useRouter } from "@tanstack/react-router";
import { createIsomorphicFn } from "@tanstack/react-start";
import {
  getTransferThumbUrl,
  getTransferFullUrl,
  getTransferOriginalUrl,
  getTransferPrimaryUrl,
  getTransferImageSrcSet,
} from "@/features/media/storage";
import { buildTransferVisualItems, type TransferVisualItem } from "@/features/transfers/live-photo";
import {
  BLOB_ZIP_DOWNLOAD_LIMIT_BYTES,
  LARGE_STREAMING_ZIP_NOTICE_BYTES,
  canUseSaveFilePicker,
  createZipFileWritable,
  downloadBlob,
  getZipDownloadErrorMessage,
  isAbortError,
  triggerBrowserDownload,
} from "@/lib/client/media-download";
import { buildZipArchive, type ZipSourceFile } from "@/lib/client/streaming-zip";
import {
  getMultipartArchiveName,
  planZipDownload,
  type ZipPlan,
  type ZipPlanTotalBytes,
} from "@/lib/client/zip-planner";
import { formatBytes } from "@/lib/shared/format";
import { getResponseErrorMessage, readResponsePayload } from "@/lib/client/response";
import { useSwipe } from "@/hooks/useSwipe";
import { useFocusTrap } from "@/hooks/useFocusTrap";
import { SelectionToggle } from "@/components/SelectionToggle";
import { AppImage } from "@/components/AppImage";
import { useActionDialog } from "@/hooks/useActionDialog";
import type { AssetGroup, FileKind } from "@/features/transfers/types";
import {
  TIME_FINDER_WINDOW_MINUTES,
  applyTransferTimeFinderFilter,
  buildTransferTimeFinderModel,
  resolveTransferTimeFinderSelection,
  type TransferTimeFilterCategory,
  type TransferTimeFinderBucket,
} from "@/features/transfers/time-finder";

/* ─── Types ─── */

type TransferFileData = {
  id: string;
  filename: string;
  kind: FileKind;
  size: number;
  mimeType: string;
  originalFilename?: string;
  convertedFrom?: "browser_image";
  width?: number;
  height?: number;
  takenAt?: string;
  livePhotoContentId?: string;
  groupId?: string;
  groupRole?: "primary" | "raw" | "motion";
  previewStatus?: "ready" | "original_only";
  processingStatus?:
    | "pending"
    | "skipped"
    | "local_done"
    | "queued"
    | "processing"
    | "worker_done"
    | "failed";
};

type TransferGalleryProps = {
  transferId: string;
  files: TransferFileData[];
  groups?: AssetGroup[];
  canManage?: boolean;
  deleteToken?: string;
  onRemoteChange: (files: TransferFileData[], groups?: AssetGroup[]) => void;
  onTransferDeleted: () => void;
};

type GalleryFilter = "all" | "photos" | "videos" | "audio" | "files";
type BrowseMode = "scroll" | "pages";
type LivePhotoMode = "paired" | "separate";
type VisualGalleryItem = TransferVisualItem<TransferFileData>;
type GalleryEntry =
  | { id: string; type: "visual"; item: VisualGalleryItem }
  | { id: string; type: "file"; file: TransferFileData };
type GallerySection = {
  key: "all" | "matched" | "undated" | "outlier";
  title: string | null;
  entries: GalleryEntry[];
};
type DownloadProgress = {
  done: number;
  total: number;
  phase: "fetching" | "zipping";
  partIndex?: number;
  partCount?: number;
};

type PreparedZipDownload = {
  archiveName: string;
  files: ZipSourceFile[];
  plan: ZipPlan;
};

type PendingMultipartDownload = PreparedZipDownload & {
  plan: Extract<ZipPlan, { mode: "blob-multipart" }>;
};

const INITIAL_VISUAL_RENDER_COUNT = 120;
const VISUAL_RENDER_INCREMENT = 120;
const INITIAL_FILE_LIST_RENDER_COUNT = 80;
const FILE_LIST_RENDER_INCREMENT = 120;
const PAGE_SIZE = 120;
const PROCESSED_IMAGE_EXTENSIONS = /\.(jpe?g|png|webp|tiff?)$/i;
const RAW_IMAGE_EXTENSIONS = /\.(dng|arw|cr2|cr3|nef|orf|raf|rw2|raw)$/i;

const loadTransferPdfReader = createIsomorphicFn().client(
  () => import("@/features/transfers/ui/transfer/TransferPdfReader"),
);

const TransferPdfReader = lazy(async () => {
  const module = await loadTransferPdfReader();
  if (!module) throw new Error("The PDF reader is only available in a browser");
  return { default: module.TransferPdfReader };
});

function isTransferPdf(file: TransferFileData): boolean {
  return file.mimeType.toLowerCase() === "application/pdf" || /\.pdf$/i.test(file.filename);
}

function formatTotalBytes(total: ZipPlanTotalBytes): string | null {
  return total.known ? formatBytes(total.bytes) : null;
}

function hasProcessedImageVariants(file: TransferFileData): boolean {
  if (file.kind !== "image") return false;
  if (file.previewStatus === "ready") return true;
  if (
    file.processingStatus === "queued" ||
    file.processingStatus === "processing" ||
    file.processingStatus === "failed"
  ) {
    return false;
  }
  return (
    PROCESSED_IMAGE_EXTENSIONS.test(file.filename) ||
    (RAW_IMAGE_EXTENSIONS.test(file.filename) &&
      typeof file.width === "number" &&
      typeof file.height === "number")
  );
}

function canRenderOriginalVisual(file: TransferFileData): boolean {
  return (
    file.kind === "image" &&
    PROCESSED_IMAGE_EXTENSIONS.test(file.filename) &&
    !RAW_IMAGE_EXTENSIONS.test(file.filename)
  );
}

function isRawImage(file: TransferFileData): boolean {
  return RAW_IMAGE_EXTENSIONS.test(file.filename);
}

function isPhotoLike(file: TransferFileData): boolean {
  return file.kind === "image" || file.kind === "gif" || isRawImage(file);
}

function hasVisualThumbnail(file: TransferFileData): boolean {
  return (
    (file.kind === "video" &&
      file.previewStatus === "ready" &&
      typeof file.width === "number" &&
      typeof file.height === "number") ||
    (file.kind === "gif" && file.previewStatus === "ready") ||
    hasProcessedImageVariants(file) ||
    canRenderOriginalVisual(file)
  );
}

function getOriginalVisualUrl(transferId: string, file: TransferFileData): string {
  return getTransferPrimaryUrl(transferId, file.id);
}

function getDownloadUrl(transferId: string, file: TransferFileData, download = false): string {
  return getTransferOriginalUrl(transferId, file.id, download);
}

function getDownloadFilename(file: TransferFileData): string {
  return file.originalFilename ?? file.filename;
}

function getVisualItemFiles(item: VisualGalleryItem): TransferFileData[] {
  if (item.type === "single") return [item.file];
  if (item.type === "live_photo") return [item.photo, item.motion];
  return [item.primary, item.raw];
}

function getVisualItemPrimaryFile(item: VisualGalleryItem): TransferFileData {
  return item.type === "single" ? item.file : item.primary;
}

function getVisualItemLabel(item: VisualGalleryItem): string {
  if (item.type === "single") return item.file.filename;
  if (item.type === "live_photo") return item.photo.filename;
  return `${item.primary.filename} + ${item.raw.filename}`;
}

function shouldShowRawPreviewNotice(item: VisualGalleryItem): boolean {
  return item.type === "raw_pair" || isRawImage(getVisualItemPrimaryFile(item));
}

function getVisualLoadFailureMessage(file: TransferFileData): string {
  if (file.processingStatus === "queued" || file.processingStatus === "processing") {
    return "Preview is still processing. Wait a moment, then reload the page or download the original file.";
  }

  if (file.processingStatus === "failed") {
    return "Preview generation failed for this file. Download the original file instead.";
  }

  if (file.previewStatus === "original_only") {
    return "No browser preview is available for this file type. Download the original file instead.";
  }

  if (file.kind === "video") {
    return "This video could not be loaded in the browser. Download the original file instead.";
  }

  return "This preview could not be loaded. The preview asset or original file may be missing. Try downloading the original file instead.";
}

function isVisualItemSelected(item: VisualGalleryItem, selectedIds: Set<string>): boolean {
  return getVisualItemFiles(item).every((file) => selectedIds.has(file.id));
}

function isVisualItemPartiallySelected(item: VisualGalleryItem, selectedIds: Set<string>): boolean {
  const files = getVisualItemFiles(item);
  const selectedCount = files.filter((file) => selectedIds.has(file.id)).length;
  return selectedCount > 0 && selectedCount < files.length;
}

function isGalleryFilter(value: string | null): value is GalleryFilter {
  return (
    value === "all" ||
    value === "photos" ||
    value === "videos" ||
    value === "audio" ||
    value === "files"
  );
}

function isBrowseMode(value: string | null): value is BrowseMode {
  return value === "scroll" || value === "pages";
}

function getScopeSelectLabel(filter: GalleryFilter): string {
  if (filter === "all") return "[ select all ]";
  if (filter === "photos") return "[ select all photos ]";
  if (filter === "videos") return "[ select all videos ]";
  if (filter === "audio") return "[ select all audio ]";
  return "[ select all files ]";
}

/**
 * A whole day, selectable.
 *
 * The date used to be a plain caption, so a transfer spanning several days
 * could only be narrowed fifteen minutes at a time — there was no way to ask
 * for "everything from Saturday". It reads as a chip because it behaves like
 * one, and sits above its own times so the hierarchy is obvious.
 */
function TimeFinderDateChip({
  dateKey,
  count,
  isActive,
  onSelect,
}: {
  dateKey: string;
  count: number;
  isActive: boolean;
  onSelect: (param: string | null) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onSelect(dateKey)}
      aria-pressed={isActive}
      aria-label={`Show everything from ${dateKey}`}
      className={
        isActive
          ? "mb-2 min-h-11 font-mono text-nano tracking-wide text-foreground"
          : "mb-2 min-h-11 font-mono text-nano tracking-wide theme-muted transition-colors hover:text-foreground"
      }
    >
      <span>[ {formatTimeFinderDateLabel(dateKey)} ]</span>
      {count > 0 ? <span className="ml-2 tabular-nums">{count}</span> : null}
    </button>
  );
}

function formatTimeFinderDateLabel(dateKey: string): string {
  const months = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
  ] as const;
  const [yearRaw, monthRaw, dayRaw] = dateKey.split("-");
  const month = Number.parseInt(monthRaw ?? "", 10);
  const day = Number.parseInt(dayRaw ?? "", 10);
  if (
    !Number.isFinite(month) ||
    month < 1 ||
    month > 12 ||
    !Number.isFinite(day) ||
    day < 1 ||
    day > 31
  ) {
    return dateKey;
  }
  const yearSuffix = yearRaw && yearRaw.length >= 2 ? yearRaw.slice(-2) : yearRaw;
  return `${String(day).padStart(2, "0")} ${months[month - 1]} '${yearSuffix}`;
}

function getGalleryEntryPrimaryFile(entry: GalleryEntry): TransferFileData {
  return entry.type === "visual" ? getVisualItemPrimaryFile(entry.item) : entry.file;
}

function PageControls({
  page,
  totalPages,
  onPageChange,
}: {
  page: number;
  totalPages: number;
  onPageChange: (page: number) => void;
}) {
  if (totalPages <= 1) return null;

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-sm border theme-border px-3 py-2">
      <p className="font-mono text-nano theme-muted tracking-wide">
        page {page} of {totalPages}
      </p>
      <div className="flex flex-wrap items-center gap-1 font-mono text-micro tracking-wide">
        <button
          type="button"
          onClick={() => onPageChange(1)}
          disabled={page <= 1}
          className="min-h-11 px-2 theme-muted transition-colors hover:text-foreground disabled:opacity-40"
        >
          [ first ]
        </button>
        <button
          type="button"
          onClick={() => onPageChange(page - 1)}
          disabled={page <= 1}
          className="min-h-11 px-2 theme-muted transition-colors hover:text-foreground disabled:opacity-40"
        >
          [ prev ]
        </button>
        <button
          type="button"
          onClick={() => onPageChange(page + 1)}
          disabled={page >= totalPages}
          className="min-h-11 px-2 theme-muted transition-colors hover:text-foreground disabled:opacity-40"
        >
          [ next ]
        </button>
        <button
          type="button"
          onClick={() => onPageChange(totalPages)}
          disabled={page >= totalPages}
          className="min-h-11 px-2 theme-muted transition-colors hover:text-foreground disabled:opacity-40"
        >
          [ last ]
        </button>
      </div>
    </div>
  );
}

/* ─── Icon SVGs for non-visual file types ─── */

function FileIcon({ kind, mimeType }: { kind: FileKind; mimeType: string }) {
  if (kind === "video") {
    return (
      <svg
        width="24"
        height="24"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <polygon points="5 3 19 12 5 21 5 3" />
      </svg>
    );
  }
  if (kind === "audio") {
    return (
      <svg
        width="24"
        height="24"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M9 18V5l12-2v13" />
        <circle cx="6" cy="18" r="3" />
        <circle cx="18" cy="16" r="3" />
      </svg>
    );
  }
  if (mimeType === "application/pdf") {
    return (
      <svg
        width="24"
        height="24"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
        <polyline points="14 2 14 8 20 8" />
        <line x1="16" y1="13" x2="8" y2="13" />
        <line x1="16" y1="17" x2="8" y2="17" />
      </svg>
    );
  }
  if (
    mimeType.includes("zip") ||
    mimeType.includes("rar") ||
    mimeType.includes("7z") ||
    mimeType.includes("tar") ||
    mimeType.includes("gzip")
  ) {
    return (
      <svg
        width="24"
        height="24"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M21 8v13H3V8" />
        <path d="M1 3h22v5H1z" />
        <path d="M10 12h4" />
      </svg>
    );
  }
  return (
    <svg
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <polyline points="14 2 14 8 20 8" />
    </svg>
  );
}

/* ─── Lightbox Content ─── */

function SingleVisualContent({
  file,
  transferId,
  onError,
  maxHeightClass = "max-h-media",
}: {
  file: TransferFileData;
  transferId: string;
  onError: () => void;
  maxHeightClass?: string;
}) {
  if (file.kind === "video") {
    return (
      <video
        src={getTransferPrimaryUrl(transferId, file.id)}
        poster={
          file.previewStatus === "ready" ? getTransferFullUrl(transferId, file.id) : undefined
        }
        controls
        autoPlay
        className={`max-w-full ${maxHeightClass}`}
        style={{ objectFit: "contain" }}
        onClick={(e) => e.stopPropagation()}
        onError={onError}
      />
    );
  }

  if (file.previewStatus !== "ready" && !canRenderOriginalVisual(file)) {
    const label =
      file.processingStatus === "queued" || file.processingStatus === "processing"
        ? "processing preview..."
        : "preview unavailable";
    return (
      <div
        className="flex flex-col items-center justify-center gap-3 py-20 px-8"
        onClick={(e) => e.stopPropagation()}
      >
        <svg
          width="40"
          height="40"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.2"
          className="text-white/20"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
          <circle cx="8.5" cy="8.5" r="1.5" />
          <polyline points="21 15 16 10 5 21" />
        </svg>
        <p className="font-mono text-xs text-white/40 tracking-wide">{label}</p>
      </div>
    );
  }

  const imgSrc =
    file.kind === "gif"
      ? getTransferPrimaryUrl(transferId, file.id)
      : hasProcessedImageVariants(file)
        ? getTransferFullUrl(transferId, file.id)
        : getTransferPrimaryUrl(transferId, file.id);

  return (
    <div className="media-image-placeholder" onClick={(e) => e.stopPropagation()}>
      <AppImage
        src={imgSrc}
        srcSet={
          file.kind === "image" && hasProcessedImageVariants(file) && file.width
            ? getTransferImageSrcSet(transferId, file.id, file.width)
            : undefined
        }
        alt={file.filename}
        width={file.width}
        height={file.height}
        reveal
        sizes="calc(100vw - 2rem)"
        className={`max-w-full ${maxHeightClass} object-contain`}
        onError={onError}
      />
    </div>
  );
}

function LightboxContent({
  item,
  transferId,
  onError,
  onActiveFileChange,
}: {
  item: VisualGalleryItem;
  transferId: string;
  onError: () => void;
  onActiveFileChange?: (file: TransferFileData) => void;
}) {
  if (item.type === "single") {
    return <SingleVisualContent file={item.file} transferId={transferId} onError={onError} />;
  }

  return (
    <MultiVisualContent
      key={item.id}
      item={item}
      transferId={transferId}
      onError={onError}
      onActiveFileChange={onActiveFileChange}
    />
  );
}

function MultiVisualContent({
  item,
  transferId,
  onError,
  onActiveFileChange,
}: {
  item: Exclude<VisualGalleryItem, { type: "single" }>;
  transferId: string;
  onError: () => void;
  onActiveFileChange?: (file: TransferFileData) => void;
}) {
  const [activePanel, setActivePanel] = useState<"primary" | "secondary">("primary");

  const showing =
    item.type === "live_photo"
      ? activePanel === "primary"
        ? item.photo
        : item.motion
      : activePanel === "primary"
        ? item.primary
        : item.raw;

  useEffect(() => {
    onActiveFileChange?.(showing);
  }, [onActiveFileChange, showing]);

  return (
    <div
      className="flex flex-col items-center gap-4 pb-4 sm:pb-0"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="flex items-center gap-2 font-mono text-micro tracking-wide">
        <span className="text-white/35">
          {item.type === "live_photo" ? "live photo" : "raw pair"}
        </span>
        <button
          type="button"
          onClick={() => setActivePanel("primary")}
          aria-pressed={activePanel === "primary"}
          className={
            activePanel === "primary"
              ? "min-h-11 rounded-sm border border-white/30 px-3 py-2 text-white"
              : "min-h-11 rounded-sm border border-white/15 px-3 py-2 text-white/50 transition-colors hover:text-white"
          }
        >
          [{item.type === "live_photo" ? "photo" : "preview"}]
        </button>
        <button
          type="button"
          onClick={() => setActivePanel("secondary")}
          aria-pressed={activePanel === "secondary"}
          className={
            activePanel === "secondary"
              ? "min-h-11 rounded-sm border border-white/30 px-3 py-2 text-white"
              : "min-h-11 rounded-sm border border-white/15 px-3 py-2 text-white/50 transition-colors hover:text-white"
          }
        >
          [{item.type === "live_photo" ? "motion" : "raw"}]
        </button>
      </div>
      <SingleVisualContent
        file={showing}
        transferId={transferId}
        onError={onError}
        maxHeightClass="max-h-[65vh] sm:max-h-media"
      />
    </div>
  );
}

function TransferLightbox({
  item,
  index,
  total,
  transferId,
  setContainer,
  error,
  setError,
  activeFile,
  setActiveFile,
  saving,
  canManage,
  deletingFileId,
  deleteError,
  onClose,
  onPrevious,
  onNext,
  onDownload,
  onDelete,
}: {
  item: VisualGalleryItem;
  index: number;
  total: number;
  transferId: string;
  setContainer: (node: HTMLDivElement | null) => void;
  error: boolean;
  setError: (value: boolean) => void;
  activeFile: TransferFileData | null;
  setActiveFile: (file: TransferFileData) => void;
  saving: boolean;
  canManage: boolean;
  deletingFileId: string | null;
  deleteError: string;
  onClose: () => void;
  onPrevious: () => void;
  onNext: () => void;
  onDownload: (item: VisualGalleryItem) => void;
  onDelete: (file: TransferFileData) => void;
}) {
  return (
    // react-doctor-disable-next-line prefer-html-dialog -- focus trapping and keyboard handling provide modal behavior
    <div
      ref={setContainer}
      className="fixed inset-0 z-50 bg-black/90 flex flex-col items-center justify-center touch-pan-y"
      onClick={onClose}
      onKeyDown={(event) => event.key === "Escape" && onClose()}
      role="dialog"
      aria-modal="true"
      aria-label="Media preview"
      tabIndex={-1}
    >
      <button
        type="button"
        onClick={onClose}
        className="absolute right-2 top-2 z-10 inline-flex size-11 items-center justify-center font-mono text-sm text-white/60 transition-colors hover:text-white sm:right-4 sm:top-4"
        aria-label="Close"
      >
        ✕
      </button>
      <div className="flex max-h-[80vh] max-w-[80vw] items-center justify-center px-4">
        {error ? (
          <div
            className="flex flex-col items-center justify-center gap-4 py-20"
            onClick={(event) => event.stopPropagation()}
          >
            <p className="font-mono text-sm text-white/40 tracking-wide">
              could not load {getVisualItemLabel(item)}
            </p>
            <p className="max-w-sm text-center font-mono text-xs text-white/30 leading-relaxed">
              {getVisualLoadFailureMessage(getVisualItemPrimaryFile(item))}
            </p>
            <button
              type="button"
              onClick={() => onDownload(item)}
              disabled={saving}
              className="min-h-11 px-2 font-mono text-xs text-amber-500 transition-colors hover:text-amber-400"
            >
              [ try downloading instead ]
            </button>
          </div>
        ) : (
          <LightboxContent
            key={item.id}
            item={item}
            transferId={transferId}
            onError={() => setError(true)}
            onActiveFileChange={setActiveFile}
          />
        )}
      </div>
      <div
        className="mt-5 flex w-full max-w-md flex-col gap-3 px-4 sm:mt-4 sm:flex-row sm:items-center sm:justify-between"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2 font-mono text-xs text-white/50">
          <button
            type="button"
            onClick={onPrevious}
            disabled={index === 0}
            className="min-h-11 px-2 transition-colors hover:text-white disabled:text-white/20"
          >
            ← prev
          </button>
          <button
            type="button"
            onClick={onNext}
            disabled={index >= total - 1}
            className="min-h-11 px-2 transition-colors hover:text-white disabled:text-white/20"
          >
            next →
          </button>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-mono text-micro text-white/30">
            {index + 1} / {total}
          </span>
          {canManage && activeFile ? (
            <button
              type="button"
              onClick={() => onDelete(activeFile)}
              disabled={deletingFileId === activeFile.id}
              className="min-h-11 px-2 font-mono text-xs text-red-400/80 hover:text-red-300 disabled:opacity-50"
            >
              {deletingFileId === activeFile.id ? "deleting..." : "delete file"}
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => onDownload(item)}
            disabled={saving}
            className="min-h-11 px-2 font-mono text-xs text-white/50 hover:text-white disabled:opacity-50"
          >
            {saving ? "saving..." : item.type === "single" ? "download ↓" : "download pair ↓"}
          </button>
        </div>
      </div>
      {shouldShowRawPreviewNotice(item) ? (
        <p
          className="mt-3 max-w-md px-4 text-center font-mono text-nano tracking-wide text-white/45"
          onClick={(event) => event.stopPropagation()}
        >
          RAW previews may differ slightly from the original. Download the source file for
          full-quality editing and accurate color.
        </p>
      ) : null}
      {deleteError ? (
        <p
          className="mt-3 max-w-md px-4 text-center font-mono text-nano tracking-wide text-red-300/80"
          onClick={(event) => event.stopPropagation()}
          role="alert"
        >
          {deleteError}
        </p>
      ) : null}
    </div>
  );
}

/* ─── Main Gallery ─── */

/**
 * Multi-type transfer gallery.
 * - Images + GIFs: masonry grid with lightbox
 * - Videos: masonry grid cards with play overlay, lightbox with <video>
 * - Files/Audio: list section below the gallery with download buttons
 */
export function TransferGallery({
  transferId,
  files,
  groups,
  canManage = false,
  deleteToken,
  onRemoteChange,
  onTransferDeleted,
}: TransferGalleryProps) {
  const {
    confirm: confirmAction,
    dialog: actionDialog,
    isOpen: actionDialogOpen,
  } = useActionDialog();
  const pathname = useLocation({ select: (location) => location.pathname });
  const searchString = useLocation({ select: (location) => location.searchStr });
  const navigate = useNavigate();
  const router = useRouter();
  const searchParams = useMemo(() => new URLSearchParams(searchString), [searchString]);
  const currentFiles = files;
  const currentGroups = groups;
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [preparingDownload, setPreparingDownload] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState<DownloadProgress | null>(null);
  const [downloadError, setDownloadError] = useState("");
  const [supportsStreamingZip, setSupportsStreamingZip] = useState(false);
  const [pendingMultipartDownload, setPendingMultipartDownload] =
    useState<PendingMultipartDownload | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const [savingSingle, setSavingSingle] = useState(false);
  const [deletingFileId, setDeletingFileId] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState("");
  const [lightboxError, setLightboxError] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const hydratedSelectionTransferRef = useRef<string | null>(null);
  const [activeFilter, setActiveFilter] = useState<GalleryFilter>(() => {
    const raw = searchParams.get("filter");
    return isGalleryFilter(raw) ? raw : "all";
  });
  const [browseMode, setBrowseMode] = useState<BrowseMode>(() => {
    const raw = searchParams.get("view");
    return isBrowseMode(raw) ? raw : "scroll";
  });
  const [livePhotoMode, setLivePhotoMode] = useState<LivePhotoMode>(() => {
    const raw = searchParams.get("live");
    return raw === "separate" ? "separate" : "paired";
  });
  const [selectedTimeParam, setSelectedTimeParam] = useState<string | null>(() =>
    searchParams.get("time"),
  );
  const [page, setPage] = useState(() => {
    const raw = Number(searchParams.get("page"));
    return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 1;
  });

  useEffect(() => {
    if (hydratedSelectionTransferRef.current === transferId) return;
    hydratedSelectionTransferRef.current = transferId;

    try {
      const raw = window.sessionStorage.getItem(`transfer-selection:${transferId}`);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return;
      const allowedIds = new Set(currentFiles.map((file) => file.id));
      const restored = parsed.filter(
        (value): value is string => typeof value === "string" && allowedIds.has(value),
      );
      setSelectedIds(new Set(restored));
    } catch {
      // Ignore broken session state and fall back to empty selection.
    }
  }, [currentFiles, transferId]);

  useEffect(() => {
    setPendingMultipartDownload(null);
  }, [currentFiles, selectedIds]);

  useEffect(() => {
    setSupportsStreamingZip(canUseSaveFilePicker());
  }, []);

  useEffect(() => {
    if (!downloading) return;

    const handleBeforeUnload = () => {
      abortControllerRef.current?.abort(new DOMException("Page unloading", "AbortError"));
    };

    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [downloading]);

  const grouped = useMemo(() => {
    const photos: TransferFileData[] = [];
    const videos: TransferFileData[] = [];
    const audio: TransferFileData[] = [];
    const fileOnly: TransferFileData[] = [];
    const visual: TransferFileData[] = [];

    for (const file of currentFiles) {
      if (isPhotoLike(file)) {
        photos.push(file);
        visual.push(file);
        continue;
      }
      if (file.kind === "video") {
        videos.push(file);
        visual.push(file);
        continue;
      }
      if (file.kind === "audio") {
        audio.push(file);
        continue;
      }
      fileOnly.push(file);
    }

    return { photos, videos, audio, fileOnly, visual };
  }, [currentFiles]);

  const filterCounts = useMemo(
    () => ({
      all: currentFiles.length,
      photos: grouped.photos.length,
      videos: grouped.videos.length,
      audio: grouped.audio.length,
      files: grouped.fileOnly.length,
    }),
    [currentFiles.length, grouped],
  );
  const pairedVisualItems = useMemo(
    () => buildTransferVisualItems(grouped.visual, currentGroups),
    [grouped.visual, currentGroups],
  );
  const hasGroupedVisualItems = useMemo(
    () => pairedVisualItems.some((item) => item.type !== "single"),
    [pairedVisualItems],
  );

  useEffect(() => {
    function syncFromLocation() {
      const current = new URLSearchParams(window.location.search);
      const nextFilterRaw = current.get("filter");
      const nextFilter = isGalleryFilter(nextFilterRaw) ? nextFilterRaw : "all";
      setActiveFilter((prev) => (prev === nextFilter ? prev : nextFilter));

      const nextViewRaw = current.get("view");
      const nextView = isBrowseMode(nextViewRaw) ? nextViewRaw : "scroll";
      setBrowseMode((prev) => (prev === nextView ? prev : nextView));

      const nextLiveRaw = current.get("live");
      const nextLive = nextLiveRaw === "separate" ? "separate" : "paired";
      setLivePhotoMode((prev) => (prev === nextLive ? prev : nextLive));

      const nextTime = current.get("time");
      setSelectedTimeParam((prev) => (prev === nextTime ? prev : nextTime));

      const nextPageRaw = Number(current.get("page"));
      const nextPage =
        Number.isFinite(nextPageRaw) && nextPageRaw > 0 ? Math.floor(nextPageRaw) : 1;
      setPage((prev) => (prev === nextPage ? prev : nextPage));
    }

    syncFromLocation();
    window.addEventListener("popstate", syncFromLocation);
    return () => window.removeEventListener("popstate", syncFromLocation);
  }, []);

  const scopedEntries = useMemo(() => {
    const separateVisualItems = grouped.visual.map(
      (file) =>
        ({ id: `single:${file.id}`, type: "single", file }) as const satisfies VisualGalleryItem,
    );
    const separatePhotoItems = grouped.photos.map(
      (file) =>
        ({ id: `single:${file.id}`, type: "single", file }) as const satisfies VisualGalleryItem,
    );
    const separateVideoItems = grouped.videos.map(
      (file) =>
        ({ id: `single:${file.id}`, type: "single", file }) as const satisfies VisualGalleryItem,
    );

    const visualItems =
      activeFilter === "all"
        ? livePhotoMode === "paired"
          ? pairedVisualItems
          : separateVisualItems
        : activeFilter === "photos"
          ? livePhotoMode === "paired"
            ? pairedVisualItems.filter((item) => isPhotoLike(getVisualItemPrimaryFile(item)))
            : separatePhotoItems
          : activeFilter === "videos"
            ? separateVideoItems
            : [];

    const fileEntries =
      activeFilter === "all"
        ? [...grouped.audio, ...grouped.fileOnly]
        : activeFilter === "audio"
          ? grouped.audio
          : activeFilter === "files"
            ? grouped.fileOnly
            : [];

    return [
      ...visualItems.map(
        (item) => ({ id: item.id, type: "visual", item }) as const satisfies GalleryEntry,
      ),
      ...fileEntries.map(
        (file) => ({ id: `file:${file.id}`, type: "file", file }) as const satisfies GalleryEntry,
      ),
    ];
  }, [activeFilter, grouped, livePhotoMode, pairedVisualItems]);
  const timeFinderModel = useMemo(
    () =>
      buildTransferTimeFinderModel(
        scopedEntries.map((entry) => {
          const primaryFile = getGalleryEntryPrimaryFile(entry);
          return {
            id: entry.id,
            item: entry,
            kind: primaryFile.kind,
            takenAt: primaryFile.takenAt,
          };
        }),
      ),
    [scopedEntries],
  );
  const activeTimeSelection = useMemo(
    () => resolveTransferTimeFinderSelection(selectedTimeParam, timeFinderModel),
    [selectedTimeParam, timeFinderModel],
  );
  const hasActiveTimeFilter = timeFinderModel.showFinder && activeTimeSelection !== null;
  const timeFilterResult = useMemo(
    () =>
      applyTransferTimeFinderFilter(
        timeFinderModel,
        hasActiveTimeFilter ? activeTimeSelection : null,
      ),
    [activeTimeSelection, hasActiveTimeFilter, timeFinderModel],
  );
  const filteredEntries = useMemo(
    () =>
      hasActiveTimeFilter
        ? timeFilterResult.orderedEntries.map((entry) => entry.item)
        : scopedEntries,
    [hasActiveTimeFilter, scopedEntries, timeFilterResult.orderedEntries],
  );
  const timeFilterCategoryById = timeFilterResult.categoryById;
  const totalPages = Math.max(1, Math.ceil(filteredEntries.length / PAGE_SIZE));
  const canPaginate = filteredEntries.length > PAGE_SIZE;

  useEffect(() => {
    if (
      activeFilter !== "all" &&
      activeFilter !== "videos" &&
      (filterCounts[activeFilter] === 0 || filterCounts[activeFilter] === filterCounts.all)
    ) {
      setActiveFilter("all");
    }
  }, [activeFilter, filterCounts]);

  useEffect(() => {
    setPage((prev) => Math.min(prev, totalPages));
  }, [totalPages]);

  useEffect(() => {
    if (!selectedTimeParam) return;
    if (hasActiveTimeFilter) return;
    setSelectedTimeParam(null);
    setPage(1);
  }, [hasActiveTimeFilter, selectedTimeParam]);

  const pageStartIndex = browseMode === "pages" ? (page - 1) * PAGE_SIZE : 0;
  const pageEntries = useMemo(
    () =>
      browseMode === "pages"
        ? filteredEntries.slice(pageStartIndex, pageStartIndex + PAGE_SIZE)
        : filteredEntries,
    [browseMode, filteredEntries, pageStartIndex],
  );

  const { visualItems, nonVisualFiles } = useMemo(() => {
    const visual: VisualGalleryItem[] = [];
    const nonVisual: TransferFileData[] = [];
    for (const entry of pageEntries) {
      if (entry.type === "visual") visual.push(entry.item);
      else nonVisual.push(entry.file);
    }
    return { visualItems: visual, nonVisualFiles: nonVisual };
  }, [pageEntries]);
  const [visibleVisualCount, setVisibleVisualCount] = useState(() =>
    Math.min(visualItems.length, INITIAL_VISUAL_RENDER_COUNT),
  );
  const [visibleFileListCount, setVisibleFileListCount] = useState(() =>
    Math.min(nonVisualFiles.length, INITIAL_FILE_LIST_RENDER_COUNT),
  );

  const pageSections = useMemo(() => {
    if (!hasActiveTimeFilter) {
      return [{ key: "all", title: null, entries: pageEntries }] as GallerySection[];
    }

    const categoryFirstIndex = new Map<TransferTimeFilterCategory, number>();
    filteredEntries.forEach((entry, index) => {
      const category = timeFilterCategoryById.get(entry.id);
      if (!category || categoryFirstIndex.has(category)) return;
      categoryFirstIndex.set(category, index);
    });

    const sections: GallerySection[] = [
      { key: "matched", title: "Matching this time", entries: [] },
      { key: "undated", title: "Undated / no capture time", entries: [] },
      { key: "outlier", title: "Outlier dates", entries: [] },
    ];

    const sectionByKey = new Map(sections.map((section) => [section.key, section]));
    for (const entry of pageEntries) {
      const category = timeFilterCategoryById.get(entry.id);
      if (!category) continue;
      sectionByKey.get(category)?.entries.push(entry);
    }

    return sections
      .filter((section) => section.entries.length > 0)
      .map((section) => {
        if (browseMode !== "pages" || section.key === "all") return section;
        const firstCategoryIndex = categoryFirstIndex.get(section.key);
        if (firstCategoryIndex === undefined) return section;
        return firstCategoryIndex < pageStartIndex ? { ...section, title: null } : section;
      });
  }, [
    browseMode,
    filteredEntries,
    hasActiveTimeFilter,
    pageEntries,
    pageStartIndex,
    timeFilterCategoryById,
  ]);

  useEffect(() => {
    setVisibleVisualCount((prev) =>
      Math.min(visualItems.length, Math.max(prev, INITIAL_VISUAL_RENDER_COUNT)),
    );
  }, [visualItems.length]);

  useEffect(() => {
    setVisibleFileListCount((prev) =>
      Math.min(nonVisualFiles.length, Math.max(prev, INITIAL_FILE_LIST_RENDER_COUNT)),
    );
  }, [nonVisualFiles.length]);

  useEffect(() => {
    setVisibleVisualCount(Math.min(visualItems.length, INITIAL_VISUAL_RENDER_COUNT));
    setVisibleFileListCount(Math.min(nonVisualFiles.length, INITIAL_FILE_LIST_RENDER_COUNT));
  }, [selectedTimeParam, visualItems.length, nonVisualFiles.length]);

  useEffect(() => {
    const allowedIds = new Set(currentFiles.map((file) => file.id));
    setSelectedIds((prev) => {
      const next = new Set(Array.from(prev).filter((id) => allowedIds.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [currentFiles]);

  useEffect(() => {
    try {
      const key = `transfer-selection:${transferId}`;
      if (selectedIds.size === 0) {
        window.sessionStorage.removeItem(key);
        return;
      }
      window.sessionStorage.setItem(key, JSON.stringify(Array.from(selectedIds).sort()));
    } catch {
      // Ignore storage failures; selection still works in-memory for this session.
    }
  }, [selectedIds, transferId]);

  const visibleVisualFiles =
    browseMode === "pages" ? visualItems : visualItems.slice(0, visibleVisualCount);
  const visibleNonVisualFiles =
    browseMode === "pages" ? nonVisualFiles : nonVisualFiles.slice(0, visibleFileListCount);
  const hiddenVisualCount =
    browseMode === "pages" ? 0 : Math.max(0, visualItems.length - visibleVisualFiles.length);
  const hiddenNonVisualCount =
    browseMode === "pages" ? 0 : Math.max(0, nonVisualFiles.length - visibleNonVisualFiles.length);
  const visibleVisualIds = useMemo(
    () => new Set(visibleVisualFiles.map((item) => item.id)),
    [visibleVisualFiles],
  );
  const visibleNonVisualIds = useMemo(
    () => new Set(visibleNonVisualFiles.map((file) => file.id)),
    [visibleNonVisualFiles],
  );
  const selectedInFilteredCount = useMemo(
    () =>
      filteredEntries.reduce((sum, entry) => {
        if (entry.type === "visual")
          return sum + Number(isVisualItemSelected(entry.item, selectedIds));
        return sum + Number(selectedIds.has(entry.file.id));
      }, 0),
    [filteredEntries, selectedIds],
  );
  const selectedInPageCount = useMemo(
    () =>
      pageEntries.reduce((sum, entry) => {
        if (entry.type === "visual")
          return sum + Number(isVisualItemSelected(entry.item, selectedIds));
        return sum + Number(selectedIds.has(entry.file.id));
      }, 0),
    [pageEntries, selectedIds],
  );
  const allFilteredSelected =
    filteredEntries.length > 0 && selectedInFilteredCount === filteredEntries.length;
  const allPageSelected = pageEntries.length > 0 && selectedInPageCount === pageEntries.length;
  const selectedHereCount = browseMode === "pages" ? selectedInPageCount : selectedInFilteredCount;
  const lightboxVisualFiles = useMemo(
    () =>
      filteredEntries
        .filter(
          (entry): entry is Extract<GalleryEntry, { type: "visual" }> => entry.type === "visual",
        )
        .map((entry) => entry.item),
    [filteredEntries],
  );
  const lightboxVisualIndexById = useMemo(
    () => new Map(lightboxVisualFiles.map((item, index) => [item.id, index])),
    [lightboxVisualFiles],
  );

  useEffect(() => {
    const currentQuery = window.location.search.replace(/^\?/, "");
    const next = new URLSearchParams(window.location.search);
    if (activeFilter === "all") next.delete("filter");
    else next.set("filter", activeFilter);

    if (browseMode === "scroll") next.delete("view");
    else next.set("view", browseMode);

    if (livePhotoMode === "paired") next.delete("live");
    else next.set("live", livePhotoMode);

    if (selectedTimeParam) next.set("time", selectedTimeParam);
    else next.delete("time");

    if (browseMode === "pages" && page > 1) next.set("page", String(page));
    else next.delete("page");

    const nextQuery = next.toString();
    if (nextQuery !== currentQuery) {
      window.history.replaceState(
        window.history.state,
        "",
        nextQuery ? `${pathname}?${nextQuery}` : pathname,
      );
    }
  }, [activeFilter, browseMode, livePhotoMode, page, pathname, selectedTimeParam]);

  const handleFilterChange = useCallback(
    (nextFilter: GalleryFilter) => {
      if (nextFilter === activeFilter) return;
      setLightboxIndex(null);
      setActiveFilter(nextFilter);
      setPage(1);
    },
    [activeFilter],
  );

  const handleBrowseModeChange = useCallback(
    (nextMode: BrowseMode) => {
      if (nextMode === browseMode) return;
      setBrowseMode(nextMode);
      setPage(1);
    },
    [browseMode],
  );

  const handleLivePhotoModeChange = useCallback(
    (nextMode: LivePhotoMode) => {
      if (nextMode === livePhotoMode) return;
      setLightboxIndex(null);
      setLivePhotoMode(nextMode);
      setPage(1);
    },
    [livePhotoMode],
  );

  const handleTimeParamChange = useCallback((nextParam: string | null) => {
    // Clicking the active chip clears it — the same control that narrows also
    // widens, so there is no dead end without hunting for the clear button.
    setSelectedTimeParam((prev) => (prev === nextParam ? null : nextParam));
    setLightboxIndex(null);
    setPage(1);
  }, []);

  const handlePageChange = useCallback(
    (nextPage: number) => {
      setPage(Math.max(1, Math.min(nextPage, totalPages)));
    },
    [totalPages],
  );

  const openLightbox = useCallback((index: number) => {
    setLightboxError(false);
    setLightboxIndex(index);
  }, []);
  const closeLightbox = useCallback(() => setLightboxIndex(null), []);

  const goNext = useCallback(() => {
    setLightboxError(false);
    setLightboxIndex((prev) =>
      prev !== null && prev < lightboxVisualFiles.length - 1 ? prev + 1 : prev,
    );
  }, [lightboxVisualFiles.length]);

  const goPrev = useCallback(() => {
    setLightboxError(false);
    setLightboxIndex((prev) => (prev !== null && prev > 0 ? prev - 1 : prev));
  }, []);

  // Preload adjacent full-size visuals for smoother lightbox navigation.
  useEffect(() => {
    if (lightboxIndex === null) return;

    const candidates = [
      lightboxVisualFiles[lightboxIndex - 1],
      lightboxVisualFiles[lightboxIndex + 1],
    ].filter((item): item is VisualGalleryItem => !!item);

    for (const item of candidates) {
      const file = getVisualItemPrimaryFile(item);
      if (file.kind === "gif") continue;
      if (file.kind !== "image" && file.kind !== "video") continue;
      const img = new Image();
      img.decoding = "async";
      img.src = getTransferFullUrl(transferId, file.id);
    }
  }, [lightboxIndex, lightboxVisualFiles, transferId]);

  /* Keyboard navigation */
  useEffect(() => {
    if (lightboxIndex === null) return;
    function onKeyDown(e: KeyboardEvent) {
      if (actionDialogOpen) return;
      if (e.key === "Escape") closeLightbox();
      if (e.key === "ArrowRight") goNext();
      if (e.key === "ArrowLeft") goPrev();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [actionDialogOpen, lightboxIndex, closeLightbox, goNext, goPrev]);

  /* Swipe detection via shared hook */
  const swipeRef = useSwipe<HTMLDivElement>({
    onSwipeLeft: goNext,
    onSwipeRight: goPrev,
    enabled: lightboxIndex !== null,
  });
  const lightboxFocusRef = useFocusTrap<HTMLDivElement>(
    lightboxIndex !== null && !actionDialogOpen,
  );
  const setLightboxRef = useCallback(
    (node: HTMLDivElement | null) => {
      swipeRef.current = node;
      lightboxFocusRef.current = node;
    },
    [lightboxFocusRef, swipeRef],
  );

  /* Lock body scroll when lightbox open */
  useEffect(() => {
    document.body.style.overflow = lightboxIndex !== null ? "hidden" : "";
    return () => {
      document.body.style.overflow = "";
    };
  }, [lightboxIndex]);

  /** Download a single file */
  const downloadSingle = useCallback(
    async (file: TransferFileData) => {
      if (savingSingle) return;
      setSavingSingle(true);
      try {
        triggerBrowserDownload(getDownloadUrl(transferId, file, true), getDownloadFilename(file));
      } catch (err) {
        console.error("Download failed:", err);
      } finally {
        setSavingSingle(false);
      }
    },
    [savingSingle, transferId],
  );

  /** Download a subset of files (zip or single) */
  const runArchiveBuild = useCallback(
    async (
      filesToDownload: ZipSourceFile[],
      archiveName: string,
      controller: AbortController,
      options?: { streamToDisk?: boolean; partIndex?: number; partCount?: number },
    ) => {
      const writable = options?.streamToDisk ? await createZipFileWritable(archiveName) : null;

      const result = await buildZipArchive({
        files: filesToDownload,
        signal: controller.signal,
        onProgress: (progress) => {
          setDownloadProgress({
            done: progress.done,
            total: progress.total,
            phase: progress.phase,
            partIndex: options?.partIndex,
            partCount: options?.partCount,
          });
        },
        saveTarget: writable
          ? {
              write: async (chunk) => {
                await writable.write(new Uint8Array(chunk));
              },
              close: async () => {
                await writable.close();
              },
              abort: async (reason) => {
                await writable.abort(reason);
              },
            }
          : undefined,
      });

      if (result.type === "blob") {
        downloadBlob(result.blob, archiveName);
      }
    },
    [],
  );

  const executePreparedDownload = useCallback(
    async (prepared: PreparedZipDownload) => {
      setPendingMultipartDownload(null);
      setDownloading(true);
      setDownloadError("");

      const controller = new AbortController();
      abortControllerRef.current = controller;

      try {
        if (prepared.plan.mode === "blob-multipart") {
          for (let index = 0; index < prepared.plan.parts.length; index += 1) {
            if (controller.signal.aborted) break;
            const part = prepared.plan.parts[index];
            setDownloadProgress({
              done: 0,
              total: part.files.length,
              phase: "fetching",
              partIndex: index + 1,
              partCount: prepared.plan.partCount,
            });
            await runArchiveBuild(
              part.files,
              getMultipartArchiveName(prepared.archiveName, index + 1, prepared.plan.partCount),
              controller,
              {
                partIndex: index + 1,
                partCount: prepared.plan.partCount,
              },
            );
          }
          return;
        }

        await runArchiveBuild(prepared.files, prepared.archiveName, controller, {
          streamToDisk: prepared.plan.mode === "streaming-single",
        });
      } catch (err) {
        if (isAbortError(err)) return;
        console.error("Download failed:", err);
        setDownloadError(
          getZipDownloadErrorMessage(
            err,
            "Zip download failed. Try a smaller selection or use a browser with save-to-disk support.",
          ),
        );
      } finally {
        abortControllerRef.current = null;
        setDownloading(false);
        setDownloadProgress(null);
      }
    },
    [runArchiveBuild],
  );

  const downloadFiles = useCallback(
    async (filesToDownload: TransferFileData[]) => {
      if (downloading || preparingDownload || filesToDownload.length === 0) return;

      if (filesToDownload.length === 1) {
        setDownloadError("");
        setPendingMultipartDownload(null);
        triggerBrowserDownload(
          getDownloadUrl(transferId, filesToDownload[0], true),
          getDownloadFilename(filesToDownload[0]),
        );
        return;
      }

      setDownloadError("");
      setPendingMultipartDownload(null);
      setPreparingDownload(true);

      try {
        const archiveName =
          filesToDownload.length === currentFiles.length
            ? `transfer-${transferId}.zip`
            : `transfer-${transferId}-selected.zip`;

        const prepared: PreparedZipDownload = {
          archiveName,
          files: filesToDownload.map((file) => ({
            id: file.id,
            url: getDownloadUrl(transferId, file),
            filename: getDownloadFilename(file),
            size: file.size,
          })),
          plan: planZipDownload(
            filesToDownload.map((file) => ({
              id: file.id,
              url: getDownloadUrl(transferId, file),
              filename: getDownloadFilename(file),
              size: file.size,
            })),
            {
              pickerAvailable: supportsStreamingZip,
              maxPartBytes: BLOB_ZIP_DOWNLOAD_LIMIT_BYTES,
            },
          ),
        };

        if (prepared.plan.mode === "oversize-file") {
          setDownloadError(
            `"${prepared.plan.filename}" is larger than ${formatBytes(BLOB_ZIP_DOWNLOAD_LIMIT_BYTES)} and cannot be included in a ZIP on this browser. For a single uninterrupted ZIP download, use Chrome or Edge, or download that file individually.`,
          );
          return;
        }

        if (prepared.plan.mode === "blob-multipart") {
          setPendingMultipartDownload({
            ...prepared,
            plan: prepared.plan,
          });
          return;
        }

        setPreparingDownload(false);
        await executePreparedDownload(prepared);
      } finally {
        setPreparingDownload(false);
      }
    },
    [
      currentFiles.length,
      downloading,
      executePreparedDownload,
      preparingDownload,
      supportsStreamingZip,
      transferId,
    ],
  );

  /** Download all files as a zip with progress */
  const downloadAll = useCallback(() => {
    if (currentFiles.length === 0) return;
    downloadFiles(currentFiles);
  }, [currentFiles, downloadFiles]);

  const downloadVisualItem = useCallback(
    async (item: VisualGalleryItem) => {
      await downloadFiles(getVisualItemFiles(item));
    },
    [downloadFiles],
  );

  /** Download only selected files */
  const downloadSelected = useCallback(() => {
    const selected = currentFiles.filter((f) => selectedIds.has(f.id));
    if (selected.length === 0) return;
    downloadFiles(selected);
  }, [currentFiles, selectedIds, downloadFiles]);

  const startMultipartDownload = useCallback(async () => {
    if (!pendingMultipartDownload || downloading || preparingDownload) return;
    await executePreparedDownload(pendingMultipartDownload);
  }, [downloading, executePreparedDownload, pendingMultipartDownload, preparingDownload]);

  const toggleSelection = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const toggleVisualItemSelection = useCallback((item: VisualGalleryItem) => {
    const itemIds = getVisualItemFiles(item).map((file) => file.id);
    setSelectedIds((prev) => {
      const next = new Set(prev);
      const shouldSelect = itemIds.some((id) => !next.has(id));
      for (const id of itemIds) {
        if (shouldSelect) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }, []);

  const selectFiltered = useCallback(() => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const entry of filteredEntries) {
        if (entry.type === "visual") {
          for (const file of getVisualItemFiles(entry.item)) next.add(file.id);
        } else {
          next.add(entry.file.id);
        }
      }
      return next;
    });
  }, [filteredEntries]);

  const selectPage = useCallback(() => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const entry of pageEntries) {
        if (entry.type === "visual") {
          for (const file of getVisualItemFiles(entry.item)) next.add(file.id);
        } else {
          next.add(entry.file.id);
        }
      }
      return next;
    });
  }, [pageEntries]);

  const clearSelection = useCallback(() => {
    setSelectedIds(new Set());
  }, []);
  const [activeLightboxFile, setActiveLightboxFile] = useState<TransferFileData | null>(null);
  const [pdfPreviewFile, setPdfPreviewFile] = useState<TransferFileData | null>(null);

  const handleDeleteFile = useCallback(
    async (file: TransferFileData) => {
      if (!canManage || deletingFileId) return;
      const confirmed = await confirmAction({
        eyebrow: "delete file",
        title: `Delete “${file.filename}”?`,
        description: "This permanently removes the file from this transfer.",
        confirmLabel: "delete file",
        intent: "danger",
      });
      if (!confirmed) return;

      setDeleteError("");
      setDeletingFileId(file.id);

      try {
        const res = await fetch(
          `/api/transfers/${transferId}/files/${encodeURIComponent(file.id)}`,
          {
            method: "DELETE",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(deleteToken ? { token: deleteToken } : {}),
          },
        );
        const payload = await readResponsePayload(res);
        const data = (payload.json ?? {}) as Record<string, unknown>;
        const transferData = data.transfer as
          | { files?: TransferFileData[]; groups?: AssetGroup[] }
          | undefined;

        if (!res.ok) {
          setDeleteError(getResponseErrorMessage(payload, "Delete failed."));
          return;
        }

        setSelectedIds((prev) => {
          const next = new Set(prev);
          next.delete(file.id);
          return next;
        });
        setLightboxError(false);
        setLightboxIndex(null);

        if (data.deletedTransfer) {
          onTransferDeleted();
          await navigate({ to: "/", replace: true });
          await router.invalidate();
          return;
        }

        if (transferData) {
          onRemoteChange(transferData.files ?? [], transferData.groups ?? undefined);
        } else {
          onRemoteChange(
            files.filter((candidate) => candidate.id !== file.id),
            groups,
          );
        }
      } catch {
        setDeleteError("Connection error. Try again.");
      } finally {
        setDeletingFileId(null);
      }
    },
    [
      canManage,
      confirmAction,
      deleteToken,
      deletingFileId,
      files,
      groups,
      navigate,
      onRemoteChange,
      onTransferDeleted,
      router,
      transferId,
    ],
  );

  const selectedCount = selectedIds.size;
  const selectedTotalBytes = useMemo(
    () => currentFiles.reduce((sum, file) => sum + (selectedIds.has(file.id) ? file.size : 0), 0),
    [currentFiles, selectedIds],
  );
  const totalTransferBytes = useMemo(
    () => currentFiles.reduce((sum, file) => sum + file.size, 0),
    [currentFiles],
  );
  const currentVisual = lightboxIndex !== null ? lightboxVisualFiles[lightboxIndex] : null;
  useEffect(() => {
    if (!currentVisual) setActiveLightboxFile(null);
  }, [currentVisual]);
  const visibleFilterTabs = (
    [
      { key: "all", label: "all", count: filterCounts.all },
      { key: "photos", label: "photos", count: filterCounts.photos },
      { key: "videos", label: "videos", count: filterCounts.videos },
      { key: "audio", label: "audio", count: filterCounts.audio },
      { key: "files", label: "files", count: filterCounts.files },
    ] as const
  ).filter((tab) => tab.key === "all" || (tab.count > 0 && tab.count < filterCounts.all));

  const downloadLabel = preparingDownload
    ? "[ preparing download... ]"
    : downloadProgress?.phase === "fetching"
      ? downloadProgress.partCount
        ? `[ part ${downloadProgress.partIndex}/${downloadProgress.partCount} · ${downloadProgress.done}/${downloadProgress.total} fetched... ]`
        : `[ ${downloadProgress.done}/${downloadProgress.total} fetched... ]`
      : downloadProgress?.phase === "zipping"
        ? downloadProgress.partCount
          ? `[ part ${downloadProgress.partIndex}/${downloadProgress.partCount} · finalizing archive... ]`
          : "[ finalizing archive... ]"
        : "[ zipping... ]";
  const cancelDownload = useCallback(() => {
    setDownloadError("Download cancelled.");
    setPendingMultipartDownload(null);
    abortControllerRef.current?.abort(new DOMException("Download cancelled", "AbortError"));
  }, []);
  const busy = preparingDownload || downloading;
  const streamingNoticeBytes = selectedCount > 1 ? selectedTotalBytes : totalTransferBytes;
  const shouldShowTimeFinder = timeFinderModel.showFinder;
  const timeFinderBucketGroups = useMemo(() => {
    const groups = new Map<string, TransferTimeFinderBucket[]>();
    for (const bucket of timeFinderModel.buckets) {
      const existing = groups.get(bucket.dateKey);
      if (existing) existing.push(bucket);
      else groups.set(bucket.dateKey, [bucket]);
    }
    return Array.from(groups.entries()).map(([dateKey, buckets]) => ({ dateKey, buckets }));
  }, [timeFinderModel.buckets]);
  const timeFinderDateCounts = useMemo(
    () => new Map(timeFinderModel.dates.map((date) => [date.dateKey, date.count])),
    [timeFinderModel.dates],
  );
  const renderSection = (section: GallerySection) => {
    const sectionVisualItems = section.entries
      .filter(
        (entry): entry is Extract<GalleryEntry, { type: "visual" }> => entry.type === "visual",
      )
      .map((entry) => entry.item)
      .filter((item) => visibleVisualIds.has(item.id));
    const sectionNonVisualFiles = section.entries
      .filter((entry): entry is Extract<GalleryEntry, { type: "file" }> => entry.type === "file")
      .map((entry) => entry.file)
      .filter((file) => visibleNonVisualIds.has(file.id));

    if (sectionVisualItems.length === 0 && sectionNonVisualFiles.length === 0) {
      return null;
    }

    return (
      <section
        key={section.key}
        className={section.title ? "mt-8 first:mt-0" : ""}
        aria-label={section.title ?? undefined}
      >
        {section.title ? (
          <p className="mb-3 font-mono text-micro theme-muted tracking-wide">{section.title}</p>
        ) : null}
        {sectionVisualItems.length > 0 ? (
          <div className="gallery-masonry">
            {sectionVisualItems.map((item, index) => (
              <VisualCard
                key={item.id}
                transferId={transferId}
                item={item}
                isSelected={isVisualItemSelected(item, selectedIds)}
                isPartiallySelected={isVisualItemPartiallySelected(item, selectedIds)}
                onToggleSelect={() => toggleVisualItemSelection(item)}
                onClick={() => openLightbox(lightboxVisualIndexById.get(item.id) ?? index)}
              />
            ))}
          </div>
        ) : null}
        {sectionNonVisualFiles.length > 0 ? (
          <div className={sectionVisualItems.length > 0 ? "mt-8" : ""}>
            {sectionVisualItems.length > 0 ? (
              <p className="mb-3 font-mono text-micro theme-muted tracking-wide">files</p>
            ) : null}
            <div className="space-y-2">
              {sectionNonVisualFiles.map((file) => (
                <FileCard
                  key={file.id}
                  transferId={transferId}
                  file={file}
                  isSelected={selectedIds.has(file.id)}
                  onToggleSelect={() => toggleSelection(file.id)}
                  onDownload={() => downloadSingle(file)}
                  onPreview={isTransferPdf(file) ? () => setPdfPreviewFile(file) : undefined}
                  onDelete={canManage ? () => handleDeleteFile(file) : undefined}
                  deleting={deletingFileId === file.id}
                />
              ))}
            </div>
          </div>
        ) : null}
      </section>
    );
  };

  return (
    <div>
      {/* Filters + browsing mode */}
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <div className="flex flex-wrap items-center gap-2 font-mono text-micro tracking-wide">
          {visibleFilterTabs.map(({ key, label, count }) => {
            const isActive = activeFilter === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => handleFilterChange(key)}
                aria-pressed={isActive}
                className={
                  isActive
                    ? "min-h-11 rounded-sm border px-3 py-2 theme-border text-foreground"
                    : "min-h-11 rounded-sm border px-3 py-2 theme-border theme-muted transition-colors hover:text-foreground"
                }
              >
                [{label} {count}]
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2 font-mono text-micro tracking-wide">
          {hasGroupedVisualItems && (activeFilter === "all" || activeFilter === "photos") && (
            <>
              <span className="theme-muted">grouped</span>
              <button
                type="button"
                onClick={() => handleLivePhotoModeChange("paired")}
                aria-pressed={livePhotoMode === "paired"}
                className={
                  livePhotoMode === "paired"
                    ? "min-h-11 rounded-sm border px-3 py-2 theme-border text-foreground"
                    : "min-h-11 rounded-sm border px-3 py-2 theme-border theme-muted transition-colors hover:text-foreground"
                }
              >
                [paired]
              </button>
              <button
                type="button"
                onClick={() => handleLivePhotoModeChange("separate")}
                aria-pressed={livePhotoMode === "separate"}
                className={
                  livePhotoMode === "separate"
                    ? "min-h-11 rounded-sm border px-3 py-2 theme-border text-foreground"
                    : "min-h-11 rounded-sm border px-3 py-2 theme-border theme-muted transition-colors hover:text-foreground"
                }
              >
                [separate]
              </button>
            </>
          )}
          <span className="theme-muted">browse</span>
          <button
            type="button"
            onClick={() => handleBrowseModeChange("scroll")}
            aria-pressed={browseMode === "scroll"}
            className={
              browseMode === "scroll"
                ? "min-h-11 rounded-sm border px-3 py-2 theme-border text-foreground"
                : "min-h-11 rounded-sm border px-3 py-2 theme-border theme-muted transition-colors hover:text-foreground"
            }
          >
            [scroll]
          </button>
          <button
            type="button"
            onClick={() => handleBrowseModeChange("pages")}
            aria-pressed={browseMode === "pages"}
            className={
              browseMode === "pages"
                ? "min-h-11 rounded-sm border px-3 py-2 theme-border text-foreground"
                : "min-h-11 rounded-sm border px-3 py-2 theme-border theme-muted transition-colors hover:text-foreground"
            }
          >
            [pages]
          </button>
          {browseMode === "pages" && !canPaginate && (
            <span className="theme-muted text-nano">single page</span>
          )}
        </div>
      </div>

      {shouldShowTimeFinder && (
        <div className="mb-4 rounded-sm border theme-border px-3 py-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="font-mono text-micro tracking-wide">
              <p className="text-foreground">find media by capture time</p>
              <p className="theme-muted text-nano">
                {timeFinderModel.dates.length > 1
                  ? `pick a day or a time · +/- ${TIME_FINDER_WINDOW_MINUTES} min`
                  : `wall-clock time · +/- ${TIME_FINDER_WINDOW_MINUTES} min`}
              </p>
            </div>
            {hasActiveTimeFilter ? (
              <button
                type="button"
                onClick={() => handleTimeParamChange(null)}
                className="min-h-11 px-2 font-mono text-micro theme-muted transition-colors hover:text-foreground"
              >
                [ clear time ]
              </button>
            ) : null}
          </div>
          <div className="mt-3 space-y-3">
            {timeFinderBucketGroups.map(({ dateKey, buckets }) => (
              <div key={dateKey}>
                {timeFinderBucketGroups.length > 1 ? (
                  <TimeFinderDateChip
                    dateKey={dateKey}
                    count={timeFinderDateCounts.get(dateKey) ?? 0}
                    isActive={
                      activeTimeSelection?.type === "date" &&
                      activeTimeSelection.date.dateKey === dateKey
                    }
                    onSelect={handleTimeParamChange}
                  />
                ) : null}
                <div className="flex flex-wrap items-center gap-2 font-mono text-micro tracking-wide">
                  {buckets.map((bucket) => {
                    const isActive =
                      activeTimeSelection?.type === "bucket" &&
                      activeTimeSelection.bucket.key === bucket.key;
                    return (
                      <button
                        key={bucket.key}
                        type="button"
                        onClick={() => handleTimeParamChange(bucket.param)}
                        title={`${bucket.dateKey} ${bucket.label}`}
                        aria-label={`Show media from ${bucket.dateKey} around ${bucket.label}`}
                        aria-pressed={isActive}
                        className={
                          isActive
                            ? "min-h-11 rounded-sm border px-3 py-2 theme-border text-foreground"
                            : "min-h-11 rounded-sm border px-3 py-2 theme-border theme-muted transition-colors hover:text-foreground"
                        }
                      >
                        <span>[{bucket.label}]</span>
                        <span
                          className={
                            isActive
                              ? "ml-2 text-nano tabular-nums text-foreground/70"
                              : "ml-2 text-nano tabular-nums theme-muted"
                          }
                        >
                          {bucket.count}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {browseMode === "pages" && canPaginate && (
        <div className="mb-4">
          <PageControls page={page} totalPages={totalPages} onPageChange={handlePageChange} />
        </div>
      )}

      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 mb-6">
        <span className="font-mono text-micro theme-muted tracking-wide">
          {selectedCount > 0
            ? `${selectedHereCount} selected here • ${selectedCount} total selected • ${formatBytes(selectedTotalBytes)} total`
            : browseMode === "pages" && canPaginate
              ? `showing ${pageEntries.length} of ${filteredEntries.length} in filter (${currentFiles.length} files • ${formatBytes(totalTransferBytes)} total)`
              : `${filteredEntries.length} ${filteredEntries.length === 1 ? "item" : "items"} in filter • ${formatBytes(totalTransferBytes)}`}
        </span>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-micro tracking-wide">
          {selectedCount > 0 && (
            <>
              <button
                type="button"
                onClick={clearSelection}
                className="min-h-11 theme-muted transition-colors hover:text-foreground"
              >
                [ clear ]
              </button>
              <button
                type="button"
                onClick={downloadSelected}
                disabled={busy}
                className="min-h-11 text-amber-600 transition-colors hover:text-amber-500 disabled:opacity-50"
              >
                {busy ? downloadLabel : "[ download selected ]"}
              </button>
              {downloading && downloadProgress ? (
                <button
                  type="button"
                  onClick={cancelDownload}
                  className="min-h-11 theme-muted transition-colors hover:text-foreground"
                >
                  [ cancel download ]
                </button>
              ) : null}
            </>
          )}
          {!allPageSelected && browseMode === "pages" && pageEntries.length > 1 && (
            <button
              type="button"
              onClick={selectPage}
              className="min-h-11 theme-muted transition-colors hover:text-foreground"
            >
              [ select page ]
            </button>
          )}
          {!allFilteredSelected && filteredEntries.length > 1 && (
            <button
              type="button"
              onClick={selectFiltered}
              className="min-h-11 theme-muted transition-colors hover:text-foreground"
            >
              {getScopeSelectLabel(activeFilter)}
            </button>
          )}
          <button
            type="button"
            onClick={downloadAll}
            disabled={busy}
            className="min-h-11 text-amber-600 transition-colors hover:text-amber-500 disabled:opacity-50"
          >
            {busy ? downloadLabel : "[ download all ]"}
          </button>
          {selectedCount === 0 && downloading && downloadProgress ? (
            <button
              type="button"
              onClick={cancelDownload}
              className="min-h-11 theme-muted transition-colors hover:text-foreground"
            >
              [ cancel download ]
            </button>
          ) : null}
        </div>
      </div>
      {downloadError ? (
        <p className="mb-4 font-mono text-micro tracking-wide text-red-600" role="alert">
          {downloadError}
        </p>
      ) : null}
      {pendingMultipartDownload ? (
        <div className="mb-4 rounded-sm border theme-border px-3 py-3">
          <p className="font-mono text-micro tracking-wide">
            This download will be split into {pendingMultipartDownload.plan.partCount} parts (up to{" "}
            {formatBytes(BLOB_ZIP_DOWNLOAD_LIMIT_BYTES)} each).
          </p>
          <p className="mt-2 font-mono text-nano theme-muted tracking-wide">
            For a single uninterrupted ZIP download, use Chrome or Edge.
          </p>
          {formatTotalBytes(pendingMultipartDownload.plan.total) ? (
            <p className="mt-2 font-mono text-nano theme-muted tracking-wide">
              Total selected: {formatTotalBytes(pendingMultipartDownload.plan.total)}
            </p>
          ) : null}
          <div className="mt-3 flex flex-wrap items-center gap-3 font-mono text-micro tracking-wide">
            <button
              type="button"
              onClick={startMultipartDownload}
              disabled={busy}
              className="min-h-11 text-amber-600 transition-colors hover:text-amber-500 disabled:opacity-50"
            >
              [ download in {pendingMultipartDownload.plan.partCount} parts ]
            </button>
            <button
              type="button"
              onClick={() => setPendingMultipartDownload(null)}
              disabled={busy}
              className="min-h-11 theme-muted transition-colors hover:text-foreground disabled:opacity-50"
            >
              [ dismiss ]
            </button>
          </div>
        </div>
      ) : null}
      {supportsStreamingZip &&
      currentFiles.length > 1 &&
      streamingNoticeBytes >= LARGE_STREAMING_ZIP_NOTICE_BYTES ? (
        <p className="mb-4 font-mono text-nano theme-muted tracking-wide">
          Large ZIPs in Chrome or Edge may temporarily require about 2x the archive size free on
          disk before the file is committed.
        </p>
      ) : null}
      {deleteError ? (
        <p className="mb-4 font-mono text-micro tracking-wide text-red-600" role="alert">
          {deleteError}
        </p>
      ) : null}

      {(visualItems.length > 0 || nonVisualFiles.length > 0) && (
        <>
          {hiddenVisualCount > 0 && browseMode === "scroll" && (
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-sm border theme-border px-3 py-2">
              <p className="font-mono text-nano theme-muted tracking-wide">
                Showing {visibleVisualFiles.length} of {visualItems.length} visual items to keep
                this page responsive.
              </p>
              <div className="flex flex-wrap items-center gap-3 font-mono text-micro tracking-wide">
                <button
                  type="button"
                  onClick={() =>
                    setVisibleVisualCount((prev) =>
                      Math.min(visualItems.length, prev + VISUAL_RENDER_INCREMENT),
                    )
                  }
                  className="min-h-11 theme-muted transition-colors hover:text-foreground"
                >
                  [ show {Math.min(VISUAL_RENDER_INCREMENT, hiddenVisualCount)} more ]
                </button>
                <button
                  type="button"
                  onClick={() => setVisibleVisualCount(visualItems.length)}
                  className="min-h-11 text-amber-600 transition-colors hover:text-amber-500"
                >
                  [ show all ]
                </button>
              </div>
            </div>
          )}
          {hiddenNonVisualCount > 0 && browseMode === "scroll" && (
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-sm border theme-border px-3 py-2">
              <p className="font-mono text-nano theme-muted tracking-wide">
                Showing {visibleNonVisualFiles.length} of {nonVisualFiles.length} non-visual files.
              </p>
              <div className="flex flex-wrap items-center gap-3 font-mono text-micro tracking-wide">
                <button
                  type="button"
                  onClick={() =>
                    setVisibleFileListCount((prev) =>
                      Math.min(nonVisualFiles.length, prev + FILE_LIST_RENDER_INCREMENT),
                    )
                  }
                  className="min-h-11 theme-muted transition-colors hover:text-foreground"
                >
                  [ show {Math.min(FILE_LIST_RENDER_INCREMENT, hiddenNonVisualCount)} more ]
                </button>
                <button
                  type="button"
                  onClick={() => setVisibleFileListCount(nonVisualFiles.length)}
                  className="min-h-11 text-amber-600 transition-colors hover:text-amber-500"
                >
                  [ show all ]
                </button>
              </div>
            </div>
          )}
          <div className="space-y-8">{pageSections.map((section) => renderSection(section))}</div>
        </>
      )}

      {currentVisual && lightboxIndex !== null ? (
        <TransferLightbox
          item={currentVisual}
          index={lightboxIndex}
          total={lightboxVisualFiles.length}
          transferId={transferId}
          setContainer={setLightboxRef}
          error={lightboxError}
          setError={setLightboxError}
          activeFile={activeLightboxFile}
          setActiveFile={setActiveLightboxFile}
          saving={savingSingle}
          canManage={canManage}
          deletingFileId={deletingFileId}
          deleteError={deleteError}
          onClose={closeLightbox}
          onPrevious={goPrev}
          onNext={goNext}
          onDownload={downloadVisualItem}
          onDelete={handleDeleteFile}
        />
      ) : null}

      {pdfPreviewFile ? (
        <Suspense
          fallback={
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Opening PDF reader"
              className="fixed inset-0 z-50 flex items-center justify-center bg-background font-mono text-micro theme-muted"
            >
              opening PDF reader...
            </div>
          }
        >
          <TransferPdfReader
            filename={pdfPreviewFile.originalFilename ?? pdfPreviewFile.filename}
            sourceUrl={getTransferPrimaryUrl(transferId, pdfPreviewFile.id)}
            downloadUrl={getDownloadUrl(transferId, pdfPreviewFile, true)}
            onClose={() => setPdfPreviewFile(null)}
          />
        </Suspense>
      ) : null}

      {browseMode === "pages" && canPaginate && (
        <div className="mt-8">
          <PageControls page={page} totalPages={totalPages} onPageChange={handlePageChange} />
        </div>
      )}
      {actionDialog}
    </div>
  );
}

/* ─── Visual Card (images, GIFs, videos in masonry grid) ─── */

/** Warm broken-image placeholder that matches the design system */
function BrokenImageFallback({ filename }: { filename: string }) {
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-stone-100 dark:bg-stone-800">
      <svg
        width="28"
        height="28"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        className="theme-muted opacity-40"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
        <circle cx="8.5" cy="8.5" r="1.5" />
        <polyline points="21 15 16 10 5 21" />
      </svg>
      <span className="font-mono text-[10px] theme-muted opacity-60 tracking-wide uppercase">
        preview unavailable
      </span>
      <span className="font-mono text-nano theme-muted opacity-60 tracking-wide truncate max-w-[80%] px-2 text-center">
        {filename}
      </span>
    </div>
  );
}

const VisualCard = memo(function VisualCard({
  transferId,
  item,
  isSelected,
  isPartiallySelected,
  onToggleSelect,
  onClick,
}: {
  transferId: string;
  item: VisualGalleryItem;
  isSelected: boolean;
  isPartiallySelected: boolean;
  onToggleSelect: () => void;
  onClick: () => void;
}) {
  const file = getVisualItemPrimaryFile(item);
  const hasThumbnail = hasVisualThumbnail(file);
  const primaryThumbUrl =
    file.kind === "video" || file.kind === "gif"
      ? getTransferThumbUrl(transferId, file.id)
      : hasProcessedImageVariants(file)
        ? getTransferThumbUrl(transferId, file.id)
        : canRenderOriginalVisual(file)
          ? getTransferPrimaryUrl(transferId, file.id)
          : "";
  const [thumbUrl, setThumbUrl] = useState(primaryThumbUrl);
  const aspectRatio = file.width && file.height ? file.height / file.width : 9 / 16;

  const [errored, setErrored] = useState(false);

  useEffect(() => {
    setThumbUrl(primaryThumbUrl);
  }, [primaryThumbUrl]);

  const handleVisualError = useCallback(() => {
    const originalUrl = getOriginalVisualUrl(transferId, file);
    if (
      thumbUrl &&
      thumbUrl !== originalUrl &&
      file.kind !== "video" &&
      canRenderOriginalVisual(file)
    ) {
      setThumbUrl(originalUrl);
      return;
    }
    setErrored(true);
  }, [file, thumbUrl, transferId]);

  return (
    <div className="gallery-card group">
      <div
        role="button"
        tabIndex={0}
        onClick={onClick}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onClick();
          }
        }}
        className="block relative overflow-hidden rounded-sm w-full text-left cursor-pointer"
        style={{ paddingBottom: `${aspectRatio * 100}%` }}
        aria-label={`Open ${item.type === "single" ? file.filename : getVisualItemLabel(item)}`}
      >
        {/* Selection toggle — stop propagation so card click opens lightbox */}
        <div
          className="absolute top-2 left-2 z-10"
          onClick={(e) => e.stopPropagation()}
          role="none"
        >
          <SelectionToggle
            selected={isSelected}
            indeterminate={isPartiallySelected}
            onToggle={onToggleSelect}
            variant="overlay"
          />
        </div>

        <div className="media-image-placeholder absolute inset-0 gallery-placeholder">
          {hasThumbnail && !errored ? (
            <AppImage
              src={thumbUrl}
              srcSet={
                thumbUrl === primaryThumbUrl &&
                file.kind === "image" &&
                hasProcessedImageVariants(file) &&
                file.width
                  ? getTransferImageSrcSet(transferId, file.id, file.width)
                  : undefined
              }
              alt={file.filename}
              width={file.width}
              height={file.height}
              reveal
              sizes="(min-width: 768px) 33vw, 50vw"
              onError={handleVisualError}
              className="absolute inset-0 h-full w-full object-cover"
            />
          ) : errored ? (
            <BrokenImageFallback filename={file.filename} />
          ) : (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2">
              <svg
                width="32"
                height="32"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                className="theme-muted"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <polygon points="5 3 19 12 5 21 5 3" />
              </svg>
              <span className="font-mono text-nano theme-muted tracking-wide truncate max-w-[90%] px-2">
                {file.filename}
              </span>
            </div>
          )}
        </div>

        {/* Video play overlay */}
        {(file.kind === "video" || item.type === "live_photo") && hasThumbnail && (
          <div className="absolute inset-0 flex items-center justify-center">
            <div className="w-12 h-12 rounded-full bg-black/40 backdrop-blur-sm flex items-center justify-center">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="white" stroke="none">
                <polygon points="5 3 19 12 5 21 5 3" />
              </svg>
            </div>
          </div>
        )}

        {item.type !== "single" && (
          <div className="absolute left-2 bottom-2 z-10">
            <span className="inline-block font-mono text-pico bg-black/55 text-white/85 px-1.5 py-0.5 rounded tracking-wider uppercase">
              {item.type === "live_photo" ? "live photo" : "RAW + preview"}
            </span>
          </div>
        )}

        {/* GIF badge */}
        {file.kind === "gif" && (
          <div className="absolute bottom-2 left-2">
            <span className="font-mono text-pico bg-black/50 text-white/80 px-1.5 py-0.5 rounded tracking-wider uppercase">
              gif
            </span>
          </div>
        )}

        {item.type === "single" && isRawImage(file) && (
          <div className="absolute bottom-2 left-2">
            <span className="font-mono text-pico bg-black/50 text-white/80 px-1.5 py-0.5 rounded tracking-wider uppercase">
              RAW
            </span>
          </div>
        )}

        {(file.processingStatus === "queued" || file.processingStatus === "processing") && (
          <div className="absolute bottom-2 right-2">
            <span className="font-mono text-pico bg-black/50 text-white/80 px-1.5 py-0.5 rounded tracking-wider uppercase">
              processing
            </span>
          </div>
        )}

        {file.processingStatus === "failed" && (
          <div className="absolute bottom-2 right-2">
            <span className="font-mono text-pico bg-black/50 text-white/80 px-1.5 py-0.5 rounded tracking-wider uppercase">
              preview unavailable
            </span>
          </div>
        )}

        <div className="absolute inset-0 bg-black/0 group-hover:bg-black/10 transition-colors duration-200" />
      </div>
    </div>
  );
});

/* ─── File Card (audio, documents, archives) ─── */

function FileCard({
  transferId,
  file,
  isSelected,
  onToggleSelect,
  onDownload,
  onPreview,
  onDelete,
  deleting,
}: {
  transferId: string;
  file: TransferFileData;
  isSelected: boolean;
  onToggleSelect: () => void;
  onDownload: () => void;
  onPreview?: () => void;
  onDelete?: () => void;
  deleting?: boolean;
}) {
  const checkbox = (
    <SelectionToggle selected={isSelected} onToggle={onToggleSelect} variant="surface" />
  );

  // Inline audio player
  if (file.kind === "audio") {
    return (
      <div className="flex items-center gap-4 p-3 rounded-sm border theme-border group">
        {checkbox}
        <div className="theme-muted">
          <FileIcon kind={file.kind} mimeType={file.mimeType} />
        </div>
        <div className="flex-1 min-w-0">
          <p className="font-mono text-sm text-foreground truncate">{file.filename}</p>
          <audio
            src={getTransferPrimaryUrl(transferId, file.id)}
            controls
            preload="none"
            className="mt-2 h-11 w-full"
          />
        </div>
        <div className="flex flex-col items-end gap-1 shrink-0">
          <span className="font-mono text-nano theme-muted">{formatBytes(file.size)}</span>
          {onDelete && (
            <button
              type="button"
              onClick={onDelete}
              disabled={deleting}
              className="inline-flex size-11 items-center justify-center font-mono text-micro text-red-500/80 transition-colors hover:text-red-400 disabled:opacity-50"
              aria-label={`Delete ${file.filename}`}
            >
              {deleting ? "..." : "x"}
            </button>
          )}
          <button
            type="button"
            onClick={onDownload}
            className="inline-flex size-11 items-center justify-center font-mono text-micro text-amber-600 transition-colors hover:text-amber-500"
            aria-label={`Download ${file.filename}`}
          >
            ↓
          </button>
        </div>
      </div>
    );
  }

  // Generic file card
  return (
    <div className="flex flex-wrap items-center gap-4 p-3 rounded-sm border theme-border group sm:flex-nowrap">
      {checkbox}
      <div className="theme-muted">
        <FileIcon kind={file.kind} mimeType={file.mimeType} />
      </div>
      <div className="flex-1 min-w-0">
        <p className="font-mono text-sm text-foreground wrap-anywhere">{file.filename}</p>
        <p className="font-mono text-nano theme-muted mt-0.5">
          {file.mimeType.split("/").pop()} · {formatBytes(file.size)}
        </p>
      </div>
      <div className="flex w-full shrink-0 flex-wrap items-center justify-end gap-2 sm:w-auto">
        {onPreview && (
          <button
            type="button"
            onClick={onPreview}
            className="min-h-11 font-mono text-micro theme-subtle transition-opacity hover:opacity-60"
          >
            [ read ]
          </button>
        )}
        {onDelete && (
          <button
            type="button"
            onClick={onDelete}
            disabled={deleting}
            className="min-h-11 px-2 font-mono text-micro text-red-500/80 transition-colors hover:text-red-400 disabled:opacity-50"
          >
            {deleting ? "[ deleting ]" : "[ delete ]"}
          </button>
        )}
        <button
          type="button"
          onClick={onDownload}
          className="min-h-11 px-2 font-mono text-micro text-amber-600 transition-colors hover:text-amber-500"
        >
          [ download ]
        </button>
      </div>
    </div>
  );
}
