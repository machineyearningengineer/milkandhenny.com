"use client";

import { useCallback, useRef } from "react";
import {
  authenticateWithPasskey,
  passkeyProblem,
} from "@/features/attendee-access/ui/passkey-device";
import { useActionDialog } from "@/hooks/useActionDialog";
import { useAdminScope } from "@/features/admin/ui/hooks/useAdminDraftState";
import { getAdminAccessFn, signInAdminHere } from "./auth.functions";
import type { EnsureStepUp } from "./step-up";

type StepUpReply = {
  token?: unknown;
  error?: unknown;
  code?: unknown;
  expiresInSeconds?: unknown;
  routineExpiresInSeconds?: unknown;
};

const STEP_UP_HEADER = "x-admin-step-up";

/** What the server said was missing. Every one of these is a refusal, made before anything changed. */
async function refusal(
  res: Response,
): Promise<"signed-out" | "step-up" | "wrong-password" | undefined> {
  if (res.status !== 401 && res.status !== 428) return undefined;
  const data = (await res
    .clone()
    .json()
    .catch(() => null)) as { code?: unknown } | null;
  if (data?.code === "STEP_UP_INVALID" || data?.code === "STEP_UP_REQUIRED") return "step-up";
  if (data?.code === "PASSWORD_INVALID") return "wrong-password";
  return res.status === 401 ? "signed-out" : undefined;
}

/**
 * Shared client-side admin step-up helpers.
 *
 * Used by:
 * - `app/admin/AdminDashboard.tsx`
 */

export function useAdminAuth() {
  const scope = useAdminScope();
  // Step-up is operational state; keep it in refs to avoid re-render churn.
  const stepUpRef = useRef({ token: "", strict: 0, routine: 0 });
  const signingInRef = useRef<Promise<boolean> | null>(null);
  const {
    confirm: confirmStepUp,
    prompt: promptStepUp,
    dialog: authDialog,
    isOpen: authDialogOpen,
  } = useActionDialog();

  /** Asks for the password until it's right. Null means they gave up. */
  const askPassword = useCallback(
    async <T>(
      title: string,
      description: string,
      attempt: (password: string) => Promise<T | "wrong">,
      cancelLabel?: string,
    ): Promise<T | null> => {
      for (let wrong = false; ; wrong = true) {
        const password = await promptStepUp({
          title,
          description: wrong ? `That didn’t work. ${description}` : description,
          label: "Admin password",
          inputType: "password",
          autoComplete: "current-password",
          confirmLabel: "verify",
          cancelLabel,
          required: true,
        });
        if (!password) return null;
        const result = await attempt(password);
        if (result !== "wrong") return result;
      }
    },
    [promptStepUp],
  );

  /** Signs back in over the page, so a half-finished task is still there. */
  const signInAgain = useCallback((): Promise<boolean> => {
    const run = async () => {
      // A 401 can also mean this admin isn't allowed to do it, and signing in wouldn't help.
      if ((await getAdminAccessFn()).isAuthed) return false;
      const done = await askPassword(
        "You’ve been signed out",
        "Type the admin password and this carries on from where you were.",
        async (password) => {
          const data = new FormData();
          data.set("password", password);
          return (await signInAdminHere({ data })) || "wrong";
        },
        "sign in another way",
      );
      stepUpRef.current = { token: "", strict: 0, routine: 0 };
      const access = done ? await getAdminAccessFn() : null;
      if (access?.isAuthed && access.draftScope === scope) return true;
      // Somebody else, or they gave up: start from the sign-in page instead of carrying on as them.
      window.location.reload();
      return false;
    };
    signingInRef.current ??= run().finally(() => {
      signingInRef.current = null;
    });
    return signingInRef.current;
  }, [askPassword, scope]);

  const ensureStepUpToken = useCallback<EnsureStepUp>(
    async (level = "strict") => {
      if (stepUpRef.current.token && Date.now() < stepUpRef.current[level] - 5_000) {
        return { ok: true, token: stepUpRef.current.token };
      }

      const requestStepUp = async (password?: string) => {
        const send = () =>
          fetch("/api/admin/step-up", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ level, ...(password ? { password } : {}) }),
          });
        let res = await send();
        if ((await refusal(res)) === "signed-out" && (await signInAgain())) res = await send();
        return { res, data: (await res.json().catch(() => ({}))) as StepUpReply };
      };

      let reply = await requestStepUp();
      if (reply.data.code === "FRESH_PASSKEY_REQUIRED") {
        // Verify in place so the action the administrator pressed can carry on.
        const confirmed = await confirmStepUp({
          title: "Confirm it’s you",
          description: "Use your passkey again to carry on.",
          confirmLabel: "use passkey",
        });
        if (!confirmed) return { ok: false, cancelled: true };
        try {
          await authenticateWithPasskey("/admin");
        } catch (error) {
          return { ok: false, error: passkeyProblem(error, "Try again.") };
        }
        reply = await requestStepUp();
      }
      if (reply.data.code === "PASSWORD_REQUIRED") {
        const answered = await askPassword(
          "Confirm it’s you",
          level === "routine"
            ? "Type the admin password again to carry on. We won’t ask again for an hour while you go through guests."
            : "Type the admin password again to carry on. We won’t ask again for five minutes.",
          async (password) => {
            const next = await requestStepUp(password);
            return next.data.code === "PASSWORD_INVALID" ? "wrong" : next;
          },
        );
        if (!answered) return { ok: false, cancelled: true };
        reply = answered;
      }

      const { res, data } = reply;
      const token = typeof data.token === "string" ? data.token : "";
      if (!res.ok || !token) {
        return {
          ok: false,
          error: typeof data.error === "string" ? data.error : "Step-up verification failed",
        };
      }
      const until = (seconds: unknown) =>
        typeof seconds === "number" ? Date.now() + seconds * 1000 : 0;
      stepUpRef.current = {
        token,
        strict: until(data.expiresInSeconds),
        routine: until(data.routineExpiresInSeconds),
      };
      return { ok: true, token };
    },
    [askPassword, confirmStepUp, signInAgain],
  );

  /**
   * Fetches, and when the server refuses because the sign-in or the confirmation ran out, asks for it
   * and sends the same request once more. It was refused before it did anything, so nothing runs twice.
   */
  const authFetch = useCallback(
    async (url: string, options: RequestInit = {}) => {
      const headers = { ...(options.headers as Record<string, string>) };
      const res = await fetch(url, { ...options, headers });
      const why = await refusal(res);
      if (why === "signed-out") {
        if (!(await signInAgain())) return res;
      } else if (why === "step-up") stepUpRef.current = { token: "", strict: 0, routine: 0 };
      else return res;

      // A confirmation belongs to one sign-in, so the old one is no use now.
      if (headers[STEP_UP_HEADER]) {
        const stepUp = await ensureStepUpToken();
        if (!stepUp.ok) return res;
        headers[STEP_UP_HEADER] = stepUp.token;
      }
      return fetch(url, { ...options, headers });
    },
    [ensureStepUpToken, signInAgain],
  );

  const withStepUpHeaders = useCallback(
    (token: string, extra?: Record<string, string>): Record<string, string> => ({
      ...(extra ?? {}),
      [STEP_UP_HEADER]: token,
    }),
    [],
  );

  return {
    authFetch,
    ensureStepUpToken,
    withStepUpHeaders,
    authDialog,
    authDialogOpen,
  };
}
