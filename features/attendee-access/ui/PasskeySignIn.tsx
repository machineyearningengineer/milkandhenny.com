import { useCallback, useEffect, useState } from "react";
import {
  browserSupportsWebAuthn,
  browserSupportsWebAuthnAutofill,
  WebAuthnAbortService,
} from "@simplewebauthn/browser";

import { authenticateWithPasskey, passkeyError } from "./passkey-authentication.client";

export function PasskeySignIn({
  returnTo,
  onAuthenticated,
  label = "sign in with a passkey",
  conditional = true,
  className = "mt-10",
}: {
  returnTo: string;
  onAuthenticated: (destination: string) => Promise<void>;
  label?: string;
  conditional?: boolean;
  className?: string;
}) {
  const [supported, setSupported] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  const authenticate = useCallback(
    async (conditional: boolean) => {
      await onAuthenticated(await authenticateWithPasskey(returnTo, conditional));
    },
    [onAuthenticated, returnTo],
  );

  useEffect(() => {
    const available = browserSupportsWebAuthn();
    setSupported(available);
    if (!available || !conditional) return;
    let active = true;
    let started = false;
    void browserSupportsWebAuthnAutofill().then(async (autofill) => {
      if (!active || !autofill) return;
      started = true;
      try {
        await authenticate(true);
      } catch (error) {
        if (
          active &&
          !(
            error instanceof DOMException &&
            (error.name === "AbortError" || error.name === "NotAllowedError")
          )
        ) {
          setMessage(passkeyError(error));
        }
      }
    });
    return () => {
      active = false;
      if (started) WebAuthnAbortService.cancelCeremony();
    };
  }, [authenticate, conditional]);

  if (!supported) return null;

  return (
    <section aria-labelledby="passkey-sign-in-heading">
      <h2 id="passkey-sign-in-heading" className="sr-only">
        Passkey sign-in
      </h2>
      <button
        type="button"
        disabled={busy}
        aria-busy={busy}
        onClick={() => {
          setBusy(true);
          setMessage("");
          void authenticate(false)
            .catch((error: unknown) => setMessage(passkeyError(error)))
            .finally(() => setBusy(false));
        }}
        className={`mh-action mh-action--primary w-full justify-between disabled:opacity-45 ${className}`}
      >
        <span>{busy ? "checking passkey…" : label}</span>
        <span aria-hidden="true" className="mh-action__cue">
          →
        </span>
      </button>
      {message ? (
        <p role="status" aria-live="polite" className="mt-3 font-mono text-xs theme-muted">
          {message}
        </p>
      ) : null}
    </section>
  );
}
