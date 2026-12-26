import { useEffect, useRef, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";

import {
  inspectSecureLinkFn,
  undoAddedCredentialFn,
} from "@/features/attendee-access/access.functions";
import { SITE_NAME } from "@/lib/shared/config";
import { buildSeoHead } from "@/lib/shared/seo";

export const Route = createFileRoute("/access_/secure")({
  preload: false,
  head: () =>
    buildSeoHead({
      title: `Secure your account — ${SITE_NAME}`,
      description: "Remove something that was added to your account.",
      path: "/access/secure",
      robots: "noindex, nofollow",
      referrer: "no-referrer",
    }),
  component: SecureAccountPage,
});

type Added = NonNullable<Awaited<ReturnType<typeof inspectSecureLinkFn>>>;

/** Where "This wasn't me" goes. One tap, because email apps open links to check them. */
function SecureAccountPage() {
  const token = useRef("");
  const started = useRef(false);
  const [added, setAdded] = useState<Added>();
  const [state, setState] = useState<"checking" | "ready" | "removing" | "done" | "gone">(
    "checking",
  );
  const [message, setMessage] = useState("");

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    token.current = window.location.hash.slice(1);
    window.history.replaceState(null, "", "/access/secure");
    void inspectSecureLinkFn({ data: { token: token.current } })
      .then((found) => {
        if (found) setAdded(found);
        setState(found ? "ready" : "gone");
      })
      .catch(() => setMessage("Couldn’t check this link. Open it from the email again."));
  }, []);

  async function remove() {
    setState("removing");
    setMessage("");
    try {
      const result = await undoAddedCredentialFn({ data: { token: token.current } });
      if (result.ok) return setState("done");
      setMessage(result.error);
    } catch {
      setMessage("That didn’t go through. Try again.");
    }
    setState("ready");
  }

  const thing = added?.kind === "email" ? "email" : "passkey";
  const heading = {
    checking: "One sec…",
    ready: `Remove this ${thing}?`,
    removing: `Remove this ${thing}?`,
    done: "It’s gone.",
    gone: "There’s nothing to remove.",
  }[state];
  const words = {
    checking: "",
    ready: `“${added?.name}” can sign in to your account. This stops it, and signs out every device.`,
    removing: `“${added?.name}” can sign in to your account. This stops it, and signs out every device.`,
    done: `That ${thing} can’t sign in any more, and every device is signed out. Whoever added it may be able to read your email, so change your email password too.`,
    gone: "It’s already been removed, or the link has expired. You can check your account to be sure.",
  }[state];

  return (
    <main id="main" className="mx-auto flex min-h-screen w-full max-w-md flex-col px-6 py-12">
      <Link
        to="/"
        className="inline-flex min-h-11 w-fit items-center font-mono text-micro theme-muted hover:opacity-60"
      >
        milk &amp; henny
      </Link>
      <div className="my-auto py-14" aria-live="polite">
        <h1 className="font-serif text-5xl leading-tight">{heading}</h1>
        {words ? (
          <p className="mt-3 font-serif text-lg leading-relaxed theme-muted [overflow-wrap:anywhere]">
            {words}
          </p>
        ) : null}
        {state === "ready" || state === "removing" ? (
          <>
            <button
              type="button"
              disabled={state === "removing"}
              aria-busy={state === "removing"}
              onClick={() => void remove()}
              className="mh-action mh-action--primary mt-8 w-full disabled:opacity-45"
            >
              {state === "removing" ? "one sec…" : "Remove it"}
            </button>
            <p className="mt-5 font-serif text-lg leading-relaxed theme-muted">
              Was it you? Close the page.
            </p>
          </>
        ) : null}
        {state === "done" || state === "gone" ? (
          <a href="/my" className="mh-action mh-action--primary mt-8 w-full">
            {state === "done" ? "Sign back in" : "Check my account"}
          </a>
        ) : null}
        {message ? (
          <p role="alert" className="mt-5 font-mono text-xs theme-muted">
            {message}
          </p>
        ) : null}
      </div>
    </main>
  );
}
