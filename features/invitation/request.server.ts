import { getClientIp } from "@/features/auth/auth.server";
import { reserveRateLimit } from "@/lib/platform/rate-limit.server";
import { MAX_RELATION } from "./types";

const MAX_BODY_CHARS = 200_000;

/** `field` names the input to correct, so an invitation can take the guest back to it. */
export const failed = (status: number, error: string, field?: "n" | "e" | "t" | "ig") =>
  Response.json({ error, field }, { status, headers: { "Cache-Control": "private, no-store" } });

/** The JSON object in a public request, or null when it is missing, malformed or oversized. */
export async function readRecord(request: Request): Promise<Record<string, unknown> | null> {
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY_CHARS) return null;
  const text = await request.text();
  if (text.length > MAX_BODY_CHARS) return null;
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** A response when this address has sent too many, otherwise null. */
export async function tooMany(
  request: Request,
  name: string,
  limit: number,
): Promise<Response | null> {
  const decision = await reserveRateLimit({
    name: `invitation:${name}`,
    identity: getClientIp(request),
    limit,
    windowSeconds: 3600,
  });
  return decision.allowed ? null : failed(429, "Too many tries. Give it an hour.");
}

export function cleanName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.replace(/\s+/g, " ").trim();
  return name && name.length <= 120 ? name : null;
}

/** Optional, so a long answer is trimmed rather than sent back. */
export function readRelation(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  return value.replace(/\s+/g, " ").trim().slice(0, MAX_RELATION).trim() || undefined;
}

/** Keeps the digits people type and how they grouped the country code; null when it is no number. */
export function readPhone(value: unknown): string | null | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  const phone = value.replace(/[\s().-]/g, "");
  return /^\+?\d{7,15}$/.test(phone) ? phone : null;
}
