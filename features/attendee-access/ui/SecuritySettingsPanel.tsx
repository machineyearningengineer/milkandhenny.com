import { type FormEvent, useEffect, useState } from "react";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";

import { useActionDialog } from "@/hooks/useActionDialog";
import { copyText } from "@/lib/client/share";
import { resetAuthenticatedData } from "@/lib/client/reset-authenticated-data";
import { myAccountQuery } from "../account.queries";
import {
  beginPasskeyRegistrationFn,
  renamePasskeyFn,
  revokePasskeyFn,
} from "../passkeys.functions";
import {
  beginTotpEnrollmentFn,
  disableTotpFn,
  finishTotpEnrollmentFn,
  regenerateRecoveryCodesFn,
} from "../totp.functions";
import { QuickCheck } from "./QuickCheck";
import { deviceName, passkeyProblem, registerPasskey, testPasskey } from "./passkey-device";

type Passkey = {
  id: string;
  label: string;
  createdAt: string;
  lastUsedAt?: string;
  backedUp: boolean;
  deviceType: "singleDevice" | "multiDevice";
};

type Totp = {
  enabled: boolean;
  label?: string;
  createdAt?: string;
  lastUsedAt?: string;
  recoveryCodesRemaining: number;
};

type Enrollment = {
  enrollmentId: string;
  secret: string;
  qrDataUrl: string;
};

/** Three steps of the account page that share what they are in the middle of: the list, one passkey, and the app. */
export function SecuritySettingsPanel({
  step,
  passkeys,
  totp,
  passkey: chosen,
  onOpen,
  onEdit,
  onBack,
}: {
  step: "signing-in" | "passkey" | "authenticator";
  passkeys: Passkey[];
  totp: Totp;
  passkey?: Passkey;
  onOpen: (step: "authenticator") => void;
  onEdit: (passkeyId: string) => void;
  onBack: () => void;
}) {
  const navigate = useNavigate();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { confirm, dialog } = useActionDialog();
  const [enrollment, setEnrollment] = useState<Enrollment | null>(null);
  const [totpCode, setTotpCode] = useState("");
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  // The server wants a recent sign-in before this. They do it here and carry on.
  const [checking, setChecking] = useState(false);
  const [tested, setTested] = useState<{ id: string; words: string } | null>(null);
  // What was said about one step means nothing on the next.
  useEffect(() => {
    setMessage("");
    setChecking(false);
    setTested(null);
  }, [step]);

  function setPasskeys(update: (current: Passkey[]) => Passkey[]) {
    queryClient.setQueryData(myAccountQuery.queryKey, (current) =>
      current
        ? {
            ...current,
            security: { ...current.security, passkeys: update(current.security.passkeys) },
          }
        : current,
    );
  }

  function setTotp(update: (current: Totp) => Totp) {
    queryClient.setQueryData(myAccountQuery.queryKey, (current) =>
      current
        ? { ...current, security: { ...current.security, totp: update(current.security.totp) } }
        : current,
    );
  }

  async function addPasskey() {
    setBusy(true);
    setMessage("");
    try {
      const begun = await beginPasskeyRegistrationFn();
      if (!begun.ok) {
        if (begun.code === "FRESH_SIGN_IN_REQUIRED") return setChecking(true);
        throw new Error(begun.error);
      }
      const passkey = await registerPasskey(begun.value, deviceName(navigator.userAgent));
      setPasskeys((current) => [passkey, ...current]);
      setMessage("Done. Next time, no code on this device.");
    } catch (error) {
      setMessage(passkeyProblem(error));
    } finally {
      setBusy(false);
    }
  }

  async function renamePasskey(passkeyId: string, label: string) {
    setBusy(true);
    setMessage("");
    try {
      const result = await renamePasskeyFn({ data: { passkeyId, label } });
      if (result.ok) {
        setPasskeys((current) =>
          current.map((passkey) => (passkey.id === passkeyId ? result.value.passkey : passkey)),
        );
        return true;
      }
      setMessage(result.error);
    } catch {
      setMessage("The passkey could not be renamed. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
    return false;
  }

  async function tryPasskey(passkey: Passkey) {
    setBusy(true);
    setMessage("");
    setTested(null);
    try {
      await testPasskey(passkey.id);
      setPasskeys((current) =>
        current.map((item) =>
          item.id === passkey.id ? { ...item, lastUsedAt: new Date().toISOString() } : item,
        ),
      );
      setTested({ id: passkey.id, words: "It works. You can sign in with this one." });
    } catch (error) {
      const cancelled = error instanceof Error && error.name === "NotAllowedError";
      setTested({
        id: passkey.id,
        words: cancelled
          ? "That didn't finish. You cancelled, or this passkey isn't on this device."
          : passkeyProblem(error),
      });
    } finally {
      setBusy(false);
    }
  }

  async function removePasskey(passkey: Passkey) {
    if (
      !(await confirm({
        eyebrow: "sign-in security",
        title: `Remove ${passkey.label}?`,
        description: "This passkey will stop working and every device will be signed out.",
        confirmLabel: "remove passkey",
        intent: "danger",
      }))
    ) {
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      const result = await revokePasskeyFn({ data: { passkeyId: passkey.id } });
      if (!result.ok) {
        setMessage(result.error);
        return;
      }
      await navigate({ to: "/access", search: { returnTo: "/my" }, replace: true });
      await resetAuthenticatedData(router);
    } catch {
      setMessage("The passkey could not be removed. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  async function beginTotp() {
    setBusy(true);
    setMessage("");
    try {
      const result = await beginTotpEnrollmentFn();
      if (result.ok) setEnrollment(result.value);
      else if (result.code === "FRESH_SIGN_IN_REQUIRED") setChecking(true);
      else setMessage(result.error);
    } catch {
      setMessage("Authenticator setup could not start. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  async function finishTotp(event: FormEvent) {
    event.preventDefault();
    if (!enrollment) return;
    setBusy(true);
    setMessage("");
    try {
      const result = await finishTotpEnrollmentFn({
        data: { enrollmentId: enrollment.enrollmentId, token: totpCode },
      });
      if (result.ok) {
        setRecoveryCodes(result.value.recoveryCodes);
        setTotp(() => ({
          enabled: true,
          label: "Authenticator app",
          createdAt: new Date().toISOString(),
          recoveryCodesRemaining: result.value.recoveryCodes.length,
        }));
        setEnrollment(null);
        setTotpCode("");
        setMessage("Authenticator app enabled. Save the recovery codes now.");
      } else {
        setMessage(result.error);
      }
    } catch {
      setMessage("The authenticator code could not be checked. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function disableAuthenticator() {
    if (
      !(await confirm({
        eyebrow: "sign-in security",
        title: "Disable authenticator-app MFA?",
        description: "All recovery codes will be deleted and every device will be signed out.",
        confirmLabel: "disable MFA",
        intent: "danger",
      }))
    ) {
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      const result = await disableTotpFn();
      if (!result.ok) {
        setMessage(result.error);
        return;
      }
      await navigate({ to: "/access", search: { returnTo: "/my" }, replace: true });
      await resetAuthenticatedData(router);
    } catch {
      setMessage("Authenticator MFA could not be disabled. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  async function replaceRecoveryCodes() {
    if (
      !(await confirm({
        eyebrow: "account recovery",
        title: "Replace every recovery code?",
        description: "Every older recovery code will stop working immediately.",
        confirmLabel: "replace codes",
        intent: "default",
      }))
    ) {
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      const result = await regenerateRecoveryCodesFn();
      if (result.ok) {
        setRecoveryCodes(result.value.recoveryCodes);
        setTotp((current) => ({
          ...current,
          recoveryCodesRemaining: result.value.recoveryCodes.length,
        }));
        setMessage("Recovery codes replaced. Save the new set now.");
      } else {
        setMessage(result.error);
      }
    } catch {
      setMessage("Recovery codes could not be replaced. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  async function copyRecoveryCodes() {
    const copied = await copyText(recoveryCodes.join("\n"));
    setMessage(
      copied
        ? "Recovery codes copied. Store them somewhere private."
        : "Copy was blocked. Select and save each recovery code manually.",
    );
  }

  async function copyEnrollmentSecret() {
    if (!enrollment) return;
    const copied = await copyText(enrollment.secret);
    setMessage(
      copied
        ? "Authenticator setup secret copied. Keep it private."
        : "Copy was blocked. Select the setup secret manually.",
    );
  }

  if (checking)
    return (
      <QuickCheck
        returnTo={`/my?show=${step}`}
        onCancel={() => setChecking(false)}
        onDone={() => {
          setChecking(false);
          // A phone only asks for a face straight after a tap, so a passkey waits for one more.
          if (step === "authenticator") void beginTotp();
          else setMessage("That's you. Now tap to set this one up.");
        }}
      />
    );

  return (
    <div key={step} className="account-step mt-6">
      {recoveryCodes.length ? (
        <section className="mb-8 border theme-border-strong p-5" aria-labelledby="recovery-heading">
          <h2 id="recovery-heading" className="font-serif text-2xl">
            Save these recovery codes
          </h2>
          <p className="mt-2 font-mono text-micro leading-relaxed theme-muted">
            Each code works once. They will not be shown again.
          </p>
          <ul className="mt-4 grid grid-cols-2 gap-2 font-mono text-xs">
            {recoveryCodes.map((code) => (
              <li key={code}>{code}</li>
            ))}
          </ul>
          <button
            type="button"
            onClick={() => void copyRecoveryCodes()}
            className="mh-action mh-action--primary mt-5"
          >
            copy recovery codes
          </button>
        </section>
      ) : null}
      {step === "signing-in" ? (
        <>
          <p className="font-mono text-xs theme-muted">
            Get in the way you unlock your phone, with a passkey instead of a code. Your face and
            fingerprint never leave it.
          </p>
          <ul className="mt-5">
            {passkeys.map((passkey) => (
              <PasskeyRow
                key={passkey.id}
                passkey={passkey}
                busy={busy}
                tested={tested?.id === passkey.id ? tested.words : ""}
                onTest={() => void tryPasskey(passkey)}
                onEdit={() => onEdit(passkey.id)}
              />
            ))}
            <li className="flex min-h-16 items-center justify-between gap-4 py-3">
              <span>
                <span className="block font-mono text-sm">Authenticator app</span>
                <span className="mt-1 block font-mono text-micro theme-muted">
                  {totp.enabled ? "on" : "a code as well, when you use email"}
                </span>
              </span>
              <button
                type="button"
                onClick={() => onOpen("authenticator")}
                aria-label={totp.enabled ? "edit authenticator app" : "set up authenticator app"}
                className="mh-action mh-action--quiet shrink-0 whitespace-nowrap"
              >
                {totp.enabled ? "edit" : "set up"}
              </button>
            </li>
          </ul>
          <button
            type="button"
            disabled={busy}
            onClick={() => void addPasskey()}
            className="mh-action mh-action--primary mt-6 w-full"
          >
            set up this device
          </button>
        </>
      ) : step === "passkey" && chosen ? (
        <PasskeyForm
          key={chosen.id}
          passkey={chosen}
          busy={busy}
          onRename={async (label) => {
            if (label === chosen.label || (await renamePasskey(chosen.id, label))) onBack();
          }}
          onRemove={() => void removePasskey(chosen)}
        />
      ) : (
        <>
          <p className="font-mono text-xs theme-muted">
            A six-digit code from an app like Bitwarden, asked for after an email sign-in. A passkey
            is safer and quicker.
          </p>
          {totp.enabled ? (
            <div className="mt-6">
              <p className="font-mono text-sm">
                It's on. {totp.recoveryCodesRemaining} recovery codes left.
              </p>
              <button
                type="button"
                disabled={busy}
                onClick={() => void replaceRecoveryCodes()}
                className="mh-action mh-action--secondary mt-6 w-full"
              >
                get new recovery codes
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void disableAuthenticator()}
                className="mh-action mh-action--danger mt-3 w-full"
              >
                turn it off
              </button>
            </div>
          ) : enrollment ? (
            <form onSubmit={finishTotp} className="mt-5">
              <img
                src={enrollment.qrDataUrl}
                alt="QR code for adding this account to an authenticator app"
                width={320}
                height={320}
                className="max-w-full"
              />
              <p className="mt-3 max-w-md font-mono text-micro leading-relaxed theme-muted">
                Scan the QR code in Bitwarden or another authenticator. If scanning is unavailable,
                enter this secret manually:
              </p>
              <code className="mt-2 block break-all font-mono text-xs">{enrollment.secret}</code>
              <button
                type="button"
                onClick={() => void copyEnrollmentSecret()}
                className="mh-action mh-action--quiet mt-2"
              >
                copy setup secret
              </button>
              <label htmlFor="enrollment-code" className="mt-5 block font-mono text-xs">
                six-digit code
              </label>
              <input
                id="enrollment-code"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]{6}"
                minLength={6}
                maxLength={6}
                required
                value={totpCode}
                onChange={(event) => setTotpCode(event.target.value.replace(/\D/g, "").slice(0, 6))}
                className="mt-2 min-h-11 w-full max-w-sm border theme-border bg-background px-3 font-mono text-lg tracking-widest"
              />
              <div className="mt-4 flex flex-wrap gap-3">
                <button
                  type="submit"
                  disabled={busy || totpCode.length !== 6}
                  className="mh-action mh-action--primary disabled:opacity-45"
                >
                  verify and enable
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setEnrollment(null);
                    setTotpCode("");
                    setMessage("");
                  }}
                  className="mh-action mh-action--quiet"
                >
                  cancel setup
                </button>
              </div>
            </form>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={() => void beginTotp()}
              className="mh-action mh-action--primary mt-6 w-full"
            >
              set it up
            </button>
          )}
        </>
      )}
      {message ? (
        <p role="status" aria-live="polite" className="mt-5 font-mono text-xs">
          {message}
        </p>
      ) : null}
      {dialog}
    </div>
  );
}

/** One line each, so several passkeys read as a list. Changing one is its own step. */
function PasskeyRow({
  passkey,
  busy,
  tested,
  onTest,
  onEdit,
}: {
  passkey: Passkey;
  busy: boolean;
  tested: string;
  onTest: () => void;
  onEdit: () => void;
}) {
  return (
    <li className="py-3">
      <div className="flex items-center gap-4">
        <div className="min-w-0 flex-1">
          <p className="break-words font-mono text-sm">{passkey.label}</p>
          <p className="mt-1 font-mono text-micro theme-muted">
            {passkey.lastUsedAt
              ? `last used ${new Date(passkey.lastUsedAt).toLocaleDateString("en-GB")}`
              : `added ${new Date(passkey.createdAt).toLocaleDateString("en-GB")}`}
          </p>
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={onTest}
          aria-label={`test ${passkey.label}`}
          className="mh-action mh-action--quiet"
        >
          test
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={onEdit}
          aria-label={`edit ${passkey.label}`}
          className="mh-action mh-action--quiet"
        >
          edit
        </button>
      </div>
      <p role="status" className="mt-2 font-mono text-xs empty:hidden">
        {tested}
      </p>
    </li>
  );
}

function PasskeyForm({
  passkey,
  busy,
  onRename,
  onRemove,
}: {
  passkey: Passkey;
  busy: boolean;
  onRename: (label: string) => Promise<void>;
  onRemove: () => void;
}) {
  const [label, setLabel] = useState(passkey.label);
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void onRename(label);
      }}
    >
      <label className="block font-mono text-xs">
        Name
        <input
          value={label}
          onChange={(event) => setLabel(event.target.value)}
          minLength={1}
          maxLength={80}
          required
          className="mt-2 min-h-12 w-full border theme-border-strong bg-background px-3 font-mono text-base"
        />
      </label>
      <button type="submit" disabled={busy} className="mh-action mh-action--primary mt-4 w-full">
        save
      </button>
      <button
        type="button"
        disabled={busy}
        onClick={onRemove}
        className="mh-action mh-action--danger mt-3 w-full"
      >
        remove
      </button>
    </form>
  );
}
