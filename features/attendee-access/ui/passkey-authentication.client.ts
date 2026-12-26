import { startAuthentication } from "@simplewebauthn/browser";

import { beginPasskeyAuthenticationFn, finishPasskeyAuthenticationFn } from "../passkeys.functions";

export function passkeyError(error: unknown): string {
  if (error instanceof DOMException && error.name === "NotAllowedError") {
    return "Passkey sign-in was cancelled or no matching passkey was available.";
  }
  return error instanceof Error ? error.message : "Passkey sign-in could not be completed.";
}

/** Verifies a passkey and returns where the server says to go next. */
export async function authenticateWithPasskey(
  returnTo: string,
  useBrowserAutofill = false,
): Promise<string> {
  const begun = await beginPasskeyAuthenticationFn({ data: { returnTo } });
  if (!begun.ok) throw new Error(begun.error);
  const response = await startAuthentication({
    optionsJSON: begun.value.options,
    useBrowserAutofill,
  });
  const finished = await finishPasskeyAuthenticationFn({
    data: { ceremonyId: begun.value.ceremonyId, response },
  });
  if (!finished.ok) throw new Error(finished.error);
  return finished.value.returnTo;
}
