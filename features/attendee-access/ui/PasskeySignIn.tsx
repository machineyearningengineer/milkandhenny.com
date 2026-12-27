import { useCallback, useEffect, useRef, useState } from "react";
import {
  browserSupportsWebAuthn,
  browserSupportsWebAuthnAutofill,
  startAuthentication,
  WebAuthnAbortService,
} from "@simplewebauthn/browser";

import { beginPasskeyAuthenticationFn, finishPasskeyAuthenticationFn } from "../passkeys.functions";
import { passkeyProblem, rememberPasskeyHere } from "./passkey-device";

export function PasskeySignIn({
  returnTo,
  onAuthenticated,
  label = "sign in with a passkey",
  conditional = true,
  className = "mt-10",
  secondary = false,
}: {
  returnTo: string;
  onAuthenticated: (destination: string) => Promise<void>;
  label?: string;
  conditional?: boolean;
  className?: string;
  secondary?: boolean;
}) {
  // Unknown until the page is running. It keeps its place till then, so nothing below it jumps.
  const [supported, setSupported] = useState<boolean>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const pressed = useRef(false);

  const authenticate = useCallback(
    async (conditional: boolean) => {
      const begun = await beginPasskeyAuthenticationFn({ data: { returnTo } });
      if (!begun.ok) throw new Error(begun.error);
      // Starting the email box's prompt now would cancel the one they have just asked for.
      if (conditional && pressed.current) return;
      const response = await startAuthentication({
        optionsJSON: begun.value.options,
        useBrowserAutofill: conditional,
      });
      const finished = await finishPasskeyAuthenticationFn({
        data: { ceremonyId: begun.value.ceremonyId, response },
      });
      if (!finished.ok) throw new Error(finished.error);
      rememberPasskeyHere();
      await onAuthenticated(finished.value.returnTo);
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
      // Nobody pressed anything, so a fault here is not theirs to read about. The button still works.
      await authenticate(true).catch(() => {});
    });
    return () => {
      active = false;
      if (started) WebAuthnAbortService.cancelCeremony();
    };
  }, [authenticate, conditional]);

  if (supported === false) return null;

  return (
    <section
      aria-labelledby="passkey-sign-in-heading"
      className={supported ? undefined : "invisible"}
    >
      <h2 id="passkey-sign-in-heading" className="sr-only">
        Passkey sign-in
      </h2>
      <button
        type="button"
        disabled={busy}
        aria-busy={busy}
        onClick={() => {
          pressed.current = true;
          setBusy(true);
          setMessage("");
          void authenticate(false)
            .catch((error: unknown) => setMessage(passkeyProblem(error)))
            .finally(() => setBusy(false));
        }}
        className={`mh-action ${secondary ? "mh-action--secondary" : "mh-action--primary"} w-full justify-between disabled:opacity-45 ${className}`}
      >
        <span>{busy ? "one sec…" : label}</span>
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
