"use client";

import { SITE_TIME_ZONE } from "@/lib/shared/config";
import { useCallback, useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { copyText } from "@/lib/client/share";
import { useActionDialog } from "@/hooks/useActionDialog";
import { useAdminAutoRefresh } from "@/features/admin/ui/hooks/useAdminAutoRefresh";
import type { UploadAccessDurationMinutes } from "@/features/auth/upload-access.server";
import { adminUploadAccessQuery } from "@/features/auth/upload-access.queries";
import { DANGER, QUIET } from "./PersonParts";

const DURATIONS: Array<{ minutes: UploadAccessDurationMinutes; label: string }> = [
  { minutes: 15, label: "15 minutes" },
  { minutes: 60, label: "an hour" },
];

type AuthFetch = (url: string, options?: RequestInit) => Promise<Response>;
type EnsureStepUpToken = () => Promise<string | null>;

function formatDate(value: string | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: SITE_TIME_ZONE,
  });
}

export function UploadAccessPanel({
  authFetch,
  ensureStepUpToken,
  onError,
  onStatus,
}: {
  authFetch: AuthFetch;
  ensureStepUpToken: EnsureStepUpToken;
  onError: (message: string) => void;
  onStatus: (message: string) => void;
}) {
  const queryClient = useQueryClient();
  const accessQuery = useQuery(adminUploadAccessQuery);
  const status = accessQuery.data ?? null;
  const loading = accessQuery.isPending;
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const { confirm: confirmAction, dialog } = useActionDialog();

  const [pollingHalted, setPollingHalted] = useState(false);

  const load = useCallback(async () => {
    const result = await accessQuery.refetch();
    if (result.error) {
      const status = (result.error as Error & { status?: number }).status;
      if (status && status >= 400 && status < 500) setPollingHalted(true);
      onError(result.error.message);
    } else {
      setPollingHalted(false);
    }
  }, [accessQuery, onError]);

  useEffect(() => {
    const status = (accessQuery.error as (Error & { status?: number }) | null)?.status;
    if (status && status >= 400 && status < 500) setPollingHalted(true);
  }, [accessQuery.error]);

  // Refresh only while a window is open, pause in hidden tabs, and stop on a
  // 4xx instead of re-asking a refusing endpoint four times a minute.
  useAdminAutoRefresh({
    enabled: Boolean(status?.active) && !pollingHalted,
    cadence: "active",
    identity: "admin-upload-access",
    refreshOnEnable: false,
    refresh: () => load(),
  });

  const open = async (duration: UploadAccessDurationMinutes) => {
    setBusy(true);
    onError("");
    try {
      const stepUp = await ensureStepUpToken();
      if (!stepUp) return;
      const response = await authFetch("/api/admin/upload-access", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-admin-step-up": stepUp,
        },
        body: JSON.stringify({ durationMinutes: duration }),
      });
      const data = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) throw new Error(data.error || "Failed to open uploads");
      onStatus("Anyone can upload now. Send them the link");
      await queryClient.invalidateQueries({ queryKey: adminUploadAccessQuery.queryKey });
    } catch (error) {
      onError(error instanceof Error ? error.message : "Failed to open uploads");
    } finally {
      setBusy(false);
    }
  };

  const close = async () => {
    const confirmed = await confirmAction({
      title: "Stop uploads?",
      description: "Anyone still uploading is cut off.",
      confirmLabel: "stop",
      intent: "danger",
    });
    if (!confirmed) return;

    setBusy(true);
    onError("");
    try {
      const stepUp = await ensureStepUpToken();
      if (!stepUp) return;
      const response = await authFetch("/api/admin/upload-access", {
        method: "DELETE",
        headers: { "x-admin-step-up": stepUp },
      });
      const data = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) throw new Error(data.error || "Failed to close uploads");
      onStatus("Uploads are off");
      await queryClient.invalidateQueries({ queryKey: adminUploadAccessQuery.queryKey });
    } catch (error) {
      onError(error instanceof Error ? error.message : "Failed to close uploads");
    } finally {
      setBusy(false);
    }
  };

  const copyUploadPage = async () => {
    try {
      await copyText(`${window.location.origin}/upload`);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      onError("Could not copy the upload page");
    }
  };

  return (
    <section
      aria-labelledby="upload-access-heading"
      className="flex flex-wrap items-center justify-between gap-x-6 border-y theme-border py-2"
    >
      <h2 id="upload-access-heading" className="font-mono text-xs" role="status">
        {loading
          ? "checking…"
          : status?.active
            ? `Anyone can upload until ${formatDate(status.expiresAt)}`
            : "Let anyone upload for"}
      </h2>
      <div className="flex gap-5">
        {status?.active ? (
          <>
            <button type="button" onClick={() => void copyUploadPage()} className={QUIET}>
              {copied ? "copied" : "copy link"}
            </button>
            <button type="button" disabled={busy} onClick={() => void close()} className={DANGER}>
              stop
            </button>
          </>
        ) : (
          DURATIONS.map(({ minutes, label }) => (
            <button
              key={minutes}
              type="button"
              disabled={busy || loading}
              onClick={() => void open(minutes)}
              className={QUIET}
            >
              {label}
            </button>
          ))
        )}
      </div>
      {dialog}
    </section>
  );
}
