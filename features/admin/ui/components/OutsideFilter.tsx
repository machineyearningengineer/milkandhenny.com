/**
 * A search looks through everything. What the filter picked comes first, then whatever else was
 * found, so a filter left on from last time can't make somebody look missing.
 */
export function filterFirst<T>(found: T[], picked: (item: T) => boolean, searching: boolean) {
  const inside = found.filter(picked);
  return {
    rows: searching ? [...inside, ...found.filter((item) => !picked(item))] : inside,
    inside: inside.length,
  };
}

/** Goes above the first row the filter would have hidden. */
export function OutsideFilter({ filter }: { filter: string }) {
  return (
    <p className="pb-1 pt-4 font-mono text-micro theme-muted">
      found outside &ldquo;{filter}&rdquo;
    </p>
  );
}
