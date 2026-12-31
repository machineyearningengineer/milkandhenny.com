import { isValidEventSlug } from "@/features/events/types";
import {
  ADMIN_PLACES,
  adminPlaceFor,
  type AdminArea,
  type AdminDestination,
  isAdminSection,
  isCommunicationsTab,
  isOperationsTab,
  type AdminSection,
  type CommunicationsTab,
  type OperationsTab,
} from "./admin-places";
import { EVENT_TABS } from "./components/event-tabs";

/**
 * What this browser remembers about how one admin left things: the last page, and how each list was
 * filtered. Only choices from a fixed list and event slugs are kept. Searches, people, tickets and
 * anything ticked for an action never are. Change the version when a stored shape changes.
 */
const PREFIX = "mah:admin:v1:";

/** Also holds the choice when storage is blocked. Another tab's changes arrive on the next load. */
const held = new Map<string, string | null>();
const listeners = new Set<() => void>();

export const adminMemoryKey = (scope: string, name: string) => `${PREFIX}${scope}:${name}`;

export function readAdminMemory(key: string): string | null {
  const known = held.get(key);
  if (known !== undefined) return known;
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(key);
  } catch {
    // Storage is blocked, so it lasts until the page is closed.
  }
  held.set(key, saved);
  return saved;
}

export function writeAdminMemory(key: string, value: string | null): void {
  held.set(key, value);
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // As above.
  }
  for (const listener of listeners) listener();
}

export function subscribeAdminMemory(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** A saved choice, or the usual one when nothing usable was saved. */
export function savedChoice<T extends string>(
  saved: string | null,
  initial: T,
  allowed: readonly T[],
): T {
  return allowed.find((value) => value === saved) ?? initial;
}

/** The parts of an admin address that are safe to come back to. */
export type AdminLocation = {
  view: AdminSection;
  tab?: string;
  event?: string;
  eventWorkspace?: "events" | "pitches";
  operationsTab?: OperationsTab;
  communicationTab?: CommunicationsTab;
  open?: string;
  communicationEvent?: string;
  editor?: true;
};

const slug = (value: unknown) =>
  typeof value === "string" && isValidEventSlug(value) ? value : undefined;

function eventTab(tab: unknown): string | undefined {
  // Coming back should not reopen a form someone had finished with.
  if (tab === "add") return "guests";
  if (tab === "new" || tab === "all") return "all";
  return EVENT_TABS.find((known) => known === tab);
}

const placeTab = (view: AdminSection, tab: unknown) =>
  ADMIN_PLACES.find(({ destination }) => destination.section === view && destination.tab === tab)
    ?.destination.tab;

/** Used when saving and again when reading, so an old or edited value can only lose detail. */
export function adminLocation(value: unknown): AdminLocation | null {
  if (!value || typeof value !== "object") return null;
  const search = value as Record<string, unknown>;
  const { view } = search;
  if (!isAdminSection(view)) return null;
  switch (view) {
    case "events":
      return search.eventWorkspace === "pitches"
        ? { view, eventWorkspace: "pitches" }
        : { view, tab: eventTab(search.tab), event: slug(search.event) };
    case "operations":
      return {
        view,
        operationsTab: isOperationsTab(search.operationsTab)
          ? search.operationsTab
          : search.person || search.ticket || search.event
            ? "people"
            : "inbox",
      };
    case "communications":
      return {
        view,
        communicationEvent: slug(search.communicationEvent),
        communicationTab: isCommunicationsTab(search.communicationTab)
          ? search.communicationTab
          : undefined,
      };
    case "content":
      return {
        view,
        tab: placeTab(view, search.tab),
        ...(search.editor === true ? { editor: true as const } : {}),
      };
    case "settings": {
      const tab = placeTab(view, search.tab);
      return { view, tab, open: tab === "guests" ? slug(search.open) : undefined };
    }
    default:
      return { view };
  }
}

const LAST_LOCATION = "last-location";

export function rememberAdminLocation(scope: string, search: unknown): void {
  const location = adminLocation(search);
  if (!location) return;
  writeAdminMemory(adminMemoryKey(scope, LAST_LOCATION), JSON.stringify(location));
  const { view, editor, ...fields } = location;
  const { area } = adminPlaceFor({ section: view, ...fields });
  // Today is always a way home. Return to the words list rather than a document from Content.
  if (area !== "today")
    writeAdminMemory(
      adminMemoryKey(scope, "area:" + area),
      JSON.stringify({ view, ...fields, tab: editor ? "words" : fields.tab }),
    );
}

export function lastAdminLocation(scope: string, area?: AdminArea): AdminLocation | null {
  try {
    return adminLocation(
      JSON.parse(
        readAdminMemory(adminMemoryKey(scope, area ? "area:" + area : LAST_LOCATION)) ?? "null",
      ),
    );
  } catch {
    return null;
  }
}

/** True for plain `/admin`. Anything that names a page, even a wrong one, is taken at its word. */
export function isPlainAdminAddress(search: Record<string, unknown>): boolean {
  return Object.entries(search).every(
    ([name, value]) => value === undefined || name === "auth" || name === "next",
  );
}

export function rememberedArea(scope: string, area: AdminArea): AdminDestination | undefined {
  const saved = lastAdminLocation(scope, area);
  if (!saved || area === "today") return;
  const { view, ...fields } = saved;
  const destination = { section: view, ...fields };
  return adminPlaceFor(destination).area === area ? destination : undefined;
}

/** Only automatic view preferences. Saved views, drafts and sign-in live outside this namespace. */
export function resetAdminMemory(scope: string): boolean {
  const prefix = adminMemoryKey(scope, "");
  const keys = new Set(held.keys());
  let complete = true;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith(prefix)) keys.add(key);
    }
  } catch {
    complete = false;
  }
  for (const key of keys) {
    if (!key.startsWith(prefix)) continue;
    held.delete(key);
    try {
      localStorage.removeItem(key);
    } catch {
      held.set(key, null);
      complete = false;
    }
  }
  for (const listener of listeners) listener();
  return complete;
}
