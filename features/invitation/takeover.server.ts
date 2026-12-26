import { getEvent } from "@/features/events/store.server";
import { isPubliclyVisible, isUpcoming } from "@/features/events/types";
import { readTakeover } from "./store.server";
import { INVITATION_EVENT_SLUG } from "./types";

const FRESH_MS = 10_000;
let cached: { until: number; on: boolean } | null = null;

/** Called after the switch moves, so the person who moved it sees it straight away. */
export function forgetTakeover(): void {
  cached = null;
}

/** True once the event exists, can be seen, and has not finished. */
export async function invitationIsOpen(slug: string = INVITATION_EVENT_SLUG): Promise<boolean> {
  const event = await getEvent(slug);
  return event !== null && isPubliclyVisible(event) && isUpcoming(event);
}

/** Whether the homepage is currently the invitation. Remembered briefly: every visit asks. */
export async function takeoverIsOn(now = Date.now()): Promise<boolean> {
  if (cached && cached.until > now) return cached.on;
  const on = (await readTakeover(INVITATION_EVENT_SLUG)) && (await invitationIsOpen());
  cached = { until: now + FRESH_MS, on };
  return on;
}
