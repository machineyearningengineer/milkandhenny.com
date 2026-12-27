import type { ComponentProps, ReactNode } from "react";

/** One box with its button inside: type it, add it. For anything that is added one at a time. */
export function AddRow({
  label,
  value,
  onChange,
  onAdd,
  button,
  busy = false,
  className = "",
  ...input
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  onAdd: () => void;
  button: ReactNode;
  busy?: boolean;
  className?: string;
} & Omit<ComponentProps<"input">, "value" | "onChange" | "className">) {
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (value.trim() && !busy) onAdd();
      }}
      className={`flex max-w-xl items-stretch rounded border theme-border focus-within:ring-2 focus-within:ring-[var(--prose-hashtag)] ${className}`}
    >
      <input
        required
        autoComplete="off"
        {...input}
        aria-label={label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="min-h-12 min-w-0 flex-1 bg-transparent px-3 font-mono text-sm focus:outline-none"
      />
      <button
        type="submit"
        disabled={busy}
        className="shrink-0 border-l theme-border px-4 font-mono text-xs hover:opacity-70 disabled:opacity-50"
      >
        {button}
      </button>
    </form>
  );
}
