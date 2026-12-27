import { log } from "@/lib/platform/logger.server";
import {
  deleteObjects,
  isConfigured,
  listObjects,
} from "@/lib/platform/object-storage-provider-context.server";
import { currentOperationSignal, withTimeLimit } from "@/lib/platform/operation-context.server";
import type { StorageScope } from "@/lib/platform/r2.server";
import type { NoteMeta } from "@/features/words/content-types";
import {
  listAllWords,
  storageScopeForVisibility,
  withLockedWord,
} from "@/features/words/store.server";
import { moveWordFiles, wordStorageCall } from "./media-files.server";
import { runWordMediaReconcileBatch } from "./media-reconcile.server";

type FolderAggregate = {
  scope: StorageScope;
  slug: string;
  objectCount: number;
  totalBytes: number;
  latestModifiedAt: string | null;
};

type WordMediaOrphanFolder = {
  scope: StorageScope;
  slug: string;
  objectCount: number;
  totalBytes: number;
  latestModifiedAt: string | null;
};

type WordMediaOrphanSummary = {
  r2Configured: boolean;
  scannedFolders: number;
  linkedWords: number;
  orphanFolders: number;
  orphanObjects: number;
  orphanBytes: number;
  orphans: WordMediaOrphanFolder[];
};

type WordMediaOrphanCleanupResult = {
  r2Configured: boolean;
  scannedFolders: number;
  linkedWords: number;
  orphanFolders: number;
  targetFolders: number;
  deletedFolders: number;
  deletedObjects: number;
  deletedBytes: number;
  staleIncomingCandidates: number;
  deletedIncomingObjects: number;
  deletedIncomingBytes: number;
  cleanedAt: string;
};

const STALE_INCOMING_MIN_AGE_MS = 24 * 60 * 60 * 1000;

function toIsoOrNull(value: Date | undefined): string | null {
  if (!value) return null;
  const ts = value.getTime();
  if (!Number.isFinite(ts)) return null;
  return new Date(ts).toISOString();
}

function compareLatest(a: string | null, b: string | null): number {
  const aTs = a ? new Date(a).getTime() : 0;
  const bTs = b ? new Date(b).getTime() : 0;
  return bTs - aTs;
}

/** Clean-up finishes waiting moves first, but leaves time for its own work. */
const WAITING_MOVES_LIMIT_MS = 3 * 60_000;

async function listWordsBySlug(): Promise<Map<string, NoteMeta>> {
  const words = await listAllWords({ includeNonPublic: true });
  return new Map(words.map((word) => [word.slug, word]));
}

/** Media still waiting to follow a visibility change is in the old scope, not orphaned. */
function isOrphanFolder(scope: StorageScope, word: NoteMeta | null | undefined): boolean {
  if (!word) return true;
  return !word.mediaScopeDirty && storageScopeForVisibility(word.visibility) !== scope;
}

function totalSize(objects: readonly { size: number }[]): number {
  return objects.reduce((sum, object) => sum + object.size, 0);
}

/** The word may have changed since the scan, so decide again under its lock. */
async function deleteOrphanFolder({ scope, slug }: FolderAggregate) {
  return withLockedWord(slug, async (word) => {
    if (!isOrphanFolder(scope, word)) return { objects: 0, bytes: 0 };
    const prefix = `words/media/${slug}/`;
    let objects = await wordStorageCall(() => listObjects(prefix, { scope }));
    if (word) {
      const wordScope = storageScopeForVisibility(word.visibility);
      const kept = new Set(
        (await wordStorageCall(() => listObjects(prefix, { scope: wordScope }))).map(
          (object) => object.key,
        ),
      );
      if (wordScope === "private") {
        await moveWordFiles(
          objects.map((object) => object.key),
          { sourceScope: scope, destinationScope: wordScope },
          (key) => !kept.has(key),
        );
        return { objects: objects.length, bytes: totalSize(objects) };
      }
      // Keep a file until the word has another copy of it.
      objects = objects.filter((object) => kept.has(object.key));
    }
    const keys = objects.map((object) => object.key);
    return {
      objects: await wordStorageCall(() => deleteObjects(keys, { scope })),
      bytes: totalSize(objects),
    };
  });
}

async function collectWordMediaFolders(): Promise<FolderAggregate[]> {
  const scopedObjects = await Promise.all(
    (["public", "private"] as const).map(async (scope) => ({
      scope,
      objects: await listObjects("words/media/", { scope }),
    })),
  );
  const bySlug = new Map<string, FolderAggregate>();

  for (const { scope, objects } of scopedObjects) {
    for (const object of objects) {
      const parts = object.key.split("/");
      if (parts.length < 4) continue;
      if (parts[0] !== "words" || parts[1] !== "media") continue;

      const slug = parts[2]?.trim();
      if (!slug) continue;

      const aggregateKey = `${scope}:${slug}`;
      const existing = bySlug.get(aggregateKey);
      if (!existing) {
        bySlug.set(aggregateKey, {
          scope,
          slug,
          objectCount: 1,
          totalBytes: object.size,
          latestModifiedAt: toIsoOrNull(object.lastModified),
        });
        continue;
      }

      existing.objectCount += 1;
      existing.totalBytes += object.size;

      const currentLatest = existing.latestModifiedAt;
      const candidate = toIsoOrNull(object.lastModified);
      if (
        !currentLatest ||
        (candidate && new Date(candidate).getTime() > new Date(currentLatest).getTime())
      ) {
        existing.latestModifiedAt = candidate;
      }
    }
  }

  return [...bySlug.values()].sort(
    (a, b) =>
      b.objectCount - a.objectCount || compareLatest(a.latestModifiedAt, b.latestModifiedAt),
  );
}

async function scanOrphanWordMediaFolders(options?: {
  limit?: number;
}): Promise<WordMediaOrphanSummary> {
  if (!isConfigured()) {
    return {
      r2Configured: false,
      scannedFolders: 0,
      linkedWords: 0,
      orphanFolders: 0,
      orphanObjects: 0,
      orphanBytes: 0,
      orphans: [],
    };
  }

  const [words, folders] = await Promise.all([listWordsBySlug(), collectWordMediaFolders()]);

  const orphanFolders = folders.filter((folder) =>
    isOrphanFolder(folder.scope, words.get(folder.slug)),
  );
  const orphanObjects = orphanFolders.reduce((sum, folder) => sum + folder.objectCount, 0);
  const orphanBytes = orphanFolders.reduce((sum, folder) => sum + folder.totalBytes, 0);
  const limit = Math.max(1, Math.min(options?.limit ?? 50, 500));

  return {
    r2Configured: true,
    scannedFolders: folders.length,
    linkedWords: words.size,
    orphanFolders: orphanFolders.length,
    orphanObjects,
    orphanBytes,
    orphans: orphanFolders.slice(0, limit).map((folder) => ({
      scope: folder.scope,
      slug: folder.slug,
      objectCount: folder.objectCount,
      totalBytes: folder.totalBytes,
      latestModifiedAt: folder.latestModifiedAt,
    })),
  };
}

async function cleanupOrphanWordMediaFolders(): Promise<WordMediaOrphanCleanupResult> {
  if (!isConfigured()) {
    return {
      r2Configured: false,
      scannedFolders: 0,
      linkedWords: 0,
      orphanFolders: 0,
      targetFolders: 0,
      deletedFolders: 0,
      deletedObjects: 0,
      deletedBytes: 0,
      staleIncomingCandidates: 0,
      deletedIncomingObjects: 0,
      deletedIncomingBytes: 0,
      cleanedAt: new Date().toISOString(),
    };
  }

  const failures: unknown[] = [];
  if (process.env.WORD_STORE === "postgres") {
    try {
      await withTimeLimit(WAITING_MOVES_LIMIT_MS, () => runWordMediaReconcileBatch(100));
    } catch (error) {
      currentOperationSignal()?.throwIfAborted();
      failures.push(error);
    }
  }

  const [words, folders] = await Promise.all([listWordsBySlug(), collectWordMediaFolders()]);

  const orphanFolders = folders.filter((folder) =>
    isOrphanFolder(folder.scope, words.get(folder.slug)),
  );
  let deletedFolders = 0;
  let deletedObjects = 0;
  let deletedBytes = 0;
  let staleIncomingCandidates = 0;
  let deletedIncomingObjects = 0;
  let deletedIncomingBytes = 0;

  for (const folder of orphanFolders) {
    try {
      const deleted = await deleteOrphanFolder(folder);
      if (deleted.objects === 0) continue;
      deletedObjects += deleted.objects;
      deletedBytes += deleted.bytes;
      deletedFolders += 1;
    } catch (error) {
      currentOperationSignal()?.throwIfAborted();
      log.error("words.media", "Orphan folder cleanup failed", { slug: folder.slug }, error);
      failures.push(error);
    }
  }

  const nowMs = Date.now();
  const staleIncomingObjects = (await listObjects("incoming/words/", { scope: "private" })).filter(
    (obj) => !!obj.lastModified && nowMs - obj.lastModified.getTime() >= STALE_INCOMING_MIN_AGE_MS,
  );

  staleIncomingCandidates = staleIncomingObjects.length;
  if (staleIncomingCandidates > 0) {
    const incomingKeys = staleIncomingObjects.map((obj) => obj.key);
    deletedIncomingObjects = await deleteObjects(incomingKeys, { scope: "private" });
    deletedIncomingBytes = staleIncomingObjects.reduce((sum, obj) => sum + obj.size, 0);
  }

  // One failure must not hold up the rest, but the run still reports it.
  if (failures.length > 0) throw failures[0];

  return {
    r2Configured: true,
    scannedFolders: folders.length,
    linkedWords: words.size,
    orphanFolders: orphanFolders.length,
    targetFolders: orphanFolders.length,
    deletedFolders,
    deletedObjects,
    deletedBytes,
    staleIncomingCandidates,
    deletedIncomingObjects,
    deletedIncomingBytes,
    cleanedAt: new Date().toISOString(),
  };
}

export { scanOrphanWordMediaFolders, cleanupOrphanWordMediaFolders };

export type { WordMediaOrphanFolder, WordMediaOrphanSummary, WordMediaOrphanCleanupResult };
