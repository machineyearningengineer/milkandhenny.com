import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Lets the browser that just answered correct the email it gave, and nobody else.
 * It names one answer and the address on it, so it stops working once that address changes.
 */

const SIGNING_LABEL = "milkandhenny/invitation-email/v1";
const RETURN_LABEL = "milkandhenny/invitation-return/v1";

function sign(id: string, email: string, label = SIGNING_LABEL): string | null {
  const secret = process.env.AUTH_SECRET;
  if (!secret || secret.trim().length < 16) return null;
  const key = createHmac("sha256", secret).update(label).digest();
  return createHmac("sha256", key).update(`${id}\0${email}`).digest("base64url");
}

export function createFixToken(request: { id: string; email: string }): string | undefined {
  const signature = sign(request.id, request.email);
  return signature ? `${request.id}.${signature}` : undefined;
}

export const requestIdFromFixToken = (token: string) => token.split(".", 1)[0];

/**
 * Marks the phone somebody answered on, so coming back shows where they stand instead of a fresh
 * invitation. It only ever unlocks a first name and "waiting" or "in": the ticket needs a sign-in.
 */
export function createReturnToken(id: string): string | undefined {
  const signature = sign(id, "", RETURN_LABEL);
  return signature ? `${id}.${signature}` : undefined;
}

export function idFromReturnToken(token: string | undefined): string | null {
  const id = token?.split(".", 1)[0];
  return id && same(token, createReturnToken(id)) ? id : null;
}

export function isFixTokenFor(token: string, request: { id: string; email: string }): boolean {
  return same(token, createFixToken(request));
}

function same(token = "", wanted = ""): boolean {
  const expected = Buffer.from(wanted);
  const given = Buffer.from(token);
  return (
    expected.length > 0 && expected.length === given.length && timingSafeEqual(expected, given)
  );
}
