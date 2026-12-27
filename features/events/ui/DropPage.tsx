"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { registerApplicationFileDrop } from "@/features/media/ApplicationFileDrop";
import { prepareBrowserImage } from "@/features/media/browser-image-prep.client";
import { collectDroppedFiles } from "@/features/media/collect-dropped-files.client";
import {
  uploadPresignedObject,
  uploadPresignedTarget,
  type PresignedMultipartUpload,
} from "@/lib/client/presigned-upload";
import { mapWithConcurrency } from "@/lib/shared/map-with-concurrency";

/**
 * Guest media drop.
 *
 * One big button on a phone: pick photos and videos, watch them go up, get
 * a link to the shared album. iPhone HEICs are converted in the browser
 * before upload (the transfer pipeline archives the original), so "it
 * doesn't work on my iPhone" never happens at a party.
 */

type ItemStatus = "preparing" | "uploading" | "retrying" | "done" | "failed";

type UploadItem = {
  id: number;
  label: string;
  status: ItemStatus;
  sourceFile: File;
  progress?: number;
  error?: string;
};

type FilePayload = {
  name: string;
  size: number;
  type?: string;
  originalName?: string;
  originalSize?: number;
  originalType?: string;
  convertedFrom?: "browser_image";
  multipart?: {
    uploadId: string;
    parts: Array<{ partNumber: number; etag: string }>;
  };
};

const UPLOAD_ATTEMPTS = 4;

function retryableStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

function retryDelay(attempt: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 350 * 2 ** attempt));
}

async function fetchWithRetry(url: string, init: RequestInit): Promise<Response> {
  let lastError: unknown;
  for (let attempt = 0; attempt < UPLOAD_ATTEMPTS; attempt += 1) {
    try {
      const response = await fetch(url, init);
      if (response.ok || !retryableStatus(response.status) || attempt === UPLOAD_ATTEMPTS - 1) {
        return response;
      }
    } catch (error) {
      lastError = error;
      if (attempt === UPLOAD_ATTEMPTS - 1) throw error;
    }
    await retryDelay(attempt);
  }
  throw lastError instanceof Error ? lastError : new Error("Upload request failed");
}

async function putFile(url: string, file: File, contentType: string): Promise<void> {
  const response = await uploadPresignedObject({
    url,
    body: file,
    contentType,
  });
  if (!response.ok) throw new Error(`Storage rejected ${file.name} (${response.status})`);
}

/** Something worth telling the guest in its own words. */
class UploadProblem extends Error {}

async function postDrop<T>(path: string, body: unknown): Promise<T> {
  const response = await fetchWithRetry(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new UploadProblem(data.error ?? "didn't send");
  return data;
}

/** Prepare, send and save one photo. It is only "up" once the album has it. */
async function sendOne(
  token: string,
  id: number,
  file: File,
  show: (patch: Partial<UploadItem>) => void,
  onAlbumCount: (count: number) => void,
): Promise<void> {
  const image = await prepareBrowserImage(file, {
    archiveOriginal: true,
    derivePreview: true,
    requireBrowserDecode: true,
  }).catch(() => {
    throw new UploadProblem("couldn't read this file");
  });
  const payload: FilePayload = {
    name: tagFilename(image.uploadName, id),
    size: image.uploadFile.size,
    type: image.uploadFile.type || undefined,
    originalName: image.originalFile ? tagFilename(image.originalFile.name, id) : undefined,
    originalSize: image.originalFile?.size,
    originalType: image.originalFile?.type || undefined,
    convertedFrom: image.convertedFrom,
  };
  show({ status: "uploading", progress: 0, error: undefined });
  const { urls } = await postDrop<{
    urls?: {
      name: string;
      contentType: string;
      primaryUrl?: string;
      multipart?: PresignedMultipartUpload;
      archivedOriginalUrl?: string;
    }[];
  }>("/api/drop/presign", { token, files: [payload] });
  const target = urls?.[0];
  if (!target) throw new Error("No upload slot");
  const completion = await uploadPresignedTarget(
    {
      url: target.primaryUrl,
      multipart: target.multipart,
      body: image.uploadFile,
      contentType: target.contentType,
    },
    {
      retries: UPLOAD_ATTEMPTS - 1,
      concurrency: 4,
      onAttempt: (attempt) => {
        if (attempt > 1) show({ status: "retrying" });
      },
      onProgress: (loaded, total) =>
        show({ progress: total > 0 ? Math.round((loaded / total) * 100) : 0 }),
    },
  );
  if (completion) payload.multipart = completion;
  if (image.originalFile) {
    if (!target.archivedOriginalUrl) throw new Error("No slot for the original");
    await putFile(
      target.archivedOriginalUrl,
      image.originalFile,
      image.originalFile.type || "application/octet-stream",
    );
  }
  const saved = await postDrop<{ transfer?: { fileCount: number } }>("/api/drop/finalize", {
    token,
    files: [payload],
  });
  if (saved.transfer) onAlbumCount(saved.transfer.fileCount);
}

/**
 * Every phone calls its photos IMG_xxxx; a per-file tag keeps two guests'
 * IMG_0001.jpg from colliding in the shared album.
 */
function tagFilename(name: string, id: number): string {
  const tag = `${Date.now().toString(36).slice(-4)}${id.toString(36)}`;
  return `${tag}-${name}`;
}

export function DropPage({
  token,
  eventTitle,
  initialFileCount,
  albumPath,
}: {
  token: string;
  eventTitle: string;
  initialFileCount: number;
  albumPath: string;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const nextIdRef = useRef(1);
  const [items, setItems] = useState<UploadItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [albumCount, setAlbumCount] = useState(initialFileCount);
  const [notice, setNotice] = useState<string | null>(null);

  const setItem = useCallback((id: number, patch: Partial<UploadItem>) => {
    setItems((current) => current.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  }, []);

  const upload = useCallback(
    async (picked: File[]) => {
      if (picked.length === 0 || busy) return;
      setBusy(true);
      setNotice(null);

      const batch = picked.map((file) => {
        const id = nextIdRef.current++;
        return { id, file };
      });
      setItems((current) => [
        ...current,
        ...batch.map(({ id, file }) => ({
          id,
          label: file.name,
          sourceFile: file,
          status: "preparing" as ItemStatus,
        })),
      ]);

      try {
        // Each one goes up and is saved by itself, so one bad photo never costs the others.
        const results = await mapWithConcurrency(batch, 2, async ({ id, file }) => {
          try {
            await sendOne(token, id, file, (patch) => setItem(id, patch), setAlbumCount);
            setItem(id, { status: "done", progress: 100 });
            return true;
          } catch (error) {
            setItem(id, {
              status: "failed",
              error: error instanceof UploadProblem ? error.message : "didn't send",
            });
            return false;
          }
        });
        const added = results.filter(Boolean).length;
        const missed = results.length - added;
        setNotice(
          missed === 0
            ? `${added} added. Thank you!`
            : added === 0
              ? "Nothing sent. Try again."
              : `${added} added, ${missed} didn't send.`,
        );
      } catch (error) {
        setNotice(error instanceof Error ? error.message : "Something went wrong — try again");
      } finally {
        setBusy(false);
      }
    },
    [busy, setItem, token],
  );

  const retryFailed = useCallback(() => {
    if (busy) return;
    const failed = items.filter((item) => item.status === "failed");
    if (failed.length === 0) return;
    setItems((current) => current.filter((item) => item.status !== "failed"));
    void upload(failed.map((item) => item.sourceFile));
  }, [busy, items, upload]);

  useEffect(
    () =>
      registerApplicationFileDrop(async (dataTransfer) => {
        const files = await collectDroppedFiles(dataTransfer);
        await upload(files);
      }),
    [upload],
  );

  useEffect(() => {
    const handlePaste = (event: ClipboardEvent) => {
      const files = Array.from(event.clipboardData?.files ?? []);
      if (files.length === 0) return;
      event.preventDefault();
      void upload(files);
    };
    document.addEventListener("paste", handlePaste);
    return () => document.removeEventListener("paste", handlePaste);
  }, [upload]);

  return (
    <div className="min-h-dvh bg-background">
      <main id="main" className="mx-auto max-w-md px-6 pb-16 pt-14">
        <p className="font-mono text-micro theme-muted tracking-widest uppercase">
          share your photos
        </p>
        <h1 className="mt-2 font-serif text-3xl text-foreground">{eventTitle}</h1>
        <p className="mt-3 font-mono text-xs theme-muted leading-relaxed">
          Everything you add lands in the shared album for everyone who was there.
        </p>

        <input
          ref={inputRef}
          type="file"
          multiple
          accept="image/*,video/*"
          className="hidden"
          onChange={(event) => {
            const picked = Array.from(event.target.files ?? []);
            event.target.value = "";
            void upload(picked);
          }}
        />

        <button
          type="button"
          disabled={busy}
          onClick={() => inputRef.current?.click()}
          className="mt-8 min-h-16 w-full rounded-2xl bg-foreground font-mono text-base text-background disabled:opacity-60"
        >
          {busy ? "uploading…" : items.length > 0 ? "add more" : "add photos & videos"}
        </button>
        <p className="mt-2 text-center font-mono text-micro theme-faint">
          you can also drop or paste files anywhere on this page
        </p>

        {/* The album is browsable before uploading anything — seeing what's
            already there is half the fun and most of the trust. */}
        <a
          href={albumPath}
          className="mt-3 flex min-h-12 w-full items-center justify-center rounded-2xl border theme-border-strong font-mono text-sm text-foreground"
        >
          {albumCount > 0
            ? `browse the album (${albumCount} so far) →`
            : "peek at the album (empty so far) →"}
        </a>

        {notice && (
          <p aria-live="polite" className="mt-3 text-center font-mono text-xs text-foreground">
            {notice}
          </p>
        )}

        {items.some((item) => item.status === "failed") && !busy ? (
          <button
            type="button"
            onClick={retryFailed}
            className="mt-3 min-h-12 w-full rounded-2xl border theme-border-strong font-mono text-sm text-foreground"
          >
            retry failed uploads
          </button>
        ) : null}

        {items.length > 0 && (
          <ul className="mt-6 divide-y theme-border border-y theme-border">
            {items.map((item) => (
              <li
                key={item.id}
                className="flex items-center justify-between gap-3 py-2 font-mono text-xs"
              >
                <span className="truncate theme-muted">{item.label}</span>
                <span className="shrink-0">
                  {item.status === "done" && (
                    <span className="text-[var(--things-green)]">up ✓</span>
                  )}
                  {item.status === "failed" && (
                    <span className="text-[var(--things-country-outside)]">
                      {item.error ?? "failed"}
                    </span>
                  )}
                  {(item.status === "preparing" || item.status === "uploading") && (
                    <span className="theme-muted">
                      {item.status === "preparing"
                        ? "preparing…"
                        : `uploading${item.progress ? ` · ${item.progress}%` : "…"}`}
                    </span>
                  )}
                  {item.status === "retrying" && (
                    <span className="theme-muted">
                      retrying{item.progress ? ` · ${item.progress}%` : "…"}
                    </span>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}

        <p className="mt-10 text-center font-mono text-micro theme-faint leading-relaxed">
          Uploads are shared with the organiser and other guests. Videos may take a moment to appear
          while previews are made.
        </p>
      </main>
    </div>
  );
}
