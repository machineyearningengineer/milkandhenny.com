import { rememberedArea } from "../admin-memory";
import { useAdminScope } from "../hooks/useAdminDraftState";
import { canAccessAdminDestination } from "../admin-permissions";
import { useEffect, useRef, type ReactNode } from "react";
import type { GlobalAdminPermissionSet } from "@/features/attendee-operations/types";
import {
  ADMIN_AREAS,
  visibleAdminPlaces,
  type AdminArea,
  type AdminDestination,
  type AdminPlace,
} from "../admin-places";

const ICONS: Record<AdminArea, ReactNode> = {
  today: (
    <path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6 7 7M17 17l1.4 1.4M5.6 18.4 7 17M17 7l1.4-1.4M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z" />
  ),
  events: <path d="M4 9V6h16v3a3 3 0 0 0 0 6v3H4v-3a3 3 0 0 0 0-6ZM14 6v12" />,
  people: <path d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM5 20c.6-3.4 3.4-5 7-5s6.4 1.6 7 5" />,
  messages: <path d="M4 6h16v12H4zM4 7l8 6 8-6" />,
  content: <path d="M4 5h16v14H4zM4 15l5-5 4 4 2-2 5 5" />,
  settings: (
    <path d="M4 8h9M17 8h3M4 16h3M11 16h9M17 8a2 2 0 1 1-4 0 2 2 0 0 1 4 0ZM11 16a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z" />
  ),
};

/** The six areas: a row along the top on a computer, a bar under the thumb on a phone. */
export function AdminAreaNav({
  active,
  permissions,
  waiting,
  onNavigate,
}: {
  active: AdminArea;
  permissions: GlobalAdminPermissionSet;
  /** How many things need a person now, shown on Today. */
  waiting: number;
  onNavigate: (destination: AdminDestination) => void;
}) {
  const scope = useAdminScope();
  const places = visibleAdminPlaces(permissions);
  const areas = ADMIN_AREAS.flatMap((area) => {
    const first = places.find((place) => place.area === area && !place.quiet);
    return first ? [{ area, destination: first.destination }] : [];
  });
  if (areas.length < 2) return null;
  return (
    <nav
      aria-label="Admin"
      className="fixed inset-x-0 bottom-0 z-30 border-t theme-border bg-background px-1 pb-[env(safe-area-inset-bottom)] sm:static sm:border-0 sm:p-0"
    >
      <ul className="flex justify-around sm:justify-start sm:gap-6">
        {areas.map(({ area, destination }) => {
          const selected = area === active;
          return (
            <li key={area} className="min-w-0 flex-1 sm:flex-none">
              <button
                type="button"
                onClick={() => {
                  const prior = selected ? undefined : rememberedArea(scope, area);
                  onNavigate(
                    prior && canAccessAdminDestination(prior, permissions) ? prior : destination,
                  );
                }}
                aria-current={selected ? "page" : undefined}
                className={`relative flex min-h-14 w-full flex-col items-center justify-center gap-1 font-mono text-[10px] transition-opacity hover:opacity-70 sm:min-h-11 sm:flex-row sm:text-xs ${
                  selected ? "font-bold text-foreground" : "theme-subtle"
                }`}
              >
                <svg
                  aria-hidden="true"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={selected ? 2 : 1.5}
                  strokeLinejoin="round"
                  strokeLinecap="round"
                  className="size-5 sm:hidden"
                >
                  {ICONS[area]}
                </svg>
                {area}
                {area === "today" && waiting > 0 ? (
                  <span className="absolute left-1/2 top-1.5 ml-2 rounded-full bg-[var(--prose-hashtag)] px-1.5 text-[10px] font-bold leading-4 text-background sm:static sm:ml-0">
                    {waiting}
                    <span className="sr-only"> waiting</span>
                  </span>
                ) : null}
                {selected ? (
                  <span
                    aria-hidden="true"
                    className="absolute inset-x-3 top-0 h-0.5 bg-[var(--prose-hashtag)] sm:hidden"
                  />
                ) : null}
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/** One row of tabs. The admin never stacks a second row under it. */
export function AdminTabs<Id extends string>({
  label,
  tabs,
  active,
  onChange,
}: {
  label: string;
  tabs: ReadonlyArray<{ id: Id; label: string }>;
  active: Id;
  onChange: (id: Id) => void;
}) {
  const rowRef = useRef<HTMLElement>(null);
  // On a phone the row is wider than the screen, so the open tab is brought into it.
  useEffect(() => {
    const row = rowRef.current;
    const tab = row?.querySelector<HTMLElement>('[aria-current="page"]');
    if (row && tab) row.scrollLeft = tab.offsetLeft - (row.clientWidth - tab.offsetWidth) / 2;
  }, [active]);
  if (tabs.length < 2) return null;
  return (
    <nav
      ref={rowRef}
      aria-label={label}
      className="sticky top-0 z-20 -mx-4 overflow-x-auto border-b theme-border bg-background px-4 [scrollbar-width:none] sm:mx-0 sm:px-0"
    >
      <ul className="flex w-max gap-5">
        {tabs.map((tab) => {
          const selected = tab.id === active;
          return (
            <li key={tab.id}>
              <button
                type="button"
                onClick={() => onChange(tab.id)}
                aria-current={selected ? "page" : undefined}
                className={`relative min-h-11 whitespace-nowrap font-mono text-xs transition-opacity hover:opacity-70 ${
                  selected ? "font-bold text-foreground" : "theme-subtle"
                }`}
              >
                {tab.label}
                {selected ? (
                  <span
                    aria-hidden="true"
                    className="absolute inset-x-0 bottom-0 h-0.5 bg-[var(--prose-hashtag)]"
                  />
                ) : null}
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/** The heading and tabs of an area. Events and Today write their own heading. */
export function AdminAreaHeader({
  place,
  permissions,
  onNavigate,
}: {
  place: AdminPlace;
  permissions: GlobalAdminPermissionSet;
  onNavigate: (destination: AdminDestination) => void;
}) {
  const siblings = visibleAdminPlaces(permissions).filter(
    (candidate) => candidate.area === place.area && (!candidate.quiet || candidate.id === place.id),
  );
  return (
    <header className="mb-6">
      <h1 className="mb-2 font-serif text-3xl capitalize">{place.area}</h1>
      <AdminTabs
        label={place.area}
        tabs={siblings}
        active={place.id}
        onChange={(id) => {
          const next = siblings.find((candidate) => candidate.id === id);
          if (next) onNavigate(next.destination);
        }}
      />
    </header>
  );
}
