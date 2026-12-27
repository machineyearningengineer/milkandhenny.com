import type { DoorTicketView } from "@/features/tickets/types";

export type AuthFetch = (url: string, options?: RequestInit) => Promise<Response>;

export type ConfirmAction = (options: {
  title: string;
  description: string;
  confirmLabel: string;
  intent: "danger" | "default";
}) => Promise<boolean>;

export type AdminTicket = DoorTicketView & {
  ticketTypeId: string;
  email?: string;
  issuedAt: string;
  refundedAt?: string;
  /** Money was taken for it, so it is refunded rather than cancelled. */
  paid: boolean;
  amountPaidMinor?: number;
  currency?: string;
  activeExchange?: {
    status: "processing" | "awaiting_payment" | "refund_pending";
    toTicketTypeId: string;
    toTicketTypeName: string;
    errorMessage?: string;
  };
};

export type EventTicketSummary = {
  total: number;
  valid: number;
  redeemed: number;
  refunded: number;
  void: number;
  grossMinor?: number;
  netMinor?: number;
  currency?: string;
  reserved: number;
  checkouts: Array<{
    id: string;
    ticketTypeId: string;
    ticketTypeName: string;
    quantity: number;
    holderName: string;
    email: string;
    status: "creating" | "pending" | "payment_pending" | "fulfilling" | "payment_mismatch";
    createdAt: string;
    expiresAt: string;
  }>;
  byType: Record<
    string,
    {
      name: string;
      issued: number;
      redeemed: number;
      valid: number;
      reserved: number;
      remaining: number;
    }
  >;
  tickets: AdminTicket[];
};

export type StepUpHelpers = {
  ensureStepUpToken: () => Promise<
    { ok: true; token: string } | { ok: false; cancelled?: true; error?: string }
  >;
  withStepUpHeaders: (token: string, extra?: Record<string, string>) => Record<string, string>;
};

export async function readErrorMessage(response: Response, fallback: string): Promise<string> {
  const data: unknown = await response.json().catch(() => null);
  return data && typeof data === "object" && "error" in data && typeof data.error === "string"
    ? data.error
    : fallback;
}
