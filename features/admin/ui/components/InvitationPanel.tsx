"use client";

import { approveEach, batchProblems, type BatchGuest } from "../approve-batch";
import { useCallback, useEffect, useState } from "react";

import { countGuests, groupGuests, type GuestGroup } from "@/features/invitation/guest-list";
import type { EnsureStepUp } from "@/features/auth/step-up";
import {
  invitationStepUp,
  INVITATION_DESIGNS,
  INVITATION_PATH,
  type InvitationAdminView,
} from "@/features/invitation/types";
import { useActionDialog } from "@/hooks/useActionDialog";
import { AdminStatus } from "./AdminStatus";
import { SignatureBoard } from "./SignatureBoard";
import { InvitationGuests } from "./InvitationGuests";

type AuthFetch = (url: string, options?: RequestInit) => Promise<Response>;
type StepUp = {
  ensureStepUpToken: EnsureStepUp;
  withStepUpHeaders: (token: string, headers?: Record<string, string>) => HeadersInit;
};

const ACTION =
  "min-h-11 px-2 font-mono text-micro underline underline-offset-4 theme-muted hover:text-foreground disabled:opacity-50";

/** Quoted for spreadsheets. A leading = + - @ would otherwise run as a formula. */
function csvCell(value: string | undefined): string {
  const text = value ?? "";
  const safe = /^[=+\-@\t\r]/.test(text) && !/^\+\d+$/.test(text) ? `'${text}` : text;
  return `"${safe.replaceAll('"', '""')}"`;
}

function downloadList(eventSlug: string, groups: GuestGroup[]): void {
  const status = {
    in: "in",
    waiting: "waiting",
    out: "said no",
    withdrawn: "can't make it",
    unanswered: "not answered",
  };
  const rows = [
    ["status", "name", "+1 of", "who they are", "email", "phone", "instagram", "invitation"].concat(
      "answered",
      "arrived",
    ),
    ...groups
      .flatMap(({ guest, plusOnes }) => [guest, ...plusOnes])
      .map((guest) => {
        const answer =
          "request" in guest ? guest.request : "reply" in guest ? guest.reply : undefined;
        return [
          status[guest.state],
          guest.name,
          guest.inviter,
          guest.relation,
          guest.email,
          answer?.phone,
          answer?.instagram,
          guest.state === "unanswered" ? guest.design : answer?.design,
          answer?.createdAt,
          guest.state === "in" ? guest.reply.arrivedAt : undefined,
        ];
      }),
  ];
  const csv = rows.map((row) => row.map(csvCell).join(",")).join("\r\n");
  const url = URL.createObjectURL(new Blob(["\ufeff", csv], { type: "text/csv" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `${eventSlug}-guests.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 4_000);
}

const LIST = "mt-4 divide-y theme-divide border-y theme-border";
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
  const [board, setBoard] = useState(false);
  const [busy, setBusy] = useState(false);
  const [approving, setApproving] = useState(false);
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

  // Closing the tab halfway would leave the rest waiting.
  useEffect(() => {
    if (!approving) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [approving]);

  const approveAll = async (guests: BatchGuest[]): Promise<boolean> => {
    onError("");
    const token = await stepUp.ensureStepUpToken(invitationStepUp("approve-selected"));
    if (!token.ok) {
      if (!token.cancelled) onError(token.error ?? "Step-up failed");
      return false;
    }
    setBusy(true);
    setApproving(true);
    try {
      const result = await approveEach(
        guests,
        async (guest) => {
          const response = await authFetch(endpoint, {
            method: "POST",
            headers: stepUp.withStepUpHeaders(token.token, { "Content-Type": "application/json" }),
            body: JSON.stringify({ action: "approve-selected", ...guest }),
          });
          const data = (await response.json().catch(() => null)) as {
            error?: string;
            emailed?: boolean;
          } | null;
          return {
            ok: response.ok && data !== null,
            status: response.status,
            error: data?.error,
            emailed: data?.emailed,
          };
        },
        (position) => onStatus(`${position} of ${guests.length}…`),
      );
      onStatus(
        result.approved === guests.length
          ? `${guests.length} let in`
          : `${result.approved} of ${guests.length} let in. The rest are still ticked.`,
      );
      onError(batchProblems(result, guests.length));
      return result.approved === guests.length;
    } finally {
      await load();
      setApproving(false);
      setBusy(false);
    }
  };

  const change = async (body: Record<string, unknown>, done: string): Promise<boolean> => {
    onError("");
    const token = await stepUp.ensureStepUpToken(invitationStepUp(body.action));
    if (!token.ok) {
      if (!token.cancelled) onError(token.error ?? "Step-up failed");
      return false;
    }
    setBusy(true);
    try {
      const response = await authFetch(endpoint, {
        method: "POST",
        headers: stepUp.withStepUpHeaders(token.token, { "Content-Type": "application/json" }),
        body: JSON.stringify(body),
      });
      const data = (await response.json().catch(() => null)) as
        | (InvitationAdminView & { error?: string; emailed?: boolean })
        | null;
      if (!response.ok || !data) throw new Error(data?.error ?? "That didn't save");
      setView(data);
      onStatus(done);
      if (data.emailed === false) onError("Saved, but an email didn't send");
      return true;
    } catch (error) {
      onError(error instanceof Error ? error.message : "That didn't save");
      return false;
    } finally {
      setBusy(false);
    }
  };

  const turnAway = async (
    guest: { id: string; name: string },
    action: "decline" | "remove",
  ): Promise<void> => {
    const removing = action === "remove";
    const sure = await confirm({
      title: removing ? `Remove ${guest.name} for good?` : `Say no to ${guest.name}?`,
      description: removing
        ? "Their ticket stops working, they get an email saying so, and they can't RSVP again. If they told you they can't come, use “can't make it” instead. You can undo this under “said no”."
        : "They get an email saying you can't fit them in, and they can't RSVP again. You can change your mind later.",
      confirmLabel: removing ? "Remove for good" : "Say no",
      intent: "danger",
    });
    if (sure) await change({ action, id: guest.id }, `${guest.name} has been told`);
  };

  const cantMakeIt = async (guest: { id: string; name: string }, state: string): Promise<void> => {
    const unblocking = state === "out";
    const sure = await confirm({
      title: unblocking ? `Let ${guest.name} RSVP again?` : `${guest.name} can't make it?`,
      description: unblocking
        ? "They move to “can't make it”, and can RSVP again or put themselves back in the queue. They aren't emailed."
        : `${state === "in" ? "Their ticket stops working and the spot opens up. " : ""}Everything they sent is kept. They aren't emailed, and they can RSVP again if they change their mind.`,
      confirmLabel: unblocking ? "Let them RSVP" : "They can't make it",
    });
    if (sure)
      await change(
        { action: "cant-make-it", id: guest.id, state },
        unblocking
          ? `${guest.name} can RSVP again. They haven’t been emailed`
          : `${guest.name} can't make it. They haven’t been emailed`,
      );
  };

  const backToWaiting = async (guest: { id: string; name: string }): Promise<void> => {
    let tell = false;
    const sure = await confirm({
      title: `Move ${guest.name} back to waiting?`,
      description: (
        <>
          <p>
            Their ticket stops working and the spot opens up. They keep their place in the queue,
            their signature and their +1.
          </p>
          <label className="mt-4 flex min-h-11 items-center gap-3">
            <input
              type="checkbox"
              className="size-5 shrink-0 accent-current"
              onChange={(event) => {
                tell = event.target.checked;
              }}
            />
            Email them to say so
          </label>
          <p>If you don&rsquo;t, they won&rsquo;t know their ticket has stopped working.</p>
        </>
      ),
      confirmLabel: "Move them back",
    });
    if (sure)
      await change(
        { action: "back-to-waiting", id: guest.id, tell },
        `${guest.name} is waiting again${tell ? "" : ". They haven’t been told"}`,
      );
  };

  if (!view) {
    return (
      <p role="status" className="font-mono text-xs theme-muted">
        loading the invitation…
      </p>
    );
  }

  const groups = groupGuests(view);
  const counts = countGuests(groups);
  const arrived = view.replies.filter((reply) => reply.arrivedAt).length;
  const waiting = view.requests.filter((request) => request.status === "waiting");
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
          {"/" + eventSlug === INVITATION_PATH ? (
            <button type="button" className={ACTION} onClick={() => setBoard(true)}>
              signature board
            </button>
          ) : null}
        </div>
        {board ? (
          <SignatureBoard
            endpoint={endpoint}
            authFetch={authFetch}
            onClose={() => setBoard(false)}
          />
        ) : null}
        <p className="mt-3 font-mono text-xs text-foreground">
          {[
            `${counts.in} in`,
            arrived > 0 && `${arrived} here`,
            counts.unanswered > 0 && `+1s not answered: ${counts.unanswered}`,
            counts.withdrawn > 0 && `${counts.withdrawn} can't make it`,
            counts.out > 0 && `${counts.out} said no`,
            view.spaces !== undefined &&
              `${view.spaces} ${view.spaces === 1 ? "space" : "spaces"} left`,
          ]
            .filter(Boolean)
            .join(", ")}
        </p>
        {view.spaces !== undefined && counts.waiting > view.spaces ? (
          <p className="mt-1 font-mono text-micro text-foreground">
            More people are waiting than you have space for.
          </p>
        ) : null}
        <p className={HELP}>
          {view.approval
            ? "Everyone who answers, +1s included, waits here and gets an email saying you'll let them know. Their ticket goes out when you let them in."
            : "Anyone who answers gets a ticket straight away, until the tickets run out."}
        </p>
        <div className="flex flex-wrap gap-x-3">
          <button
            type="button"
            disabled={busy}
            className={ACTION}
            onClick={async () => {
              if (
                view.approval &&
                !(await confirm({
                  title: "Automatically approve future RSVPs?",
                  description:
                    "Everyone who answers from now on, including +1s, will get a ticket immediately while spaces last. People already waiting stay on the list.",
                  confirmLabel: "Turn on automatic approval",
                }))
              )
                return;
              await change(
                { action: "approval", on: !view.approval },
                view.approval ? "New answers get straight in" : "New answers wait for you",
              );
            }}
          >
            {view.approval ? "turn on automatic approval for new RSVPs" : "let me say who gets in"}
          </button>
        </div>
        <InvitationGuests
          key={eventSlug}
          eventSlug={eventSlug}
          spaces={view.spaces}
          approve={(guests) =>
            approveAll(guests.map(({ key, name, email = "" }) => ({ id: key, name, email })))
          }
          groups={groups}
          busy={busy}
          change={change}
          turnAway={turnAway}
          backToWaiting={backToWaiting}
          cantMakeIt={cantMakeIt}
          onRefresh={() => void load()}
          onDownload={() => downloadList(eventSlug, groups)}
        />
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
    </section>
  );
}
