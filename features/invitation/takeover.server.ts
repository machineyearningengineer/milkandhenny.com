import { getEvent } from "@/features/events/store.server";
import { isPubliclyVisible, isUpcoming, type EventRecord } from "@/features/events/types";
import { readTakeover } from "./store.server";
import { INVITATION_EVENT_SLUG } from "./types";

const FRESH_MS = 10_000;
let cached: { until: number; on: boolean; night: boolean } | null = null;

/** Called after the switch moves, so the person who moved it sees it straight away. */
export function forgetTakeover(): void {
  cached = null;
}

/** With no finish time set, the night still has to outlast its first minute. */
const NIGHT_MS = 8 * 60 * 60 * 1000;

export function partyStage(
  event: Pick<EventRecord, "startsAt" | "endsAt" | "timezone">,
  now = Date.now(),
): "before" | "tonight" | "after" {
  const start = Date.parse(event.startsAt);
  const end = event.endsAt ? Date.parse(event.endsAt) : start + NIGHT_MS;
  if (now > end) return "after";
  const day = (time: number) =>
    new Intl.DateTimeFormat("en-CA", { timeZone: event.timezone, dateStyle: "short" }).format(time);
  return now >= start || day(now) === day(start) ? "tonight" : "before";
}

/** A cancelled event can still be looked up, but nobody is invited to it. */
const isOn = (event: EventRecord) => isPubliclyVisible(event) && event.status !== "cancelled";

/** True once the event exists, can be seen, is still happening and has not finished. */
export async function invitationIsOpen(slug: string = INVITATION_EVENT_SLUG): Promise<boolean> {
  const event = await getEvent(slug);
  return event !== null && isOn(event) && isUpcoming(event);
}

/**
 * Whether the homepage is currently the invitation, and whether the party is on. Once it starts
 * nobody new is invited, but a guest at the door still opens the homepage looking for their code.
 * Remembered briefly: every visit asks.
 */
export async function readHomepage(now = Date.now()): Promise<{ on: boolean; night: boolean }> {
  if (cached && cached.until > now) return cached;
  const event = (await readTakeover(INVITATION_EVENT_SLUG))
    ? await getEvent(INVITATION_EVENT_SLUG)
    : null;
  const visible = event !== null && isOn(event);
  cached = {
    until: now + FRESH_MS,
    on: visible && isUpcoming(event),
    night: visible && partyStage(event, now) === "tonight",
  };
  return cached;
}
