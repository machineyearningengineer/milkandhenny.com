import { SONG_RETURN } from "@/features/attendee-access/types";
import { managedEvent } from "@/features/invitation/types";
import { useCallback, useEffect, useRef, useState } from "react";
import { createFileRoute, Link, useNavigate, useRouter } from "@tanstack/react-router";

import {
  inspectAttendeeAccessLinkFn,
  verifyAttendeeAccessFn,
} from "@/features/attendee-access/access.functions";
import { PasskeyOffer } from "@/features/attendee-access/ui/PasskeyOffer";
import {
  preparePasskeyOffer,
  type PasskeySetup,
} from "@/features/attendee-access/ui/passkey-device";
import { safeReturnTo } from "@/features/attendee-access/types";
import { resetAuthenticatedData } from "@/lib/client/reset-authenticated-data";
import { SITE_NAME } from "@/lib/shared/config";
import { buildSeoHead } from "@/lib/shared/seo";

type AccessVerificationSearch = {
  returnTo: string;
};

export const Route = createFileRoute("/access_/verify")({
  validateSearch: (search: Record<string, unknown>): AccessVerificationSearch => ({
    returnTo: safeReturnTo(search.returnTo),
  }),
  preload: false,
  head: () =>
    buildSeoHead({
      title: `Confirm sign-in — ${SITE_NAME}`,
      description: "Confirm a private Milk & Henny access link.",
      path: "/access/verify",
      robots: "noindex, nofollow",
      referrer: "no-referrer",
    }),
  component: AccessVerificationPage,
});

function AccessVerificationPage() {
  const navigate = useNavigate();
  const router = useRouter();
  const search = Route.useSearch();
  const credential = useRef<{ challengeId: string; token: string } | null>(null);
  const inspectionStarted = useRef(false);
  const [available, setAvailable] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [returnTo, setReturnTo] = useState(search.returnTo);
  const managing = managedEvent(returnTo);
  const [offer, setOffer] = useState<{ setup: PasskeySetup; destination: string }>();

  const continueTo = useCallback(
    async (destination: string) => {
      if (managedEvent(destination) || destination === SONG_RETURN)
        return window.location.replace(destination);
      await navigate({ to: destination, replace: true });
    },
    [navigate],
  );

  useEffect(() => {
    if (inspectionStarted.current) return;
    inspectionStarted.current = true;
    const fragment = new URLSearchParams(window.location.hash.slice(1));
    const challengeId = fragment.get("challenge");
    const token = fragment.get("token");

    // Fragments never reach the server. Remove the bearer credential from browser history before
    // sending it to the inspection endpoint or presenting the deliberate confirmation action.
    window.history.replaceState(null, "", "/access/verify");
    if (!challengeId || !token) {
      void navigate({
        to: "/access",
        search: { returnTo: search.returnTo, issue: "invalid" },
        replace: true,
      });
      return;
    }
    credential.current = { challengeId, token };
    let cancelled = false;
    void inspectAttendeeAccessLinkFn({ data: credential.current })
      .then((result) => {
        if (cancelled) return;
        // The emailed link does not name the page, so take it from the original request.
        const destination = result.returnTo ?? search.returnTo;
        setReturnTo(destination);
        if (result.available) {
          setAvailable(true);
          return;
        }
        credential.current = null;
        if ("signedIn" in result && result.signedIn) {
          void continueTo(destination);
          return;
        }
        void navigate({
          to: "/access",
          search: { returnTo: destination, issue: result.issue ?? "invalid" },
          replace: true,
        });
      })
      .catch(() => {
        if (!cancelled)
          setMessage("Couldn’t check this link. Open it from the email again to retry.");
      });
    return () => {
      cancelled = true;
    };
  }, [continueTo, navigate, search.returnTo]);

  async function finish(destination: string) {
    await resetAuthenticatedData(router);
    await continueTo(destination);
  }

  async function confirm() {
    if (!credential.current) return;
    setBusy(true);
    setMessage("");
    try {
      const result = await verifyAttendeeAccessFn({
        data: credential.current,
      });
      if (!result.ok) throw new Error(result.error);
      credential.current = null;
      const destination = result.value.returnTo ?? returnTo;
      const setup = await preparePasskeyOffer(destination);
      if (setup) return setOffer({ setup, destination });
      await finish(destination);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "That link could not be verified");
      setBusy(false);
    }
  }

  if (offer)
    return (
      <main id="main" className="mx-auto flex min-h-screen w-full max-w-md flex-col px-6 py-12">
        <PasskeyOffer setup={offer.setup} onDone={() => finish(offer.destination)} />
      </main>
    );

  return (
    <main id="main" className="mx-auto flex min-h-screen w-full max-w-md flex-col px-6 py-12">
      <Link
        to="/"
        className="inline-flex min-h-11 w-fit items-center font-mono text-micro theme-muted hover:opacity-60"
      >
        milk &amp; henny
      </Link>
      <div className="my-auto py-14">
        <h1 className="font-serif text-5xl leading-tight">
          {managing ? "Open my RSVP?" : "Sign in to Milk & Henny?"}
        </h1>
        <button
          type="button"
          disabled={!available || busy}
          aria-busy={busy}
          onClick={() => void confirm()}
          className="mh-action mh-action--primary mt-8 w-full disabled:opacity-45"
        >
          {busy ? "one sec…" : managing ? "Open my RSVP" : "Sign in"}
        </button>
        <p className="mt-5 font-serif text-lg leading-relaxed theme-muted">
          Didn’t ask for this? Close the page.
        </p>
        {message ? (
          <p role="alert" className="mt-5 font-mono text-xs theme-muted">
            {message}
          </p>
        ) : null}
      </div>
    </main>
  );
}
