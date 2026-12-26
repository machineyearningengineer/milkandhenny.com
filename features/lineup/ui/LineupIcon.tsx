const PATHS = {
  pencil: "M15 5l4 4M4 20l4.5-1 12-12a2.8 2.8 0 0 0-4-4l-12 12z",
  add: "M12 5v14M5 12h14",
  added: "M5 12.5l4.5 4.5L19 7.5",
  remove: "M6.5 6.5l11 11M17.5 6.5l-11 11",
  listen: "M8 5.5v13l10.5-6.5z",
  open: "M6 9.5l6 6 6-6",
  close: "M6 14.5l6-6 6 6",
} as const;

/** Line icons in one weight. The control around each one carries its name. */
export function LineupIcon({ name }: { name: keyof typeof PATHS }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      className="size-[1.125rem] shrink-0"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}
