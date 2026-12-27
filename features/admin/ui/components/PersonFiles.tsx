import { useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { personFilesQuery } from "@/features/attendee-operations/admin-people.queries";
import type { GlobalAdminPermissionSet } from "@/features/attendee-operations/types";
import type { useActionDialog } from "@/hooks/useActionDialog";
import type { AdminDestination } from "../admin-places";
import { transferFacts } from "../format";
import { AdminLoadError } from "./AdminLoadState";
import { InlineEdit } from "./InlineEdit";
import { DANGER, Group, QUIET, Row } from "./PersonParts";
import { readErrorMessage, type AuthFetch, type StepUpHelpers } from "./event-tools";

/** Whether they can send files, how much at once, and everything they have put on the site. */
export function PersonFiles({
  personId,
  name,
  canSend,
  busy,
  onAllow,
  authFetch,
  stepUp,
  confirm,
  permissions,
  onError,
  onStatus,
  onNavigate,
}: {
  personId: string;
  name: string;
  canSend: boolean;
  busy: boolean;
  /** Missing when they are blocked, so sending cannot be turned on. */
  onAllow?: () => void;
  authFetch: AuthFetch;
  stepUp: StepUpHelpers;
  confirm: ReturnType<typeof useActionDialog>["confirm"];
  permissions: GlobalAdminPermissionSet;
  onError: (message: string) => void;
  onStatus: (message: string) => void;
  onNavigate: (destination: AdminDestination) => void;
}) {
  const query = useQuery(personFilesQuery(personId));
  const files = query.data;
  const [saving, setSaving] = useState(false);

  const send = async (url: string, method: string, body: unknown, done: string) => {
    const step = await stepUp.ensureStepUpToken();
    if (!step.ok) {
      if (!step.cancelled) onError(step.error ?? "Step-up failed");
      return;
    }
    setSaving(true);
    onError("");
    try {
      const response = await authFetch(url, {
        method,
        headers: stepUp.withStepUpHeaders(step.token, { "content-type": "application/json" }),
        body: body ? JSON.stringify(body) : undefined,
      });
      if (!response.ok) throw new Error(await readErrorMessage(response, "That didn't work"));
      onStatus(done);
      await query.refetch();
    } catch (error) {
      onError(error instanceof Error ? error.message : "That didn't work");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Group title="Files">
      <Row label={canSend ? "Can send files" : "Can't send files"}>
        <button type="button" disabled={busy || !onAllow} onClick={onAllow} className={QUIET}>
          {canSend ? "stop" : "allow"}
        </button>
      </Row>
      {canSend && files ? (
        <Row label="Most they can send at once">
          <span className="flex items-center gap-1 font-mono text-xs">
            <InlineEdit
              label="Most they can send at once, in GB"
              type="number"
              value={String(files.maxGigabytes)}
              onSave={(value) =>
                send(
                  "/api/admin/operations/people",
                  "PATCH",
                  {
                    personId,
                    action: "limit-transfers",
                    maxGigabytes: Number(value),
                    reason: "From their page in the admin",
                  },
                  `${name} can send up to ${Number(value)} GB at once`,
                )
              }
            />
            GB
          </span>
        </Row>
      ) : null}
      {files?.transfers.map((transfer) => (
        <Row
          key={transfer.id}
          label={transfer.title || "untitled"}
          note={transferFacts(transfer)}
          onOpen={
            permissions.manageContent
              ? () => onNavigate({ section: "transfers", open: transfer.id })
              : undefined
          }
        >
          {permissions.manageContent ? (
            <button
              type="button"
              disabled={saving}
              onClick={() =>
                void confirm({
                  title: `Delete “${transfer.title || "untitled"}”?`,
                  description: "The files go for good, and its link stops working.",
                  confirmLabel: "delete",
                  intent: "danger",
                }).then((yes) =>
                  yes
                    ? send(
                        `/api/admin/transfers/${encodeURIComponent(transfer.id)}`,
                        "DELETE",
                        undefined,
                        "Deleted",
                      )
                    : undefined,
                )
              }
              className={DANGER}
            >
              delete
            </button>
          ) : null}
        </Row>
      ))}
      {files?.pitches.map((pitch) => (
        <Row
          key={pitch.id}
          label={pitch.title}
          note={pitch.published ? "pitch" : "pitch, not published"}
          onOpen={
            permissions.manageEvents
              ? () => onNavigate({ section: "events", eventWorkspace: "pitches" })
              : undefined
          }
        />
      ))}
      {query.error ? (
        <li>
          <AdminLoadError
            message={query.error.message}
            retry={() => void query.refetch()}
            retrying={query.isFetching}
          />
        </li>
      ) : null}
    </Group>
  );
}
