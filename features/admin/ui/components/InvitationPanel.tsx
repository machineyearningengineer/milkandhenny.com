"use client";

import { useCallback, useEffect, useState } from "react";

import {
  INVITATION_DESIGNS,
  INVITATION_PATH,
  type InvitationAdminView,
  type InvitationReplyView,
  type InvitationSignature,
} from "@/features/invitation/types";
import { AdminStatus } from "./AdminStatus";

type AuthFetch = (url: string, options?: RequestInit) => Promise<Response>;
type StepUp = {
  ensureStepUpToken: () => Promise<
    { ok: true; token: string } | { ok: false; error?: string; cancelled?: boolean }
  >;
  withStepUpHeaders: (token: string, headers?: Record<string, string>) => HeadersInit;
};

const ACTION =
  "min-h-11 px-2 font-mono text-micro underline underline-offset-4 theme-muted hover:text-foreground disabled:opacity-50";

function Signature({ name, signature }: { name: string; signature: InvitationSignature }) {
  if ("typed" in signature) {
    return <span className="font-serif text-xl italic">{signature.typed}</span>;
  }
  const { aspect, strokes } = signature;
  return (
    <svg
      role="img"
      aria-label={`${name}'s signature`}
      viewBox={`0 0 ${aspect * 100} 100`}
      className="h-12 w-28"
    >
      {strokes.map((stroke, index) => (
        <polyline
          key={index}
          points={stroke.map(([x, y]) => `${x * aspect * 100},${y * 100}`).join(" ")}
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
      ))}
    </svg>
  );
}

/** Quoted for spreadsheets. A leading = + - @ would otherwise run as a formula. */
function csvCell(value: string | undefined): string {
  const text = value ?? "";
  const safe = /^[=+\-@\t\r]/.test(text) && !/^\+\d+$/.test(text) ? `'${text}` : text;
  return `"${safe.replaceAll('"', '""')}"`;
}

function downloadList(replies: InvitationReplyView[]): void {
  const rows = [
    ["name", "email", "phone", "+1", "invitation", "answered", "arrived"],
    ...replies.map((reply) => [
      reply.name,
      reply.email,
      reply.phone,
      reply.plusOne,
      reply.design,
      reply.createdAt,
      reply.arrivedAt,
    ]),
  ];
  const csv = rows.map((row) => row.map(csvCell).join(",")).join("\r\n");
  const url = URL.createObjectURL(new Blob(["\ufeff", csv], { type: "text/csv" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "shiny-shokoto-guests.csv";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 4_000);
}

/** Who has answered the invitation, the wall for the party, and whether it is the homepage. */
export function InvitationPanel({
  eventSlug,
  authFetch,
  stepUp,
  onError,
  onStatus,
}: {
  eventSlug: string;
  authFetch: AuthFetch;
  stepUp: StepUp;
  onError: (message: string) => void;
  onStatus: (message: string) => void;
}) {
  const endpoint = `/api/admin/events/${eventSlug}/invitation`;
  const [view, setView] = useState<InvitationAdminView | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const response = await authFetch(endpoint);
      if (!response.ok) throw new Error("Failed to load the invitation");
      setView((await response.json()) as InvitationAdminView);
    } catch (error) {
      onError(error instanceof Error ? error.message : "Failed to load the invitation");
    }
  }, [authFetch, endpoint, onError]);

  useEffect(() => {
    void load();
  }, [load]);

  const change = async (body: Record<string, unknown>, done: string) => {
    onError("");
    const token = await stepUp.ensureStepUpToken();
    if (!token.ok) {
      if (!token.cancelled) onError(token.error ?? "Step-up failed");
      return;
    }
    setBusy(true);
    try {
      const response = await authFetch(endpoint, {
        method: "POST",
        headers: stepUp.withStepUpHeaders(token.token, { "Content-Type": "application/json" }),
        body: JSON.stringify(body),
      });
      const data = (await response.json().catch(() => null)) as
        | (InvitationAdminView & { error?: string })
        | null;
      if (!response.ok || !data) throw new Error(data?.error ?? "That didn't save");
      setView(data);
      onStatus(done);
    } catch (error) {
      onError(error instanceof Error ? error.message : "That didn't save");
    } finally {
      setBusy(false);
    }
  };

  if (!view) {
    return (
      <p role="status" className="font-mono text-xs theme-muted">
        loading the invitation…
      </p>
    );
  }

  const arrived = view.replies.filter((reply) => reply.arrivedAt).length;
  return (
    <section aria-labelledby="invitation-heading" className="space-y-8">
      <div>
        <div className="flex flex-wrap items-center gap-3">
          <h4 id="invitation-heading" className="font-serif text-2xl">
            Homepage
          </h4>
          <AdminStatus tone={view.takeover ? "positive" : "neutral"}>
            {view.takeover ? "invitation" : "normal site"}
          </AdminStatus>
        </div>
        <p className="mt-2 max-w-xl font-mono text-micro leading-relaxed theme-muted">
          When this is on, anyone opening milkandhenny.com gets one of the five invitations. They
          can still go to the normal site from it. It turns itself off when the event ends.
        </p>
        <div className="flex flex-wrap gap-x-3">
          <button
            type="button"
            disabled={busy}
            className={ACTION}
            onClick={() =>
              void change(
                { action: "takeover", on: !view.takeover },
                view.takeover ? "The normal homepage is back" : "The invitation is the homepage",
              )
            }
          >
            {view.takeover ? "put the normal homepage back" : "make the invitation the homepage"}
          </button>
        </div>
        <p className="mt-2 font-mono text-micro theme-muted">
          See one:{" "}
          {INVITATION_DESIGNS.map((design) => (
            <a
              key={design}
              href={`${INVITATION_PATH}?design=${design}`}
              target="_blank"
              rel="noreferrer"
              className="mr-3 inline-flex min-h-11 items-center underline underline-offset-4 hover:text-foreground"
            >
              {design}
            </a>
          ))}
        </p>
      </div>

      <div className="border-t theme-border pt-6">
        <h4 className="font-serif text-2xl">Signature wall</h4>
        <p className="mt-2 max-w-xl font-mono text-micro leading-relaxed theme-muted">
          Open this on the screen at the party. Signatures come forward as people are scanned in.
          Anyone with the link can see first names and signatures, and hide one.
        </p>
        <div className="flex flex-wrap gap-x-3">
          {view.wallPath ? (
            <>
              <a
                href={view.wallPath}
                target="_blank"
                rel="noreferrer"
                className={`${ACTION} inline-flex items-center`}
              >
                open the wall
              </a>
              <button
                type="button"
                disabled={busy}
                className={ACTION}
                onClick={() => void change({ action: "open-wall" }, "New wall link made")}
              >
                make a new link
              </button>
              <button
                type="button"
                disabled={busy}
                className={ACTION}
                onClick={() => void change({ action: "close-wall" }, "Wall link turned off")}
              >
                turn the link off
              </button>
            </>
          ) : (
            <button
              type="button"
              disabled={busy}
              className={ACTION}
              onClick={() => void change({ action: "open-wall" }, "Wall link made")}
            >
              make a wall link
            </button>
          )}
        </div>
      </div>

      <div className="border-t theme-border pt-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h4 className="font-serif text-2xl">
              {view.replies.length} signed{arrived > 0 ? `, ${arrived} here` : ""}
            </h4>
          </div>
          <div className="flex gap-x-3">
            <button type="button" className={ACTION} disabled={busy} onClick={() => void load()}>
              refresh
            </button>
            {view.replies.length > 0 ? (
              <button type="button" className={ACTION} onClick={() => downloadList(view.replies)}>
                download the list
              </button>
            ) : null}
          </div>
        </div>
        {view.replies.length === 0 ? (
          <p className="mt-4 border-y theme-border py-5 font-mono text-xs theme-faint">
            nobody has signed yet
          </p>
        ) : (
          <ul className="mt-4 divide-y theme-border border-y theme-border">
            {view.replies.map((reply) => (
              <li key={reply.id} className="flex flex-wrap items-center gap-x-5 gap-y-2 py-4">
                <span
                  className={`w-28 shrink-0 overflow-hidden ${reply.hidden ? "opacity-30" : ""}`}
                >
                  <Signature name={reply.name} signature={reply.signature} />
                </span>
                <span className="min-w-0 flex-1 basis-52">
                  <span className="block truncate font-mono text-xs text-foreground">
                    {reply.name}
                  </span>
                  <span className="mt-1 block break-words font-mono text-micro theme-muted">
                    {[reply.email, reply.phone].filter(Boolean).join(" · ")}
                  </span>
                  <span className="mt-1 block font-mono text-micro theme-faint">
                    {[
                      reply.design,
                      reply.plusOne ? `invited ${reply.plusOne}` : null,
                      reply.arrivedAt ? "here" : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </span>
                <button
                  type="button"
                  disabled={busy}
                  className={ACTION}
                  aria-label={
                    reply.hidden
                      ? `Put ${reply.name} back on the wall`
                      : `Hide ${reply.name} from the wall`
                  }
                  onClick={() =>
                    void change(
                      { action: "hide", id: reply.id, hidden: !reply.hidden },
                      reply.hidden ? "Back on the wall" : "Hidden from the wall",
                    )
                  }
                >
                  {reply.hidden ? "put back" : "hide from wall"}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
