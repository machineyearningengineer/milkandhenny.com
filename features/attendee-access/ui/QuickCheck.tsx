import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";

import { requestAttendeeAccessFn, verifyAttendeeAccessFn } from "../access.functions";
import { myAccountQuery } from "../account.queries";
import { EmailCodeForm } from "./EmailCodeForm";

/**
 * Changing how somebody gets in needs a sign-in from the last few minutes. This does it where they already are:
 * a code to the email they already use, which the server looks up so the page never has to hold it.
 */
export function QuickCheck({
  returnTo,
  onDone,
  onCancel,
}: {
  returnTo: string;
  onDone: () => void;
  onCancel: () => void;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [sentTo, setSentTo] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(true);
  const [message, setMessage] = useState("");
  const input = useRef<HTMLInputElement>(null);

  const send = useCallback(async () => {
    setBusy(true);
    setMessage("");
    try {
      const result = await requestAttendeeAccessFn({ data: { returnTo } });
      if (!result.ok) throw new Error(result.error);
      setSentTo(result.value.sentTo);
      setCode("");
      input.current?.focus();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "The email could not be sent");
    } finally {
      setBusy(false);
    }
  }, [returnTo]);

  // Their tap opened this, so the first code goes by itself. Once: a second would cancel it.
  const asked = useRef(false);
  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    void send();
  }, [send]);

  async function check(entered: string) {
    setBusy(true);
    setMessage("");
    try {
      const result = await verifyAttendeeAccessFn({ data: { code: entered } });
      if (!result.ok) throw new Error(result.error);
      // An authenticator app is asked for on its own page, which comes back here after.
      if (result.value.mfaRequired) return await navigate({ to: "/access/mfa" });
      queryClient.setQueryData(myAccountQuery.queryKey, (current) =>
        current ? { ...current, emailStepUpRequired: false } : current,
      );
      onDone();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "That code could not be checked");
      setCode("");
      setBusy(false);
      input.current?.focus();
    }
  }

  const failed = !sentTo && !busy;
  return (
    <section className="account-step mt-6" aria-labelledby="quick-check">
      <h2 id="quick-check" className="font-serif text-2xl">
        Quick check it's you
      </h2>
      <p role="status" className="mt-2 font-mono text-xs theme-muted [overflow-wrap:anywhere]">
        {sentTo ? `I sent a code to ${sentTo}.` : busy ? "Sending you a code…" : message}
      </p>
      {failed ? (
        <Link
          to="/access"
          search={{ returnTo }}
          className="mh-action mh-action--primary mt-5 w-full"
        >
          sign in again
        </Link>
      ) : (
        <EmailCodeForm
          code={code}
          busy={busy}
          ready={!!sentTo}
          action="that's me"
          acting={sentTo ? "checking…" : "sending…"}
          inputRef={input}
          autoFocus
          onCodeChange={setCode}
          onSubmit={check}
        />
      )}
      {sentTo && message ? (
        <p role="alert" className="mt-4 font-mono text-xs">
          {message}
        </p>
      ) : null}
      <div className="mt-3 flex justify-between gap-4">
        <button
          type="button"
          disabled={busy}
          onClick={() => void send()}
          className="mh-action mh-action--quiet"
        >
          {failed ? "try again" : "send another"}
        </button>
        <button type="button" onClick={onCancel} className="mh-action mh-action--quiet">
          not now
        </button>
      </div>
    </section>
  );
}
