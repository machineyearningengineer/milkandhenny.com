import type { GlobalAdminPermissionSet } from "@/features/attendee-operations/types";
import type { EventRecord } from "@/features/events/types";
import { INVITATION_EVENT_SLUG } from "@/features/invitation/types";

/** `add` is the guest list with the add form already open. */
export const EVENT_TABS = [
  "guests",
  "add",
  "invitation",
  "door",
  "messages",
  "photos",
  "best-dressed",
  "details",
] as const;
export type EventTab = (typeof EVENT_TABS)[number];

type Tab = { id: EventTab; label: string };

/** What this person can open for an event, in the order an organiser needs it. */
export function eventTabs(
  event: Pick<EventRecord, "slug">,
  permissions: GlobalAdminPermissionSet,
  isNext: boolean,
): Tab[] {
  return [
    { id: "guests", label: "guests" },
    ...(permissions.manageEvents && event.slug === INVITATION_EVENT_SLUG
      ? [{ id: "invitation" as const, label: "invitation" }]
      : []),
    ...(permissions.manageCommunications ? [{ id: "messages" as const, label: "messages" }] : []),
    ...(permissions.manageEvents ? [{ id: "door" as const, label: "door" }] : []),
    ...(permissions.manageEvents ? [{ id: "details" as const, label: "details" }] : []),
    ...(permissions.manageEvents ? [{ id: "photos" as const, label: "photos" }] : []),
    // Voting runs for one event at a time, so it belongs to the next one only.
    ...(permissions.manageScoring && isNext
      ? [{ id: "best-dressed" as const, label: "best dressed" }]
      : []),
  ];
}

export function openEventTab(tabs: readonly Tab[], wanted: string | undefined): EventTab {
  if (wanted === "add") return "add";
  return tabs.find((tab) => tab.id === wanted)?.id ?? "guests";
}
