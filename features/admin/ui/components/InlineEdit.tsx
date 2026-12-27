import { useEffect, useRef, useState } from "react";

/**
 * Tap the words to change them. Enter or tapping away saves, Escape puts them back. The box takes the
 * place and the size of the words, so nothing around it moves.
 */
export function InlineEdit({
  value,
  label,
  onSave,
  type = "text",
  maxLength = 120,
  className = "",
}: {
  value: string;
  /** What this is, for the box and for a screen reader. */
  label: string;
  onSave: (value: string) => unknown;
  type?: "text" | "number";
  maxLength?: number;
  className?: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  const editing = draft !== null;

  useEffect(() => {
    if (editing || !returnFocus.current) return;
    returnFocus.current = false;
    button.current?.focus();
  }, [editing]);

  // A single figure is a small thing to hit.
  const size = type === "number" ? "min-w-11 text-right" : "";

  const finish = (save: boolean) => {
    if (draft === null) return;
    const next = draft.trim();
    setDraft(null);
    if (!save || !next || next === value) return;
    if (type === "number" && !/^\d{1,4}$/.test(next)) return;
    void onSave(next);
  };

  if (!editing)
    return (
      <button
        ref={button}
        type="button"
        onClick={() => setDraft(value)}
        aria-label={`${label}: ${value}. Change`}
        className={`min-h-11 max-w-full cursor-text break-words text-left underline decoration-dotted decoration-1 underline-offset-[0.3em] [text-decoration-color:var(--stone-400)] hover:[text-decoration-color:currentColor] ${size} ${className}`}
      >
        {value}
      </button>
    );
  return (
    <input
      // The tap that opened it was a tap on the words.
      // oxlint-disable-next-line jsx-a11y/no-autofocus
      autoFocus
      aria-label={label}
      value={draft}
      inputMode={type === "number" ? "numeric" : undefined}
      maxLength={type === "number" ? 4 : maxLength}
      onFocus={(event) => event.target.select()}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => finish(true)}
      onKeyDown={(event) => {
        if (event.key !== "Enter" && event.key !== "Escape") return;
        event.preventDefault();
        returnFocus.current = true;
        finish(event.key === "Enter");
      }}
      className={`field-sizing-content min-h-11 min-w-12 max-w-full rounded-none bg-transparent p-0 underline decoration-solid underline-offset-[0.3em] [text-decoration-color:var(--prose-hashtag)] focus:outline-none ${size} ${className}`}
    />
  );
}
