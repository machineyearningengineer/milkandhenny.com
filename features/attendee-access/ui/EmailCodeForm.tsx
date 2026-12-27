import type { RefObject } from "react";

/** The code from the email. It sends itself on the last character, which is the whole of what they came to do. */
export function EmailCodeForm({
  code,
  busy,
  ready = true,
  action = "Sign in",
  acting = "Signing in…",
  inputRef,
  autoFocus = false,
  onCodeChange,
  onSubmit,
}: {
  code: string;
  busy: boolean;
  /** False until there is an address to check it against. */
  ready?: boolean;
  action?: string;
  acting?: string;
  inputRef?: RefObject<HTMLInputElement | null>;
  autoFocus?: boolean;
  onCodeChange: (code: string) => void;
  onSubmit: (code: string) => Promise<void>;
}) {
  return (
    <form
      className="pt-5"
      onSubmit={(event) => {
        event.preventDefault();
        void onSubmit(code);
      }}
    >
      <label htmlFor="access-code" className="block font-mono text-xs">
        Code from the email
      </label>
      <input
        ref={inputRef}
        id="access-code"
        name="code"
        inputMode="text"
        autoCapitalize="characters"
        autoComplete="one-time-code"
        spellCheck={false}
        required
        minLength={8}
        autoFocus={autoFocus}
        value={code}
        onChange={(event) => {
          const next = event.target.value
            .toUpperCase()
            .replace(/[^A-Z0-9]/g, "")
            .slice(0, 8);
          onCodeChange(next);
          if (next.length === 8 && next !== code && ready && !busy) void onSubmit(next);
        }}
        className="mt-2 min-h-12 w-full border-b theme-border-strong bg-transparent px-1 font-mono text-lg tracking-widest outline-none focus:border-foreground"
      />
      <button
        type="submit"
        disabled={busy || code.length !== 8 || !ready}
        aria-busy={busy}
        className="mh-action mh-action--primary mt-5 w-full disabled:opacity-45"
      >
        {busy ? acting : action}
      </button>
    </form>
  );
}
