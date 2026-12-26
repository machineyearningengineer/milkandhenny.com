import { safeReturnTo } from "@/features/attendee-access/types";

export const ADMIN_SIGN_IN_STATES = ["failed", "dev-unavailable"] as const;
export type AdminSignInState = (typeof ADMIN_SIGN_IN_STATES)[number];

export function parseAdminSignInState(value: unknown): AdminSignInState | undefined {
  return ADMIN_SIGN_IN_STATES.find((state) => state === value);
}

export function adminSignInMessage(state: AdminSignInState | undefined): string | null {
  if (state === "failed") return "That admin password was not accepted.";
  if (state === "dev-unavailable") return "Local developer sign-in is not available here.";
  return null;
}

/** The page that asked for an admin sign-in, limited to pages an administrator uses. */
export function adminReturnTo(value: unknown): string {
  const destination = safeReturnTo(value);
  const url = new URL(destination, "https://return.invalid");
  if (
    url.pathname !== "/admin" &&
    !url.pathname.startsWith("/admin/") &&
    url.pathname !== "/things/pitches/present"
  )
    return "/admin";
  url.searchParams.delete("auth");
  url.searchParams.delete("next");
  return `${url.pathname}${url.search}${url.hash}`;
}
