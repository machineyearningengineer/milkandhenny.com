"use client";

import { useState, type ReactNode } from "react";

/** The one heading is the thing being scanned for. Everything else on the page says what it does itself. */
export function ScannerHeader({
  title,
  eventTitle,
  status,
  action,
}: {
  title: string;
  /** Only where the heading is not already the event. */
  eventTitle?: string;
  status: ReactNode;
  action?: ReactNode;
}) {
  return (
    <header>
      <p className="truncate font-mono text-xs font-bold tracking-tighter text-foreground">
        milk &amp; henny
        {eventTitle ? <span className="font-normal theme-muted"> · {eventTitle}</span> : null}
      </p>
      <div className="mt-4 flex items-center justify-between gap-4">
        <div className="min-w-0">
          <h1 className="truncate pb-1 font-serif text-3xl leading-none text-foreground">
            {title}
          </h1>
          <p className="mt-1 font-mono text-xs theme-muted">{status}</p>
        </div>
        {action}
      </div>
    </header>
  );
}

export function ScannerSearch({
  id,
  value,
  onChange,
  label = "Guest name or ticket code",
  action,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  label?: string;
  /** Sits inside the box, at its end. */
  action?: ReactNode;
}) {
  return (
    <div className="scanner-search">
      <input
        id={id}
        type="search"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        autoComplete="off"
        spellCheck={false}
        enterKeyHint="search"
        placeholder=" "
      />
      <label htmlFor={id}>{label}</label>
      {action}
    </div>
  );
}

/** Opens and closes around a result, so the search below it slides instead of jumping. */
export function ScannerSlot({ children }: { children: ReactNode }) {
  const open = Boolean(children);
  // The last answer stays drawn while the space it was in closes.
  const [kept, setKept] = useState(children);
  if (open && kept !== children) setKept(children);
  return (
    <div
      className="scanner-slot"
      data-open={open}
      inert={!open}
      aria-live="assertive"
      onTransitionEnd={(event) => {
        if (!open && event.target === event.currentTarget) setKept(null);
      }}
    >
      <div>{open ? children : kept}</div>
    </div>
  );
}

export function ScannerResult({
  tone,
  label,
  title,
  detail,
  action,
  children,
}: {
  tone: "positive" | "attention" | "danger" | "waiting";
  label: string;
  title: string;
  detail?: string;
  /** Beside the label, away from anything pressed to move on. */
  action?: ReactNode;
  children?: ReactNode;
}) {
  return (
    // Keyed so the next person visibly arrives, while one person going from waiting to in only changes colour.
    <section key={title} className={`scanner-result scanner-result--${tone}`}>
      <div className="flex items-center justify-between gap-4">
        <p className="scanner-result__label">{label}</p>
        {action}
      </div>
      <p className="mt-2 font-serif text-3xl font-bold leading-none text-foreground">{title}</p>
      {detail ? (
        <p className="mt-2 font-mono text-xs leading-relaxed text-foreground">{detail}</p>
      ) : null}
      {children}
    </section>
  );
}

export function ScannerMatches({ children }: { children: ReactNode }) {
  return <ul className="mt-3 overflow-hidden rounded-2xl border theme-border">{children}</ul>;
}
