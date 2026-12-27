import { accountUploadLimit } from "@/features/attendee-access/account-permissions.server";
import { listTransfersForOwner, MAX_TRANSFER_TOTAL_BYTES } from "@/features/transfers/store.server";
import { query } from "@/lib/platform/postgres.server";

export type PersonFiles = {
  maxGigabytes: number;
  transfers: Array<{
    id: string;
    title: string;
    fileCount: number;
    totalBytes?: number;
    remainingSeconds: number;
  }>;
  pitches: Array<{ id: string; title: string; published: boolean }>;
};

/** Everything one person has put on the site from their own account. */
export async function personFiles(personId: string): Promise<PersonFiles> {
  const [limit, transfers, pitches] = await Promise.all([
    accountUploadLimit(personId),
    listTransfersForOwner(personId),
    query<{ id: string; title: string; published: boolean }>(
      `select id,title,published_at is not null as published from pitch_decks
        where owner_person_id = $1 and lifecycle = 'active'
        order by updated_at desc limit 50`,
      [personId],
    ),
  ]);
  return {
    maxGigabytes: Math.floor((limit ?? MAX_TRANSFER_TOTAL_BYTES) / 1024 ** 3),
    transfers: transfers.map(({ id, title, fileCount, totalBytes, remainingSeconds }) => ({
      id,
      title,
      fileCount,
      totalBytes,
      remainingSeconds,
    })),
    pitches,
  };
}
