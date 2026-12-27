"use client";

import { useCallback, useMemo, useRef, useState } from "react";

import { CameraFeed } from "./CameraFeed";
import { ScannerPractice, usePractice } from "./ScannerPractice";
import {
  ScannerHeader,
  ScannerMatches,
  ScannerResult,
  ScannerSearch,
  ScannerSlot,
  ScannerUndo,
} from "./ScannerChrome";
import { checkpointScanFn, checkpointUndoFn } from "../scanner.functions";
import type { CheckpointDirectoryTicket } from "../scanner.functions";
import { searchDoorTickets } from "../door-search";
import type {
  CheckpointGroupView,
  CheckpointRecord,
  CheckpointTicketView,
} from "../checkpoint-types";

/**
 * Checkpoint scanner — catering, merch, cloakroom.
 *
 * The person holding this phone is not staff and has had no training: every
 * verdict is a full-width colour, the numbers are huge, and the only
 * decisions on screen are "give them one more" and "undo".
 *
 * Online-only by design. A checkpoint mistake is a spare meal, not a
 * gate-crasher, so the offline machinery the door carries is not worth its
 * complexity here.
 */

type Verdict =
  | { kind: "idle" }
  | {
      kind: "ok";
      ticket: CheckpointTicketView;
      consumed: number;
      group?: CheckpointGroupView;
    }
  | {
      kind: "spent";
      ticket: CheckpointTicketView;
      lastUsedAt?: string;
      group?: CheckpointGroupView;
    }
  | { kind: "not-included"; ticket: CheckpointTicketView }
  | { kind: "rejected"; title: string; detail: string };

export function CheckpointScanner({
  token,
  eventSlug,
  eventTitle,
  checkpoint,
  initialSummary,
  initialTickets,
}: {
  /** Scanner-link token used for all checkpoint actions. */
  token?: string;
  eventSlug: string;
  eventTitle: string;
  checkpoint: CheckpointRecord;
  initialSummary: { unitsUsed: number; ticketsServed: number };
  initialTickets: CheckpointDirectoryTicket[];
}) {
  const [verdict, setVerdict] = useState<Verdict>({ kind: "idle" });
  const [summary, setSummary] = useState(initialSummary);
  const [tickets, setTickets] = useState(initialTickets);
  const [busy, setBusy] = useState(false);
  const [manualId, setManualId] = useState("");
  /** How many the next "give" hands out — the scanner's +/- control. */
  const [giveCount, setGiveCount] = useState(1);
  const lastScanRef = useRef<{ value: string; at: number } | null>(null);

  /** Dead phone or unreadable code: find them by name or reference instead. */
  const matches = useMemo(() => searchDoorTickets(tickets, manualId, 6), [manualId, tickets]);

  /** Keep the search list's used counts honest after scans and undos. */
  const applyUsed = useCallback((ticketId: string, used: number) => {
    setTickets((current) =>
      current.map((entry) => (entry.id === ticketId ? { ...entry, used } : entry)),
    );
  }, []);

  const scan = useCallback(
    async (raw: string, consume: number, bypassDebounce = false) => {
      const now = Date.now();
      if (
        !bypassDebounce &&
        lastScanRef.current &&
        lastScanRef.current.value === raw &&
        now - lastScanRef.current.at < 2_500
      ) {
        return;
      }
      lastScanRef.current = { value: raw, at: now };

      setBusy(true);
      try {
        const result = await checkpointScanFn({
          data: {
            token,
            eventSlug,
            checkpointId: checkpoint.id,
            scanned: raw,
            consume,
          },
        });

        if (!result.authorised) {
          setVerdict({
            kind: "rejected",
            title: "Link no longer active",
            detail: "This scanner link was turned off — ask the organiser for a fresh one.",
          });
          return;
        }

        const outcome = result.outcome;
        if ("ticket" in outcome && outcome.ticket) {
          applyUsed(outcome.ticket.ticketId, outcome.ticket.used);
        }
        switch (outcome.result) {
          case "consumed":
            setVerdict({
              kind: "ok",
              ticket: outcome.ticket,
              consumed: outcome.consumed,
              group: outcome.group,
            });
            if (outcome.consumed > 0) {
              setSummary((prev) => ({
                unitsUsed: prev.unitsUsed + outcome.consumed,
                ticketsServed:
                  outcome.ticket.used === outcome.consumed
                    ? prev.ticketsServed + 1
                    : prev.ticketsServed,
              }));
            }
            break;
          case "exhausted":
            setVerdict({
              kind: "spent",
              ticket: outcome.ticket,
              lastUsedAt: outcome.lastUsedAt,
              group: outcome.group,
            });
            break;
          case "not-included":
            setVerdict({ kind: "not-included", ticket: outcome.ticket });
            break;
          case "over-remaining":
            setVerdict({
              kind: "rejected",
              title: "Not enough left",
              detail: `${outcome.ticket.holderName} has ${Math.max(0, outcome.ticket.allowance - outcome.ticket.used)} of ${outcome.ticket.allowance} left here.`,
            });
            break;
          case "void":
            setVerdict({
              kind: "rejected",
              title: "Not valid",
              detail: "This ticket was cancelled or refunded.",
            });
            break;
          case "wrong-event":
            setVerdict({
              kind: "rejected",
              title: "Wrong event",
              detail: "That ticket is for a different night.",
            });
            break;
          case "unknown-checkpoint":
            setVerdict({
              kind: "rejected",
              title: "Station removed",
              detail: "This checkpoint no longer exists — ask the organiser.",
            });
            break;
          case "not-found":
            setVerdict({
              kind: "rejected",
              title: "No ticket",
              detail: "Nothing matches that code.",
            });
            break;
          default:
            setVerdict({
              kind: "rejected",
              title: "Not a ticket",
              detail: "That code isn't ours.",
            });
        }
      } catch {
        setVerdict({
          kind: "rejected",
          title: "No signal",
          detail: "Couldn't reach the server — try again in a moment.",
        });
      } finally {
        setBusy(false);
      }
    },
    [applyUsed, checkpoint.id, eventSlug, token],
  );

  const undo = useCallback(
    async (ticketId: string) => {
      setBusy(true);
      try {
        const result = await checkpointUndoFn({
          data: { token, eventSlug, checkpointId: checkpoint.id, ticketId },
        });
        if (result.authorised && result.ok) {
          setSummary((prev) => ({ ...prev, unitsUsed: Math.max(0, prev.unitsUsed - 1) }));
          applyUsed(ticketId, result.used);
          setVerdict((prev) =>
            prev.kind === "ok" && prev.ticket.ticketId === ticketId
              ? {
                  kind: "ok",
                  ticket: { ...prev.ticket, used: result.used },
                  consumed: 0,
                }
              : prev,
          );
        }
      } finally {
        setBusy(false);
      }
    },
    [applyUsed, checkpoint.id, eventSlug, token],
  );

  const activeTicket =
    verdict.kind === "ok" || verdict.kind === "spent" || verdict.kind === "not-included"
      ? verdict.ticket
      : null;
  const remaining = activeTicket ? Math.max(0, activeTicket.allowance - activeTicket.used) : 0;

  const practice = usePractice("checkpoint");
  if (practice.open) return <ScannerPractice station="checkpoint" onClose={practice.close} />;

  return (
    <div className="min-h-dvh bg-background">
      <main id="main" className="mx-auto max-w-lg px-5 pb-16 pt-6 sm:px-6 sm:pt-10">
        <ScannerHeader
          title={checkpoint.name}
          eventTitle={eventTitle}
          status={`${summary.unitsUsed} given out`}
          action={practice.button}
        />

        <div className="mt-4">
          <CameraFeed onCode={(raw) => void scan(raw, 1)} paused={busy} startResting />
        </div>

        <ScannerSlot>
          {!manualId.trim() &&
            verdict.kind !== "idle" &&
            (() => {
              if (verdict.kind === "rejected") {
                return (
                  <ScannerResult
                    tone="danger"
                    label="nothing given out"
                    title={verdict.title}
                    detail={verdict.detail}
                  />
                );
              }
              const left = remaining === 0 ? "None left" : `${remaining} left`;
              const detail =
                verdict.kind === "ok"
                  ? left
                  : verdict.kind === "spent"
                    ? verdict.lastUsedAt
                      ? `Last one at ${new Date(verdict.lastUsedAt).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`
                      : "None left"
                    : `Their ticket doesn't come with this`;
              return (
                <ScannerResult
                  tone={verdict.kind === "ok" ? "positive" : "attention"}
                  label={
                    verdict.kind === "ok"
                      ? verdict.consumed > 1
                        ? `${verdict.consumed} given`
                        : verdict.consumed === 0
                          ? "undone"
                          : "given"
                      : verdict.kind === "spent"
                        ? "none left"
                        : "not included"
                  }
                  title={verdict.ticket.holderName}
                  action={
                    verdict.ticket.used > 0 ? (
                      <ScannerUndo
                        disabled={busy}
                        onUndo={() => void undo(verdict.ticket.ticketId)}
                      />
                    ) : null
                  }
                  detail={detail}
                >
                  {(verdict.kind === "ok" || verdict.kind === "spent") &&
                    verdict.group &&
                    verdict.group.otherTickets > 0 && (
                      <p className="mt-3 border-t border-current/20 pt-3 font-mono text-xs font-medium text-foreground">
                        {verdict.group.othersLeft > 0
                          ? `${verdict.group.othersLeft} left for the rest of their group`
                          : "None left for the rest of their group"}
                      </p>
                    )}
                </ScannerResult>
              );
            })()}
        </ScannerSlot>

        {/* Only when the ticket on screen has more to give. */}
        {activeTicket &&
          remaining > 0 &&
          (() => {
            const nextGive = Math.max(1, Math.min(giveCount, Math.max(1, remaining)));
            return (
              <div className="mt-3 flex items-stretch gap-2">
                {checkpoint.multiScan && remaining > 1 && (
                  <div className="flex shrink-0 items-center rounded-lg border theme-border-strong">
                    <button
                      type="button"
                      disabled={busy || nextGive <= 1}
                      onClick={() => setGiveCount(Math.max(1, nextGive - 1))}
                      aria-label="Give one fewer"
                      className="min-h-12 min-w-11 font-mono text-lg text-foreground disabled:opacity-30"
                    >
                      −
                    </button>
                    <span className="min-w-6 text-center font-mono text-sm text-foreground">
                      {nextGive}
                    </span>
                    <button
                      type="button"
                      disabled={busy || nextGive >= remaining}
                      onClick={() => setGiveCount(Math.min(remaining, nextGive + 1))}
                      aria-label="Give one more"
                      className="min-h-12 min-w-11 font-mono text-lg text-foreground disabled:opacity-30"
                    >
                      +
                    </button>
                  </div>
                )}
                {remaining > 0 && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setGiveCount(1);
                      void scan(activeTicket.ticketId, nextGive, true);
                    }}
                    className="min-h-12 flex-1 rounded-lg bg-foreground px-4 font-mono text-xs text-background disabled:opacity-40"
                  >
                    {nextGive === 1 ? "give 1 more" : `give ${nextGive} more`}
                  </button>
                )}
              </div>
            );
          })()}

        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (matches.length === 1) {
              void scan(matches[0].id, 1);
              setManualId("");
            } else if (manualId.trim().length === 16) {
              void scan(manualId.trim(), 1);
              setManualId("");
            }
          }}
          className="mt-4"
        >
          <ScannerSearch id="checkpoint-search" value={manualId} onChange={setManualId} />
        </form>

        {matches.length > 0 && (
          <section className="mt-4" aria-label="Matching guests">
            <ScannerMatches>
              {matches.map((ticket) => {
                const left = Math.max(0, ticket.allowance - ticket.used);
                return (
                  <li key={ticket.id} className="border-b theme-border last:border-b-0">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setManualId("");
                        void scan(ticket.id, 1, true);
                      }}
                      className="flex min-h-16 w-full items-center justify-between gap-4 px-4 py-3 text-left transition-colors hover:bg-[var(--stone-100)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--prose-hashtag)] disabled:opacity-50"
                    >
                      <span className="min-w-0">
                        <span className="block truncate font-mono text-sm text-foreground">
                          {ticket.holderName}
                        </span>
                        <span className="block font-mono text-micro theme-muted">
                          {ticket.allowance === 0
                            ? "not included"
                            : left === 0
                              ? "none left"
                              : `${left} left`}
                        </span>
                      </span>
                      <span className="shrink-0 font-mono text-xs text-foreground">
                        {ticket.allowance === 0 ? "see →" : left === 0 ? "see →" : "give 1 →"}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ScannerMatches>
          </section>
        )}
      </main>
    </div>
  );
}
