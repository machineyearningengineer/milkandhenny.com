import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Lets the browser that just answered correct the email it gave, and nobody else.
 * It names one answer and the address on it, so it stops working once that address changes.
 */

const SIGNING_LABEL = "milkandhenny/invitation-email/v1";

function sign(id: string, email: string): string | null {
  const secret = process.env.AUTH_SECRET;
  if (!secret || secret.trim().length < 16) return null;
  const key = createHmac("sha256", secret).update(SIGNING_LABEL).digest();
  return createHmac("sha256", key).update(`${id}\0${email}`).digest("base64url");
}

export function createFixToken(request: { id: string; email: string }): string | undefined {
  const signature = sign(request.id, request.email);
  return signature ? `${request.id}.${signature}` : undefined;
}

export const requestIdFromFixToken = (token: string) => token.split(".", 1)[0];

export function isFixTokenFor(token: string, request: { id: string; email: string }): boolean {
  const expected = Buffer.from(createFixToken(request) ?? "");
  const given = Buffer.from(token);
  return (
    expected.length > 0 && expected.length === given.length && timingSafeEqual(expected, given)
  );
}
