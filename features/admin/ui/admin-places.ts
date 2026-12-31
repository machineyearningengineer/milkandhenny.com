import type {
  GlobalAdminPermission,
  GlobalAdminPermissionSet,
} from "@/features/attendee-operations/types";

/**
 * Every place in the admin, once. The menu, the row of tabs, the "go to" search and the
 * permission each place needs are all read from this table, so they cannot disagree.
 *
 * `section` is the `view` in the address. It never changes, because emails and saved links use it.
 */
export const ADMIN_SECTIONS = [
  "overview",
  "events",
  "operations",
  "communications",
  "content",
  "games",
  "transfers",
  "best-dressed",
  "system",
  "settings",
] as const;
export type AdminSection = (typeof ADMIN_SECTIONS)[number];

export const OPERATIONS_TABS = ["inbox", "people", "preview"] as const;
export type OperationsTab = (typeof OPERATIONS_TABS)[number];

export const COMMUNICATION_TABS = [
  "event-plan",
  "compose",
  "delivery",
  "templates",
  "feedback",
  "polls",
  "credits",
  "people",
] as const;
export type CommunicationsTab = (typeof COMMUNICATION_TABS)[number];

export type AdminDestination = {
  section: AdminSection;
  operationsTab?: OperationsTab;
  communicationTab?: CommunicationsTab;
  communicationEvent?: string;
  eventWorkspace?: "events" | "pitches";
  tab?: string;
  event?: string;
  ticket?: string;
  person?: string;
  /** The one thing to open on that page. */
  open?: string;
  emailStatus?: string;
  emailQuery?: string;
};

export const ADMIN_AREAS = [
  "today",
  "events",
  "people",
  "messages",
  "content",
  "settings",
] as const;
export type AdminArea = (typeof ADMIN_AREAS)[number];

export type AdminPlace = {
  id: string;
  area: AdminArea;
  label: string;
  /** Said in "go to", and searched there, so it uses the words people would type. */
  detail: string;
  /** Other words people type for it. Searched, never shown. */
  also?: string;
  destination: AdminDestination;
  needs: GlobalAdminPermission;
  /** Reached from another place rather than from the row of tabs. */
  quiet?: true;
};

export const ADMIN_PLACES: readonly AdminPlace[] = [
  {
    id: "today",
    area: "today",
    label: "today",
    detail: "what needs you, and the next event",
    also: "home inbox",
    destination: { section: "overview" },
    needs: "viewOperations",
  },
  {
    id: "notifications",
    area: "today",
    label: "all notifications",
    detail: "every alert, including the ones already done",
    destination: { section: "operations", operationsTab: "inbox" },
    needs: "viewOperations",
    quiet: true,
  },
  // Straight to one job on the next event.
  {
    id: "add-guest",
    area: "events",
    label: "add a guest",
    detail: "send someone a ticket",
    also: "invite plus one complimentary free ticket",
    destination: { section: "events", tab: "add" },
    needs: "manageTickets",
    quiet: true,
  },
  {
    id: "guests",
    area: "events",
    label: "guest list",
    detail: "find someone, refund, cancel, email their ticket again",
    also: "tickets sales money orders waitlist resend scanned",
    destination: { section: "events", tab: "guests" },
    needs: "viewOperations",
    quiet: true,
  },
  {
    id: "door",
    area: "events",
    label: "door",
    detail: "invite a helper to scan, drinks and food",
    also: "scanner scanning staff team wristband bar",
    destination: { section: "events", tab: "door" },
    needs: "manageEvents",
    quiet: true,
  },
  {
    id: "message-guests",
    area: "events",
    label: "message guests",
    detail: "email everyone coming, or a few of them",
    also: "send write",
    destination: { section: "events", tab: "messages" },
    needs: "manageCommunications",
    quiet: true,
  },
  {
    id: "guest-photos",
    area: "events",
    label: "guest photos",
    detail: "the album guests add to, and its QR",
    destination: { section: "events", tab: "photos" },
    needs: "manageEvents",
    quiet: true,
  },
  {
    id: "event-details",
    area: "events",
    label: "event details",
    detail: "date, place, prices and ticket types",
    also: "edit venue time capacity",
    destination: { section: "events", tab: "details" },
    needs: "manageEvents",
    quiet: true,
  },
  {
    id: "all-events",
    area: "events",
    label: "all events",
    detail: "past ones, and add a new one",
    also: "new create old",
    destination: { section: "events", tab: "all" },
    needs: "viewOperations",
    quiet: true,
  },
  {
    id: "events",
    area: "events",
    label: "events",
    detail: "the next event, and everything for it",
    destination: { section: "events" },
    needs: "viewOperations",
  },
  {
    id: "best-dressed",
    area: "events",
    label: "best dressed",
    detail: "voting, codes and results",
    destination: { section: "best-dressed" },
    needs: "manageScoring",
    quiet: true,
  },
  {
    id: "people",
    area: "people",
    label: "people",
    detail: "find anyone, their tickets and their sign-in",
    also: "accounts users login restrict",
    destination: { section: "operations", operationsTab: "people" },
    needs: "managePeople",
  },
  {
    id: "write",
    area: "messages",
    label: "write",
    detail: "write an email and choose who gets it",
    also: "send campaign compose",
    destination: { section: "communications", communicationTab: "compose" },
    needs: "manageCommunications",
  },
  {
    id: "planned",
    area: "messages",
    label: "planned",
    detail: "emails that go out around an event",
    also: "scheduled reminders automatic",
    destination: { section: "communications", communicationTab: "event-plan" },
    needs: "manageCommunications",
  },
  {
    id: "sent",
    area: "messages",
    label: "sent",
    detail: "what was delivered, and what bounced or failed",
    also: "delivery bounced",
    destination: { section: "communications", communicationTab: "delivery" },
    needs: "manageCommunications",
  },
  {
    id: "polls",
    area: "messages",
    label: "polls",
    detail: "ask one question and count the answers",
    also: "vote",
    destination: { section: "communications", communicationTab: "polls" },
    needs: "manageCommunications",
  },
  {
    id: "feedback",
    area: "messages",
    label: "feedback",
    detail: "surveys and what people said",
    destination: { section: "communications", communicationTab: "feedback" },
    needs: "manageCommunications",
  },
  {
    id: "contacts",
    area: "people",
    label: "mailing list",
    detail: "who has agreed to get emails",
    also: "contacts consent marketing newsletter",
    destination: { section: "communications", communicationTab: "people" },
    needs: "manageCommunications",
  },
  {
    id: "credits",
    area: "people",
    label: "credits",
    detail: "drinks and other things people are owed",
    destination: { section: "communications", communicationTab: "credits" },
    needs: "manageCommunications",
  },
  {
    id: "templates",
    area: "messages",
    label: "templates",
    detail: "saved emails to start from",
    destination: { section: "communications", communicationTab: "templates" },
    needs: "manageCommunications",
    quiet: true,
  },
  {
    id: "albums",
    area: "content",
    label: "albums",
    detail: "photos and galleries",
    destination: { section: "content", tab: "albums" },
    needs: "manageContent",
  },
  {
    id: "words",
    area: "content",
    label: "words",
    detail: "writing, posts and private links",
    also: "notes blog",
    destination: { section: "content", tab: "words" },
    needs: "manageContent",
  },
  {
    id: "pitches",
    area: "content",
    label: "pitches",
    detail: "pitch night decks",
    also: "slides presentations",
    destination: { section: "events", eventWorkspace: "pitches" },
    needs: "manageContent",
  },
  {
    id: "games",
    area: "content",
    label: "games",
    detail: "game night rooms and entrances",
    destination: { section: "games" },
    needs: "manageScoring",
  },
  {
    id: "files",
    area: "content",
    label: "files",
    detail: "send someone files, or let them upload",
    also: "transfers download",
    destination: { section: "transfers" },
    needs: "manageContent",
  },
  {
    id: "team",
    area: "settings",
    label: "team",
    detail: "who can use this admin, and what they can do",
    also: "staff admins helpers access permissions roles",
    destination: { section: "settings", tab: "team" },
    needs: "manageGlobalSettings",
  },
  {
    id: "guest-options",
    area: "settings",
    label: "guest options",
    detail: "what guests can do, like pass on a ticket",
    destination: { section: "settings", tab: "guests" },
    needs: "manageGlobalSettings",
  },
  {
    id: "alerts",
    area: "settings",
    label: "alerts",
    detail: "who gets emailed when something goes wrong",
    destination: { section: "settings", tab: "alerts" },
    needs: "manageGlobalSettings",
  },
  {
    id: "health",
    area: "settings",
    label: "health",
    detail: "is everything working, and who is signed in",
    also: "system status sign out sessions",
    destination: { section: "system" },
    needs: "manageEvents",
  },
  {
    id: "tidy",
    area: "settings",
    label: "tidy up",
    detail: "find broken links and unused files",
    destination: { section: "content", tab: "maintenance" },
    needs: "manageGlobalSettings",
    quiet: true,
  },
  {
    id: "guest-view",
    area: "settings",
    label: "guest view",
    detail: "see the ticket pages as a guest does",
    destination: { section: "operations", operationsTab: "preview" },
    needs: "manageEvents",
    quiet: true,
  },
];

/** The place an address is showing. The first place in a section is what it opens on. */
export function adminPlaceFor(destination: AdminDestination): AdminPlace {
  const inSection = ADMIN_PLACES.filter(
    (place) => place.destination.section === destination.section,
  );
  const exact = inSection.find(
    ({ destination: place }) =>
      (place.operationsTab ?? destination.operationsTab) === destination.operationsTab &&
      (place.communicationTab ?? destination.communicationTab) === destination.communicationTab &&
      (place.eventWorkspace ?? "events") === (destination.eventWorkspace ?? "events") &&
      (place.tab ?? destination.tab) === destination.tab,
  );
  return exact ?? inSection[0] ?? ADMIN_PLACES[0]!;
}

export function visibleAdminPlaces(permissions: GlobalAdminPermissionSet): AdminPlace[] {
  return ADMIN_PLACES.filter((place) => permissions[place.needs]);
}

const oneOf =
  <Value extends string>(values: readonly Value[]) =>
  (value: unknown): value is Value =>
    typeof value === "string" && (values as readonly string[]).includes(value);

export const isAdminSection = oneOf(ADMIN_SECTIONS);
export const isOperationsTab = oneOf(OPERATIONS_TABS);
export const isCommunicationsTab = oneOf(COMMUNICATION_TABS);

/** What "go to" lists. A name beats a mention, and an empty search shows the jobs done most. */
export function findAdminPlaces(places: readonly AdminPlace[], query: string): AdminPlace[] {
  const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  if (!terms.length) {
    const seen = new Set<AdminArea>();
    return places.filter((place) => {
      if (place.destination.section === "events" && place.destination.tab)
        return place.id !== "all-events" && place.id !== "event-details";
      if (place.quiet || seen.has(place.area)) return false;
      seen.add(place.area);
      return true;
    });
  }
  const rank = (place: AdminPlace) => {
    const label = place.label.toLowerCase();
    if (label.startsWith(terms.join(" "))) return 0;
    if (terms.every((term) => label.includes(term))) return 1;
    return terms.every((term) => `${label} ${place.detail} ${place.also ?? ""}`.includes(term))
      ? 2
      : -1;
  };
  return places
    .map((place) => ({ place, rank: rank(place) }))
    .filter((entry) => entry.rank >= 0)
    .toSorted((left, right) => left.rank - right.rank)
    .map((entry) => entry.place);
}
