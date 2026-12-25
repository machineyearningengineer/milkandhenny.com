import {
  copyObject,
  deleteObjects,
  listObjects,
} from "@/lib/platform/object-storage-provider-context.server";
import { log } from "@/lib/platform/logger.server";
import { currentOperationSignal } from "@/lib/platform/operation-context.server";
import { query, transaction, whileConnected } from "@/lib/platform/postgres.server";
import type { StorageScope } from "@/lib/platform/r2.server";
import { moveWordFiles, wordStorageCall } from "./media-files.server";

type DirtyWord = {
  slug: string;
  visibility: "public" | "unlisted" | "private";
  media_source_scope: StorageScope | null;
};

/** Reconcile from the scope that owned media before the visibility change. The DB flag
 * survives a process crash, and the word lock prevents a later edit racing the R2 move. */
export async function runWordMediaReconcileBatch(limit = 10, slug?: string): Promise<number> {
  // Random order, so words that keep failing cannot fill every batch.
  const candidates = await query<{ slug: string }>(
    `select slug from words where media_scope_dirty and ($1::text is null or slug=$1)
       order by random() limit $2`,
    [slug ?? null, limit],
  );
  let completed = 0;
  const failures: unknown[] = [];
  for (const candidate of candidates) {
    try {
      await transaction(async (client) => {
        await client.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [
          `word:${candidate.slug}`,
        ]);
        const row = await client.query<DirtyWord>(
          `select slug, visibility, media_source_scope from words
             where slug=$1 and media_scope_dirty for update`,
          [candidate.slug],
        );
        const word = row.rows[0];
        if (!word) return;
        const destinationScope: StorageScope = word.visibility === "private" ? "private" : "public";
        const otherScope: StorageScope = destinationScope === "private" ? "public" : "private";
        const prefix = `words/media/${word.slug}/`;
        await whileConnected(client, async () => {
          const [destination, other] = await wordStorageCall(() =>
            Promise.all([
              listObjects(prefix, { scope: destinationScope }),
              listObjects(prefix, { scope: otherScope }),
            ]),
          );
          const existing = new Set(destination.map((object) => object.key));
          const keys = other.map((object) => object.key);
          const scopes = { sourceScope: otherScope, destinationScope };
          const needsCopy = (key: string) =>
            word.media_source_scope === otherScope || !existing.has(key);
          if (destinationScope === "private") return moveWordFiles(keys, scopes, needsCopy);
          // A word being published keeps its files together until every one is ready.
          for (const key of keys.filter(needsCopy))
            await wordStorageCall(() => copyObject(key, key, scopes));
          await wordStorageCall(() => deleteObjects(keys, { scope: otherScope }));
        });
        await client.query(
          `update words set media_scope_dirty=false, media_source_scope=null where slug=$1`,
          [word.slug],
        );
        completed += 1;
      });
    } catch (error) {
      currentOperationSignal()?.throwIfAborted();
      log.error("words.media", "Media move failed", { slug: candidate.slug }, error);
      failures.push(error);
    }
  }
  // One failure must not hold up the rest, but the worker still records it.
  if (failures.length > 0) throw failures[0];
  return completed;
}
