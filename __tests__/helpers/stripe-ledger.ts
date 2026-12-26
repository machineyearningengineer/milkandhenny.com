import { vi } from "vitest";

type LedgerRefund = {
  id: string;
  amountMinor: number;
  status: string;
  createdAt: number;
  metadata: Record<string, string>;
};

type RefundInput = {
  paymentIntentId: string;
  amountMinor?: number;
  reference: string;
  metadata?: Record<string, string>;
};

type RefundReply =
  | { ok: true; refundId: string; status: string; amountMinor: number }
  | { ok: false; error: string };

/**
 * How the provider treats the next refund request.
 *
 * `timed-out` creates the refund but loses the response; `unreachable` never
 * creates it; `declined` creates nothing and replays the same error for the
 * same key, which is what Stripe does with a saved error response.
 */
type Behaviour = "succeeded" | "pending" | "timed-out" | "unreachable" | "declined";

type Session = { paymentIntentId: string; [field: string]: unknown };

const payments = new Map<string, { amountMinor: number; refunds: LedgerRefund[] }>();
const sessions = new Map<string, Session>();
const savedReplies = new Map<string, { request: string; reply: RefundReply }>();
const behaviours: Behaviour[] = [];
let beforeReply: ((refund: LedgerRefund) => Promise<void>) | null = null;
let countsFailedRefunds = false;
let sequence = 0;

function payment(paymentIntentId: string) {
  const found = payments.get(paymentIntentId);
  if (!found) throw new Error(`Unknown test payment ${paymentIntentId}`);
  return found;
}

/** What the buyer is really getting back. */
function refundedMinor(paymentIntentId: string) {
  return payment(paymentIntentId)
    .refunds.filter((refund) => refund.status !== "failed" && refund.status !== "canceled")
    .reduce((sum, refund) => sum + refund.amountMinor, 0);
}

/**
 * The provider's own `amount_refunded`. Its documentation does not say whether
 * a failed refund still counts, so tests can choose either.
 */
function reportedRefundedMinor(paymentIntentId: string) {
  return countsFailedRefunds
    ? payment(paymentIntentId).refunds.reduce((sum, refund) => sum + refund.amountMinor, 0)
    : refundedMinor(paymentIntentId);
}

function createRefund(
  paymentIntentId: string,
  amountMinor: number,
  status = "succeeded",
  metadata: Record<string, string> = {},
): LedgerRefund {
  sequence += 1;
  const refund = { id: `re_${sequence}`, amountMinor, status, createdAt: sequence, metadata };
  payment(paymentIntentId).refunds.push(refund);
  return refund;
}

const refundPayment = vi.fn(async (input: RefundInput): Promise<RefundReply> => {
  const { reference, ...parameters } = input;
  const request = JSON.stringify(parameters);
  const saved = savedReplies.get(reference);
  if (saved) {
    return saved.request === request
      ? saved.reply
      : { ok: false, error: "This idempotency key was used with different parameters" };
  }
  const behaviour = behaviours.shift() ?? "succeeded";
  if (behaviour === "unreachable") return { ok: false, error: "Could not reach Stripe" };
  const remaining =
    payment(input.paymentIntentId).amountMinor - reportedRefundedMinor(input.paymentIntentId);
  const amountMinor = input.amountMinor ?? remaining;
  if (behaviour === "declined" || amountMinor <= 0 || amountMinor > remaining) {
    const reply = { ok: false as const, error: "Stripe declined the refund" };
    savedReplies.set(reference, { request, reply });
    return reply;
  }
  const refund = createRefund(
    input.paymentIntentId,
    amountMinor,
    behaviour === "pending" ? "pending" : "succeeded",
    input.metadata,
  );
  const reply = { ok: true as const, refundId: refund.id, status: refund.status, amountMinor };
  savedReplies.set(reference, { request, reply });
  await beforeReply?.(refund);
  return behaviour === "timed-out" ? { ok: false, error: "Stripe timed out" } : reply;
});

/** An in-memory provider: refunds, balances, and replies saved by idempotency key. */
export const stripeLedger = {
  refundPayment,
  createRefund,
  refundedMinor,
  reportedRefundedMinor,
  reset() {
    payments.clear();
    sessions.clear();
    savedReplies.clear();
    behaviours.length = 0;
    beforeReply = null;
    countsFailedRefunds = false;
    refundPayment.mockClear();
  },
  addPayment(paymentIntentId: string, amountMinor: number) {
    payments.set(paymentIntentId, { amountMinor, refunds: [] });
  },
  addSession(sessionId: string, session: Session) {
    sessions.set(sessionId, session);
  },
  refunds: (paymentIntentId: string) => payment(paymentIntentId).refunds,
  next(...next: Behaviour[]) {
    behaviours.push(...next);
  },
  countFailedRefunds(counts: boolean) {
    countsFailedRefunds = counts;
  },
  /** Run after the provider commits a refund but before our request returns. */
  beforeReply(callback: typeof beforeReply) {
    beforeReply = callback;
  },
};

/** Replacement for `@/lib/platform/stripe.server`. */
export const stripeModule = {
  isPaymentsConfigured: () => true,
  createCheckoutSession: vi.fn(),
  constructWebhookEvent: vi.fn(),
  expireCheckoutSession: vi.fn(async () => false),
  retrievePaymentMetadata: vi.fn(async () => ({})),
  refundPayment,
  retrieveSession: vi.fn(async (sessionId: string) => {
    const session = sessions.get(sessionId);
    return session
      ? { ...session, amountRefundedMinor: reportedRefundedMinor(session.paymentIntentId) }
      : null;
  }),
  listPaymentRefunds: vi.fn(async (paymentIntentId: string) =>
    payment(paymentIntentId).refunds.map((refund) => ({ ...refund })),
  ),
  retrievePaymentBalance: vi.fn(async (paymentIntentId: string) => {
    const amountMinor = payment(paymentIntentId).amountMinor;
    const amountRefundedMinor = reportedRefundedMinor(paymentIntentId);
    return {
      amountMinor,
      amountRefundedMinor,
      remainingMinor: amountMinor - amountRefundedMinor,
    };
  }),
};
