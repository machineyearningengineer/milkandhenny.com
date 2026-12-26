import { useState } from "react";

import { setStored } from "@/lib/client/storage";
import {
  deviceName,
  passkeyMethod,
  passkeyProblem,
  registerPasskey,
  type PasskeySetup,
} from "./passkey-device";

/** Asked straight after a code: the only moment somebody knows why they'd want this. */
export function PasskeyOffer({
  setup,
  onDone,
}: {
  setup: PasskeySetup;
  onDone: () => Promise<void> | void;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const method = passkeyMethod(navigator.userAgent);
  const device = deviceName(navigator.userAgent);
  // "Passkey" means nothing to most people. The thing in front of them does.
  const thing = device === "This device" ? "this device" : `this ${device}`;

  async function leave() {
    setBusy(true);
    setStored("passkeyOffered", String(Date.now()));
    await onDone();
  }

  async function add() {
    setBusy(true);
    setMessage("");
    try {
      await registerPasskey(setup, deviceName(navigator.userAgent));
    } catch (error) {
      setMessage(passkeyProblem(error));
      setBusy(false);
      return;
    }
    await leave();
  }

  return (
    <div className="my-auto py-14">
      <h1 className="font-serif text-5xl leading-tight">Skip the code next time?</h1>
      <p className="mt-3 font-serif text-lg leading-relaxed theme-muted">
        {method
          ? `Get in with ${method}, the way you unlock your phone. It never leaves your phone.`
          : `Get in the way you unlock ${thing}. No code, no email.`}
      </p>
      <div className="mt-8 grid grid-cols-[4fr_minmax(4.5rem,1fr)] gap-2">
        <button
          type="button"
          disabled={busy}
          aria-busy={busy}
          onClick={() => void add()}
          className="mh-action mh-action--primary disabled:opacity-45"
        >
          {busy ? "One sec…" : method ? `Set up ${method}` : `Set up ${thing}`}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void leave()}
          className="mh-action mh-action--quiet justify-self-end whitespace-nowrap disabled:opacity-45"
        >
          Not now
        </button>
      </div>
      {message ? (
        <p role="alert" className="mt-5 font-mono text-xs theme-muted">
          {message}
        </p>
      ) : null}
    </div>
  );
}
