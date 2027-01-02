import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";

import { getCookie } from "@/lib/http/cookies";
import { getRedis } from "@/lib/platform/redis.server";
import { postgresTokenStoreSelected, revokePostgresToken } from "./token-state-postgres.server";
import { getAuthCookieName } from "../cookies";
import { adminRoutePermission } from "../admin-route-permissions";
import type { StepUpLevel } from "../step-up";
import {
  ADMIN_ROUTINE_STEP_UP_TTL_SECONDS,
  ADMIN_STEP_UP_TTL_SECONDS,
  base64UrlDecode,
  base64UrlEncode,
  extractBearer,
  extractTokenFromCookies,
  getAuthSecretStatus,
  getLocalDevAdminAuth,
  getOpenUploadAuth,
  getRoleSecretStatus,
  safeCompare,
  verifyToken,
  verifyTokenForRoles,
  type AuthRole,
  type StepUpPayload,
  type TokenPayload,
  type TokenRole,
} from "./token-session.server";
import { LOCKOUT_SECONDS, clearStepUpFailures, reserveStepUpAttempt } from "./rate-limit.server";
import {
  GLOBAL_ADMIN_PERMISSIONS,
  GLOBAL_ADMIN_ROLE_PRESETS,
  permissionsForGlobalRole,
  type GlobalAdminPermission,
  type GlobalAdminPermissionSet,
  type GlobalAdminRole,
} from "@/features/attendee-operations/types";

export async function requireAuth(request: Request, role: AuthRole): Promise<Response | null> {
  const auth = await authenticateRequest(request, role);
  return auth.ok ? null : Response.json({ error: auth.error }, { status: auth.status });
}

/**
 * Like `requireAuth`, but returns the decoded token payload (when applicable).
 * Useful when follow-up auth steps need the token's `jti` (e.g. admin step-up).
 */
export async function requireAuthWithPayload(
  request: Request,
  role: AuthRole,
  permission?: GlobalAdminPermission,
): Promise<{
  error: Response | null;
  payload: TokenPayload | null;
  actorId: string | null;
  actorType: "root-owner" | TokenRole | "cron" | null;
}> {
  const auth = await authenticateRequest(request, role, permission);
  if (!auth.ok)
    return {
      error: Response.json({ error: auth.error }, { status: auth.status }),
      payload: null,
      actorId: null,
      actorType: null,
    };
  if (!auth.payload) return { error: null, payload: null, actorId: "cron", actorType: "cron" };
  const namedAdmin = auth.role === "admin" && auth.token.startsWith("person:");
  return {
    error: null,
    payload: auth.payload,
    actorId: namedAdmin
      ? auth.payload.jti
      : auth.role === "admin"
        ? "root-owner"
        : auth.payload.jti,
    actorType: namedAdmin ? "admin" : auth.role === "admin" ? "root-owner" : auth.role,
  };
}

const stepUpWindow = (level: StepUpLevel) =>
  level === "routine" ? ADMIN_ROUTINE_STEP_UP_TTL_SECONDS : ADMIN_STEP_UP_TTL_SECONDS;

/** `verifiedAt` is when they last proved who they are, so a token can't look newer than that. */
export function signStepUpToken(
  parentJti: string,
  verifiedAt = Math.floor(Date.now() / 1000),
  ttlSeconds = ADMIN_STEP_UP_TTL_SECONDS,
): string | null {
  const { secret } = getAuthSecretStatus();
  if (!secret) return null;
  const header = { alg: "HS256", typ: "JWT" };
  const payload: StepUpPayload = {
    kind: "admin-step-up",
    parentJti,
    iat: verifiedAt,
    exp: verifiedAt + ttlSeconds,
    nonce: randomUUID(),
  };

  const headerB64 = base64UrlEncode(Buffer.from(JSON.stringify(header)));
  const payloadB64 = base64UrlEncode(Buffer.from(JSON.stringify(payload)));
  const message = `${headerB64}.${payloadB64}`;
  const sig = createHmac("sha256", secret).update(message).digest();
  return `${message}.${base64UrlEncode(sig)}`;
}

export function verifyStepUpToken(
  token: string,
  parentJti: string,
  level: StepUpLevel = "strict",
): boolean {
  const { secret } = getAuthSecretStatus();
  if (!secret) return false;
  const parts = token.split(".");
  if (parts.length !== 3) return false;
  const [headerB64, payloadB64, sigB64] = parts;
  const message = `${headerB64}.${payloadB64}`;

  let payload: StepUpPayload;
  try {
    payload = JSON.parse(base64UrlDecode(payloadB64).toString()) as StepUpPayload;
  } catch {
    return false;
  }

  if (payload.kind !== "admin-step-up") return false;
  if (payload.parentJti !== parentJti) return false;
  const now = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== "number" || payload.exp < now) return false;
  if (typeof payload.iat !== "number" || now - payload.iat > stepUpWindow(level)) return false;
  const expectedSig = createHmac("sha256", secret).update(message).digest();
  const actualSig = base64UrlDecode(sigB64);
  return actualSig.length === expectedSig.length && timingSafeEqual(actualSig, expectedSig);
}

/**
 * Enforces "step-up" for destructive admin actions.
 * Requires `x-admin-step-up` header containing a short-lived token bound to the
 * caller's admin session `jti`. Ask for "routine" only where a mistake is small and can be put right.
 */
export async function requireAdminStepUp(
  request: Request,
  level: StepUpLevel = "strict",
): Promise<Response | null> {
  const { error, payload } = await requireAuthWithPayload(request, "admin");
  if (error || !payload) return error;

  if (getLocalDevAdminAuth(request)) return null;

  const stepUpToken = request.headers.get("x-admin-step-up")?.trim() ?? "";
  if (!stepUpToken) {
    return Response.json(
      { error: "Step-up verification required", code: "STEP_UP_REQUIRED" },
      { status: 428 },
    );
  }
  if (!verifyStepUpToken(stepUpToken, payload.jti, level)) {
    return Response.json(
      { error: "Invalid or expired step-up token", code: "STEP_UP_INVALID" },
      { status: 401 },
    );
  }
  return null;
}

/**
 * Issues an admin step-up token after re-checking the root password or a
 * named administrator's fresh, user-verified passkey session. Signing in is the same check, so it
 * counts until the window for this level has passed.
 * Designed for `/api/admin/step-up` and consumed via `x-admin-step-up`.
 */
export async function createAdminStepUpToken(
  request: Request,
  password?: string,
  level: StepUpLevel = "strict",
): Promise<Response> {
  const auth = await authenticateRequest(request, "admin");
  if (!auth.ok) return Response.json({ error: auth.error }, { status: auth.status });
  const payload = auth.payload;
  if (!payload) return Response.json({ error: "Unauthorized" }, { status: 401 });

  // The local development cookie is already a loopback-only credential and is exempt from
  // step-up checks. Let its browser use the same endpoint as a signed admin session.
  if (getLocalDevAdminAuth(request))
    return Response.json({
      token: "local-dev-step-up",
      expiresInSeconds: ADMIN_STEP_UP_TTL_SECONDS,
      routineExpiresInSeconds: ADMIN_ROUTINE_STEP_UP_TTL_SECONDS,
    });

  const reservation = await reserveStepUpAttempt(payload.jti);
  if (!reservation.backendAvailable && process.env.NODE_ENV === "production") {
    return Response.json(
      { error: "Step-up verification is temporarily unavailable." },
      { status: 503 },
    );
  }
  if (!reservation.allowed) {
    return Response.json(
      { error: "Too many step-up attempts. Try again later." },
      { status: 429, headers: { "Retry-After": String(LOCKOUT_SECONDS) } },
    );
  }

  const now = Math.floor(Date.now() / 1000);
  let verifiedAt = now;
  if (auth.token.startsWith("person:")) {
    const { getAttendeeSessionForRequest } =
      await import("@/features/attendee-access/session.server");
    const attendee = await getAttendeeSessionForRequest(request);
    const authenticatedAt = attendee?.passkeyAuthenticatedAt
      ? Date.parse(attendee.passkeyAuthenticatedAt)
      : Number.NaN;
    if (
      attendee?.personId !== payload.jti ||
      attendee.assurance?.phishingResistant !== true ||
      !Number.isFinite(authenticatedAt) ||
      Date.now() - authenticatedAt > stepUpWindow(level) * 1000
    ) {
      return Response.json(
        {
          error: "Use your passkey again to continue with this protected action.",
          code: "FRESH_PASSKEY_REQUIRED",
        },
        { status: 428 },
      );
    }
    verifiedAt = Math.min(now, Math.floor(authenticatedAt / 1000));
  } else if (
    !password?.trim() &&
    // A browser session starts with the password. A CLI token starts with an approval instead, even
    // when somebody moves it into a cookie.
    !payload.cli &&
    !extractBearer(request) &&
    now - payload.iat <= stepUpWindow(level)
  ) {
    verifiedAt = payload.iat;
  } else {
    if (!password?.trim()) {
      return Response.json(
        { error: "Admin password is required", code: "PASSWORD_REQUIRED" },
        { status: 428 },
      );
    }
    const adminSecretStatus = getRoleSecretStatus("admin");
    if (!adminSecretStatus.secret) {
      return Response.json(
        { error: adminSecretStatus.error ?? "ADMIN_PASSWORD not configured" },
        { status: 503 },
      );
    }
    if (!safeCompare(password.trim(), adminSecretStatus.secret)) {
      return Response.json(
        { error: "That password isn't right", code: "PASSWORD_INVALID" },
        { status: 401 },
      );
    }
  }

  const token = signStepUpToken(payload.jti, verifiedAt, ADMIN_ROUTINE_STEP_UP_TTL_SECONDS);
  if (!token) {
    return Response.json({ error: "Failed to create step-up token" }, { status: 503 });
  }
  await clearStepUpFailures(payload.jti);
  return Response.json({
    ok: true,
    token,
    expiresInSeconds: verifiedAt + ADMIN_STEP_UP_TTL_SECONDS - now,
    routineExpiresInSeconds: verifiedAt + ADMIN_ROUTINE_STEP_UP_TTL_SECONDS - now,
  });
}

/**
 * Revokes all existing tokens for a role by bumping its token version.
 * Requires Redis (fails closed if not configured).
 */
export type ServerContextAuthResult =
  | { ok: true; role: TokenRole; token: string; payload: TokenPayload }
  | { ok: true; role: "cron"; token: string; payload: null }
  | { ok: false; status: 401 | 503; error: string };

async function requiredNamedAdminPermission(
  request: Request,
  role: AuthRole,
): Promise<GlobalAdminPermission | null> {
  if (role === "upload") return "manageContent";
  const { pathname } = new URL(request.url);
  const permission = adminRoutePermission(request.method, pathname);
  if (permission === "manageTickets" && request.method !== "GET") {
    const body = (await request
      .clone()
      .json()
      .catch(() => null)) as { action?: unknown } | null;
    // The route trims the action before acting on it, so this has to read it the same way.
    const action = typeof body?.action === "string" ? body.action.trim() : "";
    if (action === "refund" || action === "retry-cancellation-refunds") {
      return "executeRefunds";
    }
  }
  return permission;
}

async function activeNamedAdmin(
  request: Request,
  role: AuthRole,
  requiredPermissionOverride?: GlobalAdminPermission | null,
): Promise<{
  personId: string;
  payload: TokenPayload;
  permissions: GlobalAdminPermissionSet;
} | null> {
  const [{ getAttendeeSessionForRequest }, { query }] = await Promise.all([
    import("@/features/attendee-access/session.server"),
    import("@/lib/platform/postgres.server"),
  ]);
  const session = await getAttendeeSessionForRequest(request);
  if (
    !session?.personId ||
    !session.authenticatedAt ||
    !session.passkeyAuthenticatedAt ||
    session.assurance?.phishingResistant !== true
  ) {
    return null;
  }
  const grants = await query<{
    person_id: string;
    role_preset: string;
    overrides: Partial<GlobalAdminPermissionSet>;
  }>(
    `select person_id,role_preset,overrides from global_admin_grants
      where person_id = $1 and status = 'active' and starts_at <= now()
        and (expires_at is null or expires_at > now())
      order by case role_preset when 'owner' then 0 when 'admin' then 1 else 2 end,created_at
      `,
    [session.personId],
  );
  const validGrants = grants.filter(
    (candidate): candidate is typeof candidate & { role_preset: GlobalAdminRole } =>
      candidate.role_preset in GLOBAL_ADMIN_ROLE_PRESETS,
  );
  if (!validGrants.length) return null;
  const permissions = Object.fromEntries(
    GLOBAL_ADMIN_PERMISSIONS.map((permission) => [
      permission,
      validGrants.some(
        (grant) =>
          permissionsForGlobalRole(grant.role_preset, grant.overrides ?? {})[permission] === true,
      ),
    ]),
  ) as GlobalAdminPermissionSet;
  const requiredPermission =
    requiredPermissionOverride === undefined
      ? await requiredNamedAdminPermission(request, role)
      : requiredPermissionOverride;
  if (requiredPermission && !permissions[requiredPermission]) return null;
  const now = Math.floor(Date.now() / 1000);
  return {
    personId: session.personId,
    permissions,
    payload: {
      role: "admin",
      iat: Math.floor(Date.parse(session.authenticatedAt) / 1000),
      exp: now + 60,
      jti: session.personId,
      tv: 0,
    },
  };
}

export type AdminWorkspaceAccess =
  | {
      ok: true;
      kind: "root" | "named";
      permissions: GlobalAdminPermissionSet;
    }
  | { ok: false; status: 401 | 503; error: string };

/**
 * Authorises the workspace shell without tying it to one API route permission.
 * API requests continue through `authenticateRequest`, which applies their
 * route-specific permission on every call.
 */
export async function getAdminWorkspaceAccess(request: Request): Promise<AdminWorkspaceAccess> {
  const auth = await authenticateRequest(request, "admin");
  if (auth.ok && !auth.token.startsWith("person:")) {
    return {
      ok: true,
      kind: "root",
      permissions: permissionsForGlobalRole("owner"),
    };
  }

  const namedAdmin = await activeNamedAdmin(request, "admin", null);
  if (namedAdmin && Object.values(namedAdmin.permissions).some(Boolean)) {
    return { ok: true, kind: "named", permissions: namedAdmin.permissions };
  }

  return auth.ok ? { ok: false, status: 401, error: "Unauthorized" } : auth;
}

/**
 * Authenticate a request. Checks `Authorization: Bearer` first, then falls back
 * to httpOnly cookies.
 *
 * HTTP routes take their permission from `ADMIN_ROUTE_PERMISSIONS`. A server function has no path
 * of its own, so it names the permission it needs; one that doesn't is the owner's alone.
 */
export async function authenticateRequest(
  request: Request,
  role: AuthRole,
  permission?: GlobalAdminPermission,
): Promise<ServerContextAuthResult> {
  if (role === "cron") {
    const { secret, error } = getRoleSecretStatus("cron");
    if (!secret) return { ok: false, status: 503, error: error ?? "CRON_SECRET not configured" };
    const candidate =
      request.headers
        .get("authorization")
        ?.replace(/^Bearer /, "")
        .trim() ?? "";
    if (!candidate || !safeCompare(candidate, secret)) {
      return { ok: false, status: 401, error: "Unauthorized" };
    }
    return { ok: true, role: "cron", token: candidate, payload: null };
  }

  if (role === "admin" || role === "upload") {
    const localAuth = getLocalDevAdminAuth(request);
    if (localAuth) {
      return { ok: true, role: "admin", token: localAuth.token, payload: localAuth.payload };
    }
  }

  const namedAdmin =
    role === "admin" || role === "upload"
      ? await activeNamedAdmin(request, role, permission)
      : null;

  const acceptedRoles = role === "upload" ? (["admin", "upload"] as const) : ([role] as const);

  const rawAuth = request.headers.get("authorization") ?? "";
  const bearer = rawAuth.startsWith("Bearer ") ? rawAuth.slice(7).trim() : "";

  let token = bearer;
  let tokenRole: TokenRole | null = null;
  if (!token) {
    for (const r of acceptedRoles) {
      const v = getCookie(request, getAuthCookieName(r));
      if (v) {
        token = v;
        tokenRole = r;
        break;
      }
    }
  }

  if (!token) {
    const openAuth = role === "upload" ? await getOpenUploadAuth(request) : null;
    if (openAuth)
      return { ok: true, role: "upload", token: openAuth.token, payload: openAuth.payload };
    if (namedAdmin)
      return {
        ok: true,
        role: "admin",
        token: `person:${namedAdmin.personId}`,
        payload: namedAdmin.payload,
      };
    return { ok: false, status: 401, error: "Unauthorized" };
  }

  const payload = await verifyTokenForRoles(token, acceptedRoles);
  if (!payload) {
    const openAuth = role === "upload" ? await getOpenUploadAuth(request) : null;
    if (openAuth)
      return { ok: true, role: "upload", token: openAuth.token, payload: openAuth.payload };
    if (namedAdmin)
      return {
        ok: true,
        role: "admin",
        token: `person:${namedAdmin.personId}`,
        payload: namedAdmin.payload,
      };
    return { ok: false, status: 401, error: "Unauthorized" };
  }

  return { ok: true, role: tokenRole ?? payload.role, token, payload };
}

/** Revoke the session used by a sign-out request before clearing its cookie. */
export async function revokeCurrentSession(request: Request, role: TokenRole): Promise<boolean> {
  const token = extractBearer(request) || extractTokenFromCookies(request, role);
  if (!token) return true;
  const payload = await verifyToken(token, role);
  if (!payload) return process.env.NODE_ENV !== "production";

  if (postgresTokenStoreSelected()) {
    try {
      await revokePostgresToken(payload.jti, payload.exp);
      return true;
    } catch {
      return false;
    }
  }
  const redis = getRedis();
  if (!redis) return process.env.NODE_ENV !== "production";
  try {
    const ttl = Math.max(1, payload.exp - Math.floor(Date.now() / 1000));
    await redis.set(`auth:revoked-jti:${payload.jti}`, 1);
    await redis.expire(`auth:revoked-jti:${payload.jti}`, ttl);
    return true;
  } catch {
    return false;
  }
}

export const __authorizationTesting = { requiredNamedAdminPermission };
