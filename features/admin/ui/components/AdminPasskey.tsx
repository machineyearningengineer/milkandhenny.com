import { useState } from "react";

import { getAdminAccessFn } from "@/features/auth/auth.functions";
import { beginPasskeyRegistrationFn } from "@/features/attendee-access/passkeys.functions";
import {
  deviceName,
  passkeyProblem,
  registerPasskey,
} from "@/features/attendee-access/ui/passkey-device";
import { PasskeySignIn } from "@/features/attendee-access/ui/PasskeySignIn";

/** The way in for somebody on the team: their own passkey, set up here if they haven't got one yet. */
export function AdminPasskey({
  returnTo,
  onTeam,
  hasPasskey,
}: {
  returnTo: string;
  /** Signed in as somebody who is an admin, so a passkey is all that is missing. */
  onTeam: boolean;
  hasPasskey: boolean;
}) {
  const [ready, setReady] = useState(hasPasskey || !onTeam);
  const [busy, setBusy] = useState(false);
  const [signInAgain, setSignInAgain] = useState(false);
  const [message, setMessage] = useState("");

  async function setUp() {
    setBusy(true);
    setMessage("");
    try {
      const begun = await beginPasskeyRegistrationFn();
      if (!begun.ok) {
        if (begun.code === "FRESH_SIGN_IN_REQUIRED") return setSignInAgain(true);
        throw new Error(begun.error);
      }
      await registerPasskey(begun.value, deviceName(navigator.userAgent));
      // A phone only asks for a face straight after a tap, so going in is one more.
      setReady(true);
    } catch (error) {
      setMessage(passkeyProblem(error, "Use the password instead."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={onTeam ? "mb-10" : "mt-3"}>
      {onTeam ? (
        <p className="mb-4 font-serif text-lg leading-snug">
          {ready
            ? "Use your passkey to go in."
            : "Get in the way you unlock your phone. Your face or fingerprint is your passkey."}
        </p>
      ) : null}
      {ready ? (
        <PasskeySignIn
          returnTo={returnTo}
          conditional={false}
          secondary={!onTeam}
          className=""
          label="use a passkey"
          onAuthenticated={async () => {
            const access = await getAdminAccessFn();
            if (access.isAuthed) window.location.assign(returnTo);
            else setMessage("That passkey isn't on the admin team. Use the password.");
          }}
        />
      ) : signInAgain ? (
        <a
          href={`/access?returnTo=${encodeURIComponent(returnTo)}`}
          className="mh-action mh-action--primary w-full"
        >
          sign in again first
        </a>
      ) : (
        <button
          type="button"
          disabled={busy}
          onClick={() => void setUp()}
          className="mh-action mh-action--primary w-full disabled:opacity-45"
        >
          {busy ? "one sec…" : "set up a passkey"}
        </button>
      )}
      {message ? (
        <p role="alert" className="mt-3 font-mono text-xs theme-muted">
          {message}
        </p>
      ) : null}
    </div>
  );
}
