import {
  platformAuthenticatorIsAvailable,
  startAuthentication,
  startRegistration,
} from "@simplewebauthn/browser";

import { getStored, setStored } from "@/lib/client/storage";
import {
  beginPasskeyAuthenticationFn,
  beginPasskeyRegistrationFn,
  finishPasskeyAuthenticationFn,
  finishPasskeyRegistrationFn,
} from "../passkeys.functions";

export type PasskeyDevice = {
  /** A passkey has worked in this browser, so it is the quickest way back in. */
  here: boolean;
  /** What this device calls it, or null when only "passkey" is safe to say. */
  method: string | null;
};

export function passkeyMethod(userAgent: string): string | null {
  if (/iPhone/.test(userAgent)) return "Face ID";
  if (/Android/.test(userAgent)) return "my fingerprint";
  return null;
}

const ASK_AGAIN_AFTER = 14 * 24 * 60 * 60 * 1000;

/** "Not now" isn't never. Typing another code weeks later is when it starts to sound useful. */
export function mayOfferPasskey(offeredAt: string | null, now: number): boolean {
  const asked = Number(offeredAt);
  return !offeredAt || !Number.isFinite(asked) || now - asked > ASK_AGAIN_AFTER;
}

/** What to call a new passkey, so a list of them can be told apart. They can rename it. */
export function deviceName(userAgent: string): string {
  const known = /iPhone|iPad|Android|Macintosh|Windows/.exec(userAgent)?.[0];
  return known === "Macintosh" ? "Mac" : (known ?? "This device");
}

export const passkeyDevice = (): PasskeyDevice => ({
  here: getStored("passkeyHere") === "1",
  method: passkeyMethod(navigator.userAgent),
});

export const rememberPasskeyHere = () => setStored("passkeyHere", "1");

/** The browser's own words here are for developers. Ours are the server's, and safe to show. */
export function passkeyProblem(
  error: unknown,
  otherwise = "Use a code from your email instead.",
): string {
  const name = error instanceof Error ? error.name : "";
  const code = error instanceof Error && "code" in error;
  if (name === "NotAllowedError" || name === "AbortError") return "That was cancelled. Try again.";
  if (name === "InvalidStateError") return "This device is already set up.";
  if (name === "Error" && !code && error instanceof Error) return error.message;
  return `That didn't work here. ${otherwise}`;
}

type Begun = Awaited<ReturnType<typeof beginPasskeyRegistrationFn>>;
export type PasskeySetup = Extract<Begun, { ok: true }>["value"];

export async function registerPasskey(setup: PasskeySetup, label: string) {
  const response = await startRegistration({ optionsJSON: setup.options });
  const finished = await finishPasskeyRegistrationFn({
    data: { ceremonyId: setup.ceremonyId, response, label },
  });
  if (!finished.ok) throw new Error(finished.error);
  rememberPasskeyHere();
  return finished.value.passkey;
}

/** A real sign-in, without leaving the page. Returns where the server says to go next. */
export async function authenticateWithPasskey(
  returnTo: string,
  passkeyId?: string,
): Promise<string> {
  const begun = await beginPasskeyAuthenticationFn({ data: { returnTo, passkeyId } });
  if (!begun.ok) throw new Error(begun.error);
  const response = await startAuthentication({ optionsJSON: begun.value.options });
  const finished = await finishPasskeyAuthenticationFn({
    data: { ceremonyId: begun.value.ceremonyId, response },
  });
  if (!finished.ok) throw new Error(finished.error);
  return finished.value.returnTo;
}

/** Signs in with this one passkey, so a pass means it will work next time. */
export async function testPasskey(passkeyId: string): Promise<void> {
  await authenticateWithPasskey("/my", passkeyId);
}

/**
 * Whether to offer a passkey to somebody who has just signed in by email. Not again for two weeks, and never to
 * an account that already has one: the server refuses those. Signing in must not wait on any fault.
 */
export async function preparePasskeyOffer(destination: string): Promise<PasskeySetup | null> {
  try {
    // Still on the way in: an authenticator code comes next.
    if (destination.startsWith("/access")) return null;
    if (getStored("passkeyHere")) return null;
    if (!mayOfferPasskey(getStored("passkeyOffered"), Date.now())) return null;
    if (!(await platformAuthenticatorIsAvailable())) return null;
    const begun = await beginPasskeyRegistrationFn();
    return begun.ok ? begun.value : null;
  } catch {
    return null;
  }
}
