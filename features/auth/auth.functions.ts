import { redirect } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { getRequest, setCookie } from "@tanstack/react-start/server";
import {
  authenticateRequest,
  getAdminWorkspaceAccess,
  getLocalDevAdminCookieValue,
  handleVerifyRequest,
  isLocalDevelopment,
  revokeCurrentSession,
} from "./auth.server";
import {
  getUploadAccessWindow,
  toUploadAccessCookieOptions,
  UPLOAD_ACCESS_COOKIE,
} from "./upload-access.server";
import {
  getAuthCookieMaxAgeSeconds,
  getAuthCookieName,
  LOCAL_DEV_ADMIN_COOKIE,
  LOCAL_DEV_ADMIN_COOKIE_MAX_AGE_SECONDS,
} from "./cookies";
import type { AuthCookieRole } from "./cookies";
import { adminReturnTo } from "@/features/admin/ui/admin-auth-state";
import { getAttendeeSession } from "@/features/attendee-access/session.server";
import { queryOne } from "@/lib/platform/postgres.server";
import { transferUploadAccessForCurrentAccount } from "@/features/transfers/upload-access.server";

interface Credentials {
  value: string;
}

export const getAdminAccessFn = createServerFn({ method: "GET" }).handler(async () => {
  const request = getRequest();
  const [auth, attendee] = await Promise.all([
    getAdminWorkspaceAccess(request),
    getAttendeeSession(),
  ]);
  const namedAdmin = attendee?.personId
    ? await queryOne<{ has_passkey: boolean }>(
        `select exists (
           select 1 from person_passkeys
            where person_id = $1 and revoked_at is null
         ) as has_passkey
         from global_admin_grants
        where person_id = $1 and status = 'active' and starts_at <= now()
          and (expires_at is null or expires_at > now())
        limit 1`,
        [attendee.personId],
      )
    : null;
  return {
    isAuthed: auth.ok,
    permissions: auth.ok ? auth.permissions : null,
    adminKind: auth.ok ? auth.kind : null,
    draftScope: auth.ok ? (attendee?.personId ?? auth.kind) : null,
    localDevBypassAvailable: isLocalDevelopment(),
    namedAdminPasskeyRequired: Boolean(namedAdmin && !auth.ok),
    namedAdminHasPasskey: namedAdmin?.has_passkey ?? false,
  };
});

export const getAdminEditorAccessFn = createServerFn({ method: "GET" }).handler(async () => {
  const access = await getAdminWorkspaceAccess(getRequest());
  if (!access.ok) return access;
  return access.permissions.manageContent
    ? {
        ok: true as const,
        draftScope: (await getAttendeeSession())?.personId ?? access.kind,
      }
    : { ok: false as const, status: 403 as const, error: "Content access required" };
});

export const getUploadAccessFn = createServerFn({ method: "GET" }).handler(async () => {
  const request = getRequest();
  const openWindow = await getUploadAccessWindow();
  setCookie(
    UPLOAD_ACCESS_COOKIE,
    openWindow?.token ?? "",
    toUploadAccessCookieOptions(
      openWindow ? Math.ceil((Date.parse(openWindow.expiresAt) - Date.now()) / 1000) : 0,
    ),
  );
  const [auth, adminAuth] = await Promise.all([
    authenticateRequest(request, "upload"),
    authenticateRequest(request, "admin", "manageContent"),
  ]);
  const accountAccess =
    auth.ok || openWindow ? null : await transferUploadAccessForCurrentAccount();
  return {
    isAuthed: auth.ok || Boolean(openWindow) || Boolean(accountAccess),
    isAdmin: adminAuth.ok,
    isAccountTransferCreator: Boolean(accountAccess),
    uploadAccessExpiresAt: openWindow?.expiresAt ?? null,
  };
});

function readCredential(field: "pin" | "password") {
  return (input: unknown): Credentials => {
    if (!(input instanceof FormData)) throw new Error("Expected form data");
    return { value: input.get(field)?.toString() ?? "" };
  };
}

async function verifyAndSetCookie(
  role: AuthCookieRole,
  body: Record<string, string>,
): Promise<boolean> {
  const incoming = getRequest();
  const headers = new Headers(incoming.headers);
  headers.set("content-type", "application/json");

  const response = await handleVerifyRequest(
    new Request(incoming.url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    }),
    role,
  );
  const result: unknown = await response.json().catch(() => null);
  const token =
    result && typeof result === "object" && "token" in result && typeof result.token === "string"
      ? result.token
      : "";
  if (!response.ok || !token) return false;

  setCookie(getAuthCookieName(role), token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: getAuthCookieMaxAgeSeconds(role),
  });
  return true;
}

export const signInAdmin = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({
    ...readCredential("password")(input),
    next: adminReturnTo(input instanceof FormData ? input.get("next") : undefined),
  }))
  .handler(async ({ data }) => {
    const ok = await verifyAndSetCookie("admin", { password: data.value });
    throw redirect({
      href: ok ? data.next : `/admin?auth=failed&next=${encodeURIComponent(data.next)}`,
    });
  });

/** Signs in without leaving the page, so whatever was being done is still there afterwards. */
export const signInAdminHere = createServerFn({ method: "POST" })
  .validator(readCredential("password"))
  .handler(({ data }) => verifyAndSetCookie("admin", { password: data.value }));

export const signInAdminDevelopment = createServerFn({ method: "POST" }).handler(async () => {
  const value = isLocalDevelopment() ? getLocalDevAdminCookieValue() : null;
  if (!value) throw redirect({ href: "/admin?auth=dev-unavailable" });

  setCookie(LOCAL_DEV_ADMIN_COOKIE, value, {
    httpOnly: true,
    sameSite: "lax",
    secure: false,
    path: "/",
    maxAge: LOCAL_DEV_ADMIN_COOKIE_MAX_AGE_SECONDS,
  });
  throw redirect({ href: "/admin" });
});

export const signInUpload = createServerFn({ method: "POST" })
  .validator(readCredential("pin"))
  .handler(async ({ data }) => {
    const ok = await verifyAndSetCookie("upload", { pin: data.value });
    throw redirect({ href: ok ? "/upload" : "/upload?auth=failed" });
  });

export const signOut = createServerFn({ method: "POST" })
  .validator((data: { role: AuthCookieRole; nextPath?: string }) => data)
  .handler(async ({ data }) => {
    const request = getRequest();
    const revoked = await revokeCurrentSession(request, data.role);
    setCookie(getAuthCookieName(data.role), "", {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: 0,
    });
    if (data.role === "admin") {
      setCookie(LOCAL_DEV_ADMIN_COOKIE, "", {
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
        path: "/",
        maxAge: 0,
      });
    }
    const nextPath =
      data.nextPath?.startsWith("/") && !data.nextPath.startsWith("//") ? data.nextPath : "/";
    const failureSuffix = nextPath.includes("?") ? "&auth=logout-failed" : "?auth=logout-failed";
    throw redirect({ href: revoked ? nextPath : `${nextPath}${failureSuffix}` });
  });
