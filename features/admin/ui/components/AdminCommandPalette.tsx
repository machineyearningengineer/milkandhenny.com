import { useEffect, useMemo, useState } from "react";
import { useEscapeKey } from "@/hooks/useEscapeKey";
import { useFocusTrap } from "@/hooks/useFocusTrap";
import type { GlobalAdminPermissionSet } from "@/features/attendee-operations/types";
import { findAdminPlaces, visibleAdminPlaces, type AdminDestination } from "../admin-places";

export function AdminCommandPalette({
  onNavigate,
  permissions,
}: {
  onNavigate: (destination: AdminDestination) => void;
  permissions: GlobalAdminPermissionSet;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const dialogRef = useFocusTrap<HTMLDivElement>(open);
  useEscapeKey(() => setOpen(false), open);
  useEffect(() => {
    if (!open) {
      setQuery("");
      setActiveIndex(0);
      return;
    }
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [open]);
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setOpen((current) => !current);
      }
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, []);
  const commands = useMemo(
    () => findAdminPlaces(visibleAdminPlaces(permissions), query),
    [permissions, query],
  );
  useEffect(() => {
    if (open)
      document.getElementById(`admin-command-${activeIndex}`)?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, open]);
  const choose = (destination: AdminDestination) => {
    onNavigate(destination);
    setOpen(false);
  };
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="min-h-11 font-mono text-xs theme-muted hover:opacity-70"
        aria-haspopup="dialog"
        aria-expanded={open}
      >
        go to…<kbd className="ml-2 hidden font-mono theme-subtle sm:inline">⌘K</kbd>
      </button>
      {open ? (
        <div
          className="fixed inset-0 z-50 bg-background/90 px-4 pt-[6dvh] sm:px-6 sm:pt-[12vh]"
          role="dialog"
          aria-modal="true"
          aria-label="Go to"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setOpen(false);
          }}
        >
          <div
            ref={dialogRef}
            className="relative mx-auto max-h-[88dvh] max-w-2xl overflow-y-auto border-y theme-border bg-background py-4 sm:max-h-[76dvh]"
          >
            <label htmlFor="admin-command-search" className="sr-only">
              Where do you want to go?
            </label>
            <input
              id="admin-command-search"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setActiveIndex(0);
              }}
              onKeyDown={(event) => {
                if (event.key === "ArrowDown") {
                  event.preventDefault();
                  setActiveIndex((current) =>
                    Math.min(Math.max(0, commands.length - 1), current + 1),
                  );
                }
                if (event.key === "ArrowUp") {
                  event.preventDefault();
                  setActiveIndex((current) => Math.max(0, current - 1));
                }
                if (event.key === "Enter" && commands[activeIndex]) {
                  event.preventDefault();
                  choose(commands[activeIndex].destination);
                }
              }}
              placeholder="refund, door, photos…"
              role="combobox"
              aria-expanded="true"
              aria-controls="admin-command-options"
              aria-activedescendant={
                commands[activeIndex] ? `admin-command-${activeIndex}` : undefined
              }
              className="min-h-12 w-full border-b theme-border bg-transparent px-3 pr-14 font-mono text-lg outline-none"
            />
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="absolute right-1 top-2 inline-flex size-11 items-center justify-center font-mono text-sm theme-muted hover:opacity-70"
              aria-label="Close"
            >
              ×
            </button>
            <ul id="admin-command-options" role="listbox" className="mt-2 divide-y theme-divide">
              {commands.map((command, index) => (
                <li key={command.id}>
                  <button
                    id={`admin-command-${index}`}
                    role="option"
                    aria-selected={activeIndex === index}
                    type="button"
                    onMouseEnter={() => setActiveIndex(index)}
                    onClick={() => choose(command.destination)}
                    className={`min-h-14 w-full px-3 py-3 text-left transition-opacity hover:opacity-70 ${
                      activeIndex === index
                        ? "border-l-2 border-foreground"
                        : "border-l-2 border-transparent"
                    }`}
                  >
                    <span className="block font-mono text-sm">{command.label}</span>
                    <span className="mt-1 block font-mono text-micro theme-muted">
                      {command.detail}
                    </span>
                  </button>
                </li>
              ))}
              {!commands.length ? (
                <li className="px-3 py-6 font-mono text-xs theme-muted">Nothing by that name.</li>
              ) : null}
            </ul>
          </div>
        </div>
      ) : null}
    </>
  );
}
