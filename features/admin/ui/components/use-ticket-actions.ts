import { useState } from "react";

import {
  readErrorMessage,
  type AuthFetch,
  type ConfirmAction,
  type StepUpHelpers,
} from "./event-tools";

export type TicketAction = "resend" | "refund" | "void" | "unredeem" | "redeem";
type Ticket = { id: string; holderName: string };

/** What can be done to one ticket. The guest list and a person's own page share it. */
export function useTicketActions({
  authFetch,
  onError,
  onStatus,
  confirmAction,
  stepUp,
  onChanged,
}: {
  authFetch: AuthFetch;
  onError: (message: string) => void;
  onStatus: (message: string) => void;
  confirmAction: ConfirmAction;
  stepUp: StepUpHelpers;
  onChanged: () => Promise<unknown>;
}) {
  const [busyTicketId, setBusyTicketId] = useState<string | null>(null);

  const post = async (eventSlug: string, headers: Record<string, string>, body: object) => {
    const response = await authFetch(`/api/admin/events/${eventSlug}/tickets`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error(await readErrorMessage(response, "That didn't work"));
    return (await response.json()) as {
      state?: string;
      emailQueued?: boolean;
      alreadyRequested?: boolean;
    };
  };

  const runTicketAction = async (eventSlug: string, ticket: Ticket, action: TicketAction) => {
    if (action === "refund") {
      const confirmed = await confirmAction({
        title: `Refund ${ticket.holderName}'s ticket?`,
        description:
          "The money goes back to the card they paid with, and this ticket stops working. This can't be undone.",
        confirmLabel: "refund ticket",
        intent: "danger",
      });
      if (!confirmed) return;
    }
    if (action === "void") {
      const confirmed = await confirmAction({
        title: `Cancel ${ticket.holderName}'s ticket?`,
        description: "It stops working at the door. They aren't emailed, so let them know.",
        confirmLabel: "cancel ticket",
        intent: "danger",
      });
      if (!confirmed) return;
    }

    let headers: Record<string, string> = { "Content-Type": "application/json" };
    if (action === "refund" || action === "void") {
      const token = await stepUp.ensureStepUpToken();
      if (!token.ok) {
        if (!token.cancelled) onError(token.error ?? "Step-up failed");
        return;
      }
      headers = stepUp.withStepUpHeaders(token.token, headers);
    }

    setBusyTicketId(ticket.id);
    onError("");
    try {
      const result = await post(eventSlug, headers, { action, ticketId: ticket.id });
      onStatus(
        action === "resend"
          ? result.alreadyRequested
            ? `${ticket.holderName}'s ticket was sent a moment ago, so this one was skipped`
            : `${ticket.holderName}'s ticket is on its way`
          : action === "refund"
            ? result.state === "pending"
              ? `${ticket.holderName}'s refund is processing`
              : result.emailQueued
                ? `${ticket.holderName}'s ticket refunded. They'll get an email`
                : `${ticket.holderName}'s ticket refunded, but the email didn't send`
            : action === "void"
              ? `${ticket.holderName}'s ticket cancelled`
              : action === "redeem"
                ? `${ticket.holderName} is in`
                : `${ticket.holderName} is no longer marked as in`,
      );
      await onChanged();
    } catch (error) {
      onError(error instanceof Error ? error.message : "That didn't work");
    } finally {
      setBusyTicketId(null);
    }
  };

  /** Leaving `email` out keeps the address there is. An empty one removes it. */
  const saveHolder = async (
    eventSlug: string,
    ticketId: string,
    changes: { holderName: string; email?: string },
    thenSend = false,
  ): Promise<boolean> => {
    setBusyTicketId(ticketId);
    onError("");
    try {
      const headers = { "Content-Type": "application/json" };
      await post(eventSlug, headers, { action: "update", ticketId, ...changes });
      if (thenSend) {
        try {
          await post(eventSlug, headers, { action: "resend", ticketId });
          onStatus("Saved, and their ticket is on its way");
        } catch {
          onError("Their details are saved, but the ticket email didn't send");
        }
      } else onStatus("Saved");
      await onChanged();
      return true;
    } catch (error) {
      onError(error instanceof Error ? error.message : "Failed to save");
      return false;
    } finally {
      setBusyTicketId(null);
    }
  };

  return { busyTicketId, setBusyTicketId, runTicketAction, saveHolder };
}
