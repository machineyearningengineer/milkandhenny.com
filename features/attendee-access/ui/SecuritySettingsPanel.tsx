import { Disclosure, DisclosureSummary } from "@/components/Disclosure";
import { type FormEvent, useState } from "react";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";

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

export function SecuritySettingsPanel() {
  const navigate = useNavigate();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { data: accountView } = useSuspenseQuery(myAccountQuery);
  const { passkeys, totp } = accountView.security;
  const { confirm, dialog } = useActionDialog();
  const [enrollment, setEnrollment] = useState<Enrollment | null>(null);
  const [totpCode, setTotpCode] = useState("");
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [tested, setTested] = useState<{ id: string; words: string } | null>(null);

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
      if (!begun.ok) throw new Error(begun.error);
      const passkey = await registerPasskey(begun.value, deviceName(navigator.userAgent));
      setPasskeys((current) => [passkey, ...current]);
      setMessage("Passkey added. You can use it from the sign-in screen.");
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

  return (
    <Disclosure className="mt-10 border-t theme-border pt-2">
      <DisclosureSummary className="min-h-11 cursor-pointer py-3 font-mono text-xs underline">
        sign-in security
      </DisclosureSummary>
      <div className="py-3">
        <section aria-labelledby="passkeys-heading">
          <h2 id="passkeys-heading" className="font-serif text-2xl">
            Passkeys
          </h2>
          <p className="mt-2 max-w-lg font-mono text-micro leading-relaxed theme-muted">
            Sign in with your face, your fingerprint or your screen lock. None of it reaches this
            site.
          </p>
          {passkeys.length ? (
            <ul className="mt-4 divide-y border-y theme-border">
              {passkeys.map((passkey) => (
                <PasskeyRow
                  key={passkey.id}
                  passkey={passkey}
                  busy={busy}
                  tested={tested?.id === passkey.id ? tested.words : ""}
                  onTest={() => void tryPasskey(passkey)}
                  onRename={renamePasskey}
                  onRemove={() => void removePasskey(passkey)}
                />
              ))}
            </ul>
          ) : (
            <p className="mt-4 font-mono text-xs theme-muted">No passkeys saved yet.</p>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() => void addPasskey()}
            className="mh-action mh-action--secondary mt-5"
          >
            add a passkey
          </button>
        </section>

        <section className="mt-9 border-t theme-border pt-7" aria-labelledby="totp-heading">
          <h2 id="totp-heading" className="font-serif text-2xl">
            Authenticator app
          </h2>
          <p className="mt-2 max-w-lg font-mono text-micro leading-relaxed theme-muted">
            Optional six-digit TOTP codes work with Bitwarden and standard authenticator apps. They
            protect email sign-in, but passkeys remain safer because TOTP codes can be phished.
          </p>
          {totp.enabled ? (
            <div className="mt-4 border-y theme-border py-4">
              <p className="font-mono text-xs">
                enabled · {totp.recoveryCodesRemaining} unused recovery codes
              </p>
              <button
                type="button"
                disabled={busy}
                onClick={() => void replaceRecoveryCodes()}
                className="mh-action mh-action--secondary mr-3 mt-4"
              >
                replace recovery codes
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void disableAuthenticator()}
                className="mh-action mh-action--danger mt-4"
              >
                disable authenticator app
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
                  className="mh-action disabled:opacity-45"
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
              className="mh-action mh-action--secondary mt-4"
            >
              set up authenticator app
            </button>
          )}
        </section>

        {recoveryCodes.length ? (
          <section className="mt-7 border-y theme-border py-5" aria-labelledby="recovery-heading">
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

        {message ? (
          <p role="status" aria-live="polite" className="mt-5 font-mono text-xs theme-muted">
            {message}
          </p>
        ) : null}
        {dialog}
      </div>
    </Disclosure>
  );
}

/** One line until they ask to change it, so several passkeys read as a list and not as several forms. */
function PasskeyRow({
  passkey,
  busy,
  tested,
  onTest,
  onRename,
  onRemove,
}: {
  passkey: Passkey;
  busy: boolean;
  tested: string;
  onTest: () => void;
  onRename: (id: string, label: string) => Promise<boolean>;
  onRemove: () => void;
}) {
  const [label, setLabel] = useState(passkey.label);
  const [editing, setEditing] = useState(false);
  if (editing)
    return (
      <li className="py-4">
        <form
          onSubmit={async (event) => {
            event.preventDefault();
            if (label === passkey.label || (await onRename(passkey.id, label))) setEditing(false);
          }}
        >
          <label className="block font-mono text-micro theme-muted">
            passkey name
            <input
              value={label}
              onChange={(event) => setLabel(event.target.value)}
              minLength={1}
              maxLength={80}
              required
              autoFocus
              className="mt-2 min-h-11 w-full border theme-border bg-background px-3 font-mono text-base text-foreground sm:text-sm"
            />
          </label>
          <div className="mt-3 flex items-center gap-3">
            <button type="submit" disabled={busy} className="mh-action mh-action--primary">
              save
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setLabel(passkey.label);
                setEditing(false);
              }}
              className="mh-action mh-action--quiet"
            >
              back
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={onRemove}
              className="mh-action mh-action--danger ml-auto"
            >
              remove
            </button>
          </div>
        </form>
      </li>
    );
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
          onClick={() => setEditing(true)}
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
