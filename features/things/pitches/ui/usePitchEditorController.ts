import { useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  BinaryFileData,
  BinaryFiles,
  ExcalidrawImperativeAPI,
} from "@excalidraw/excalidraw/types";
import type { ExcalidrawElement, FileId } from "@excalidraw/excalidraw/element/types";
import { loadExcalidraw } from "../browser-modules";
import { pitchWallQueryRoot, publishedPitchQueryRoot } from "../pitches.queries";

import type { GuidedTourStep } from "@/components/GuidedTour";
import {
  isBrowserImageCandidate,
  prepareBrowserImage,
} from "@/features/media/browser-image-prep.client";
import { useSiteUpdateState } from "@/features/offline/client";
import { useUpdateReloadSafety } from "@/features/offline/update-safety.client";
import { useActionDialog } from "@/hooks/useActionDialog";
import { useEscapeKey } from "@/hooks/useEscapeKey";
import { useOutsideClick } from "@/hooks/useOutsideClick";
import { useVisibilityReconciler } from "@/hooks/useVisibilityReconciler";
import { uploadPresignedObject } from "@/lib/client/presigned-upload";
import { fetchWithRetry } from "@/lib/http/fetch-with-retry";
import {
  deleteLocalPitchDraft,
  forgetPitchCredential,
  listLocalPitchMedia,
  readLocalPitchDraft,
  pitchDeviceId,
  reconcileLocalPitchDraft,
  rememberPitchCredential,
  rememberTokenFromHash,
  saveLocalPitchDraft,
  saveLocalPitchMedia,
} from "../browser-store.client";
import { importPresentation, type ImportedPitchSlide } from "../import.client";
import { mergePitchDocuments, pitchReplyNeedsMerge } from "../merge";
import { PitchMediaNeedsTrimError, preparePitchMedia } from "../media.client";
import { createEmptyPitchDocument } from "../new-document.client";
import {
  createPitchAssetUploadFn,
  createPitchFn,
  finalisePitchAssetFn,
  listPitchHistoryFn,
  openAccountPitchFn,
  publishPitchFn,
  readPitchOperationalStatusFn,
  readOwnedPitchFn,
  readOwnedPitchStatusFn,
  readPitchVersionFn,
  restoreOwnedPitchFromTrashFn,
  restorePitchVersionFn,
  syncPitchFn,
} from "../pitches.functions";
import {
  type OwnedPitchDeck,
  PITCH_AUDIO_MAX_BYTES,
  PITCH_BACKUP_MAX_BYTES,
  PITCH_DECK_ASSET_MAX_BYTES,
  PITCH_IMAGE_MAX_BYTES,
  PITCH_PRESENTATION_IMPORT_MAX_BYTES,
  PITCH_MEDIA_CLIP_LIMIT,
  PITCH_SLIDE_DEFAULT_DURATION_MS,
  PITCH_SLIDE_DURATION_RANGE_MS,
  PITCH_VIDEO_DEFAULT_PLACEMENT,
  PITCH_VIDEO_MAX_BYTES,
  type PitchAsset,
  type PitchDocument,
  type PitchCommandKind,
  type PitchCommandOperation,
  type PitchInkLayer,
  type PitchMediaClip,
  type PitchOperationalStatus,
  type PitchOwnerCredential,
  type PitchOwnerDeckState,
  type PitchSlide,
  type PitchVersionHistoryItem,
  type PitchVersionPreview,
} from "../types";
import { parsePitchDocument } from "../validation";
import { blobToDataUrl, dataUrlToBlob, loadPitchFiles } from "./files.client";
import { usePitchMediaPlayback } from "./PitchMediaPlayback";
import type { PitchImportSummary } from "./PitchImportDialog";
import { usePitchMediaClock } from "./usePitchMediaClock";
import { fromPitchStageScene, pitchStageExport, toPitchStageScene } from "./pitch-stage.client";

export const PITCH_STUDIO_TOUR_KEY = "milkandhenny:pitch-studio-tour:v1";
/** A note handed from the old pitch to the rebuilt one, which mounts fresh. */
const PITCH_RESTORE_NOTE_KEY = "milkandhenny:pitch-restore-note";
/** How long a note with nothing to act on stays in the status strip. */
export const PITCH_TRANSIENT_MESSAGE_MS = 8_000;
export const PITCH_RAIL_KEY = "milkandhenny:pitch-studio-rail:v1";
export const OPERATIONAL_STATUS_REFRESH_INTERVAL_MS = 30_000;
export type PitchEditorMessageTone = "info" | "success" | "warning" | "error";
const PITCH_IMAGE_UPLOAD_MAX_DIMENSION = 2_560;
const PITCH_UPLOAD_TIMEOUT_MS = 45_000;
const DIRECT_IMAGE_MIME_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
let pitchStudioTourSeenThisSession = false;

export const TOUR_STEPS: readonly GuidedTourStep[] = [
  {
    id: "slides",
    selector: "[data-tour='slides']",
    title: "Your six beats",
    body: "Each card is a real slide preview. Collapse this rail when you want the whole desk; pin it if you like seeing the shape of your argument.",
    side: "right",
  },
  {
    id: "stage",
    selector: "[data-tour='stage']",
    title: "Inside the line goes on screen",
    body: "The labelled 16:9 frame is the slide. You can still pan around the desk, but anything outside that frame is deliberately cut from preview, export and presentation.",
    side: "left",
  },
  {
    id: "sound",
    selector: "[data-tour='sound']",
    title: "Time video and sound",
    body: "Drop video or sound here. Move clips, trim either edge, split at the playhead, and unlink picture from sound only when you need separate timing.",
    side: "top",
  },
  {
    id: "preview",
    selector: "[data-tour='preview']",
    title: "Watch it before the room does",
    body: "Preview uses the same slide clock, video and sound as the audience screen. Slides move when you press next, use an arrow key or hand over the remote.",
    side: "bottom",
  },
  {
    id: "publish",
    selector: "[data-tour='publish']",
    title: "Seal an edition",
    body: "Publishing freezes a public edition on the wall. Your private working copy stays editable, so you can improve it and seal a newer edition later.",
    side: "bottom",
  },
];

export const DEMO_TOUR_STEPS: readonly GuidedTourStep[] = TOUR_STEPS.map((step) => {
  if (step.id === "sound") {
    return {
      ...step,
      title: "See how timing works",
      body: "Try the slide clock and timeline controls. Media uploads are switched off in this no-save rehearsal.",
    };
  }
  if (step.id === "publish") {
    return {
      ...step,
      title: "Create when it feels right",
      body: "Publishing is switched off here. Download anything you want to keep, then start a real pitch when you want saving, media and a place on the wall.",
    };
  }
  return step;
});

export function hasSeenPitchStudioTour(): boolean {
  if (pitchStudioTourSeenThisSession) return true;
  try {
    return localStorage.getItem(PITCH_STUDIO_TOUR_KEY) === "seen";
  } catch {
    return false;
  }
}

export function rememberPitchStudioTour(): void {
  pitchStudioTourSeenThisSession = true;
  try {
    localStorage.setItem(PITCH_STUDIO_TOUR_KEY, "seen");
  } catch {
    // The session flag prevents repeated prompts when preferences are blocked.
  }
}

export function randomId(prefix: string): string {
  return `${prefix}${crypto.randomUUID().replaceAll("-", "")}`;
}

export function randomPitchAssetId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const encoded = btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
  return `pa_${encoded}`;
}

export function localMediaAsset(
  file: File,
  kind: "audio" | "video",
  deckId: string,
  id = randomPitchAssetId(),
  transferState: PitchAsset["transferState"] = "local",
): PitchAsset {
  const now = new Date().toISOString();
  return {
    id,
    deckId,
    kind,
    state: "ready",
    transferState,
    availability: "available",
    fileName: file.name,
    mimeType: file.type,
    bytes: file.size,
    createdAt: now,
    readyAt: now,
    url: URL.createObjectURL(file),
  };
}

function mergeLocalMediaAssets(current: PitchAsset[], incoming: PitchAsset[]): PitchAsset[] {
  const byId = new Map(current.map((asset) => [asset.id, asset]));
  for (const asset of incoming) {
    const previous = byId.get(asset.id);
    if (previous?.url?.startsWith("blob:") && previous.url !== asset.url) {
      URL.revokeObjectURL(previous.url);
    }
    byId.set(asset.id, asset);
  }
  return [...byId.values()];
}

export function updateSlide(
  document: PitchDocument,
  slideId: string,
  updater: (slide: PitchSlide) => PitchSlide,
): PitchDocument {
  return {
    ...document,
    slides: document.slides.map((slide) => (slide.id === slideId ? updater(slide) : slide)),
  };
}

export function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  URL.revokeObjectURL(url);
}

export function safeName(title: string): string {
  return (
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "pitch"
  );
}

export function friendlyImportError(error: unknown, fileName: string): string {
  const detail = error instanceof Error ? error.message : "";
  const lowerName = fileName.toLowerCase();
  if (lowerName.endsWith(".mahdeck")) {
    return detail.startsWith("This deck")
      ? detail
      : "That backup could not be opened. Choose a .mahdeck backup downloaded from this studio.";
  }
  if (
    detail.startsWith("This deck") ||
    detail.startsWith("That PowerPoint") ||
    detail.startsWith("That presentation") ||
    detail.startsWith("This presentation") ||
    detail.startsWith("Choose a PowerPoint") ||
    detail.includes("too large") ||
    detail.includes("allowance")
  ) {
    return detail;
  }
  if (detail === "Media upload failed") {
    return "We read the presentation, but could not save it to this pitch. Check your connection and try again.";
  }
  return "We could not read that presentation. Choose a .pptx PowerPoint file or PDF export. For Google Slides, download it as a PowerPoint first.";
}

export function readBackupFiles(value: unknown): BinaryFiles {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const result: BinaryFiles = {};
  let encodedBytes = 0;
  for (const [id, candidate] of Object.entries(value)) {
    if (Object.keys(result).length >= 200) break;
    if (
      !/^[A-Za-z0-9_-]{1,120}$/.test(id) ||
      !candidate ||
      typeof candidate !== "object" ||
      Array.isArray(candidate)
    ) {
      continue;
    }
    const file = candidate as Record<string, unknown>;
    if (
      typeof file.dataURL !== "string" ||
      !/^data:image\/(?:png|jpeg|webp|gif);base64,/.test(file.dataURL) ||
      typeof file.mimeType !== "string" ||
      !["image/png", "image/jpeg", "image/webp", "image/gif"].includes(file.mimeType)
    ) {
      continue;
    }
    encodedBytes += file.dataURL.length;
    if (encodedBytes > 120 * 1024 * 1024) break;
    result[id] = {
      id: id as FileId,
      dataURL: file.dataURL as BinaryFileData["dataURL"],
      mimeType: file.mimeType as BinaryFileData["mimeType"],
      created: typeof file.created === "number" ? file.created : Date.now(),
    };
  }
  return result;
}

export function zipEntrySize(value: unknown): number | undefined {
  const data = (value as { _data?: { uncompressedSize?: unknown } })?._data;
  return typeof data?.uncompressedSize === "number" ? data.uncompressedSize : undefined;
}

export function rekeyBackup(
  source: PitchDocument,
  sourceFiles: BinaryFiles,
): { document: PitchDocument; files: BinaryFiles } {
  const fileIds = new Map<string, FileId>();
  const files: BinaryFiles = {};
  for (const [oldId, file] of Object.entries(sourceFiles)) {
    const newId = randomId("restored_") as FileId;
    fileIds.set(oldId, newId);
    files[newId] = { ...file, id: newId };
  }
  return {
    files,
    document: {
      ...source,
      slides: source.slides.map((slide) => ({
        ...slide,
        elements: slide.elements.map((element) =>
          element.type === "image" && element.fileId && fileIds.has(element.fileId)
            ? { ...element, fileId: fileIds.get(element.fileId)! }
            : element,
        ),
        assetIds: {},
        mediaClips: slide.mediaClips,
        inkLayers: slide.inkLayers?.map((layer) => ({
          ...layer,
          fileId: fileIds.get(layer.fileId) ?? layer.fileId,
        })),
      })),
    },
  };
}

type DropFileKind = "image" | "audio" | "video" | "presentation" | "backup" | "other";

export function dropFileKind(file: File): DropFileKind {
  const name = file.name.toLowerCase();
  if (name.endsWith(".mahdeck")) return "backup";
  if (isBrowserImageCandidate(file) || file.type === "image/gif" || name.endsWith(".gif")) {
    return "image";
  }
  if (file.type.startsWith("audio/")) return "audio";
  if (file.type.startsWith("video/")) return "video";
  if (
    [".mp3", ".m4a", ".aac", ".ogg", ".wav", ".flac"].some((extension) => name.endsWith(extension))
  )
    return "audio";
  if ([".mp4", ".mov", ".m4v", ".webm", ".avi"].some((extension) => name.endsWith(extension)))
    return "video";
  if (file.type === "application/pdf" || name.endsWith(".pdf") || name.endsWith(".pptx")) {
    return "presentation";
  }
  return "other";
}

export function normalisedImageFile(file: File): File {
  if (file.type.startsWith("image/")) return file;
  const name = file.name.toLowerCase();
  const type =
    name.endsWith(".jpg") || name.endsWith(".jpeg")
      ? "image/jpeg"
      : name.endsWith(".webp")
        ? "image/webp"
        : name.endsWith(".gif")
          ? "image/gif"
          : name.endsWith(".png")
            ? "image/png"
            : "";
  if (!type) return file;
  return new File([file], file.name, { type, lastModified: file.lastModified });
}

export function imageSize(file: File): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    const url = URL.createObjectURL(file);
    const release = () => URL.revokeObjectURL(url);
    image.onload = () => {
      const result = { width: image.naturalWidth, height: image.naturalHeight };
      release();
      resolve(result);
    };
    image.onerror = () => {
      release();
      reject(new Error("That image could not be read"));
    };
    image.src = url;
  });
}

function imageExtension(mimeType: string): string {
  switch (mimeType) {
    case "image/jpeg":
      return "jpg";
    case "image/webp":
      return "webp";
    case "image/gif":
      return "gif";
    case "image/avif":
      return "avif";
    case "image/heic":
      return "heic";
    case "image/heif":
      return "heif";
    default:
      return "png";
  }
}

function imageUploadErrorMessage(error: unknown): string {
  if (
    error instanceof Error &&
    ["Failed to fetch", "Fetch failed after retries"].includes(error.message)
  ) {
    return "This image could not reach storage.";
  }
  if (error instanceof DOMException && error.name === "TimeoutError") {
    return "This image took too long to reach storage.";
  }
  return error instanceof Error && error.message
    ? error.message
    : "This image could not reach storage.";
}

async function preparePitchImageFile(source: File): Promise<File> {
  const file = normalisedImageFile(source);
  const mimeType = file.type.toLowerCase();
  if (mimeType === "image/gif" && file.size > PITCH_IMAGE_MAX_BYTES) {
    throw new Error("An animated image is over 10 MB. Replace it with a smaller GIF.");
  }
  const prepared = await prepareBrowserImage(file, {
    derivePreview: true,
    forceNormalize: mimeType !== "image/gif",
    maxDimension: PITCH_IMAGE_UPLOAD_MAX_DIMENSION,
    requireBrowserDecode: true,
  });
  if (!DIRECT_IMAGE_MIME_TYPES.has(prepared.uploadFile.type)) {
    throw new Error("An image uses a format this browser could not prepare for saving.");
  }
  if (prepared.uploadFile.size > PITCH_IMAGE_MAX_BYTES) {
    throw new Error(
      "An image is still over 10 MB after preparation. Replace it with a smaller copy.",
    );
  }
  return prepared.uploadFile;
}

async function prepareCanvasImageUpload(fileId: string, file: BinaryFileData): Promise<File> {
  const blob = await dataUrlToBlob(file.dataURL);
  const mimeType = blob.type || file.mimeType;
  return preparePitchImageFile(
    new File([blob], `${fileId}.${imageExtension(mimeType)}`, {
      type: mimeType || "application/octet-stream",
    }),
  );
}

export type PitchEditorSession = { kind: "owned"; deckId: string } | { kind: "demo" };

export function usePitchEditorController({
  session,
  maximumSlides,
  operationalStatus,
}: {
  session: PitchEditorSession;
  maximumSlides: number;
  operationalStatus: PitchOperationalStatus;
}) {
  const queryClient = useQueryClient();
  const isDemo = session.kind === "demo";
  const deckId = session.kind === "owned" ? session.deckId : "demo";
  const [operational, setOperational] = useState(operationalStatus);
  const serverSavingPaused = !isDemo && !operational.canWrite;
  const [demoDocument] = useState(() => (isDemo ? createEmptyPitchDocument() : undefined));
  const [credential, setCredential] = useState<PitchOwnerCredential>();
  const [deck, setDeck] = useState<OwnedPitchDeck>();
  const [localMediaAssets, setLocalMediaAssets] = useState<PitchAsset[]>([]);
  const [documentState, setDocumentState] = useState<PitchDocument | undefined>(demoDocument);
  const [files, setFiles] = useState<BinaryFiles>({});
  const [title, setTitle] = useState(isDemo ? "A pitch worth trying" : "");
  const [activeSlideId, setActiveSlideId] = useState(demoDocument?.slides[0]?.id ?? "");
  const [selectedMediaClipId, setSelectedMediaClipId] = useState<string>();
  const [phase, setPhase] = useState<"loading" | "ready" | "missing" | "error">(
    isDemo ? "ready" : "loading",
  );
  const [syncState, setSyncState] = useState<"saved" | "local" | "syncing" | "merged" | "error">(
    "local",
  );
  // What the server still holds for this deck. "unknown" means we could not ask,
  // which is not the same as the server copy being gone.
  const [serverState, setServerState] = useState<PitchOwnerDeckState | "unknown">("unknown");
  const [serverPurgeAfter, setServerPurgeAfter] = useState<string>();
  const [restoring, setRestoring] = useState(false);
  const [restoreError, setRestoreError] = useState("");
  const [message, setMessageState] = useState("");
  const [messageTone, setMessageTone] = useState<PitchEditorMessageTone>("info");
  const [undoEntry, setUndoEntry] = useState<{
    label: string;
    title: string;
    document: PitchDocument;
    files: BinaryFiles;
    activeSlideId: string;
  }>();
  const [inkOpen, setInkOpen] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [tourOpen, setTourOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyItems, setHistoryItems] = useState<PitchVersionHistoryItem[]>([]);
  const [selectedHistoryId, setSelectedHistoryId] = useState<string>();
  const [historyPreview, setHistoryPreview] = useState<PitchVersionPreview>();
  const [historyPreviewLoading, setHistoryPreviewLoading] = useState(false);
  const [historyPreviewError, setHistoryPreviewError] = useState("");
  const [restoringHistoryId, setRestoringHistoryId] = useState<string>();
  const [railOpen, setRailOpen] = useState(true);
  const [railPinned, setRailPinned] = useState(true);
  const [importOpen, setImportOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [importing, setImporting] = useState(false);
  const [pendingImport, setPendingImport] = useState<{
    summary: PitchImportSummary;
    file: File;
    imported?: ImportedPitchSlide[];
    restored?: { document: PitchDocument; files: BinaryFiles };
    restoredTitle?: string;
    bundledMedia?: Array<{ assetId: string; kind: "audio" | "video"; file: File }>;
  }>();
  const [dragKind, setDragKind] = useState<DropFileKind>();
  const [mediaProgress, setMediaProgress] = useState<{ name: string; progress: number }>();
  const [pendingMediaTrim, setPendingMediaTrim] = useState<{
    file: File;
    sourceDurationMs: number;
    kind: "audio" | "video";
  }>();
  const [sceneEpoch, setSceneEpoch] = useState(0);
  const [revision, setRevision] = useState(0);
  const [localSavedRevision, setLocalSavedRevision] = useState(0);
  const [localSaveFailed, setLocalSaveFailed] = useState(false);
  const [localSaveWake, setLocalSaveWake] = useState(0);
  const [syncWake, setSyncWake] = useState(0);
  const [uploadWake, setUploadWake] = useState(0);
  const [activeImageUploadId, setActiveImageUploadId] = useState<string>();
  const [activeMediaUploadId, setActiveMediaUploadId] = useState<string>();
  const [imageUploadFailure, setImageUploadFailure] = useState<{
    fileId: string;
    message: string;
  }>();
  const updateState = useSiteUpdateState();
  const apiRef = useRef<ExcalidrawImperativeAPI | null>(null);
  const uploading = useRef(new Set<string>());
  const revisionRef = useRef(0);
  const lastSyncedRevision = useRef(0);
  const syncing = useRef(false);
  const deviceIdRef = useRef("");
  const nextCommandSequence = useRef(1);
  const pendingOperations = useRef<PitchCommandOperation[]>([]);
  const historyPreviewRequest = useRef(0);
  const documentRef = useRef(documentState);
  const deckRef = useRef(deck);
  const localMediaAssetsRef = useRef(localMediaAssets);
  const localMediaFilesRef = useRef(new Map<string, File>());
  const filesRef = useRef(files);
  const titleRef = useRef(title);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const presentationInputRef = useRef<HTMLInputElement>(null);
  const backupInputRef = useRef<HTMLInputElement>(null);
  const restoreRequest = useRef<{ id: string; ownerToken: string } | undefined>(undefined);
  const messageRef = useRef("");
  const messageKindRef = useRef<"general" | "sync">("general");
  const messageTimer = useRef<number | undefined>(undefined);
  const navigate = useNavigate();
  const { confirm: confirmAction, dialog: actionDialog } = useActionDialog();

  /**
   * The status strip is shared by confirmations, progress, errors and anything
   * carrying a button. `transient` is for notes with nothing to act on: they
   * clear themselves so a stale line cannot be mistaken for current state.
   * Anything actionable — an error to retry, a step still running — stays put.
   */
  const setMessage = useCallback(
    (
      value: string,
      options?: {
        transient?: boolean;
        tone?: PitchEditorMessageTone;
        kind?: "general" | "sync";
      },
    ) => {
      window.clearTimeout(messageTimer.current);
      messageTimer.current = undefined;
      messageRef.current = value;
      messageKindRef.current = options?.kind ?? "general";
      setMessageState(value);
      setMessageTone(options?.tone ?? "info");
      if (!options?.transient || !value) return;
      messageTimer.current = window.setTimeout(() => {
        messageTimer.current = undefined;
        if (messageRef.current !== value) return;
        messageRef.current = "";
        messageKindRef.current = "general";
        setMessageState("");
        setMessageTone("info");
      }, PITCH_TRANSIENT_MESSAGE_MS);
    },
    [],
  );

  /**
   * Retiring one specific warning is not the same as posting a message: it runs
   * after every local save, so going through `setMessage` would cancel whatever
   * transient note is currently counting down.
   */
  const clearLocalSaveWarning = useCallback(() => {
    if (!messageRef.current.startsWith("This browser could not update its safety copy.")) return;
    messageRef.current = "";
    messageKindRef.current = "general";
    setMessageState("");
    setMessageTone("info");
  }, []);

  useEffect(() => () => window.clearTimeout(messageTimer.current), []);

  documentRef.current = documentState;
  deckRef.current = deck;
  localMediaAssetsRef.current = localMediaAssets;
  filesRef.current = files;
  titleRef.current = title;

  useEffect(
    () => () => {
      for (const asset of localMediaAssetsRef.current) {
        if (asset.url?.startsWith("blob:")) URL.revokeObjectURL(asset.url);
      }
    },
    [],
  );

  useEffect(() => {
    setOperational(operationalStatus);
  }, [operationalStatus]);

  useEffect(() => {
    setSelectedMediaClipId(undefined);
  }, [activeSlideId]);

  useVisibilityReconciler({
    enabled: !isDemo,
    intervalMs: OPERATIONAL_STATUS_REFRESH_INTERVAL_MS,
    identity: isDemo ? null : `pitch-operational:${deckId}`,
    minimumGapMs: 5_000,
    reconcile: async (isCurrent) => {
      try {
        const status = await readPitchOperationalStatusFn();
        if (isCurrent()) setOperational(status);
      } catch {
        // The last known capability state remains useful during a short outage.
      }
    },
  });

  const reloadSafe = isDemo
    ? revision === 0
    : !localSaveFailed &&
      localSavedRevision >= revision &&
      uploading.current.size === 0 &&
      !activeMediaUploadId &&
      !mediaProgress &&
      syncState !== "syncing";
  useUpdateReloadSafety(`pitch-studio:${deckId}`, reloadSafe);

  useEscapeKey(() => {
    setImportOpen(false);
    setExportOpen(false);
  }, importOpen || exportOpen);
  useOutsideClick(
    toolbarRef,
    () => {
      setImportOpen(false);
      setExportOpen(false);
    },
    importOpen || exportOpen,
  );

  useEffect(() => {
    let dragDepth = 0;
    const hasFiles = (event: DragEvent) =>
      Array.from(event.dataTransfer?.items ?? []).some((item) => item.kind === "file");
    const kindFromEvent = (event: DragEvent): DropFileKind | undefined => {
      const file = event.dataTransfer?.files[0];
      if (file) return dropFileKind(file);
      const item = Array.from(event.dataTransfer?.items ?? []).find(
        (candidate) => candidate.kind === "file",
      );
      if (!item) return undefined;
      if (item.type.startsWith("image/")) return "image";
      if (item.type.startsWith("audio/")) return "audio";
      if (item.type.startsWith("video/")) return "video";
      return "presentation";
    };
    const onDragEnter = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      dragDepth += 1;
      setDragKind(kindFromEvent(event));
    };
    const onDragOver = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    };
    const onDragLeave = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      dragDepth -= 1;
      if (dragDepth <= 0) {
        dragDepth = 0;
        setDragKind(undefined);
      }
    };
    const onDrop = () => {
      dragDepth = 0;
      setDragKind(undefined);
    };
    window.addEventListener("dragenter", onDragEnter);
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("dragleave", onDragLeave);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragenter", onDragEnter);
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("dragleave", onDragLeave);
      window.removeEventListener("drop", onDrop);
    };
  }, []);

  useEffect(() => {
    if (!isDemo) {
      try {
        const rail = JSON.parse(localStorage.getItem(PITCH_RAIL_KEY) ?? "null") as unknown;
        if (rail && typeof rail === "object" && !Array.isArray(rail)) {
          const saved = rail as Record<string, unknown>;
          if (typeof saved.open === "boolean") setRailOpen(saved.open);
          if (typeof saved.pinned === "boolean") setRailPinned(saved.pinned);
        }
      } catch {
        // Private browsing may block preferences; the studio still works.
      }
    }

    if (hasSeenPitchStudioTour()) return;
    const timer = window.setTimeout(() => setTourOpen(true), 700);
    return () => window.clearTimeout(timer);
  }, [isDemo]);

  useEffect(() => {
    if (isDemo) return;
    try {
      localStorage.setItem(PITCH_RAIL_KEY, JSON.stringify({ open: railOpen, pinned: railPinned }));
    } catch {
      // A blocked preference store is non-critical.
    }
  }, [isDemo, railOpen, railPinned]);

  useEffect(() => {
    if (isDemo) return;
    try {
      const stored = sessionStorage.getItem(PITCH_RESTORE_NOTE_KEY);
      if (stored) {
        sessionStorage.removeItem(PITCH_RESTORE_NOTE_KEY);
        const note: unknown = JSON.parse(stored);
        const text =
          note && typeof note === "object" && typeof (note as { text?: unknown }).text === "string"
            ? (note as { text: string }).text
            : "";
        if (text) {
          setMessage(text, { transient: (note as { transient?: unknown }).transient === true });
        }
      }
    } catch {
      // A blocked session store only costs the confirmation note.
    }
  }, [deckId, isDemo, setMessage]);

  useEffect(() => {
    if (isDemo) return;
    let cancelled = false;
    void (async () => {
      let remembered = await rememberTokenFromHash(deckId).catch(() => undefined);
      const [local, localMedia] = await Promise.all([
        readLocalPitchDraft(deckId).catch(() => undefined),
        listLocalPitchMedia(deckId).catch(() => []),
      ]);
      if (cancelled) return;
      const cachedAssets = localMedia.map((media) => {
        const file = new File([media.blob], media.fileName, { type: media.mimeType });
        localMediaFilesRef.current.set(media.assetId, file);
        return localMediaAsset(file, media.kind, deckId, media.assetId);
      });
      setLocalMediaAssets(cachedAssets);
      if (remembered) setCredential(remembered);
      if (local) {
        deviceIdRef.current = pitchDeviceId();
        pendingOperations.current = local.pendingOperations ?? [];
        nextCommandSequence.current = local.nextSequence ?? 1;
        setTitle(local.title);
        setDocumentState(local.document);
        setFiles(local.files);
        setActiveSlideId(local.document.slides.find((slide) => !slide.deletedAt)?.id ?? "");
        setSyncState("local");
        if (local.pendingSync) {
          setRevision(1);
          revisionRef.current = 1;
        }
      }
      if (!remembered) {
        const accountAccess = await openAccountPitchFn({ data: { deckId } }).catch(() => null);
        if (accountAccess?.ok) {
          remembered = {
            deckId,
            token: accountAccess.value.token,
            title: accountAccess.value.deck.title,
            ownerName: accountAccess.value.deck.ownerName,
            updatedAt: accountAccess.value.deck.updatedAt,
          };
          await rememberPitchCredential(remembered).catch(() => undefined);
          if (!cancelled) setCredential(remembered);
        } else {
          if (!local) setPhase("missing");
          return;
        }
      }
      const loadedRevision = revisionRef.current;
      try {
        const result = await readOwnedPitchFn({
          data: { deckId, ownerToken: remembered.token },
        });
        if (!result.ok) {
          // The read failing is not the whole story: the deck may be in Trash and
          // restorable, purged for good, or simply unreachable from here.
          const status = await readOwnedPitchStatusFn({
            data: { deckId, ownerToken: remembered.token },
          }).catch(() => null);
          if (cancelled) return;
          setServerState(status?.ok ? status.value.state : "unknown");
          setServerPurgeAfter(status?.ok ? status.value.purgeAfter : undefined);
          setPhase(local ? "ready" : "missing");
          return;
        }
        setServerState("active");
        setServerPurgeAfter(undefined);
        const remote = result.value;
        const remoteFiles = await loadPitchFiles(remote.assets);
        if (revisionRef.current !== loadedRevision) {
          setDeck(remote);
          setDocumentState((current) =>
            current ? mergePitchDocuments(remote.document, current) : remote.document,
          );
          setFiles((current) => ({ ...remoteFiles, ...current }));
          setSceneEpoch((value) => value + 1);
          setSyncState("local");
          setPhase("ready");
          return;
        }
        const workingCopy = reconcileLocalPitchDraft(remote, local);
        setDeck(remote);
        if (!workingCopy.pendingSync) {
          setTitle(workingCopy.title);
          setDocumentState(workingCopy.document);
          setFiles({ ...remoteFiles, ...(local?.files ?? {}) });
          setActiveSlideId(workingCopy.document.slides.find((slide) => !slide.deletedAt)?.id ?? "");
          setSyncState("saved");
        } else {
          setTitle(workingCopy.title);
          setDocumentState(workingCopy.document);
          setFiles({ ...remoteFiles, ...(local?.files ?? {}) });
          setActiveSlideId(workingCopy.document.slides.find((slide) => !slide.deletedAt)?.id ?? "");
          setSyncState("local");
          if (revisionRef.current === 0) {
            setRevision(1);
            revisionRef.current = 1;
          }
        }
        setPhase("ready");
      } catch {
        setMessage(
          navigator.onLine
            ? "We could not reach this pitch right now. Try again in a moment."
            : "You are offline and this pitch is not saved on this device yet. Reconnect and try again.",
          { tone: "error", kind: "sync" },
        );
        setPhase(local ? "ready" : "error");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [deckId, isDemo, setMessage]);

  const markChanged = useCallback(
    (
      kind: PitchCommandKind = "element.change",
      payload: Record<string, string | number | boolean | null> = {},
    ) => {
      const deviceId = deviceIdRef.current || pitchDeviceId();
      deviceIdRef.current = deviceId;
      const last = pendingOperations.current.at(-1);
      if (
        kind === "element.change" &&
        last?.kind === kind &&
        last.payload.slideId === payload.slideId
      ) {
        pendingOperations.current = [
          ...pendingOperations.current.slice(0, -1),
          { ...last, payload, occurredAt: new Date().toISOString() },
        ];
      } else {
        pendingOperations.current = [
          ...pendingOperations.current,
          {
            id: randomId("m_"),
            deviceId,
            sequence: nextCommandSequence.current,
            kind,
            payload,
            occurredAt: new Date().toISOString(),
          },
        ];
        nextCommandSequence.current += 1;
      }
      revisionRef.current += 1;
      setRevision(revisionRef.current);
      setSyncState("local");
    },
    [],
  );

  useEffect(() => {
    if (isDemo || !documentState || phase !== "ready") return;
    const timer = window.setTimeout(() => {
      const savedRevision = revision;
      void saveLocalPitchDraft({
        deckId,
        title,
        document: documentState,
        files,
        pendingSync: revision > lastSyncedRevision.current,
        updatedAt: new Date().toISOString(),
        pendingOperations: pendingOperations.current,
        nextSequence: nextCommandSequence.current,
      })
        .then(() => {
          setLocalSavedRevision((current) => Math.max(current, savedRevision));
          setLocalSaveFailed(false);
          clearLocalSaveWarning();
        })
        .catch(() => {
          setLocalSaveFailed(true);
          setMessage(
            "This browser could not update its safety copy. Keep this tab open, free some device storage if needed, then try again.",
            { tone: "error" },
          );
        });
    }, 180);
    return () => window.clearTimeout(timer);
  }, [
    clearLocalSaveWarning,
    deck?.version,
    deckId,
    documentState,
    files,
    isDemo,
    localSaveWake,
    phase,
    revision,
    setMessage,
    title,
  ]);

  const performSync = useCallback(async () => {
    const currentDeck = deckRef.current;
    const currentDocument = documentRef.current;
    const currentTitle = titleRef.current;
    if (
      isDemo ||
      serverSavingPaused ||
      !credential ||
      !currentDeck ||
      !currentDocument ||
      !navigator.onLine
    ) {
      return false;
    }
    if (syncing.current) return false;
    if (revisionRef.current <= lastSyncedRevision.current) return true;
    syncing.current = true;
    const sentRevision = revisionRef.current;
    const sentOperations = [...pendingOperations.current];
    if (sentOperations.length === 0) {
      markChanged("deck.replace", { reason: "recovered unjournalled local draft" });
      syncing.current = false;
      return false;
    }
    setSyncState("syncing");
    try {
      const result = await syncPitchFn({
        data: {
          deckId,
          ownerToken: credential.token,
          baseVersion: currentDeck.version,
          mutationId: sentOperations[0].id,
          title: currentTitle,
          document: currentDocument,
          operations: sentOperations,
        },
      });
      if (!result.ok) {
        setSyncState("error");
        setMessage(result.error, { tone: "error", kind: "sync" });
        return false;
      }
      lastSyncedRevision.current = sentRevision;
      const sentIds = new Set(sentOperations.map((operation) => operation.id));
      pendingOperations.current = pendingOperations.current.filter(
        (operation) => !sentIds.has(operation.id),
      );
      // A repeated save is recognised by its first operation and is not written again, so edits
      // added since the first attempt still have to go up under a new one.
      if (result.value.duplicate) {
        markChanged("deck.replace", { reason: "earlier save was already recorded" });
      }
      const unavailableIds = new Set(
        currentDeck.assets
          .filter((asset) => asset.availability === "unavailable")
          .map((asset) => asset.id),
      );
      const syncedDeck = {
        ...result.value.deck,
        assets: result.value.deck.assets.map((asset) =>
          unavailableIds.has(asset.id)
            ? { ...asset, availability: "unavailable" as const, url: undefined }
            : asset,
        ),
      };
      deckRef.current = syncedDeck;
      setDeck(syncedDeck);
      if (pitchReplyNeedsMerge(currentDeck.version, result.value)) {
        const mergedDocument = mergePitchDocuments(
          result.value.deck.document,
          documentRef.current ?? result.value.deck.document,
        );
        documentRef.current = mergedDocument;
        setDocumentState(mergedDocument);
        // Keep a rename made on another device unless this one renamed the pitch too.
        if (currentTitle === currentDeck.title && titleRef.current === currentTitle) {
          titleRef.current = result.value.deck.title;
          setTitle(result.value.deck.title);
        }
        setSceneEpoch((value) => value + 1);
        setSyncState("merged");
        setMessage(
          "Two saved copies were consolidated. Review slide order and media timing where both devices changed the same slide.",
          { tone: "warning" },
        );
      } else {
        const fullySynced = revisionRef.current === sentRevision;
        if (fullySynced) {
          await saveLocalPitchDraft({
            deckId,
            title: currentTitle,
            document: currentDocument,
            files: filesRef.current,
            pendingSync: pendingOperations.current.length > 0,
            updatedAt: result.value.deck.updatedAt,
            pendingOperations: pendingOperations.current,
            nextSequence: nextCommandSequence.current,
          });
          setLocalSavedRevision((current) => Math.max(current, sentRevision));
          setLocalSaveFailed(false);
        }
        setSyncState(fullySynced ? "saved" : "local");
        if (messageKindRef.current === "sync") setMessage("");
      }
      await rememberPitchCredential({
        ...credential,
        title: currentTitle,
        ownerName: result.value.deck.ownerName,
        updatedAt: result.value.deck.updatedAt,
      });
      return revisionRef.current === sentRevision;
    } catch {
      setSyncState("local");
      setMessage(
        updateState === "ready"
          ? "A site update interrupted the server save. Your working copy is safe here; finish the update, then it will sync."
          : navigator.onLine
            ? "The server save was interrupted. Your working copy is safe here and will try again."
            : "You’re offline. Your working copy is safe here and will sync when you reconnect.",
        { tone: "warning", kind: "sync" },
      );
      return false;
    } finally {
      syncing.current = false;
      if (revisionRef.current > sentRevision) setSyncWake((value) => value + 1);
    }
  }, [credential, deckId, isDemo, markChanged, serverSavingPaused, setMessage, updateState]);

  useEffect(() => {
    if (isDemo || serverSavingPaused || revision <= lastSyncedRevision.current) return;
    const timer = window.setTimeout(() => void performSync(), 1_800);
    return () => window.clearTimeout(timer);
  }, [isDemo, performSync, revision, serverSavingPaused, syncWake]);

  useEffect(() => {
    if (isDemo || serverSavingPaused) return;
    const online = () => {
      setSyncWake((value) => value + 1);
      setLocalMediaAssets((current) =>
        current.map((asset) =>
          asset.transferState === "error" ? { ...asset, transferState: "local" } : asset,
        ),
      );
      setUploadWake((value) => value + 1);
      void performSync();
    };
    window.addEventListener("online", online);
    return () => window.removeEventListener("online", online);
  }, [isDemo, performSync, serverSavingPaused]);

  useEffect(() => {
    const hasUnwrittenChanges = isDemo ? revision > 0 : localSavedRevision < revision;
    if (!hasUnwrittenChanges) return;
    const warnBeforeLeaving = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warnBeforeLeaving);
    return () => window.removeEventListener("beforeunload", warnBeforeLeaving);
  }, [isDemo, localSavedRevision, revision]);

  const currentSlide = useMemo(
    () => documentState?.slides.find((slide) => slide.id === activeSlideId && !slide.deletedAt),
    [activeSlideId, documentState],
  );
  const visibleSlides = useMemo(
    () => documentState?.slides.filter((slide) => !slide.deletedAt) ?? [],
    [documentState],
  );
  const assets = useMemo(() => {
    const byId = new Map((deck?.assets ?? []).map((asset) => [asset.id, asset]));
    for (const asset of localMediaAssets) {
      const remote = byId.get(asset.id);
      byId.set(asset.id, {
        ...(remote ?? asset),
        url: asset.url ?? remote?.url,
        availability: asset.url ? "available" : (remote?.availability ?? asset.availability),
        transferState:
          remote?.availability === "unavailable"
            ? "error"
            : remote
              ? "secured"
              : asset.transferState,
      });
    }
    return [...byId.values()];
  }, [deck?.assets, localMediaAssets]);
  const mediaClock = usePitchMediaClock({
    slideId: currentSlide?.id,
    durationMs: currentSlide?.durationMs ?? PITCH_SLIDE_DEFAULT_DURATION_MS,
  });
  usePitchMediaPlayback({
    slide: currentSlide,
    assets,
    playheadMs: mediaClock.playheadMs,
    playing: mediaClock.playing,
    soundEnabled: true,
  });
  const unsecuredImageFileIds = useMemo(() => {
    if (isDemo) return [];
    const ids = new Set<string>();
    for (const slide of visibleSlides) {
      for (const element of slide.elements) {
        if (element.type === "image" && element.fileId && !slide.assetIds[element.fileId]) {
          ids.add(element.fileId);
        }
      }
    }
    return [...ids];
  }, [isDemo, visibleSlides]);
  const missingLocalImageFileIds = useMemo(
    () => unsecuredImageFileIds.filter((fileId) => !files[fileId]),
    [files, unsecuredImageFileIds],
  );
  const referencedMediaAssetIds = useMemo(
    () => new Set(visibleSlides.flatMap((slide) => slide.mediaClips.map((clip) => clip.assetId))),
    [visibleSlides],
  );
  const unsecuredTimedMediaAssetIds = useMemo(
    () =>
      [...referencedMediaAssetIds].filter((assetId) => {
        const durable = deck?.assets.find((candidate) => candidate.id === assetId);
        return !durable || durable.state !== "ready" || durable.availability === "unavailable";
      }),
    [deck?.assets, referencedMediaAssetIds],
  );
  const hasUnsecuredMedia =
    unsecuredImageFileIds.length > 0 || unsecuredTimedMediaAssetIds.length > 0;
  const timedMediaUploadNeedsRetry = localMediaAssets.some(
    (asset) => referencedMediaAssetIds.has(asset.id) && asset.transferState === "error",
  );

  const uploadBlob = useCallback(
    async (
      blob: Blob,
      input: {
        kind: "image" | "audio" | "video" | "thumbnail";
        fileName: string;
        fileId?: string;
        assetId?: string;
      },
    ) => {
      if (serverSavingPaused) throw new Error(operational.message);
      if (!credential) throw new Error("Editing key missing");
      const reserved = await createPitchAssetUploadFn({
        data: {
          deckId,
          ownerToken: credential.token,
          assetId: input.assetId,
          fileId: input.fileId,
          kind: input.kind,
          fileName: input.fileName,
          mimeType: blob.type,
          bytes: blob.size,
        },
      });
      if (!reserved.ok) throw new Error(reserved.error);
      if (!reserved.value.uploadUrl) return reserved.value.asset;
      const uploaded = await uploadPresignedObject(
        {
          url: reserved.value.uploadUrl,
          body: blob,
          contentType: blob.type,
        },
        {
          retries: 2,
          timeoutMs: PITCH_UPLOAD_TIMEOUT_MS,
        },
      );
      if (!uploaded.ok) throw new Error("Media upload failed");
      const recoverReadyImage = async () => {
        if (!input.fileId) return undefined;
        const refreshed = await readOwnedPitchFn({
          data: { deckId, ownerToken: credential.token },
        }).catch(() => undefined);
        return refreshed?.ok
          ? refreshed.value.assets.find(
              (asset) => asset.kind === "image" && asset.fileId === input.fileId,
            )
          : undefined;
      };
      let finalised;
      try {
        finalised = await finalisePitchAssetFn({
          data: {
            deckId,
            ownerToken: credential.token,
            assetId: reserved.value.asset.id,
          },
        });
      } catch {
        try {
          finalised = await finalisePitchAssetFn({
            data: {
              deckId,
              ownerToken: credential.token,
              assetId: reserved.value.asset.id,
            },
          });
        } catch (error) {
          const recovered = await recoverReadyImage();
          if (recovered) return recovered;
          throw error;
        }
      }
      if (!finalised.ok) {
        const recovered = await recoverReadyImage();
        if (recovered) return recovered;
        throw new Error(finalised.error);
      }
      return finalised.value;
    },
    [credential, deckId, operational.message, serverSavingPaused],
  );

  const linkImageAsset = useCallback(
    (fileId: string, assetId: string) => {
      const current = documentRef.current;
      if (!current) return;
      let changed = false;
      const nextDocument = {
        ...current,
        slides: current.slides.map((slide) => {
          const ownsImage =
            !slide.deletedAt &&
            (slide.elements.some(
              (element) => element.type === "image" && element.fileId === fileId,
            ) ||
              slide.inkLayers?.some((layer) => layer.fileId === fileId));
          if (!ownsImage || slide.assetIds[fileId] === assetId) return slide;
          changed = true;
          return {
            ...slide,
            assetIds: { ...slide.assetIds, [fileId]: assetId },
            version: slide.version + 1,
            updatedAt: Date.now(),
          };
        }),
      };
      if (!changed) return;
      documentRef.current = nextDocument;
      setDocumentState(nextDocument);
      markChanged("element.change", { assetLinked: fileId });
    },
    [markChanged],
  );

  useEffect(() => {
    setImageUploadFailure(undefined);
  }, [uploadWake]);

  useEffect(() => {
    if (
      !documentState ||
      !credential ||
      serverSavingPaused ||
      imageUploadFailure ||
      activeImageUploadId ||
      localSaveFailed ||
      localSavedRevision < revision ||
      !navigator.onLine
    ) {
      return;
    }

    const recovered = deck?.assets.find(
      (asset) =>
        asset.kind === "image" &&
        asset.fileId !== undefined &&
        unsecuredImageFileIds.includes(asset.fileId),
    );
    if (recovered?.fileId) {
      linkImageAsset(recovered.fileId, recovered.id);
      return;
    }

    const fileId = unsecuredImageFileIds.find((candidate) => Boolean(files[candidate]));
    if (!fileId) return;
    const file = files[fileId];
    if (!file || uploading.current.has(fileId)) return;

    uploading.current.add(fileId);
    setActiveImageUploadId(fileId);
    void prepareCanvasImageUpload(fileId, file)
      .then((prepared) =>
        uploadBlob(prepared, {
          kind: "image",
          fileName: prepared.name,
          fileId,
        }),
      )
      .then((asset) => {
        setDeck((current) =>
          current && !current.assets.some((candidate) => candidate.id === asset.id)
            ? { ...current, assets: [...current.assets, asset] }
            : current,
        );
        linkImageAsset(fileId, asset.id);
      })
      .catch((error) => {
        const detail = imageUploadErrorMessage(error);
        setImageUploadFailure({ fileId, message: detail });
      })
      .finally(() => {
        uploading.current.delete(fileId);
        setActiveImageUploadId(undefined);
      });
  }, [
    activeImageUploadId,
    credential,
    deck?.assets,
    documentState,
    files,
    imageUploadFailure,
    linkImageAsset,
    localSaveFailed,
    localSavedRevision,
    revision,
    serverSavingPaused,
    unsecuredImageFileIds,
    uploadBlob,
    uploadWake,
  ]);

  useEffect(() => {
    if (!deck?.assets.length || localMediaAssets.length === 0) return;
    const durable = new Set(
      deck.assets
        .filter((asset) => asset.state === "ready" && asset.availability !== "unavailable")
        .map((asset) => asset.id),
    );
    if (
      !localMediaAssets.some((asset) => durable.has(asset.id) && asset.transferState !== "secured")
    ) {
      return;
    }
    setLocalMediaAssets((current) =>
      current.map((asset) =>
        durable.has(asset.id) ? { ...asset, transferState: "secured" } : asset,
      ),
    );
  }, [deck?.assets, localMediaAssets]);

  useEffect(() => {
    if (
      isDemo ||
      !credential ||
      serverSavingPaused ||
      activeMediaUploadId ||
      localSaveFailed ||
      localSavedRevision < revision ||
      !navigator.onLine
    ) {
      return;
    }
    const asset = localMediaAssets.find(
      (candidate) =>
        referencedMediaAssetIds.has(candidate.id) && candidate.transferState === "local",
    );
    if (!asset || uploading.current.has(asset.id)) return;
    const file = localMediaFilesRef.current.get(asset.id);
    if (!file) {
      setLocalMediaAssets((current) =>
        current.map((candidate) =>
          candidate.id === asset.id ? { ...candidate, transferState: "error" } : candidate,
        ),
      );
      setMessage(`${asset.fileName} is referenced but its browser safety copy is missing.`, {
        tone: "error",
      });
      return;
    }

    uploading.current.add(asset.id);
    setActiveMediaUploadId(asset.id);
    setLocalMediaAssets((current) =>
      current.map((candidate) =>
        candidate.id === asset.id ? { ...candidate, transferState: "uploading" } : candidate,
      ),
    );
    void uploadBlob(file, {
      kind: asset.kind as "audio" | "video",
      fileName: asset.fileName,
      assetId: asset.id,
    })
      .then((stored) => {
        setDeck((current) => {
          if (!current) return current;
          const withoutAsset = current.assets.filter((candidate) => candidate.id !== stored.id);
          return { ...current, assets: [...withoutAsset, stored] };
        });
        setLocalMediaAssets((current) =>
          current.map((candidate) =>
            candidate.id === stored.id
              ? {
                  ...candidate,
                  ...stored,
                  url: candidate.url,
                  availability: "available",
                  transferState: "secured",
                }
              : candidate,
          ),
        );
        setMessage(`${asset.fileName} is secured and available offline on this device.`, {
          transient: true,
          tone: "success",
        });
      })
      .catch(() => {
        setLocalMediaAssets((current) =>
          current.map((candidate) =>
            candidate.id === asset.id ? { ...candidate, transferState: "error" } : candidate,
          ),
        );
        setMessage(
          `${asset.fileName} is safe on this device, but is not secured to the pitch yet. It will retry after you reconnect or reopen the pitch.`,
          { tone: "warning" },
        );
      })
      .finally(() => {
        uploading.current.delete(asset.id);
        setActiveMediaUploadId(undefined);
      });
  }, [
    activeMediaUploadId,
    credential,
    isDemo,
    localMediaAssets,
    localSaveFailed,
    localSavedRevision,
    referencedMediaAssetIds,
    revision,
    serverSavingPaused,
    setMessage,
    uploadBlob,
    uploadWake,
  ]);

  const retryImageUploads = useCallback(() => {
    setImageUploadFailure(undefined);
    setSyncState("local");
    setUploadWake((value) => value + 1);
  }, []);

  const retryTimedMediaUploads = useCallback(() => {
    setLocalMediaAssets((current) =>
      current.map((asset) =>
        asset.transferState === "error" ? { ...asset, transferState: "local" } : asset,
      ),
    );
    setUploadWake((value) => value + 1);
  }, []);

  function onCanvasChange(
    slideId: string,
    elements: readonly ExcalidrawElement[],
    nextFiles: BinaryFiles,
  ) {
    if (!documentRef.current?.slides.some((slide) => slide.id === slideId && !slide.deletedAt)) {
      return;
    }
    setFiles((current) => ({ ...current, ...nextFiles }));
    filesRef.current = { ...filesRef.current, ...nextFiles };
    const nextDocument = documentRef.current
      ? updateSlide(documentRef.current, slideId, (slide) => ({
          ...slide,
          elements,
          version: slide.version + 1,
          updatedAt: Date.now(),
        }))
      : undefined;
    if (!nextDocument) return;
    documentRef.current = nextDocument;
    setDocumentState(nextDocument);
    markChanged("element.change", { slideId });
  }

  function flushCanvasState() {
    const api = apiRef.current;
    const current = documentRef.current;
    if (!api || !currentSlide || !current) return;

    const nextFiles = api.getFiles();
    filesRef.current = { ...filesRef.current, ...nextFiles };
    setFiles(filesRef.current);
    const elements = fromPitchStageScene(currentSlide.id, api.getSceneElementsIncludingDeleted());
    const nextDocument = updateSlide(current, currentSlide.id, (slide) => ({
      ...slide,
      elements,
      version: slide.version + 1,
      updatedAt: Date.now(),
    }));
    documentRef.current = nextDocument;
    setDocumentState(nextDocument);
    markChanged("element.change", { slideId: currentSlide.id, source: "canvas flush" });
  }

  function addSlide() {
    if (!documentState || visibleSlides.length >= maximumSlides) return;
    const id = randomId("s_");
    setDocumentState({
      ...documentState,
      slides: [
        ...documentState.slides,
        {
          id,
          name: `Slide ${visibleSlides.length + 1}`,
          version: 1,
          updatedAt: Date.now(),
          durationMs: PITCH_SLIDE_DEFAULT_DURATION_MS,
          elements: [],
          assetIds: {},
          mediaClips: [],
        },
      ],
    });
    setActiveSlideId(id);
    markChanged("slide.add", { slideId: id });
  }

  function rememberUndo(label: string) {
    const document = documentRef.current;
    if (!document) return;
    setUndoEntry({
      label,
      title: titleRef.current,
      document,
      files: filesRef.current,
      activeSlideId,
    });
  }

  function undoLastAction() {
    if (!undoEntry) return;
    titleRef.current = undoEntry.title;
    documentRef.current = undoEntry.document;
    filesRef.current = undoEntry.files;
    setTitle(undoEntry.title);
    setDocumentState(undoEntry.document);
    setFiles(undoEntry.files);
    setActiveSlideId(undoEntry.activeSlideId);
    setSceneEpoch((value) => value + 1);
    markChanged("history.undo", { action: undoEntry.label });
    setMessage(`Undid ${undoEntry.label}.`, { transient: true, tone: "success" });
    setUndoEntry(undefined);
  }

  function deleteSlide() {
    if (!documentState || !currentSlide || visibleSlides.length <= 1) return;
    rememberUndo(`removing “${currentSlide.name}”`);
    const index = visibleSlides.findIndex((slide) => slide.id === currentSlide.id);
    setDocumentState(
      updateSlide(documentState, currentSlide.id, (slide) => ({
        ...slide,
        deletedAt: Date.now(),
        version: slide.version + 1,
        updatedAt: Date.now(),
      })),
    );
    setActiveSlideId(visibleSlides[Math.max(0, index - 1)]?.id ?? visibleSlides[1]?.id ?? "");
    markChanged("slide.remove", { slideId: currentSlide.id });
    setMessage(`Removed “${currentSlide.name}”. You can undo this action.`);
  }

  async function cachePreparedMedia(
    file: File,
    kind: "audio" | "video",
    assetId?: string,
  ): Promise<PitchAsset> {
    const asset = localMediaAsset(file, kind, deckId, assetId);
    if (!isDemo) {
      try {
        await saveLocalPitchMedia({ deckId, assetId: asset.id, kind, file });
      } catch {
        if (asset.url?.startsWith("blob:")) URL.revokeObjectURL(asset.url);
        throw new Error(
          "This browser could not make a safety copy of that media. Free some device storage and try again.",
        );
      }
      localMediaFilesRef.current.set(asset.id, file);
    }
    return asset;
  }

  async function attachMedia(file: File, selection?: { startMs: number; durationMs: number }) {
    if (isDemo) {
      setMessage("Media uploads are available once you start a saved pitch.");
      return;
    }
    if (!file || !currentSlide) return;
    if (mediaProgress) {
      setMessage("One media file is still being prepared. Add the next one when it finishes.", {
        transient: true,
      });
      return;
    }
    if (currentSlide.mediaClips.length >= PITCH_MEDIA_CLIP_LIMIT) {
      setMessage(`This slide can have up to ${PITCH_MEDIA_CLIP_LIMIT} media tracks.`, {
        transient: true,
      });
      return;
    }
    try {
      setMediaProgress({ name: file.name, progress: 0 });
      const prepared = await preparePitchMedia(
        file,
        (progress) => setMediaProgress({ name: file.name, progress }),
        selection,
      );
      const actualNeededClips = prepared.kind === "video" && prepared.hasAudio ? 2 : 1;
      if (currentSlide.mediaClips.length + actualNeededClips > PITCH_MEDIA_CLIP_LIMIT) {
        throw new Error(`This slide can have up to ${PITCH_MEDIA_CLIP_LIMIT} media tracks`);
      }
      setMediaProgress({ name: `saving ${file.name} on this device`, progress: 1 });
      const asset = await cachePreparedMedia(prepared.file, prepared.kind);
      const maximumDuration = PITCH_SLIDE_DURATION_RANGE_MS.max;
      const desiredStart = Math.min(mediaClock.playheadMs, maximumDuration - 1);
      const timelineStartMs = Math.max(
        0,
        Math.min(desiredStart, maximumDuration - prepared.durationMs),
      );
      const durationMs = Math.min(prepared.durationMs, maximumDuration - timelineStartMs);
      const linkedGroupId =
        prepared.kind === "video" && prepared.hasAudio ? randomId("link_") : undefined;
      const common = {
        assetId: asset.id,
        timelineStartMs,
        sourceDurationMs: prepared.durationMs,
        sourceStartMs: 0,
        durationMs,
        volume: 0.85,
        loop: false,
        locked: false,
        linkedGroupId,
      };
      const mediaClips = [
        ...(prepared.kind === "video"
          ? [
              {
                ...common,
                id: randomId("video_"),
                kind: "video" as const,
                muted: true,
                fit: "contain" as const,
                videoPlacement: {
                  ...PITCH_VIDEO_DEFAULT_PLACEMENT,
                  layer: currentSlide.mediaClips.filter((clip) => clip.kind === "video").length,
                },
              },
            ]
          : []),
        ...(prepared.hasAudio
          ? [
              {
                ...common,
                id: randomId("audio_"),
                kind: "audio" as const,
                muted: false,
              },
            ]
          : []),
      ];
      const nextDocument = documentRef.current
        ? updateSlide(documentRef.current, currentSlide.id, (slide) => ({
            ...slide,
            durationMs: Math.min(
              maximumDuration,
              Math.max(slide.durationMs, timelineStartMs + durationMs),
            ),
            mediaClips: [...slide.mediaClips, ...mediaClips],
            version: slide.version + 1,
            updatedAt: Date.now(),
          }))
        : undefined;
      if (!nextDocument) throw new Error("This slide is no longer available");
      documentRef.current = nextDocument;
      setDocumentState(nextDocument);
      setLocalMediaAssets((current) => [...current, asset]);
      markChanged("media.add", { slideId: currentSlide.id, assetId: asset.id });
      setMessage(
        `${prepared.kind === "video" ? "Video" : "Sound"} added${prepared.kind === "video" && prepared.hasAudio ? " with linked sound" : ""}. Safe on this device${serverSavingPaused || !navigator.onLine ? "; it will be secured when the server is available" : " and being secured now"}.`,
        { transient: true, tone: serverSavingPaused || !navigator.onLine ? "warning" : "success" },
      );
    } catch (error) {
      if (error instanceof PitchMediaNeedsTrimError) {
        setPendingMediaTrim({ file, sourceDurationMs: error.durationMs, kind: error.kind });
        setMessage("Choose the part of this media file to use.", { transient: true });
        return;
      }
      setMessage(
        error instanceof Error ? error.message : "Media could not be saved on this device",
        {
          tone: "error",
        },
      );
    } finally {
      setMediaProgress(undefined);
    }
  }

  async function placeImage(file: File) {
    if (!currentSlide) return;
    try {
      setMessage(`Making ${file.name} slide-ready…`);
      const imageFileSource = await preparePitchImageFile(file);
      const [size, dataURL] = await Promise.all([
        imageSize(imageFileSource),
        blobToDataUrl(imageFileSource),
      ]);
      const scale = Math.min(1, 720 / Math.max(1, size.width), 400 / Math.max(1, size.height));
      const width = Math.max(1, size.width * scale);
      const height = Math.max(1, size.height * scale);
      const fileId = randomId("image_") as FileId;
      const imageFile: BinaryFileData = {
        id: fileId,
        dataURL,
        mimeType: imageFileSource.type as BinaryFileData["mimeType"],
        created: Date.now(),
      };
      const { convertToExcalidrawElements } = await loadExcalidraw();
      const [image] = convertToExcalidrawElements(
        [
          {
            type: "image",
            x: (960 - width) / 2,
            y: (540 - height) / 2,
            width,
            height,
            fileId,
            customData: { pitchImport: "dropped-image" },
          },
        ],
        { regenerateIds: true },
      );
      const latestSlide = documentRef.current?.slides.find((slide) => slide.id === currentSlide.id);
      const nextElements = [...(latestSlide?.elements ?? currentSlide.elements), image];
      const nextFiles = { ...filesRef.current, [fileId]: imageFile };
      const nextDocument = documentRef.current
        ? updateSlide(documentRef.current, currentSlide.id, (slide) => ({
            ...slide,
            elements: nextElements,
            version: slide.version + 1,
            updatedAt: Date.now(),
          }))
        : undefined;
      if (!nextDocument) return;
      filesRef.current = nextFiles;
      documentRef.current = nextDocument;
      setFiles(nextFiles);
      setDocumentState(nextDocument);
      apiRef.current?.addFiles([imageFile]);
      apiRef.current?.updateScene({
        elements: toPitchStageScene(currentSlide.id, nextElements).elements,
      });
      markChanged("image.add", { slideId: currentSlide.id, fileId });
      setMessage("Image placed in the middle of the slide. Move it wherever you like.", {
        transient: true,
        tone: "success",
      });
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "That image could not be placed", {
        tone: "error",
      });
    }
  }

  async function placeInk(input: {
    name: string;
    strokes: PitchInkLayer["strokes"];
    board: PitchInkLayer["board"];
    blob: Blob;
  }) {
    if (!currentSlide) return;
    const layerId = randomId("ink_");
    const fileId = randomId("inkfile_") as FileId;
    const dataURL = await blobToDataUrl(input.blob);
    const file: BinaryFileData = {
      id: fileId,
      dataURL,
      mimeType: "image/png",
      created: Date.now(),
    };
    const { convertToExcalidrawElements } = await loadExcalidraw();
    const [image] = convertToExcalidrawElements(
      [
        {
          type: "image",
          x: 0,
          y: 0,
          width: 960,
          height: 540,
          fileId,
          customData: { pitchInkLayerId: layerId },
        },
      ],
      { regenerateIds: true },
    );
    const nextElements = [...currentSlide.elements, image];
    const layer: PitchInkLayer = {
      id: layerId,
      name: input.name,
      board: input.board,
      strokes: input.strokes,
      fileId,
      updatedAt: Date.now(),
    };
    setFiles((current) => ({ ...current, [fileId]: file }));
    setDocumentState((current) =>
      current
        ? updateSlide(current, currentSlide.id, (slide) => ({
            ...slide,
            elements: nextElements,
            inkLayers: [...(slide.inkLayers ?? []), layer],
            version: slide.version + 1,
            updatedAt: Date.now(),
          }))
        : current,
    );
    apiRef.current?.addFiles([file]);
    apiRef.current?.updateScene({
      elements: toPitchStageScene(currentSlide.id, nextElements).elements,
    });
    markChanged("ink.add", { slideId: currentSlide.id, layerId });
    setInkOpen(false);
  }

  async function importFile(file: File) {
    if (!file || !documentState) return;
    setImportOpen(false);
    setImporting(true);
    setMessage(`Reading ${file.name}…`);
    try {
      if (file.name.toLowerCase().endsWith(".mahdeck")) {
        if (file.size > PITCH_BACKUP_MAX_BYTES) {
          throw new Error("This deck backup is over 450 MB");
        }
        const { default: JSZip } = await import("jszip");
        const bundle = await JSZip.loadAsync(file);
        const manifestFile = bundle.file("manifest.json");
        if (!manifestFile) throw new Error("This deck backup has no manifest");
        if ((zipEntrySize(manifestFile) ?? 0) > 120 * 1024 * 1024) {
          throw new Error("This deck backup has too much embedded slide data");
        }
        const manifestText = await manifestFile.async("text");
        if (manifestText.length > 120 * 1024 * 1024) {
          throw new Error("This deck backup has too much embedded slide data");
        }
        const raw = JSON.parse(manifestText) as unknown;
        const backup =
          raw && typeof raw === "object" && !Array.isArray(raw)
            ? (raw as Record<string, unknown>)
            : null;
        if (backup?.format !== "mahdeck" || backup.formatVersion !== 1) {
          throw new Error("This deck backup format is not supported");
        }
        const source = backup?.document ?? raw;
        const parsed = parsePitchDocument(source, maximumSlides);
        if (!parsed.ok) throw new Error(parsed.error);
        const backupFiles = readBackupFiles(backup?.files);
        const bundledMedia: Array<{
          assetId: string;
          kind: "audio" | "video";
          file: File;
        }> = [];
        let bundledMediaBytes = 0;
        if (Array.isArray(backup?.media) && backup.media.length <= 100) {
          for (const candidate of backup.media) {
            if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) continue;
            const entry = candidate as Record<string, unknown>;
            if (
              typeof entry.assetId !== "string" ||
              (entry.kind !== "audio" && entry.kind !== "video") ||
              typeof entry.path !== "string" ||
              !/^media\/[A-Za-z0-9_.-]{1,180}$/.test(entry.path) ||
              typeof entry.fileName !== "string" ||
              (entry.kind === "video"
                ? entry.mimeType !== "video/mp4"
                : entry.mimeType !== "audio/mp4")
            ) {
              continue;
            }
            const mediaEntry = bundle.file(entry.path);
            if (!mediaEntry) continue;
            const maximumBytes =
              entry.kind === "video" ? PITCH_VIDEO_MAX_BYTES : PITCH_AUDIO_MAX_BYTES;
            if ((zipEntrySize(mediaEntry) ?? 0) > maximumBytes) continue;
            const bytes = await mediaEntry.async("arraybuffer");
            bundledMediaBytes += bytes.byteLength;
            if (bytes.byteLength > maximumBytes || bundledMediaBytes > PITCH_DECK_ASSET_MAX_BYTES) {
              continue;
            }
            bundledMedia.push({
              assetId: entry.assetId,
              kind: entry.kind,
              file: new File([bytes], entry.fileName, {
                type: entry.kind === "video" ? "video/mp4" : "audio/mp4",
              }),
            });
          }
        }
        const restored = rekeyBackup(parsed.document, backupFiles);
        setPendingImport({
          file,
          restored,
          restoredTitle: typeof backup?.title === "string" ? backup.title : undefined,
          bundledMedia,
          summary: {
            fileName: file.name,
            kind: "backup",
            importedSlides: restored.document.slides.filter((slide) => !slide.deletedAt).length,
            currentSlides: visibleSlides.length,
            maximumSlides,
          },
        });
        setMessage("");
        return;
      }

      if (file.size > PITCH_PRESENTATION_IMPORT_MAX_BYTES) {
        throw new Error("This presentation is over 30 MB. Export a smaller PPTX or PDF.");
      }

      const allImported = await importPresentation(file, maximumSlides);
      if (allImported.length === 0) throw new Error("That presentation contained no usable slides");
      setPendingImport({
        file,
        imported: allImported,
        summary: {
          fileName: file.name,
          kind: "presentation",
          importedSlides: allImported.length,
          currentSlides: visibleSlides.length,
          maximumSlides,
          embeddedMedia: allImported.reduce((count, slide) => count + slide.mediaFiles.length, 0),
        },
      });
      setMessage("");
    } catch (error) {
      setMessage(friendlyImportError(error, file.name), { tone: "error" });
    } finally {
      setImporting(false);
    }
  }

  async function confirmImport(mode: "append" | "replace") {
    if (!pendingImport || !documentState) return;
    setImporting(true);
    setPendingImport(undefined);
    try {
      if (pendingImport.restored) {
        rememberUndo("replacing the deck from a backup");
        const remappedAssets = new Map<string, string>();
        const localRestoredAssets: PitchAsset[] = [];
        for (const media of pendingImport.bundledMedia ?? []) {
          setMediaProgress({ name: `saving ${media.file.name} on this device`, progress: 1 });
          const asset = await cachePreparedMedia(media.file, media.kind, media.assetId);
          remappedAssets.set(media.assetId, asset.id);
          localRestoredAssets.push(asset);
        }
        const restoredDocument: PitchDocument = {
          ...pendingImport.restored.document,
          slides: pendingImport.restored.document.slides.map((slide) => ({
            ...slide,
            mediaClips: slide.mediaClips
              .filter((clip) => remappedAssets.has(clip.assetId))
              .map((clip) => ({ ...clip, assetId: remappedAssets.get(clip.assetId)! })),
          })),
        };
        documentRef.current = restoredDocument;
        setDocumentState(restoredDocument);
        setSceneEpoch((value) => value + 1);
        setActiveSlideId(restoredDocument.slides.find((slide) => !slide.deletedAt)?.id ?? "");
        setFiles(pendingImport.restored.files);
        setLocalMediaAssets((current) => mergeLocalMediaAssets(current, localRestoredAssets));
        if (pendingImport.restoredTitle) setTitle(pendingImport.restoredTitle);
        markChanged("deck.replace", { source: "native backup" });
        setMessage(
          isDemo
            ? "Native backup opened with its media for this tab. Download it again before closing if you want to keep your changes."
            : `Native backup restored. Its media is safe on this device${serverSavingPaused || !navigator.onLine ? " and will be secured when the server is available" : " and is being secured now"}.`,
          {
            transient: !isDemo && !serverSavingPaused && navigator.onLine,
            tone: isDemo || serverSavingPaused || !navigator.onLine ? "warning" : "success",
          },
        );
        return;
      }

      const allImported = pendingImport.imported ?? [];
      const imported =
        mode === "append"
          ? allImported.slice(0, Math.max(0, maximumSlides - visibleSlides.length))
          : allImported;
      if (imported.length === 0)
        throw new Error(`This deck already has all ${maximumSlides} slides`);
      const localImportedAssets: PitchAsset[] = [];
      const created: PitchSlide[] = [];
      let mediaImported = 0;
      let mediaSkipped = 0;
      for (const importedSlide of imported) {
        const mediaClips: PitchMediaClip[] = [];
        let durationMs = PITCH_SLIDE_DEFAULT_DURATION_MS;
        for (const mediaFile of importedSlide.mediaFiles) {
          try {
            setMediaProgress({ name: `preparing ${mediaFile.name}`, progress: 0 });
            const prepared = await preparePitchMedia(mediaFile, (progress) =>
              setMediaProgress({ name: `preparing ${mediaFile.name}`, progress }),
            );
            const needed = prepared.kind === "video" && prepared.hasAudio ? 2 : 1;
            if (mediaClips.length + needed > PITCH_MEDIA_CLIP_LIMIT) {
              mediaSkipped += 1;
              continue;
            }
            setMediaProgress({ name: `saving ${mediaFile.name} on this device`, progress: 1 });
            const asset = await cachePreparedMedia(prepared.file, prepared.kind);
            localImportedAssets.push(asset);
            const clipDurationMs = Math.min(prepared.durationMs, PITCH_SLIDE_DURATION_RANGE_MS.max);
            const linkedGroupId =
              prepared.kind === "video" && prepared.hasAudio ? randomId("link_") : undefined;
            const common = {
              assetId: asset.id,
              timelineStartMs: 0,
              sourceDurationMs: prepared.durationMs,
              sourceStartMs: 0,
              durationMs: clipDurationMs,
              volume: 0.85,
              muted: false,
              loop: false,
              locked: false,
              linkedGroupId,
            };
            if (prepared.kind === "video") {
              mediaClips.push({
                ...common,
                id: randomId("video_"),
                kind: "video",
                muted: true,
                fit: "contain",
                videoPlacement: {
                  ...PITCH_VIDEO_DEFAULT_PLACEMENT,
                  layer: mediaClips.filter((clip) => clip.kind === "video").length,
                },
              });
            }
            if (prepared.hasAudio) {
              mediaClips.push({ ...common, id: randomId("audio_"), kind: "audio" });
            }
            durationMs = Math.max(durationMs, clipDurationMs);
            mediaImported += 1;
          } catch {
            mediaSkipped += 1;
          }
        }
        created.push({
          id: randomId("s_"),
          name: importedSlide.name,
          version: 1,
          updatedAt: Date.now(),
          durationMs,
          elements: importedSlide.elements,
          assetIds: {},
          mediaClips,
        });
      }
      setMediaProgress(undefined);
      setLocalMediaAssets((current) => {
        return mergeLocalMediaAssets(current, localImportedAssets);
      });
      const importedFiles = imported.reduce(
        (all, slide) => ({ ...all, ...slide.files }),
        {} as BinaryFiles,
      );
      const nextDocument = {
        ...documentState,
        slides: mode === "replace" ? created : [...documentState.slides, ...created],
      };
      if (mode === "replace") rememberUndo("replacing all slides");
      setFiles((current) =>
        mode === "replace" ? importedFiles : { ...current, ...importedFiles },
      );
      setDocumentState(nextDocument);
      documentRef.current = nextDocument;
      setActiveSlideId(created[0].id);
      markChanged(mode === "replace" ? "deck.replace" : "slide.add", {
        source: "presentation import",
        slideCount: created.length,
      });
      setMessage(
        mode === "replace"
          ? `Replaced the current slides with ${created.length} imported slide${created.length === 1 ? "" : "s"}.`
          : created.length < allImported.length
            ? `Added ${created.length} slides; the deck limit is ${maximumSlides}.`
            : `Added ${created.length} slides. Text and pictures are movable.${mediaImported ? ` ${mediaImported} embedded media file${mediaImported === 1 ? "" : "s"} added to the timeline.` : ""}${mediaSkipped ? ` ${mediaSkipped} unsupported media file${mediaSkipped === 1 ? " was" : "s were"} skipped.` : ""}`,
        {
          transient: true,
          tone: mediaSkipped ? "warning" : "success",
        },
      );
    } catch (error) {
      setMessage(friendlyImportError(error, pendingImport.file.name), { tone: "error" });
    } finally {
      setImporting(false);
      setMediaProgress(undefined);
    }
  }

  function handleImportInput(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) void importFile(file);
  }

  async function handleDroppedFile(file: File, target: "stage" | "timeline" | "page") {
    setDragKind(undefined);
    const kind = dropFileKind(file);
    if (target !== "timeline" && kind === "image") {
      await placeImage(file);
      return;
    }
    if (kind === "audio" || kind === "video") {
      await attachMedia(file);
      return;
    }
    if (kind === "presentation" || kind === "backup") {
      await importFile(file);
      return;
    }
    if (kind === "image") {
      setMessage("Drop an image inside the 16:9 slide frame.", { transient: true });
      return;
    }
    setMessage(
      "We could not identify that file. Choose a .pptx, PDF, .mahdeck backup, image, video or sound file.",
      { tone: "warning" },
    );
  }

  async function handleDroppedFiles(
    files: FileList | readonly File[],
    target: "stage" | "timeline" | "page",
  ) {
    const selected = Array.from(files).slice(0, 20);
    const deckFiles = selected.filter((file) => {
      const kind = dropFileKind(file);
      return kind === "presentation" || kind === "backup";
    });
    if (deckFiles.length > 0) {
      if (selected.length > 1) {
        setMessage("Bring in one presentation or studio backup at a time.", { transient: true });
        return;
      }
      await handleDroppedFile(deckFiles[0], target);
      return;
    }
    for (const file of selected) await handleDroppedFile(file, target);
    if (selected.length < files.length) {
      setMessage("Added the first 20 files from that drop.", { transient: true });
    }
  }

  async function adoptRestoredDeck(remote: OwnedPitchDeck) {
    setDeck(remote);
    deckRef.current = remote;
    setServerState("active");
    setServerPurgeAfter(undefined);
    if (documentRef.current) {
      // The working copy on this device stays in charge; its journal syncs up next.
      setSyncState(revisionRef.current > lastSyncedRevision.current ? "local" : "saved");
      setSyncWake((value) => value + 1);
      return;
    }
    const remoteFiles = await loadPitchFiles(remote.assets).catch(() => ({}));
    setTitle(remote.title);
    titleRef.current = remote.title;
    documentRef.current = remote.document;
    setDocumentState(remote.document);
    setFiles(remoteFiles);
    filesRef.current = remoteFiles;
    setActiveSlideId(remote.document.slides.find((slide) => !slide.deletedAt)?.id ?? "");
    setSceneEpoch((value) => value + 1);
    setSyncState("saved");
    setPhase("ready");
  }

  /** Ask the server again what it holds, for when the first check could not run. */
  async function recheckServerState() {
    if (isDemo || restoring || !credential) return;
    setRestoring(true);
    setRestoreError("");
    try {
      const status = await readOwnedPitchStatusFn({
        data: { deckId, ownerToken: credential.token },
      });
      if (!status.ok) {
        setRestoreError(status.error);
        return;
      }
      setServerState(status.value.state);
      setServerPurgeAfter(status.value.purgeAfter);
      if (status.value.state === "active" && !deckRef.current) {
        const refreshed = await readOwnedPitchFn({
          data: { deckId, ownerToken: credential.token },
        });
        if (refreshed.ok) await adoptRestoredDeck(refreshed.value);
      }
    } catch {
      setRestoreError(
        navigator.onLine
          ? "Could not check the server copy. Try again."
          : "Reconnect to check the server copy.",
      );
    } finally {
      setRestoring(false);
    }
  }

  /** Bring this deck back out of Trash. The id, history and editing keys all survive. */
  async function restoreFromTrash() {
    if (isDemo || restoring || !credential) return;
    if (serverSavingPaused) {
      setRestoreError(operational.message);
      return;
    }
    setRestoring(true);
    setRestoreError("");
    try {
      const result = await restoreOwnedPitchFromTrashFn({
        data: { deckId, ownerToken: credential.token },
      });
      if (!result.ok) {
        setRestoreError(result.error);
        return;
      }
      await adoptRestoredDeck(result.value);
      setMessage("This pitch is out of the Trash. It is saving to the server again.", {
        transient: true,
        tone: "success",
      });
    } catch {
      setRestoreError(
        navigator.onLine
          ? "Could not restore this pitch. Try again."
          : "Reconnect to restore this pitch.",
      );
    } finally {
      setRestoring(false);
    }
  }

  /**
   * The server copy is gone for good, so rebuild it as a new pitch straight from
   * the working copy on this device. Slides, drawings and the images held here
   * come across; video and sound cannot, because those lived only on the server.
   */
  async function restoreToNewPitch(input: { ownerName: string; ownerEmail: string }) {
    if (isDemo || restoring) return;
    if (serverSavingPaused) {
      setRestoreError(operational.message);
      return;
    }
    if (!navigator.onLine) {
      setRestoreError("Connect once to rebuild this pitch on the server.");
      return;
    }
    setRestoring(true);
    setRestoreError("");
    try {
      flushCanvasState();
      const source = documentRef.current;
      if (!source) throw new Error("This deck is not ready to restore.");
      const rekeyed = rekeyBackup(source, filesRef.current);
      const droppedClips = source.slides.reduce(
        (count, slide) => count + (slide.deletedAt ? 0 : slide.mediaClips.length),
        0,
      );
      const document: PitchDocument = {
        ...rekeyed.document,
        slides: rekeyed.document.slides.map((slide) => ({ ...slide, mediaClips: [] })),
      };
      // Reuse one create request across retries so a repeated attempt cannot
      // leave two copies behind.
      restoreRequest.current ??= { id: randomId("c_"), ownerToken: randomId("k_") };
      const request = restoreRequest.current;
      const result = await createPitchFn({
        data: {
          createRequestId: request.id,
          ownerName: input.ownerName,
          ownerEmail: input.ownerEmail,
          ownerToken: request.ownerToken,
          title: titleRef.current,
          document,
        },
      });
      if (!result.ok) {
        setRestoreError(result.error);
        return;
      }
      const created = result.value.deck;
      await saveLocalPitchDraft({
        deckId: created.id,
        title: created.title,
        document,
        files: rekeyed.files,
        pendingSync: false,
        updatedAt: created.updatedAt,
        pendingOperations: [],
        nextSequence: 1,
      });
      await rememberPitchCredential({
        deckId: created.id,
        token: request.ownerToken,
        title: created.title,
        ownerName: created.ownerName,
        updatedAt: created.updatedAt,
      });
      await forgetPitchCredential(deckId).catch(() => undefined);
      await deleteLocalPitchDraft(deckId).catch(() => undefined);
      lastSyncedRevision.current = revisionRef.current;
      try {
        sessionStorage.setItem(
          PITCH_RESTORE_NOTE_KEY,
          JSON.stringify({
            text:
              droppedClips > 0
                ? `Rebuilt on the server as a new pitch. Its images are being secured. ${droppedClips} video or sound clip${droppedClips === 1 ? "" : "s"} could not come back, because the server copies were deleted with the old pitch.`
                : "Rebuilt on the server as a new pitch. Its images are being secured.",
            transient: droppedClips === 0,
          }),
        );
      } catch {
        // A blocked session store only costs the confirmation note.
      }
      await navigate({
        to: "/things/pitches/$deckId/edit",
        params: { deckId: created.id },
      });
    } catch (error) {
      setRestoreError(
        error instanceof Error && error.message
          ? error.message
          : "Could not rebuild this pitch. Try again.",
      );
    } finally {
      setRestoring(false);
    }
  }

  async function publish() {
    if (isDemo || !credential || !currentSlide || !documentState) return;
    if (serverSavingPaused) {
      setMessage(operational.message, { tone: "warning" });
      return;
    }
    if (!navigator.onLine) {
      setMessage("Reconnect before publishing. Your working copy is safe on this device.", {
        tone: "warning",
      });
      return;
    }
    const isRepublish = Boolean(deckRef.current?.publishedAt);
    const confirmed = await confirmAction({
      title: isRepublish ? "Publish a completely new edition?" : "Publish and seal this edition?",
      description: isRepublish
        ? "This will make the current working copy public as a new fixed edition. The previous sealed edition will stay unchanged. You can keep editing this private working copy afterwards, but published editions cannot be edited or unsealed."
        : "This will make the current working copy public as a fixed edition. You can keep editing the private working copy afterwards, but this published edition cannot be edited or unsealed.",
      eyebrow: "check before publishing",
      confirmLabel: isRepublish ? "publish new edition" : "publish and seal",
      cancelLabel: "keep editing",
    });
    if (!confirmed) return;
    flushCanvasState();
    const currentDocument = documentRef.current;
    const currentVisibleSlides = currentDocument?.slides.filter((slide) => !slide.deletedAt) ?? [];
    const currentHasUnsecuredMedia = currentVisibleSlides.some((slide) =>
      slide.elements.some(
        (element) =>
          element.type === "image" && Boolean(element.fileId) && !slide.assetIds[element.fileId!],
      ),
    );
    if (currentHasUnsecuredMedia) {
      return;
    }
    setMessage("Saving and sealing this edition…");
    if (!(await performSync())) {
      setMessage("A newer change is still saving. Publish again when the status says saved.", {
        tone: "warning",
      });
      return;
    }
    try {
      let thumbnailAssetId: string | undefined;
      const api = apiRef.current;
      const cover = currentVisibleSlides[0];
      if (api && cover) {
        const { exportToBlob } = await loadExcalidraw();
        const stage = pitchStageExport(cover.id, cover.elements);
        const thumbnail = await exportToBlob({
          ...stage,
          files,
          appState: {
            ...api.getAppState(),
            exportBackground: true,
            frameRendering: { enabled: true, clip: true, name: false, outline: false },
          },
          mimeType: "image/webp",
          maxWidthOrHeight: 960,
          exportPadding: 0,
        });
        thumbnailAssetId = (
          await uploadBlob(thumbnail, {
            kind: "thumbnail",
            fileName: `${safeName(title)}-cover.webp`,
          })
        ).id;
      }
      const result = await publishPitchFn({
        data: { deckId, ownerToken: credential.token, thumbnailAssetId },
      });
      if (!result.ok) throw new Error(result.error);
      setDeck(result.value);
      void queryClient.invalidateQueries({ queryKey: pitchWallQueryRoot });
      void queryClient.invalidateQueries({ queryKey: [...publishedPitchQueryRoot, deckId] });
      setMessage(
        `Published edition ${result.value.currentEditionNumber ?? 1}. It is sealed and remains addressable after later editions.`,
        { transient: true, tone: "success" },
      );
      setSyncState("saved");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not publish this pitch", {
        tone: "error",
      });
    }
  }

  async function loadVersionHistory() {
    if (!credential) return;
    setHistoryLoading(true);
    try {
      const result = await listPitchHistoryFn({
        data: { deckId, ownerToken: credential.token },
      });
      if (!result.ok) throw new Error(result.error);
      setHistoryItems(result.value);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not load version history", {
        tone: "error",
      });
    } finally {
      setHistoryLoading(false);
    }
  }

  async function selectVersionHistoryItem(item?: PitchVersionHistoryItem) {
    const request = historyPreviewRequest.current + 1;
    historyPreviewRequest.current = request;
    setSelectedHistoryId(item?.id);
    setHistoryPreview(undefined);
    setHistoryPreviewError("");
    if (!item || !credential) {
      setHistoryPreviewLoading(false);
      return;
    }
    setHistoryPreviewLoading(true);
    try {
      const result = await readPitchVersionFn({
        data: { deckId, ownerToken: credential.token, backupId: item.id },
      });
      if (!result.ok) throw new Error(result.error);
      if (historyPreviewRequest.current === request) setHistoryPreview(result.value);
    } catch (error) {
      if (historyPreviewRequest.current === request) {
        const nextMessage =
          error instanceof Error ? error.message : "Could not preview that version";
        setHistoryPreviewError(nextMessage);
        setMessage(nextMessage, { tone: "error" });
      }
    } finally {
      if (historyPreviewRequest.current === request) setHistoryPreviewLoading(false);
    }
  }

  async function restoreVersion(item: PitchVersionHistoryItem) {
    if (!credential) return;
    flushCanvasState();
    setRestoringHistoryId(item.id);
    setMessage("Saving the current version before restoring…");
    try {
      if (!(await performSync())) {
        throw new Error("The current version is still saving. Try the restore again in a moment.");
      }
      const result = await restorePitchVersionFn({
        data: { deckId, ownerToken: credential.token, backupId: item.id },
      });
      if (!result.ok) throw new Error(result.error);
      const restored = result.value;
      const restoredFiles = await loadPitchFiles(restored.assets).catch(() => ({}));
      const nextRevision = revisionRef.current + 1;
      revisionRef.current = nextRevision;
      lastSyncedRevision.current = nextRevision;
      documentRef.current = restored.document;
      deckRef.current = restored;
      filesRef.current = restoredFiles;
      titleRef.current = restored.title;
      setRevision(nextRevision);
      setLocalSavedRevision(nextRevision);
      setDocumentState(restored.document);
      setDeck(restored);
      setFiles(restoredFiles);
      setTitle(restored.title);
      setActiveSlideId(restored.document.slides.find((slide) => !slide.deletedAt)?.id ?? "");
      setSceneEpoch((value) => value + 1);
      setSyncState("saved");
      setSelectedHistoryId(undefined);
      setHistoryPreview(undefined);
      setHistoryPreviewError("");
      pendingOperations.current = [];
      await saveLocalPitchDraft({
        deckId,
        title: restored.title,
        document: restored.document,
        files: restoredFiles,
        pendingSync: false,
        updatedAt: restored.updatedAt,
        pendingOperations: [],
        nextSequence: nextCommandSequence.current,
      }).then(
        () => setLocalSaveFailed(false),
        () => setLocalSaveFailed(true),
      );
      setMessage(`Restored the version from ${new Date(item.createdAt).toLocaleString()}.`, {
        transient: true,
        tone: "success",
      });
      await loadVersionHistory();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not restore that version", {
        tone: "error",
      });
    } finally {
      setRestoringHistoryId(undefined);
    }
  }

  async function createMahdeckBlob(): Promise<Blob> {
    flushCanvasState();
    const currentDocument = documentRef.current;
    if (!currentDocument) throw new Error("This deck is not ready to export");
    const { default: JSZip } = await import("jszip");
    const zip = new JSZip();
    let availableAssets = assets;
    if (credential) {
      const refreshed = await readOwnedPitchFn({
        data: { deckId, ownerToken: credential.token },
      });
      if (refreshed.ok) {
        const byId = new Map(refreshed.value.assets.map((asset) => [asset.id, asset]));
        for (const asset of localMediaAssetsRef.current) byId.set(asset.id, asset);
        availableAssets = [...byId.values()];
      }
    }
    const referencedMedia = new Set(
      currentDocument.slides.flatMap((slide) => slide.mediaClips.map((clip) => clip.assetId)),
    );
    const media: Array<{
      assetId: string;
      kind: "audio" | "video";
      fileName: string;
      mimeType: string;
      path: string;
    }> = [];
    for (const assetId of referencedMedia) {
      const asset = availableAssets.find((candidate) => candidate.id === assetId);
      if (!asset?.url || (asset.kind !== "audio" && asset.kind !== "video")) {
        throw new Error("One media file is not ready for export");
      }
      const response = await fetchWithRetry(asset.url, undefined, {
        retries: 2,
        timeoutMs: PITCH_UPLOAD_TIMEOUT_MS,
      });
      if (!response.ok) throw new Error(`Could not download ${asset.fileName} for the backup`);
      const path = `media/${asset.id}.${asset.kind === "video" ? "mp4" : "m4a"}`;
      zip.file(path, await response.blob());
      media.push({
        assetId: asset.id,
        kind: asset.kind,
        fileName: asset.fileName,
        mimeType: asset.mimeType,
        path,
      });
    }
    zip.file(
      "manifest.json",
      JSON.stringify(
        {
          format: "mahdeck",
          formatVersion: 1,
          title: titleRef.current,
          document: currentDocument,
          files: filesRef.current,
          media,
        },
        null,
        2,
      ),
    );
    return zip.generateAsync({
      type: "blob",
      compression: "DEFLATE",
      compressionOptions: { level: 6 },
      mimeType: "application/vnd.milkandhenny.deck+zip",
    });
  }

  async function exportDeck() {
    download(await createMahdeckBlob(), `${safeName(titleRef.current)}.mahdeck`);
  }

  async function exportCurrentPng() {
    if (!currentSlide) return;
    const { exportToBlob } = await loadExcalidraw();
    const stage = pitchStageExport(currentSlide.id, currentSlide.elements);
    const blob = await exportToBlob({
      ...stage,
      files,
      appState: {
        ...apiRef.current?.getAppState(),
        frameRendering: { enabled: true, clip: true, name: false, outline: false },
      },
      mimeType: "image/png",
      maxWidthOrHeight: 2_400,
      exportPadding: 0,
    });
    download(blob, `${safeName(title)}-${safeName(currentSlide.name)}.png`);
  }

  async function exportCurrentSvg() {
    if (!currentSlide) return;
    const { exportToSvg } = await loadExcalidraw();
    const stage = pitchStageExport(currentSlide.id, currentSlide.elements);
    const svg = await exportToSvg({
      ...stage,
      files,
      appState: {
        ...apiRef.current?.getAppState(),
        frameRendering: { enabled: true, clip: true, name: false, outline: false },
      },
      exportPadding: 0,
    });
    download(
      new Blob([new XMLSerializer().serializeToString(svg)], { type: "image/svg+xml" }),
      `${safeName(title)}-${safeName(currentSlide.name)}.svg`,
    );
  }

  async function exportDeckZip() {
    flushCanvasState();
    const { default: JSZip } = await import("jszip");
    const { exportToBlob } = await loadExcalidraw();
    const zip = new JSZip();
    for (const [index, slide] of visibleSlides.entries()) {
      const stage = pitchStageExport(slide.id, slide.elements);
      const blob = await exportToBlob({
        ...stage,
        files,
        appState: {
          frameRendering: { enabled: true, clip: true, name: false, outline: false },
        },
        mimeType: "image/png",
        maxWidthOrHeight: 2_400,
        exportPadding: 0,
      });
      zip.file(`${String(index + 1).padStart(2, "0")}-${safeName(slide.name)}.png`, blob);
    }
    zip.file(`${safeName(title)}.mahdeck`, await createMahdeckBlob());
    download(await zip.generateAsync({ type: "blob" }), `${safeName(title)}.zip`);
  }

  async function runExport(exporter: () => Promise<void> | void) {
    try {
      await exporter();
      setExportOpen(false);
    } catch {
      setMessage("We could not create that download. Try again in a moment.", { tone: "error" });
    }
  }

  return {
    isDemo,
    deckId,
    operational,
    setOperational,
    serverSavingPaused,
    demoDocument,
    credential,
    setCredential,
    deck,
    setDeck,
    localMediaAssets,
    setLocalMediaAssets,
    documentState,
    setDocumentState,
    files,
    setFiles,
    title,
    setTitle,
    activeSlideId,
    setActiveSlideId,
    selectedMediaClipId,
    setSelectedMediaClipId,
    phase,
    setPhase,
    syncState,
    setSyncState,
    message,
    messageTone,
    setMessage,
    undoEntry,
    setUndoEntry,
    inkOpen,
    setInkOpen,
    previewOpen,
    setPreviewOpen,
    tourOpen,
    setTourOpen,
    historyOpen,
    setHistoryOpen,
    historyLoading,
    setHistoryLoading,
    historyItems,
    setHistoryItems,
    selectedHistoryId,
    setSelectedHistoryId,
    historyPreview,
    setHistoryPreview,
    historyPreviewLoading,
    setHistoryPreviewLoading,
    historyPreviewError,
    setHistoryPreviewError,
    restoringHistoryId,
    setRestoringHistoryId,
    serverState,
    serverPurgeAfter,
    hasCredential: Boolean(credential),
    restoring,
    restoreError,
    setRestoreError,
    restoreFromTrash,
    restoreToNewPitch,
    recheckServerState,
    railOpen,
    setRailOpen,
    railPinned,
    setRailPinned,
    importOpen,
    setImportOpen,
    exportOpen,
    setExportOpen,
    importing,
    setImporting,
    pendingImport,
    setPendingImport,
    dragKind,
    setDragKind,
    mediaProgress,
    setMediaProgress,
    pendingMediaTrim,
    setPendingMediaTrim,
    sceneEpoch,
    setSceneEpoch,
    revision,
    setRevision,
    localSavedRevision,
    setLocalSavedRevision,
    localSaveFailed,
    setLocalSaveFailed,
    localSaveWake,
    setLocalSaveWake,
    syncWake,
    setSyncWake,
    uploadWake,
    setUploadWake,
    updateState,
    apiRef,
    uploading,
    revisionRef,
    lastSyncedRevision,
    syncing,
    deviceIdRef,
    nextCommandSequence,
    pendingOperations,
    historyPreviewRequest,
    documentRef,
    deckRef,
    localMediaAssetsRef,
    filesRef,
    titleRef,
    toolbarRef,
    presentationInputRef,
    backupInputRef,
    reloadSafe,
    markChanged,
    performSync,
    currentSlide,
    visibleSlides,
    assets,
    mediaClock,
    hasUnsecuredMedia,
    unsecuredImageFileIds,
    unsecuredTimedMediaAssetIds,
    missingLocalImageFileIds,
    activeImageUploadId,
    activeMediaUploadId,
    imageUploadFailure,
    timedMediaUploadNeedsRetry,
    retryImageUploads,
    retryTimedMediaUploads,
    uploadBlob,
    onCanvasChange,
    flushCanvasState,
    addSlide,
    rememberUndo,
    undoLastAction,
    deleteSlide,
    attachMedia,
    placeImage,
    placeInk,
    importFile,
    confirmImport,
    handleImportInput,
    handleDroppedFile,
    handleDroppedFiles,
    publish,
    loadVersionHistory,
    selectVersionHistoryItem,
    restoreVersion,
    createMahdeckBlob,
    exportDeck,
    exportCurrentPng,
    exportCurrentSvg,
    exportDeckZip,
    runExport,
    actionDialog,
  };
}
