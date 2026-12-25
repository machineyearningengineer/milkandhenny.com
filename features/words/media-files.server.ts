import { copyObject, deleteObjects } from "@/lib/platform/object-storage-provider-context.server";
import { currentOperationSignal, withTimeLimit } from "@/lib/platform/operation-context.server";
import type { StorageScope } from "@/lib/platform/r2.server";

/** Room for one 100 MB file. A call that never answers must not hold the word's lock for good. */
const STORAGE_CALL_LIMIT_MS = 60_000;
const MOVE_LIMIT_MS = 120_000;

export function wordStorageCall<T>(run: () => Promise<T>): Promise<T> {
  return withTimeLimit(STORAGE_CALL_LIMIT_MS, run);
}

/** Moves each file on its own, so one failure leaves only that file for the next run. */
export async function moveWordFiles(
  keys: readonly string[],
  scopes: { sourceScope: StorageScope; destinationScope: StorageScope },
  needsCopy: (key: string) => boolean,
): Promise<void> {
  const stopAt = Date.now() + MOVE_LIMIT_MS;
  const failures: unknown[] = [];
  for (const key of keys) {
    try {
      if (Date.now() > stopAt) throw new Error("Ran out of time moving word media");
      if (needsCopy(key)) await wordStorageCall(() => copyObject(key, key, scopes));
      await wordStorageCall(() => deleteObjects([key], { scope: scopes.sourceScope }));
    } catch (error) {
      currentOperationSignal()?.throwIfAborted();
      failures.push(error);
    }
  }
  if (failures.length > 0) throw failures[0];
}
