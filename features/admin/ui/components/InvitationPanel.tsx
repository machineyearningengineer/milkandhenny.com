"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";

import {
  INVITATION_DESIGNS,
  INVITATION_PATH,
  type InvitationAdminView,
  type InvitationReplyView,
  type InvitationRequestView,
  type InvitationSignature,
} from "@/features/invitation/types";
import { useActionDialog } from "@/hooks/useActionDialog";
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

function downloadList(replies: InvitationReplyView[], requests: InvitationRequestView[]): void {
  const rows = [
    ["status", "name", "email", "phone", "instagram", "+1", "invitation", "answered", "arrived"],
    ...requests.map((request) => [
      request.status === "waiting" ? "waiting" : "said no",
      request.name,
      request.email,
      request.phone,
      request.instagram,
      undefined,
      request.design,
      request.createdAt,
      undefined,
    ]),
    ...replies.map((reply) => [
      "in",
      reply.name,
      reply.email,
      reply.phone,
      reply.instagram,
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

/** One person: their signature, how to reach them, and what can be done about them. */
function Guest({
  guest,
  details,
  faded = false,
  children,
}: {
  guest: Pick<InvitationReplyView, "name" | "email" | "phone" | "instagram" | "signature">;
  details: (string | null | undefined)[];
  faded?: boolean;
  children: ReactNode;
}) {
  return (
    <li className="theme-border flex flex-wrap items-center gap-x-5 gap-y-2 py-4">
      <span className={`w-28 shrink-0 overflow-hidden ${faded ? "opacity-30" : ""}`}>
        <Signature name={guest.name} signature={guest.signature} />
      </span>
      <span className="min-w-0 flex-1 basis-52">
        <span className="block truncate font-mono text-xs text-foreground">{guest.name}</span>
        <span className="mt-1 block break-words font-mono text-micro theme-muted">
          {[guest.email, guest.phone].filter(Boolean).join(" · ")}
        </span>
        {guest.instagram ? (
          <a
            href={`https://www.instagram.com/${guest.instagram}/`}
            target="_blank"
            rel="noreferrer"
            aria-label={`${guest.name} on Instagram`}
            className="inline-flex min-h-11 items-center font-mono text-micro text-foreground underline underline-offset-4"
          >
            @{guest.instagram}
          </a>
        ) : null}
        <span className="mt-1 block font-mono text-micro theme-faint">
          {details.filter(Boolean).join(" · ")}
        </span>
      </span>
      <span className="flex flex-wrap gap-x-2">{children}</span>
    </li>
  );
}

/** Open by itself when their email came back; tucked away otherwise. */
function FixEmail({
  request,
  busy,
  onFix,
}: {
  request: InvitationRequestView;
  busy: boolean;
  onFix: (email: string) => void;
}) {
  return (
    <details open={request.emailFailed} className="basis-full">
      <summary className="min-h-11 cursor-pointer py-3 font-mono text-micro theme-muted">
        {request.emailFailed ? "their email bounced, fix the address" : "fix their email"}
      </summary>
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          onFix(String(new FormData(event.currentTarget).get("email")));
        }}
      >
        <input
          key={request.email}
          name="email"
          type="email"
          required
          autoComplete="off"
          defaultValue={request.email}
          aria-label={`${request.name}'s email`}
          className="min-h-11 min-w-0 flex-1 basis-52 rounded border theme-border bg-transparent px-3 font-mono text-base"
        />
        <button type="submit" disabled={busy} className={ACTION}>
          save and send again
        </button>
      </form>
    </details>
  );
}

const LIST = "mt-4 divide-y theme-border border-y theme-border";
const EMPTY = "mt-4 border-y theme-border py-5 font-mono text-xs theme-faint";
const HELP = "mt-2 max-w-xl font-mono text-micro leading-relaxed theme-muted";

/** Who gets in, what the wall says at the party, and whether the invitation is the homepage. */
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
  const [words, setWords] = useState<string | null>(null);
  const { confirm, dialog } = useActionDialog();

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

  /** Runs the changes one after another and stops at the first that fails. */
  const changeAll = async (bodies: Record<string, unknown>[], done: string): Promise<boolean> => {
    onError("");
    const token = await stepUp.ensureStepUpToken();
    if (!token.ok) {
      if (!token.cancelled) onError(token.error ?? "Step-up failed");
      return false;
    }
    setBusy(true);
    let unsent = 0;
    try {
      for (const [index, body] of bodies.entries()) {
        if (bodies.length > 1) onStatus(`${index + 1} of ${bodies.length}…`);
        const response = await authFetch(endpoint, {
          method: "POST",
          headers: stepUp.withStepUpHeaders(token.token, { "Content-Type": "application/json" }),
          body: JSON.stringify(body),
        });
        const data = (await response.json().catch(() => null)) as
          | (InvitationAdminView & { error?: string; emailed?: boolean })
          | null;
        if (!response.ok || !data) throw new Error(data?.error ?? "That didn't save");
        if (data.emailed === false) unsent++;
        setView(data);
      }
      onStatus(done);
      if (unsent > 0)
        onError(`Saved, but ${unsent === 1 ? "an email" : `${unsent} emails`} didn't send`);
      return true;
    } catch (error) {
      onError(error instanceof Error ? error.message : "That didn't save");
      return false;
    } finally {
      setBusy(false);
    }
  };
  const change = (body: Record<string, unknown>, done: string) => changeAll([body], done);

  const turnAway = async (
    guest: { id: string; name: string },
    action: "decline" | "remove",
  ): Promise<void> => {
    const removing = action === "remove";
    const sure = await confirm({
      title: removing ? `Take ${guest.name} off the list?` : `Say no to ${guest.name}?`,
      description: removing
        ? "Their ticket stops working and they get an email saying so."
        : "They get an email saying you can't fit them in. You can change your mind later.",
      confirmLabel: removing ? "Take them off" : "Say no",
      intent: "danger",
    });
    if (sure) await change({ action, id: guest.id }, `${guest.name} has been told`);
  };

  if (!view) {
    return (
      <p role="status" className="font-mono text-xs theme-muted">
        loading the invitation…
      </p>
    );
  }

  const arrived = view.replies.filter((reply) => reply.arrivedAt).length;
  const waiting = view.requests.filter((request) => request.status === "waiting");
  const turnedAway = view.requests.filter((request) => request.status === "out");
  const letInAll = async () => {
    const sure = await confirm({
      title: `Let all ${waiting.length} in?`,
      description: "Everyone waiting gets a ticket by email now.",
      confirmLabel: "Let them in",
    });
    if (sure) {
      await changeAll(
        waiting.map(({ id }) => ({ action: "approve", id })),
        `${waiting.length} let in`,
      );
    }
  };
  return (
    <section aria-labelledby="invitation-heading" className="space-y-8">
      {dialog}
      <div>
        <div className="flex flex-wrap items-center gap-3">
          <h4 className="font-serif text-2xl">
            {waiting.length > 0 ? `${waiting.length} waiting for you` : "The list"}
          </h4>
          <AdminStatus tone={view.approval ? "positive" : "neutral"}>
            {view.approval ? "you say who gets in" : "everyone gets straight in"}
          </AdminStatus>
        </div>
        <p className={HELP}>
          {view.approval
            ? "Everyone who answers, +1s included, waits here and gets an email saying you'll let them know. Their ticket goes out when you let them in."
            : "Anyone who answers gets a ticket straight away, until the tickets run out."}
        </p>
        <div className="flex flex-wrap gap-x-3">
          {waiting.length > 1 ? (
            <button
              type="button"
              disabled={busy}
              className={ACTION}
              onClick={() => void letInAll()}
            >
              let all {waiting.length} in
            </button>
          ) : null}
          <button
            type="button"
            disabled={busy}
            className={ACTION}
            onClick={() =>
              void change(
                { action: "approval", on: !view.approval },
                view.approval ? "New answers get straight in" : "New answers wait for you",
              )
            }
          >
            {view.approval ? "let everyone straight in instead" : "let me say who gets in"}
          </button>
        </div>
        {waiting.length > 0 ? (
          <ul className={LIST}>
            {waiting.map((request) => (
              <Guest
                key={request.id}
                guest={request}
                details={[request.design, request.broughtBy && `${request.broughtBy}'s +1`]}
              >
                <button
                  type="button"
                  disabled={busy}
                  className={ACTION}
                  aria-label={`Let ${request.name} in`}
                  onClick={() =>
                    void change({ action: "approve", id: request.id }, `${request.name} is in`)
                  }
                >
                  let in
                </button>
                <button
                  type="button"
                  disabled={busy}
                  className={ACTION}
                  aria-label={`Say no to ${request.name}`}
                  onClick={() => void turnAway(request, "decline")}
                >
                  say no
                </button>
                <FixEmail
                  request={request}
                  busy={busy}
                  onFix={(email) =>
                    void change(
                      { action: "correct-email", id: request.id, email },
                      `Saved, and ${request.name} has been emailed`,
                    )
                  }
                />
              </Guest>
            ))}
          </ul>
        ) : null}
        {turnedAway.length > 0 ? (
          <details className="mt-4">
            <summary className="min-h-11 cursor-pointer py-3 font-mono text-micro theme-muted">
              {turnedAway.length} not coming in
            </summary>
            <ul className={LIST}>
              {turnedAway.map((request) => (
                <Guest key={request.id} guest={request} details={[request.design]} faded>
                  <button
                    type="button"
                    disabled={busy}
                    className={ACTION}
                    aria-label={`Let ${request.name} in after all`}
                    onClick={() =>
                      void change({ action: "approve", id: request.id }, `${request.name} is in`)
                    }
                  >
                    let in after all
                  </button>
                </Guest>
              ))}
            </ul>
          </details>
        ) : null}
      </div>

      <div className="border-t theme-border pt-6">
        <div className="flex flex-wrap items-center gap-3">
          <h4 id="invitation-heading" className="font-serif text-2xl">
            Homepage
          </h4>
          <AdminStatus tone={view.takeover ? "positive" : "neutral"}>
            {view.takeover ? "invitation" : "normal site"}
          </AdminStatus>
        </div>
        <p className={HELP}>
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
        <p className={HELP}>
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
        <label htmlFor="wall-words" className="mt-6 block font-mono text-xs text-foreground">
          What it says between dances, one line each
        </label>
        <textarea
          id="wall-words"
          rows={10}
          value={words ?? view.words.join("\n")}
          onChange={(event) => setWords(event.target.value)}
          className="mt-2 w-full max-w-xl border theme-border bg-transparent p-3 font-mono text-base leading-relaxed"
        />
        <div>
          <button
            type="button"
            disabled={busy || words === null}
            className={ACTION}
            onClick={async () => {
              const lines = (words ?? "").split("\n");
              if (await change({ action: "words", words: lines }, "Words saved")) setWords(null);
            }}
          >
            save the words
          </button>
        </div>
        <div className="mt-6 flex flex-wrap items-center gap-3">
          <h5 className="font-serif text-xl">Notes from the room</h5>
          <AdminStatus tone={view.notesOpen ? "positive" : "neutral"}>
            {view.notesOpen ? "open" : "closed"}
          </AdminStatus>
        </div>
        <p className={HELP}>
          Puts a code on the wall. Anyone who scans it can send one line, and it goes straight up.
          Open it on the night. Press X at the wall to take one down.
        </p>
        <button
          type="button"
          disabled={busy}
          className={ACTION}
          onClick={() =>
            void change(
              { action: "notes", on: !view.notesOpen },
              view.notesOpen ? "Notes closed" : "Notes open",
            )
          }
        >
          {view.notesOpen ? "close notes" : "open notes"}
        </button>
        {view.notes.length > 0 ? (
          <ul className={LIST}>
            {view.notes.map((note) => (
              <li
                key={note.id}
                className="theme-border flex flex-wrap items-center gap-x-5 gap-y-1 py-3"
              >
                <span
                  className={`min-w-0 flex-1 basis-52 break-words font-mono text-xs ${note.hidden ? "opacity-40" : ""}`}
                >
                  {note.body} <span className="theme-muted">{note.name}</span>
                </span>
                <button
                  type="button"
                  disabled={busy}
                  className={ACTION}
                  aria-label={`${note.hidden ? "Put back" : "Take down"} ${note.name}'s note`}
                  onClick={() =>
                    void change(
                      { action: "hide-note", id: note.id, hidden: !note.hidden },
                      note.hidden ? "Note is back up" : "Note taken down",
                    )
                  }
                >
                  {note.hidden ? "put back" : "take down"}
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>

      <div className="border-t theme-border pt-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h4 className="font-serif text-2xl">
              {view.replies.length} in{arrived > 0 ? `, ${arrived} here` : ""}
            </h4>
          </div>
          <div className="flex gap-x-3">
            <button type="button" className={ACTION} disabled={busy} onClick={() => void load()}>
              refresh
            </button>
            {view.replies.length + view.requests.length > 0 ? (
              <button
                type="button"
                className={ACTION}
                onClick={() => downloadList(view.replies, view.requests)}
              >
                download the list
              </button>
            ) : null}
          </div>
        </div>
        {view.replies.length === 0 ? (
          <p className={EMPTY}>nobody is in yet</p>
        ) : (
          <ul className={LIST}>
            {view.replies.map((reply) => (
              <Guest
                key={reply.id}
                guest={reply}
                faded={reply.hidden}
                details={[
                  reply.design,
                  reply.plusOne && `invited ${reply.plusOne}`,
                  reply.arrivedAt && "here",
                ]}
              >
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
                {reply.arrivedAt ? null : (
                  <button
                    type="button"
                    disabled={busy}
                    className={ACTION}
                    aria-label={`Take ${reply.name} off the list`}
                    onClick={() => void turnAway(reply, "remove")}
                  >
                    take off the list
                  </button>
                )}
              </Guest>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
