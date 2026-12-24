/**
 * Transfer uploads through the deployed site.
 *
 * The CLI uses the same presign, resume, and finalize routes as the upload page, so it needs an
 * admin login but no database or storage credentials. File bytes go straight to object storage.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { getMimeType, resolveImageProcessingSource } from "../features/media/processing.server";
import type { TransferUploadFileInput } from "../features/transfers/upload-types";
import {
  resolveTransferUploadIds,
  type TransferProcessingCounts,
} from "../features/transfers/media-state";
import type { TransferPresignResult } from "../features/transfers/transfer-operations-service.server";
import { AdminApiError, type AdminHttpMethod } from "./admin-control";
import { uploadPresignedFiles, type LocalUploadFile } from "./transfer-presigned-upload";

const CHECKPOINT_FILE = ".mah-transfer-upload.checkpoint.json";
const HEIF_FILE = /\.(heic|heif|hif)$/i;

export type TransferRequest = (
  method: AdminHttpMethod,
  path: string,
  body?: unknown,
) => Promise<unknown>;

export type RemoteTransferResult = {
  shareUrl: string;
  adminUrl: string;
  transfer: { id: string; title: string; fileCount: number; expiresAt: string };
  totalSize: number;
  addedCount?: number;
  fileCounts: { images: number; videos: number; gifs: number; audio: number; other: number };
  processingCounts: TransferProcessingCounts;
};

type PresignedFiles = Extract<TransferPresignResult, { status: "ready" }>["urls"];

type Checkpoint = {
  version: 3;
  baseUrl: string;
  transferId: string;
  /** Private owner credential: the file is written 0600 and removed on success. */
  deleteToken: string;
  expires: string | null;
  expiresSeconds: number;
  sources: SourceFile[];
};

type SourceFile = { name: string; size: number; mtimeMs: number };

type UploadOptions = {
  request: TransferRequest;
  dir: string;
  onProgress?: (message: string) => void;
};

function resolveSourceDir(dir: string): string {
  return path.resolve(dir.replace(/^~(?=$|\/)/, os.homedir()));
}

function listSourceFiles(dir: string, onProgress?: (message: string) => void): SourceFile[] {
  if (!fs.existsSync(dir)) throw new Error(`Directory not found: ${dir}`);
  const entries = fs
    .readdirSync(dir)
    .filter((name) => !name.startsWith("."))
    .toSorted()
    .map((name) => ({ name, stat: fs.statSync(path.join(dir, name)) }));
  const folders = entries.filter(({ stat }) => stat.isDirectory()).map(({ name }) => name);
  if (folders.length > 0)
    onProgress?.(`Skipping subfolders (zip them to include them): ${folders.join(", ")}`);
  const files = entries.filter(({ stat }) => stat.isFile());
  if (files.length === 0) throw new Error(`No files found in ${dir}`);
  return files.map(({ name, stat }) => ({ name, size: stat.size, mtimeMs: stat.mtimeMs }));
}

/** Match the upload page: HEIC gets a viewable JPEG and keeps its original alongside. */
async function prepareFiles(
  dir: string,
  sources: SourceFile[],
  temporaryDir: string,
  onProgress?: (message: string) => void,
): Promise<LocalUploadFile[]> {
  const prepared: LocalUploadFile[] = [];
  for (const { name, size } of sources) {
    const source = path.join(dir, name);
    if (!HEIF_FILE.test(name)) {
      prepared.push({ source, file: { name, size } });
      continue;
    }
    onProgress?.(`Converting ${name}...`);
    const extension = path.extname(name);
    const { buffer } = await resolveImageProcessingSource(fs.readFileSync(source), extension);
    const convertedName = `${name.slice(0, -extension.length)}-${extension.slice(1).toLowerCase()}.jpg`;
    const converted = path.join(temporaryDir, convertedName);
    fs.writeFileSync(converted, buffer, { mode: 0o600 });
    prepared.push({
      source: converted,
      originalSource: source,
      file: {
        name: convertedName,
        size: buffer.byteLength,
        originalName: name,
        originalSize: size,
        originalType: getMimeType(name),
        convertedFrom: "browser_image",
      },
    });
  }
  return prepared;
}

async function withPreparedFiles<T>(
  options: UploadOptions,
  use: (dir: string, sources: SourceFile[], files: LocalUploadFile[]) => Promise<T>,
): Promise<T> {
  const dir = resolveSourceDir(options.dir);
  const sources = listSourceFiles(dir, options.onProgress);
  const temporaryDir = fs.mkdtempSync(path.join(os.tmpdir(), "mah-transfer-"));
  try {
    const files = await prepareFiles(dir, sources, temporaryDir, options.onProgress);
    return await use(dir, sources, files);
  } finally {
    fs.rmSync(temporaryDir, { recursive: true, force: true });
  }
}

function readCheckpoint(file: string): Checkpoint | null {
  if (!fs.existsSync(file)) return null;
  let value: Partial<Checkpoint> | null = null;
  try {
    value = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<Checkpoint> | null;
  } catch {
    // Reported below with the other unreadable shapes.
  }
  if (
    value?.version !== 3 ||
    typeof value.baseUrl !== "string" ||
    typeof value.transferId !== "string" ||
    typeof value.deleteToken !== "string" ||
    typeof value.expiresSeconds !== "number" ||
    !Array.isArray(value.sources)
  )
    throw new Error(`Unreadable upload checkpoint: ${file}. Delete it to start a new transfer.`);
  return value as Checkpoint;
}

function writeCheckpoint(file: string, checkpoint: Checkpoint): void {
  const temporary = `${file}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(checkpoint, null, 2), { mode: 0o600 });
  fs.renameSync(temporary, file);
}

function reservationGone(error: unknown): boolean {
  return error instanceof AdminApiError && [403, 409, 410].includes(error.status);
}

export async function uploadTransfer(
  options: UploadOptions & { baseUrl: string; title: string; expires?: string },
): Promise<RemoteTransferResult> {
  const { request, baseUrl, title, onProgress } = options;
  const expires = options.expires ?? null;
  return withPreparedFiles(options, async (dir, sources, files) => {
    // The resume route compares the full file list, including the IDs the server derives.
    const inputs = resolveTransferUploadIds<TransferUploadFileInput>(files.map(({ file }) => file));
    const checkpointFile = path.join(dir, CHECKPOINT_FILE);

    const finish = async (
      checkpoint: Checkpoint,
      urls: PresignedFiles,
      uploadedNames: string[] = [],
    ) => {
      const uploaded = await uploadPresignedFiles(files, urls, uploadedNames, onProgress);
      const completed = new Map(uploaded.map((file) => [file.name, file]));
      const result = (await request("POST", "/api/upload/transfer/finalize", {
        transferId: checkpoint.transferId,
        deleteToken: checkpoint.deleteToken,
        title,
        expiresSeconds: checkpoint.expiresSeconds,
        files: inputs.map((file) => ({ ...file, ...completed.get(file.name) })),
      })) as RemoteTransferResult;
      fs.rmSync(checkpointFile, { force: true });
      return result;
    };

    const prior = readCheckpoint(checkpointFile);
    if (prior && prior.baseUrl !== baseUrl)
      throw new Error(
        `This folder has an unfinished upload to ${prior.baseUrl}. Finish it there, or delete ${checkpointFile}.`,
      );
    if (prior) {
      const unchanged =
        prior.expires === expires && JSON.stringify(prior.sources) === JSON.stringify(sources);
      const credentials = { transferId: prior.transferId, deleteToken: prior.deleteToken };
      if (unchanged) {
        try {
          const resumed = (await request("POST", "/api/upload/transfer/resume", {
            ...credentials,
            files: inputs,
          })) as { urls: PresignedFiles; uploadedNames: string[] };
          onProgress?.(
            `Resuming: ${resumed.uploadedNames.length}/${files.length} files already uploaded.`,
          );
          return await finish(prior, resumed.urls, resumed.uploadedNames);
        } catch (error) {
          if (!reservationGone(error)) throw error;
        }
        try {
          // A finished upload whose response was lost has no reservation left to resume.
          return await finish(
            prior,
            [],
            files.map(({ file }) => file.name),
          );
        } catch (error) {
          if (!reservationGone(error)) throw error;
          onProgress?.("The interrupted upload has expired. Starting a new transfer.");
        }
      } else {
        const abandoned = (await request("POST", "/api/upload/transfer/abandon", credentials)) as {
          status: string;
        };
        onProgress?.(
          abandoned.status === "missing"
            ? `The files or expiry changed. Starting a new transfer; check whether ${prior.transferId} is already live.`
            : "The files or expiry changed. Discarded the interrupted upload and starting again.",
        );
      }
      fs.rmSync(checkpointFile, { force: true });
    }

    const presigned = (await request("POST", "/api/upload/transfer/presign", {
      title,
      ...(expires ? { expires } : {}),
      files: inputs,
    })) as {
      transferId: string;
      deleteToken: string;
      expiresSeconds: number;
      urls: PresignedFiles;
    };
    const checkpoint: Checkpoint = {
      version: 3,
      baseUrl,
      transferId: presigned.transferId,
      deleteToken: presigned.deleteToken,
      expires,
      expiresSeconds: presigned.expiresSeconds,
      sources,
    };
    writeCheckpoint(checkpointFile, checkpoint);
    return finish(checkpoint, presigned.urls);
  });
}

/** Appends need no checkpoint: presigning the same files again reuses their reservation. */
export async function appendTransfer(
  options: UploadOptions & { id: string },
): Promise<RemoteTransferResult> {
  const { request, id, onProgress } = options;
  return withPreparedFiles(options, async (_dir, _sources, files) => {
    const presigned = (await request("POST", "/api/upload/transfer/append/presign", {
      transferId: id,
      files: files.map(({ file }) => file),
    })) as { urls: PresignedFiles };
    const uploaded = await uploadPresignedFiles(files, presigned.urls, [], onProgress);
    return (await request("POST", "/api/upload/transfer/append/finalize", {
      transferId: id,
      files: uploaded,
    })) as RemoteTransferResult;
  });
}
