import { Disclosure, DisclosureSummary } from "@/components/Disclosure";
import { useActionDialog } from "@/hooks/useActionDialog";

import type { AdminStaffAssignment, AdminStaffRole, StaffAccessAction } from "./staff-access-types";
import { AdminStatus, adminToneForStatus } from "./AdminStatus";

type AccessGroup = {
  key: string;
  name: string;
  email?: string;
  assignments: AdminStaffAssignment[];
};

function assignmentState(assignment: AdminStaffAssignment) {
  return assignment.invitationState ?? assignment.status;
}

function isCurrent(assignment: AdminStaffAssignment) {
  if (assignment.status !== "active") return false;
  if (["revoked", "expired", "declined"].includes(assignmentState(assignment))) return false;
  return !assignment.expiresAt || Date.parse(assignment.expiresAt) > Date.now();
}

function displayName(assignment: AdminStaffAssignment) {
  return (
    assignment.personName ||
    assignment.assignedEmailHint ||
    assignment.invitedEmailHint ||
    assignment.label
  );
}

function groupAssignments(assignments: AdminStaffAssignment[]): AccessGroup[] {
  const groups = new Map<string, AccessGroup>();
  for (const assignment of assignments) {
    const email = assignment.assignedEmailHint || assignment.invitedEmailHint;
    const key = assignment.personId
      ? `person:${assignment.personId}`
      : assignment.assignmentType === "personal" && email
        ? `invite:${email}`
        : `station:${assignment.id}`;
    const current = groups.get(key);
    if (current) {
      current.assignments.push(assignment);
      continue;
    }
    groups.set(key, {
      key,
      name: displayName(assignment),
      email,
      assignments: [assignment],
    });
  }
  return [...groups.values()];
}

function revokeLabel(assignment: AdminStaffAssignment) {
  if (assignment.invitationState === "pending") return "cancel invitation";
  if (assignment.assignmentType === "station") return "disable shared link";
  return "remove this person";
}

function deliveryLabel(assignment: AdminStaffAssignment) {
  if (assignment.invitationDelivery === "email") return "email invite";
  if (assignment.invitationDelivery === "copy") return "private invite link";
  if (assignment.invitationDelivery === "direct") return "verified account";
  return "shared-device link";
}

export function StaffRoleAccess({
  role,
  staff,
  onAction,
}: {
  role: AdminStaffRole;
  staff: AdminStaffAssignment[];
  onAction: StaffAccessAction;
}) {
  const assignments = staff.filter((assignment) => assignment.roleId === role.id);
  const current = assignments.filter(isCurrent);
  const history = assignments.filter((assignment) => !isCurrent(assignment));
  const groups = groupAssignments(current);
  const people = groups.filter((group) =>
    group.assignments.every((assignment) => assignment.assignmentType === "personal"),
  );
  const stations = groups.filter((group) =>
    group.assignments.some((assignment) => assignment.assignmentType === "station"),
  );
  const pendingPeople = people.filter((group) =>
    group.assignments.some((assignment) => assignment.invitationState === "pending"),
  );
  const activePeople = people.filter((group) => !pendingPeople.includes(group));
  const hasPendingInvitation = current.some(
    (assignment) => assignment.invitationState === "pending",
  );

  const { confirm, dialog } = useActionDialog();

  async function revoke(assignment: AdminStaffAssignment) {
    const action = revokeLabel(assignment);
    const confirmed = await confirm({
      title: `${action[0]!.toUpperCase()}${action.slice(1)}?`,
      description: "It stops working straight away.",
      confirmLabel: action,
      intent: "danger",
    });
    if (!confirmed) return;
    await onAction({
      action: "revoke-staff",
      assignmentId: assignment.id,
      reason: "From the door page",
    });
  }

  return (
    <div>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <p className="font-mono text-xs text-foreground">current access</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {activePeople.length > 0 ? (
            <AdminStatus tone="positive">
              {activePeople.length} {activePeople.length === 1 ? "person" : "people"}
            </AdminStatus>
          ) : null}
          {pendingPeople.length > 0 ? (
            <AdminStatus tone="attention">
              {pendingPeople.length} pending {pendingPeople.length === 1 ? "invite" : "invites"}
            </AdminStatus>
          ) : null}
          {stations.length > 0 ? (
            <AdminStatus tone="positive">
              {stations.length} shared {stations.length === 1 ? "link" : "links"}
            </AdminStatus>
          ) : null}
          {groups.length === 0 ? <AdminStatus tone="neutral">no access</AdminStatus> : null}
        </div>
      </div>

      {groups.length === 0 ? (
        <p className="mt-3 font-mono text-micro theme-muted">No current access.</p>
      ) : (
        <ul className="mt-3 divide-y theme-divide border-y theme-border">
          {groups.map((group) => {
            const isStation = group.assignments.some(
              (assignment) => assignment.assignmentType === "station",
            );
            const isPending = group.assignments.some(
              (assignment) => assignment.invitationState === "pending",
            );
            const activeDevices = group.assignments
              .flatMap((assignment) => assignment.devices)
              .filter((device) => !device.revokedAt).length;
            return (
              <li
                key={group.key}
                className="grid gap-3 py-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="truncate font-mono text-xs text-foreground">
                      {isStation ? "shared-device link" : group.name}
                    </p>
                    <AdminStatus tone={isPending ? "attention" : "positive"}>
                      {isPending ? "awaiting acceptance" : "active"}
                    </AdminStatus>
                  </div>
                  {group.email && group.email !== group.name ? (
                    <p className="mt-1 truncate font-mono text-micro theme-muted">{group.email}</p>
                  ) : null}
                  <p className="mt-1 font-mono text-micro leading-relaxed theme-muted">
                    {isStation
                      ? `Reusable by multiple helpers, ${activeDevices} active ${activeDevices === 1 ? "device" : "devices"}, no person or email assigned`
                      : `${group.assignments.map(deliveryLabel).join(", ")}, ${isPending ? "reserved for this email until accepted" : "personal access"}`}
                  </p>
                </div>
                <div className="flex flex-wrap gap-3 sm:justify-end">
                  {group.assignments.map((assignment) => (
                    <button
                      key={assignment.id}
                      type="button"
                      onClick={() => void revoke(assignment)}
                      className="min-h-11 font-mono text-micro underline underline-offset-4 hover:opacity-70"
                    >
                      {revokeLabel(assignment)}
                    </button>
                  ))}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {hasPendingInvitation ? (
        <p className="mt-2 font-mono text-micro leading-relaxed theme-muted">
          Invite the same email again to replace the link.
        </p>
      ) : null}

      {history.length > 0 ? (
        <Disclosure className="mt-3 border-t theme-border pt-2">
          <DisclosureSummary className="flex min-h-11 cursor-pointer items-center font-mono text-micro text-foreground">
            recent access history: {history.length}
          </DisclosureSummary>
          <ul className="divide-y theme-divide">
            {history.slice(0, 20).map((assignment) => (
              <li key={assignment.id} className="flex flex-wrap justify-between gap-2 py-2">
                <span className="font-mono text-micro text-foreground">
                  {displayName(assignment)}, {deliveryLabel(assignment)}
                </span>
                <AdminStatus tone={adminToneForStatus(assignmentState(assignment))}>
                  {assignmentState(assignment)}
                </AdminStatus>
              </li>
            ))}
          </ul>
        </Disclosure>
      ) : null}
      {dialog}
    </div>
  );
}
