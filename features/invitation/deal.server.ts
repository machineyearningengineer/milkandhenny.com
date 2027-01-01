import { randomInt } from "node:crypto";
import { log } from "@/lib/platform/logger.server";
import { INVITATION_DESIGNS, type InvitationDesign } from "./types";
import { designCounts } from "./store.server";

const copies = 3;
const size = copies * INVITATION_DESIGNS.length;

export function designBatch(counts: Partial<Record<InvitationDesign, number>>) {
  const count = (design: InvitationDesign) => counts[design] ?? 0;
  const designs = [...INVITATION_DESIGNS];
  // Randomise ties before ranking so the registry order never favours a design.
  for (let i = designs.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [designs[i], designs[j]] = [designs[j]!, designs[i]!];
  }
  designs.sort((a, b) => count(a) - count(b));
  const low = designs[0]!,
    high = designs[designs.length - 1]!;
  const batch = designs.flatMap((d) => Array<InvitationDesign>(copies).fill(d));
  if (count(high) - count(low) >= 5) batch[batch.length - 1] = low;
  return batch;
}

async function refill() {
  try {
    return designBatch(await designCounts());
  } catch (error) {
    log.error(
      "invitation.deal",
      "Using an even mix because RSVP counts were unavailable",
      {},
      error,
    );
    return designBatch({});
  }
}

// Reserve before awaiting so concurrent visitors share a refill without overdrawing it.
let remaining = 0;
let pending: Promise<InvitationDesign[]>;
export async function dealDesign() {
  if (!remaining) {
    pending = refill();
    remaining = size;
  }
  remaining--;
  const batch = await pending;
  return batch.splice(randomInt(batch.length), 1)[0]!;
}
