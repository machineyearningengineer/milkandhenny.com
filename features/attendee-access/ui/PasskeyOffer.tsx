import { useState } from "react";

import { setStored } from "@/lib/client/storage";
import {
  passkeyMethod,
  passkeyProblem,
  registerPasskey,
  type PasskeySetup,
} from "./passkey-device";

/** Asked once, straight after a code: the only moment somebody knows why they'd want this. */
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

  async function leave() {
    setBusy(true);
    setStored("passkeyOffered", "1");
    await onDone();
  }

  async function add() {
    setBusy(true);
    setMessage("");
    try {
      await registerPasskey(
        setup,
        method === "Face ID" ? "iPhone" : method ? "Android" : "This device",
      );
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
          ? `Use ${method} to get back in. It takes a second.`
          : "Use this device to get back in. It takes a second."}
      </p>
      <button
        type="button"
        disabled={busy}
        aria-busy={busy}
        onClick={() => void add()}
        className="mh-action mh-action--primary mt-8 w-full disabled:opacity-45"
      >
        {busy ? "One sec…" : method ? `Set up ${method}` : "Set up a passkey"}
      </button>
      <button
        type="button"
        disabled={busy}
        onClick={() => void leave()}
        className="mh-action mh-action--quiet mt-3"
      >
        Not now
      </button>
      {message ? (
        <p role="alert" className="mt-5 font-mono text-xs theme-muted">
          {message}
        </p>
      ) : null}
    </div>
  );
}
