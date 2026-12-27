import type { GlobalAdminPermission } from "@/features/attendee-operations/types";

/**
 * Who may call which admin endpoint, in one table.
 *
 * Paths are matched segment by segment, so an event or a page can have any name without changing
 * who may edit it. `*` stands for exactly one segment; a rule also covers everything beneath it.
 * The most specific rule is the longest one that matches. A path with no rule belongs to the owner.
 *
 * `null` means the endpoint checks the caller itself, as signing in and stepping up do.
 */
type Rule =
  | GlobalAdminPermission
  | null
  | { read: GlobalAdminPermission; write: GlobalAdminPermission };

export const ADMIN_ROUTE_PERMISSIONS: Readonly<Record<string, Rule>> = {
  "/api/admin/step-up": null,
  "/api/admin/verify": null,

  "/api/admin/events": { read: "viewOperations", write: "manageEvents" },
  "/api/admin/events/*/tickets": "manageTickets",
  "/api/admin/events/*/email": "manageCommunications",
  "/api/admin/events/*/scoring": "manageScoring",
  // These answer with guests' contact details, or with links that open the door on their own.
  "/api/admin/events/*/checkpoints": "manageEvents",
  "/api/admin/events/*/drop": "manageEvents",
  "/api/admin/events/*/guest-requests": "manageEvents",
  "/api/admin/events/*/invitation": "manageEvents",
  "/api/admin/events/*/scanner-links": "manageEvents",
  "/api/admin/events/*/staff-access": "manageEvents",
  "/api/admin/events/*/waitlist": "manageEvents",

  "/api/admin/operations/inbox": "viewOperations",
  "/api/admin/operations/people": "managePeople",
  "/api/admin/reports": "viewAudit",

  "/api/admin/communications": "manageCommunications",
  "/api/admin/credits": "manageCommunications",
  "/api/admin/email": "manageCommunications",
  "/api/admin/polls": "manageCommunications",
  "/api/admin/surveys": "manageCommunications",

  "/api/admin/albums": "manageContent",
  "/api/admin/content-audit": "manageContent",
  "/api/admin/content-summary": "manageContent",
  "/api/admin/pitches": "manageContent",
  "/api/admin/transfers": "manageContent",
  "/api/admin/word-media": "manageContent",
  "/api/admin/word-shares": "manageContent",
  "/api/transfers": "manageContent",
  "/api/upload": "manageContent",
  "/api/words": "manageContent",

  "/api/admin/game-pools": "manageScoring",
  "/api/admin/hot-and-cold-review": "manageScoring",
  "/api/best-dressed": "manageScoring",

  "/api/admin/cli-auth": "manageGlobalSettings",
  "/api/admin/operations/access": "manageGlobalSettings",
  "/api/admin/operations/alerts": "manageGlobalSettings",
  "/api/admin/operations/settings": "manageGlobalSettings",
  "/api/admin/tokens": "manageGlobalSettings",
  "/api/admin/upload-access": "manageGlobalSettings",
  "/api/debug": "viewOperations",
};

const RULES = Object.entries(ADMIN_ROUTE_PERMISSIONS)
  .map(([path, rule]) => ({ segments: path.split("/").filter(Boolean), rule }))
  .toSorted((left, right) => right.segments.length - left.segments.length);

function pathSegments(pathname: string): string[] | null {
  try {
    return pathname.split("/").filter(Boolean).map(decodeURIComponent);
  } catch {
    return null;
  }
}

/** The rule for a path, or undefined when nobody has decided who may use it. */
export function adminRouteRule(pathname: string): Rule | undefined {
  const path = pathSegments(pathname);
  if (!path) return undefined;
  return RULES.find(
    ({ segments }) =>
      segments.length <= path.length &&
      segments.every((segment, index) => segment === "*" || segment === path[index]),
  )?.rule;
}

export function adminRoutePermission(
  method: string,
  pathname: string,
): GlobalAdminPermission | null {
  const rule = adminRouteRule(pathname);
  if (rule === undefined) return "manageGlobalSettings";
  if (rule === null || typeof rule === "string") return rule;
  return method === "GET" || method === "HEAD" ? rule.read : rule.write;
}
