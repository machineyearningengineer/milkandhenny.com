export type BatchGuest = { id: string; name: string; email: string };
export type BatchAnswer = { ok: boolean; status: number; error?: string; emailed?: boolean };
export type BatchResult = {
  approved: number;
  unsent: number;
  failed: { name: string; error: string }[];
  /** Nobody after this many was tried. */
  tried: number;
};

/** One at a time, because every ticket waits on the same count. */
const GIVE_UP_AFTER = 3;
/** Something about this one person, so the next may well be fine. */
const theirs = (status: number) => status === 404 || status === 409;

/**
 * Lets each guest in and carries on past anyone who can't be. Stops when going on is pointless:
 * signed out, slowed down, or the site failing several times running.
 */
export async function approveEach(
  guests: readonly BatchGuest[],
  approve: (guest: BatchGuest) => Promise<BatchAnswer>,
  onProgress: (position: number) => void = () => {},
): Promise<BatchResult> {
  const result: BatchResult = { approved: 0, unsent: 0, failed: [], tried: 0 };
  let broken = 0;
  for (const guest of guests) {
    onProgress(++result.tried);
    const answer = await approve(guest).catch((error: unknown) => ({
      ok: false,
      status: 0,
      emailed: undefined,
      error: error instanceof Error ? error.message : undefined,
    }));
    if (answer.ok) {
      result.approved++;
      if (answer.emailed === false) result.unsent++;
      broken = 0;
      continue;
    }
    result.failed.push({ name: guest.name, error: answer.error ?? "That didn't save" });
    broken = theirs(answer.status) ? 0 : broken + 1;
    if ([401, 403, 429].includes(answer.status) || broken >= GIVE_UP_AFTER) break;
  }
  return result;
}

/** Who didn't get in and why, with people who share a reason named together. */
export function batchProblems({ failed, unsent, tried }: BatchResult, total: number): string {
  const reasons = new Map<string, string[]>();
  for (const { name, error } of failed) reasons.set(error, [...(reasons.get(error) ?? []), name]);
  return [
    ...[...reasons].map(([error, names]) => `Not let in: ${names.join(", ")}. ${error}`),
    tried < total && `Stopped there, so ${total - tried} more weren't tried.`,
    unsent > 0 && `${unsent} ticket ${unsent === 1 ? "email" : "emails"} didn't send.`,
  ]
    .filter(Boolean)
    .join(" ");
}
