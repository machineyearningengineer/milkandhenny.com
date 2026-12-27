import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { namedAdminGrantsQuery } from "@/features/attendee-operations/admin-settings.queries";

import { Disclosure, DisclosureSummary } from "@/components/Disclosure";
import { EmailAddressNotice } from "@/components/EmailAddressNotice";
import {
  GLOBAL_ADMIN_ROLE_PRESETS,
  type GlobalAdminRole,
} from "@/features/attendee-operations/types";
import { useActionDialog } from "@/hooks/useActionDialog";
import { AddRow } from "./AddRow";
import { AdminStatus, adminToneForStatus } from "./AdminStatus";

const ADMIN_ROLE_PRESETS = Object.keys(GLOBAL_ADMIN_ROLE_PRESETS) as GlobalAdminRole[];

type AuthFetch = (input: string, init?: RequestInit) => Promise<Response>;
type Grant = {
  id: string;
  personId: string;
  name?: string;
  emailHint?: string;
  rolePreset: GlobalAdminRole;
  status: string;
  expiresAt?: string;
  activatedAt?: string;
  createdAt: string;
};

const ROLE_MEANS: Record<(typeof ADMIN_ROLE_PRESETS)[number], string> = {
  owner: "everything, and who else gets in",
  admin: "everything but these settings",
  finance: "money, refunds and tickets",
  support: "guests and their tickets",
  communications: "emails",
  content: "albums, words, games and files",
  auditor: "looks, changes nothing",
};

export function AdminAccessSettings({
  authFetch,
  onError,
  onStatus,
  ensureStepUpToken,
  withStepUpHeaders,
}: {
  authFetch: AuthFetch;
  onError: (message: string) => void;
  onStatus: (message: string) => void;
  ensureStepUpToken: () => Promise<{ ok: true; token: string } | { ok: false }>;
  withStepUpHeaders: (token: string, headers?: Record<string, string>) => Record<string, string>;
}) {
  const queryClient = useQueryClient();
  const grantsQuery = useQuery(namedAdminGrantsQuery);
  const grants = grantsQuery.data ?? [];
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [rolePreset, setRolePreset] = useState<Grant["rolePreset"]>("admin");
  const [expiresAt, setExpiresAt] = useState("");
  const [busy, setBusy] = useState(false);
  const loading = grantsQuery.isPending;
  const loadError = grantsQuery.error?.message ?? null;
  const { confirm, dialog } = useActionDialog();

  async function invite() {
    setBusy(true);
    try {
      const step = await ensureStepUpToken();
      if (!step.ok) return;
      const response = await authFetch("/api/admin/operations/access", {
        method: "POST",
        headers: withStepUpHeaders(step.token, { "content-type": "application/json" }),
        body: JSON.stringify({
          name,
          email,
          rolePreset,
          reason: "Changed in settings",
          expiresAt: expiresAt ? new Date(expiresAt).toISOString() : undefined,
        }),
      });
      const body = (await response.json().catch(() => ({}))) as {
        error?: string;
        emailQueued?: boolean;
      };
      if (!response.ok) throw new Error(body.error ?? "Admin invitation could not be created");
      onStatus(
        body.emailQueued ? `Invite sent to ${email}` : "They're added, but the email didn't send",
      );
      setName("");
      setEmail("");
      setExpiresAt("");
      await queryClient.invalidateQueries({ queryKey: namedAdminGrantsQuery.queryKey });
    } catch (error) {
      onError(error instanceof Error ? error.message : "Admin invitation could not be created");
    } finally {
      setBusy(false);
    }
  }

  async function revoke(grant: Grant) {
    const confirmed = await confirm({
      title: `Take ${grant.name ?? grant.emailHint ?? "them"} off the team?`,
      description: "They can't get into the admin any more.",
      confirmLabel: "take them off",
      intent: "danger",
    });
    if (!confirmed) return;
    setBusy(true);
    try {
      const step = await ensureStepUpToken();
      if (!step.ok) return;
      const response = await authFetch("/api/admin/operations/access", {
        method: "DELETE",
        headers: withStepUpHeaders(step.token, { "content-type": "application/json" }),
        body: JSON.stringify({ grantId: grant.id, reason: "Changed in settings" }),
      });
      const body = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) throw new Error(body.error ?? "Admin access could not be revoked");
      onStatus("They're off the team");
      await queryClient.invalidateQueries({ queryKey: namedAdminGrantsQuery.queryKey });
    } catch (error) {
      onError(error instanceof Error ? error.message : "Admin access could not be revoked");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="named-admin-heading">
      <h2 id="named-admin-heading" className="sr-only">
        Team
      </h2>
      <div role="group" aria-label="What they can do" className="mt-4 flex flex-wrap gap-2">
        {ADMIN_ROLE_PRESETS.map((role) => (
          <button
            key={role}
            type="button"
            aria-pressed={role === rolePreset}
            onClick={() => setRolePreset(role)}
            className={`min-h-11 rounded border px-3 font-mono text-xs hover:opacity-70 ${
              role === rolePreset
                ? "border-foreground bg-foreground text-background"
                : "theme-border"
            }`}
          >
            {role}
          </button>
        ))}
      </div>
      <p className="mt-2 font-mono text-xs theme-muted">{ROLE_MEANS[rolePreset]}</p>
      <AddRow
        type="email"
        label="Their email"
        placeholder="their email"
        value={email}
        onChange={setEmail}
        onAdd={() => void invite()}
        busy={busy}
        button={busy ? "sending…" : "send invite"}
        className="mt-3"
      />
      <EmailAddressNotice email={email} onAcceptSuggestion={setEmail} />
      <Disclosure className="mt-2 max-w-xl font-mono text-xs">
        <DisclosureSummary className="flex min-h-11 items-center theme-muted">
          {expiresAt ? "only for a while" : "add their name, or an end date"}
        </DisclosureSummary>
        <div className="grid gap-4 pb-4 sm:grid-cols-2">
          <label>
            name
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              className="mt-2 min-h-11 w-full rounded border theme-border bg-transparent px-3"
            />
          </label>
          <label>
            until
            <input
              type="datetime-local"
              value={expiresAt}
              onChange={(event) => setExpiresAt(event.target.value)}
              className="mt-2 min-h-11 w-full rounded border theme-border bg-transparent px-3"
            />
          </label>
        </div>
      </Disclosure>
      <ul className="mt-6 divide-y theme-divide border-y theme-border">
        {grants.map((grant) => (
          <li key={grant.id} className="flex flex-wrap items-center gap-3 py-4">
            <div className="min-w-0 flex-1">
              <p className="font-serif">{grant.name ?? grant.emailHint ?? "Unnamed person"}</p>
              <p className="mt-1 font-mono text-micro theme-muted">
                {grant.rolePreset},{" "}
                <AdminStatus tone={adminToneForStatus(grant.status)}>{grant.status}</AdminStatus>
                {grant.emailHint ? `, ${grant.emailHint}` : ""}
              </p>
            </div>
            {grant.status !== "revoked" &&
            (grant.rolePreset !== "owner" || grant.status === "pending") ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => void revoke(grant)}
                className="min-h-11 font-mono text-xs underline hover:opacity-70 disabled:opacity-50"
              >
                remove
              </button>
            ) : null}
          </li>
        ))}
        {!loading && !loadError && grants.length === 0 ? (
          <li className="py-4 font-mono text-xs theme-muted">Nobody else yet.</li>
        ) : null}
      </ul>
      {loading ? (
        <p className="mt-3 font-mono text-xs theme-muted" role="status">
          loading administrator access…
        </p>
      ) : null}
      {loadError ? (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3" role="alert">
          <p className="font-mono text-xs">
            <AdminStatus tone="danger">{loadError}</AdminStatus>
          </p>
          <button
            type="button"
            onClick={() => void grantsQuery.refetch()}
            className="inline-flex min-h-11 items-center font-mono text-xs underline"
          >
            retry
          </button>
        </div>
      ) : null}
      {dialog}
    </section>
  );
}
