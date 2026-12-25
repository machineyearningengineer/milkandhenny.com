import { randomUUID } from "node:crypto";

import { INVITATION_EVENT_SLUG, isPresentAmount, PRESENT_PATH } from "@/features/invitation/types";
import { log } from "@/lib/platform/logger.server";
import { createCheckoutSession } from "@/lib/platform/payment-provider-context.server";
import { isPaymentsConfigured } from "@/lib/platform/stripe.server";
import { buildAppUrl } from "@/lib/shared/app-url";

const PRESENT_KIND = "birthday-present";

/** True for Stripe objects that belong to a present rather than a ticket order. */
export function isPresentPayment(object: unknown): boolean {
  const metadata = (object as { metadata?: Record<string, string> | null } | null)?.metadata;
  return metadata?.kind === PRESENT_KIND;
}

export const presentsOpen = (): boolean => isPaymentsConfigured();

/** Opens a Stripe page for a birthday present. No ticket depends on it. */
export async function startPresent(
  amountMinor: unknown,
  origin: string,
): Promise<{ ok: true; url: string } | { ok: false; status: number; error: string }> {
  if (!isPresentAmount(amountMinor)) {
    return { ok: false, status: 400, error: "Anything from £1 to £500." };
  }
  if (!presentsOpen()) {
    return { ok: false, status: 503, error: "Presents aren't open yet. Just bring yourself." };
  }
  try {
    const session = await createCheckoutSession({
      eventTitle: "Shiny Shokoto",
      ticketTypeName: "a birthday present for Abel",
      priceMinor: amountMinor,
      currency: "GBP",
      quantity: 1,
      successUrl: buildAppUrl(origin, PRESENT_PATH, { search: { thanks: 1 } }),
      cancelUrl: buildAppUrl(origin, PRESENT_PATH),
      metadata: { kind: PRESENT_KIND, eventSlug: INVITATION_EVENT_SLUG },
      reference: `present:${randomUUID()}`,
    });
    return { ok: true, url: session.url };
  } catch (error) {
    log.error("invitation.present", "Could not open a present payment", {}, error);
    return { ok: false, status: 502, error: "That didn't open. Try again in a minute." };
  }
}
