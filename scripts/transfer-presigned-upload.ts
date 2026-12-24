import fs from "node:fs";

import type { TransferPresignResult } from "../features/transfers/transfer-operations-service.server";
import type { TransferUploadFileInput } from "../features/transfers/upload-types";

type PresignedFile = Extract<TransferPresignResult, { status: "ready" }>["urls"][number];

export type LocalUploadFile = {
  /** Local path of the bytes stored under `file.name`. */
  source: string;
  /** Local path of the untouched original when `source` is a converted copy. */
  originalSource?: string;
  file: TransferUploadFileInput;
};

export async function putPresignedFile(
  { source, originalSource, file }: LocalUploadFile,
  destination: PresignedFile,
): Promise<TransferUploadFileInput> {
  const put = async (
    url: string,
    from: string,
    size: number,
    options: { contentType?: string; start?: number; end?: number } = {},
  ) => {
    const { contentType, start, end } = options;
    const response = await fetch(url, {
      method: "PUT",
      body:
        size === 0
          ? ""
          : (fs.createReadStream(
              from,
              start === undefined ? {} : { start, end },
            ) as unknown as BodyInit),
      headers: {
        "content-length": String(size),
        ...(contentType ? { "content-type": contentType } : {}),
      },
      duplex: "half",
    } as RequestInit & { duplex: "half" });
    if (!response.ok)
      throw new Error(`Object upload failed for ${file.name}: HTTP ${response.status}`);
    return response;
  };

  if (originalSource) {
    if (!destination.archivedOriginalUrl)
      throw new Error(`Missing original upload URL for ${file.name}`);
    await put(destination.archivedOriginalUrl, originalSource, file.originalSize ?? 0, {
      contentType: file.originalType,
    });
  }

  if (destination.multipart) {
    const parts: Array<{ partNumber: number; etag: string }> = [];
    for (const part of destination.multipart.parts) {
      const start = (part.partNumber - 1) * destination.multipart.partSize;
      const end = Math.min(file.size, start + destination.multipart.partSize) - 1;
      const response = await put(part.url, source, end - start + 1, { start, end });
      const etag = response.headers.get("etag");
      if (!etag)
        throw new Error(`Missing multipart ETag for ${file.name}, part ${part.partNumber}`);
      parts.push({ partNumber: part.partNumber, etag });
    }
    return { ...file, multipart: { uploadId: destination.multipart.uploadId, parts } };
  }
  if (!destination.primaryUrl) throw new Error(`Missing upload URL for ${file.name}`);
  await put(destination.primaryUrl, source, file.size, { contentType: destination.contentType });
  return file;
}

export async function uploadPresignedFiles(
  files: LocalUploadFile[],
  urls: PresignedFile[],
  uploadedNames: string[],
  onProgress?: (msg: string) => void,
): Promise<TransferUploadFileInput[]> {
  const uploaded = new Set(uploadedNames);
  const destinations = new Map(urls.map((url) => [url.name, url]));
  const finalized: TransferUploadFileInput[] = [];
  for (const local of files) {
    if (uploaded.has(local.file.name)) {
      finalized.push(local.file);
      continue;
    }
    const destination = destinations.get(local.file.name);
    if (!destination) throw new Error(`Missing signed upload target for ${local.file.name}`);
    onProgress?.(`Uploading ${local.file.name}...`);
    finalized.push(await putPresignedFile(local, destination));
    onProgress?.(`Uploaded ${local.file.name}`);
  }
  return finalized;
}
