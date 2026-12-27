import { getRequest } from "@tanstack/react-start/server";
import { authenticateRequest } from "./auth.server";
import type { AuthRole } from "./auth.server";
import type { GlobalAdminPermission } from "@/features/attendee-operations/types";

export function requireAuthFromServerContext(role: AuthRole, permission?: GlobalAdminPermission) {
  return authenticateRequest(getRequest(), role, permission);
}
