import {
  r2ObjectStorageProvider,
  withObjectStorageProvider,
} from "@/lib/platform/object-storage-provider-context.server";
import type { StorageScope } from "@/lib/platform/r2.server";

/** Public and private object storage held in memory, for workflows that move files between them. */
export function createObjectBuckets(initial: Partial<Record<StorageScope, string[]>> = {}) {
  const buckets = {
    public: new Set(initial.public),
    private: new Set(initial.private),
  };
  const provider = {
    ...r2ObjectStorageProvider,
    isConfigured: () => true,
    listObjects: async (prefix: string, { scope }: { scope: StorageScope }) =>
      [...buckets[scope]]
        .filter((key) => key.startsWith(prefix))
        .map((key) => ({ key, size: 1, lastModified: new Date() })),
    copyObject: async (
      source: string,
      destination: string,
      scopes: { sourceScope: StorageScope; destinationScope: StorageScope },
    ) => {
      if (!buckets[scopes.sourceScope].has(source)) throw new Error(`Missing ${source}`);
      buckets[scopes.destinationScope].add(destination);
    },
    deleteObjects: async (keys: string[], { scope }: { scope: StorageScope }) => {
      for (const key of keys) buckets[scope].delete(key);
      return keys.length;
    },
  };
  return {
    provider,
    keys: (scope: StorageScope) => [...buckets[scope]].sort(),
    run: <T>(use: () => Promise<T>) => withObjectStorageProvider(provider, use),
  };
}
