import type { ReactNode } from "react";

export const MAIN =
  "min-h-11 rounded bg-foreground px-4 font-mono text-xs text-background hover:opacity-80 disabled:opacity-50";
export const QUIET =
  "min-h-11 font-mono text-xs underline underline-offset-4 hover:opacity-70 disabled:opacity-50";
export const DANGER = `${QUIET} text-[var(--status-danger)]`;

export function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-8">
      <h3 className="font-serif text-xl">{title}</h3>
      <ul className="mt-2 divide-y theme-divide border-y theme-border">{children}</ul>
    </section>
  );
}

/** What is true on the left, the one thing to do about it on the right. */
export function Row({
  label,
  note,
  onOpen,
  children,
}: {
  label: string;
  note?: string;
  /** Makes the words themselves the way in. */
  onOpen?: () => void;
  children?: ReactNode;
}) {
  return (
    <li className="flex min-h-12 items-center justify-between gap-4 py-1">
      <div className="min-w-0">
        {onOpen ? (
          <button type="button" onClick={onOpen} className="group block min-h-11 text-left">
            <span className="block break-words font-mono text-xs underline decoration-1 underline-offset-4 [text-decoration-color:var(--stone-400)] group-hover:[text-decoration-color:currentColor]">
              {label}
            </span>
            {note ? (
              <span className="mt-1 block font-mono text-micro theme-muted">{note}</span>
            ) : null}
          </button>
        ) : (
          <>
            <p className="break-words font-mono text-xs">{label}</p>
            {note ? <p className="font-mono text-micro theme-muted">{note}</p> : null}
          </>
        )}
      </div>
      <div className="shrink-0">{children}</div>
    </li>
  );
}
