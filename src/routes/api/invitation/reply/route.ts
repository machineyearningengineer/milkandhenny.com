import { createFileRoute } from "@tanstack/react-router";

import { answerInvitation } from "@/features/event-operations/invitation-reply.server";
import { cleanName, failed, readRecord, tooMany } from "@/features/invitation/request.server";
import { isInvitationDesign, parseInstagram, parseSignature } from "@/features/invitation/types";
import { whatsappGroupUrl } from "@/features/invitation/whatsapp.server";
import { apiErrorFromRequest } from "@/lib/platform/api-error";
import { getBaseUrlForRequest } from "@/lib/shared/config";
import { assessEmailAddress } from "@/lib/shared/email-address";

/** Keeps the digits people type and how they grouped the country code; null when it is no number. */
function readPhone(value: unknown): string | null | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  const phone = value.replace(/[\s().-]/g, "");
  return /^\+?\d{7,15}$/.test(phone) ? phone : null;
}

async function handlePOST(request: Request) {
  const limited = await tooMany(request, "reply", 100);
  if (limited) return limited;

  const body = await readRecord(request);
  if (!body || !isInvitationDesign(body.design)) return failed(400, "That didn't come through.");
  const name = cleanName(body.name);
  if (!name) return failed(400, "I need a name for the door.", "n");
  const email = assessEmailAddress(body.email);
  if (!email.valid) {
    return failed(
      400,
      `That email doesn't look right.${email.suggestion ? ` Did you mean ${email.suggestion}?` : ""}`,
      "e",
    );
  }
  const phone = readPhone(body.phone);
  if (phone === null)
    return failed(400, "That number doesn't look right. Fix it or leave it out.", "t");
  const instagram = parseInstagram(body.instagram);
  if (instagram === null)
    return failed(400, "That Instagram doesn't look right. Fix it or leave it out.", "ig");
  if (body.shiny !== true) return failed(400, "No shine, no dance, no entry.");
  const signature = parseSignature(body.signature);
  if (!signature) return failed(400, "I can't read that signature. Give it another go.");

  try {
    const result = await answerInvitation(
      {
        design: body.design,
        name,
        email: email.normalized,
        phone,
        instagram,
        marketingOptIn: body.marketing === true,
        signature,
      },
      { origin: getBaseUrlForRequest(request), signal: request.signal },
    );
    if (!result.ok) return failed(result.status, result.error);
    const whatsapp = whatsappGroupUrl();
    if ("waiting" in result) {
      return Response.json(
        { waiting: true, emailed: result.emailed, check: result.check, whatsapp },
        { headers: { "Cache-Control": "private, no-store" } },
      );
    }
    return Response.json(
      result.already
        ? { already: true, emailed: result.emailed, whatsapp }
        : { already: false, emailed: result.emailed, ticket: result.ticketId, whatsapp },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    return apiErrorFromRequest(
      request,
      "invitation.reply",
      "That didn't go through. Try again.",
      error,
    );
  }
}

export const Route = createFileRoute("/api/invitation/reply")({
  server: { handlers: { POST: ({ request }) => handlePOST(request) } },
});
