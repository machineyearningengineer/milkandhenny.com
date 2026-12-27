"use client";

import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { Disclosure, DisclosureSummary } from "@/components/Disclosure";
import { buildTransferUrl } from "@/features/transfers/routes";
import {
  mediaWorkerErrorIsActive,
  summarizeMediaWorkerError,
} from "@/features/transfers/media-worker-health";
import { adminTransferDetailQuery, adminTransfersQuery } from "@/features/transfers/admin.queries";
import { useActionDialog } from "@/hooks/useActionDialog";
import { useHasMounted } from "@/hooks/useHasMounted";
import { copyText } from "@/lib/client/share";
import type { AdminDestination } from "../admin-places";
import { formatBytes, formatLondonDateTime, transferFacts } from "../format";
import { AdminLoadError, AdminLoading } from "./AdminLoadState";
import { AdminStatus } from "./AdminStatus";
import { DANGER, MAIN, QUIET, Row } from "./PersonParts";
import { UploadAccessPanel } from "./UploadAccessPanel";

type Answer = {
  error?: string;
  deletedTransfer?: boolean;
  requeued?: boolean;
  workerDisabled?: boolean;
  queueLength?: number;
  failed?: number;
};
type Job = {
  id: string;
  url: string;
  method: "POST" | "DELETE";
  body?: Record<string, unknown>;
  done: string | ((answer: Answer) => string);
  /** Asked first, for anything that cannot be undone. */
  ask?: { title: string; description: string; confirmLabel: string };
};

const FILE_PROBLEM: Record<string, string> = {
  failed: "no preview",
  queued: "making a preview",
  processing: "making a preview",
};

export function TransfersPanel({
  authFetch,
  ensureStepUpToken,
  withStepUpHeaders,
  onError,
  onStatus,
  onNavigate,
  opened,
  onOpen,
  canShareUploadAccess,
  canSeePeople,
}: {
  authFetch: (url: string, options?: RequestInit) => Promise<Response>;
  ensureStepUpToken: () => Promise<string | null>;
  withStepUpHeaders: (token: string, extra?: Record<string, string>) => Record<string, string>;
  onError: (message: string) => void;
  onStatus: (message: string) => void;
  onNavigate: (destination: AdminDestination) => void;
  /** The transfer on screen. It is in the address, so back and refresh keep it. */
  opened?: string;
  onOpen: (id?: string, replace?: boolean) => void;
  /** Letting someone else upload is an owner's decision. */
  canShareUploadAccess: boolean;
  canSeePeople: boolean;
}) {
  const hydrated = useHasMounted();
  const queryClient = useQueryClient();
  const { confirm, dialog } = useActionDialog();
  const list = useQuery(adminTransfersQuery);
  const detail = useQuery({ ...adminTransferDetailQuery(opened ?? ""), enabled: Boolean(opened) });
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const transfers = list.data?.transfers ?? [];
  const media = list.data?.media;
  const chosen = transfers.find((transfer) => transfer.id === opened);

  const run = async ({ id, url, method, body, done, ask }: Job) => {
    if (ask && !(await confirm({ ...ask, intent: "danger" }))) return;
    const token = await ensureStepUpToken();
    if (!token) return;
    setBusy(id);
    onError("");
    try {
      const response = await authFetch(url, {
        method,
        headers: withStepUpHeaders(token, { "Content-Type": "application/json" }),
        body: JSON.stringify(body ?? {}),
      });
      const answer = (await response.json().catch(() => ({}))) as Answer;
      if (!response.ok) throw new Error(answer.error || "That didn't work");
      onStatus(typeof done === "string" ? done : done(answer));
      if (id === "delete" || id === "delete-all" || answer.deletedTransfer) onOpen(undefined, true);
      await queryClient.invalidateQueries({ queryKey: ["admin", "transfers"] });
      void queryClient.invalidateQueries({ queryKey: ["admin", "operations", "person-files"] });
    } catch (error) {
      onError(error instanceof Error ? error.message : "That didn't work");
    } finally {
      setBusy(null);
    }
  };

  if (opened) {
    const transfer = detail.data;
    const title = transfer?.title || "untitled";
    const path = `/api/admin/transfers/${encodeURIComponent(opened)}`;
    return (
      <article aria-labelledby="transfer-heading" className="max-w-2xl" inert={!hydrated}>
        <button
          type="button"
          onClick={() => onOpen(undefined)}
          className="min-h-11 font-mono text-xs theme-muted hover:text-foreground"
        >
          ‹ all files
        </button>
        {detail.error ? (
          <AdminLoadError
            message={detail.error.message}
            retry={() => void detail.refetch()}
            retrying={detail.isFetching}
          />
        ) : !transfer ? (
          <AdminLoading label="Loading…" />
        ) : (
          <>
            <h2 id="transfer-heading" className="font-serif text-3xl">
              <Link
                to="/t/$id"
                params={{ id: transfer.id }}
                title="see its page"
                className="break-words hover:underline hover:decoration-1 hover:underline-offset-[0.2em]"
              >
                {title}{" "}
                <span aria-hidden="true" className="font-mono text-base theme-muted">
                  ↗
                </span>
              </Link>
            </h2>
            {chosen ? (
              <p className="flex min-h-11 flex-wrap items-center gap-x-2 font-mono text-xs theme-muted">
                {chosen.owner ? (
                  canSeePeople ? (
                    <button
                      type="button"
                      onClick={() =>
                        onNavigate({
                          section: "operations",
                          operationsTab: "people",
                          person: chosen.owner?.personId,
                        })
                      }
                      className={QUIET}
                    >
                      {chosen.owner.name}
                    </button>
                  ) : (
                    <span>{chosen.owner.name}</span>
                  )
                ) : null}
                <span>{transferFacts(chosen)}</span>
              </p>
            ) : null}
            <div className="mt-2 flex flex-wrap items-center gap-x-5">
              <button
                type="button"
                onClick={() =>
                  void copyText(buildTransferUrl(window.location.origin, transfer.id)).then(
                    () => {
                      setCopied(true);
                      setTimeout(() => setCopied(false), 1800);
                    },
                    () => onError("Couldn't copy the link"),
                  )
                }
                className={MAIN}
              >
                {copied ? "copied" : "copy link"}
              </button>
              <Link
                to="/upload"
                search={{ transfer: transfer.id }}
                className={`content-center ${QUIET}`}
              >
                add files
              </Link>
              <button
                type="button"
                disabled={busy !== null}
                onClick={() =>
                  void run({
                    id: "delete",
                    url: path,
                    method: "DELETE",
                    done: `Deleted ${title}`,
                    ask: {
                      title: `Delete “${title}”?`,
                      description: "The files go for good, and its link stops working.",
                      confirmLabel: "delete",
                    },
                  })
                }
                className={`${DANGER} sm:ml-auto`}
              >
                {busy === "delete" ? "deleting…" : "delete"}
              </button>
            </div>
            <ul className="mt-6 divide-y theme-divide border-y theme-border">
              {transfer.files.map((file) => {
                const problem = FILE_PROBLEM[file.processingStatus ?? ""];
                return (
                  <Row
                    key={file.id}
                    label={file.filename}
                    note={[formatBytes(file.size), problem, file.processingErrorDetail]
                      .filter(Boolean)
                      .join(", ")}
                  >
                    <span className="flex gap-5">
                      {problem ? (
                        <button
                          type="button"
                          disabled={busy !== null}
                          onClick={() =>
                            void run({
                              id: `retry:${file.id}`,
                              url: "/api/admin/transfers/process-media",
                              method: "POST",
                              body: {
                                mode: "retry",
                                transferId: transfer.id,
                                mediaId: file.id,
                                filename: file.filename,
                                force: true,
                              },
                              done: (answer) =>
                                answer.requeued === false
                                  ? "Nothing to do for that one"
                                  : "Making the preview again",
                            })
                          }
                          className={QUIET}
                        >
                          try again
                        </button>
                      ) : null}
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() =>
                          void run({
                            id: `remove:${file.id}`,
                            url: `${path}/files/${encodeURIComponent(file.id)}`,
                            method: "DELETE",
                            done: `Removed ${file.filename}`,
                            ask: {
                              title: `Remove “${file.filename}”?`,
                              description: "It goes for good.",
                              confirmLabel: "remove",
                            },
                          })
                        }
                        className={DANGER}
                      >
                        remove
                      </button>
                    </span>
                  </Row>
                );
              })}
            </ul>
            {transfer.files.some((file) => file.processingStatus === "failed") ? (
              <button
                type="button"
                disabled={busy !== null}
                onClick={() =>
                  void run({
                    id: "previews",
                    url: "/api/admin/transfers/process-media",
                    method: "POST",
                    body: { mode: "backfill", transferId: transfer.id },
                    done: "Making the missing previews",
                  })
                }
                className={`mt-2 ${QUIET}`}
              >
                make every missing preview
              </button>
            ) : null}
          </>
        )}
        {dialog}
      </article>
    );
  }

  const wanted = search.trim().toLowerCase();
  const shown = wanted
    ? transfers.filter((transfer) =>
        [transfer.title, transfer.id, transfer.owner?.name ?? ""].some((words) =>
          words.toLowerCase().includes(wanted),
        ),
      )
    : transfers;
  const workerBroken = media ? mediaWorkerErrorIsActive(media.worker) : false;

  return (
    <div className="max-w-2xl" inert={!hydrated}>
      <Link to="/upload" className={`mb-6 inline-flex items-center ${MAIN}`}>
        send files
      </Link>
      {canShareUploadAccess ? (
        <UploadAccessPanel
          authFetch={authFetch}
          ensureStepUpToken={ensureStepUpToken}
          onError={onError}
          onStatus={onStatus}
        />
      ) : null}
      {transfers.length > 8 ? (
        <input
          type="search"
          aria-label="Find files"
          placeholder="find by name or person"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          className="mt-6 min-h-12 w-full rounded border theme-border bg-transparent px-3 font-mono text-sm"
        />
      ) : null}
      {list.error ? (
        <AdminLoadError
          message={list.error.message}
          retry={() => void list.refetch()}
          retrying={list.isFetching}
        />
      ) : list.isPending ? (
        <AdminLoading label="Loading…" />
      ) : shown.length ? (
        <ul
          className={`divide-y theme-divide ${canShareUploadAccess ? "" : "border-t theme-border"}`}
        >
          {shown.map((transfer) => (
            <li key={transfer.id}>
              <button
                type="button"
                onClick={() => onOpen(transfer.id)}
                className="flex min-h-14 w-full items-center justify-between gap-3 py-2 text-left hover:opacity-70"
              >
                <span className="min-w-0">
                  <span className="block truncate font-serif text-lg">
                    {transfer.title || "untitled"}
                  </span>
                  <span className="block font-mono text-micro theme-muted">
                    {transfer.owner ? `${transfer.owner.name}, ` : ""}
                    {transferFacts(transfer)}
                  </span>
                </span>
                <span aria-hidden="true" className="theme-muted">
                  ›
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="py-6 font-mono text-xs theme-muted">
          {transfers.length ? "Nothing matches." : "Nothing sent yet."}
        </p>
      )}

      {workerBroken && media?.worker.lastErrorMessage ? (
        <p className="mt-6 font-mono text-xs">
          <AdminStatus tone="attention">
            Previews are stuck: {summarizeMediaWorkerError(media.worker.lastErrorMessage)}
          </AdminStatus>
        </p>
      ) : null}
      <Disclosure className="mt-6 border-t theme-border">
        <DisclosureSummary className="flex min-h-12 cursor-pointer items-center font-mono text-xs theme-muted">
          tidy up
        </DisclosureSummary>
        <ul className="divide-y theme-divide pb-4">
          <Row
            label={
              media?.queueLength
                ? `${media.queueLength} previews still to make`
                : "Every preview is made"
            }
            note={
              media?.worker.lastHeartbeatAt
                ? `checked ${formatLondonDateTime(media.worker.lastHeartbeatAt)}`
                : undefined
            }
          >
            <button
              type="button"
              disabled={busy !== null}
              onClick={() =>
                void run({
                  id: "queue",
                  url: "/api/admin/transfers/process-media",
                  method: "POST",
                  body: { mode: "drain", limit: 25 },
                  done: (answer) =>
                    answer.failed
                      ? `${answer.failed} previews didn't work`
                      : answer.queueLength
                        ? `${answer.queueLength} still to make`
                        : "All made",
                })
              }
              className={QUIET}
            >
              {busy === "queue" ? "checking…" : "check"}
            </button>
          </Row>
          <Row label="Files past their date">
            <button
              type="button"
              disabled={busy !== null}
              onClick={() =>
                void run({
                  id: "expired",
                  url: "/api/admin/transfers/cleanup",
                  method: "POST",
                  body: { mode: "index" },
                  done: "Cleared",
                })
              }
              className={QUIET}
            >
              {busy === "expired" ? "clearing…" : "clear"}
            </button>
          </Row>
          <Row label="Leftovers nobody can open" note="can take a few minutes">
            <button
              type="button"
              disabled={busy !== null}
              onClick={() =>
                void run({
                  id: "leftovers",
                  url: "/api/admin/transfers/cleanup",
                  method: "POST",
                  body: { mode: "deep" },
                  done: "Cleared",
                  ask: {
                    title: "Clear the leftovers?",
                    description: "Stored files that don't belong to anything are deleted.",
                    confirmLabel: "clear",
                  },
                })
              }
              className={QUIET}
            >
              {busy === "leftovers" ? "clearing…" : "clear"}
            </button>
          </Row>
          <Row label="Everything anyone has sent">
            <button
              type="button"
              disabled={busy !== null || !transfers.length}
              onClick={() =>
                void run({
                  id: "delete-all",
                  url: "/api/admin/transfers/nuke",
                  method: "POST",
                  done: "All deleted",
                  ask: {
                    title: `Delete all ${transfers.length}?`,
                    description: "Every link stops working and every file goes for good.",
                    confirmLabel: "delete everything",
                  },
                })
              }
              className={DANGER}
            >
              {busy === "delete-all" ? "deleting…" : "delete all"}
            </button>
          </Row>
        </ul>
      </Disclosure>
      {dialog}
    </div>
  );
}
