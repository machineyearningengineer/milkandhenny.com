import { SONG_RETURN } from "@/features/attendee-access/types";
import { firstName, managedEvent } from "@/features/invitation/types";
import { Disclosure, DisclosureSummary } from "@/components/Disclosure";
import { type FormEvent, type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { EmailAddressNotice } from "@/components/EmailAddressNotice";
import { useBrowserProfileForm } from "@/lib/client/browser-profile";
import { resetAuthenticatedData } from "@/lib/client/reset-authenticated-data";
import { requestAttendeeAccessFn, verifyAttendeeAccessFn } from "../access.functions";
import { PasskeyOffer } from "./PasskeyOffer";
import { PasskeySignIn } from "./PasskeySignIn";
import {
  type PasskeyDevice,
  passkeyDevice,
  preparePasskeyOffer,
  type PasskeySetup,
} from "./passkey-device";

type AccessPageProps = { returnTo: string; initialMessage?: string };

export function AccessPage({ returnTo, initialMessage = "" }: AccessPageProps) {
  const requestingSong = returnTo === SONG_RETURN;
  const managing = managedEvent(returnTo);
  const navigate = useNavigate();
  const router = useRouter();
  const { email, setEmail, name, remember } = useBrowserProfileForm();
  const [offer, setOffer] = useState<{ setup: PasskeySetup; destination: string }>();
  // Read after the first paint, which has to match what the server sent.
  const [device, setDevice] = useState<PasskeyDevice>({ here: false, method: null });
  useEffect(() => setDevice(passkeyDevice()), []);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [sentTo, setSentTo] = useState("");
  const [message, setMessage] = useState(initialMessage);
  const emailInputRef = useRef<HTMLInputElement>(null);
  const codeInputRef = useRef<HTMLInputElement>(null);

  const completeSignIn = useCallback(
    async (destination: string) => {
      window.history.replaceState(null, "", window.location.pathname);
      await resetAuthenticatedData(router);
      if (managedEvent(destination) || destination === SONG_RETURN)
        return window.location.replace(destination);
      await navigate({ to: destination, replace: true });
    },
    [navigate, router],
  );

  async function sendEmail() {
    setBusy(true);
    setMessage("");
    try {
      const result = await requestAttendeeAccessFn({ data: { email, returnTo } });
      if (!result.ok) throw new Error(result.error);
      remember({ email });
      setSentTo(email.trim());
      setCode("");
      requestAnimationFrame(() => codeInputRef.current?.focus());
    } catch (error) {
      setSentTo("");
      setMessage(error instanceof Error ? error.message : "The email could not be sent");
    } finally {
      setBusy(false);
    }
  }

  function useDifferentEmail() {
    setSentTo("");
    setCode("");
    setMessage("");
    requestAnimationFrame(() => emailInputRef.current?.focus());
  }

  const verify = useCallback(
    async (payload: Record<string, string>) => {
      setBusy(true);
      setMessage("");
      try {
        const result = await verifyAttendeeAccessFn({ data: payload });
        if (!result.ok) throw new Error(result.error);
        const destination = result.value.returnTo ?? returnTo;
        const setup = await preparePasskeyOffer(destination);
        if (setup) {
          setBusy(false);
          return setOffer({ setup, destination });
        }
        await completeSignIn(destination);
      } catch (error) {
        setMessage(
          error instanceof Error ? error.message : "That access code could not be verified",
        );
        setBusy(false);
      }
    },
    [completeSignIn, returnTo],
  );

  const welcoming = device.here && !sentTo;
  const known = firstName(name);
  const heading = welcoming
    ? `Welcome back${known ? `, ${known}` : ""}`
    : sentTo
      ? "Check your email"
      : requestingSong
        ? "Request a song"
        : managing
          ? "Find my RSVP"
          : "sign in";
  const words = sentTo
    ? `I sent a code to ${sentTo}. It works for 15 minutes.`
    : requestingSong
      ? "Sign in to finish your request. Only the organiser can see who asked."
      : welcoming
        ? ""
        : managing
          ? `Use the email you gave for ${managing.title}.`
          : "";

  if (offer)
    return (
      <main id="main" className="mx-auto flex min-h-screen w-full max-w-md flex-col px-6 py-12">
        <PasskeyOffer setup={offer.setup} onDone={() => completeSignIn(offer.destination)} />
      </main>
    );

  const passkey = (
    <PasskeySignIn
      // Moving it above or below the email must not cancel the browser's own prompt halfway.
      key="passkey"
      returnTo={returnTo}
      conditional={!sentTo}
      onAuthenticated={completeSignIn}
      secondary={!welcoming}
      className={welcoming ? "mt-8" : "mt-3"}
      label={
        welcoming
          ? `Use ${device.method ?? "my passkey"}`
          : device.method
            ? `Use ${device.method} or a passkey`
            : "Use a passkey"
      }
    />
  );

  const emailForm = (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void sendEmail();
      }}
    >
      <label htmlFor="access-email" className="block font-mono text-xs">
        Email
      </label>
      <input
        ref={emailInputRef}
        id="access-email"
        name="email"
        type="email"
        inputMode="email"
        // Conditional passkey mediation requires the WebAuthn autocomplete token.
        // oxlint-disable-next-line jsx-a11y/autocomplete-valid
        autoComplete="username webauthn"
        autoCapitalize="none"
        spellCheck={false}
        required
        value={email}
        onChange={(event) => setEmail(event.target.value)}
        className="mt-2 min-h-12 w-full border-b theme-border-strong bg-transparent px-1 font-mono text-base outline-none placeholder:theme-muted focus:border-foreground"
      />
      <EmailAddressNotice email={email} onAcceptSuggestion={setEmail} />
      <button
        type="submit"
        disabled={busy}
        aria-busy={busy}
        className={`mh-action ${welcoming ? "mh-action--secondary" : "mh-action--primary"} mt-6 w-full justify-between disabled:opacity-45`}
      >
        <span>{busy ? "Sending…" : "Email me a code"}</span>
        <span aria-hidden="true" className="mh-action__cue">
          →
        </span>
      </button>
    </form>
  );

  const enterCode = (
    <Disclosure className="mt-2">
      <DisclosureSummary className="min-h-11 cursor-pointer py-3 font-mono text-xs underline underline-offset-4 transition-opacity hover:opacity-60">
        I already have a code
      </DisclosureSummary>
      <EmailCodeForm
        email={email}
        code={code}
        busy={busy}
        inputRef={codeInputRef}
        onCodeChange={setCode}
        onSubmit={verify}
      />
    </Disclosure>
  );

  return (
    <main id="main" className="mx-auto flex min-h-screen w-full max-w-md flex-col px-6 py-12">
      <Link
        to="/"
        className="inline-flex min-h-11 w-fit items-center font-mono text-micro theme-muted transition-opacity hover:opacity-60"
      >
        milk &amp; henny
      </Link>
      <div className="my-auto py-14">
        <header>
          <h1 className="font-serif text-5xl leading-tight">{heading}</h1>
          {words ? (
            <p
              role={sentTo ? "status" : undefined}
              className="mt-3 font-serif text-lg leading-relaxed theme-muted [overflow-wrap:anywhere]"
            >
              {words}
            </p>
          ) : null}
        </header>

        {sentTo ? (
          <>
            <EmailCodeForm
              email={sentTo}
              code={code}
              busy={busy}
              inputRef={codeInputRef}
              autoFocus
              onCodeChange={setCode}
              onSubmit={verify}
            />
            <div className="mt-5 flex flex-wrap gap-x-5">
              <button
                type="button"
                disabled={busy}
                onClick={() => void sendEmail()}
                className="mh-action mh-action--quiet"
              >
                Send another
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={useDifferentEmail}
                className="mh-action mh-action--quiet"
              >
                Wrong email?
              </button>
            </div>
          </>
        ) : (
          <>
            {welcoming ? passkey : null}
            {welcoming ? (
              <Disclosure className="mt-4">
                <DisclosureSummary className="min-h-11 cursor-pointer py-3 font-mono text-xs underline underline-offset-4 transition-opacity hover:opacity-60">
                  Email me a code instead
                </DisclosureSummary>
                <div className="pt-4">
                  {emailForm}
                  {enterCode}
                </div>
              </Disclosure>
            ) : (
              <div className="mt-8">{emailForm}</div>
            )}
            {welcoming ? null : passkey}
            {welcoming ? null : enterCode}
          </>
        )}

        {message ? (
          <p role="alert" className="mt-5 font-mono text-xs theme-muted">
            {message}
          </p>
        ) : null}
      </div>
    </main>
  );
}

function EmailCodeForm({
  email,
  code,
  busy,
  inputRef,
  autoFocus = false,
  onCodeChange,
  onSubmit,
}: {
  email: string;
  code: string;
  busy: boolean;
  inputRef: RefObject<HTMLInputElement | null>;
  autoFocus?: boolean;
  onCodeChange: (code: string) => void;
  onSubmit: (payload: Record<string, string>) => Promise<void>;
}) {
  return (
    <form
      className="pt-5"
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        void onSubmit({ email, code });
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
          // The last character is the whole of what they came to do.
          if (next.length === 8 && next !== code && email.trim() && !busy)
            void onSubmit({ email, code: next });
        }}
        className="mt-2 min-h-12 w-full border-b theme-border-strong bg-transparent px-1 font-mono text-lg tracking-widest outline-none focus:border-foreground"
      />
      <button
        type="submit"
        disabled={busy || code.length !== 8 || !email.trim()}
        aria-busy={busy}
        className="mh-action mh-action--primary mt-5 w-full disabled:opacity-45"
      >
        {busy ? "Signing in…" : "Sign in"}
      </button>
    </form>
  );
}
