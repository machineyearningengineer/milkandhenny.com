import { createFileRoute } from "@tanstack/react-router";

import { createFixToken, requestIdFromFixToken } from "@/features/invitation/fix-token.server";
import { answerInvitation } from "@/features/event-operations/invitation-reply.server";
import {
  cleanName,
  failed,
  readPhone,
  readRecord,
  tooMany,
} from "@/features/invitation/request.server";
import { isInvitationDesign, parseInstagram, parseSignature } from "@/features/invitation/types";
import { plusOnesLeft } from "@/features/invitation/store.server";
import { rememberPhone } from "@/features/invitation/you.server";
import { messageHostUrl, whatsappGroupUrl } from "@/features/invitation/whatsapp.server";
import { apiErrorFromRequest } from "@/lib/platform/api-error";
import { getBaseUrlForRequest } from "@/lib/shared/config";
import { assessEmailAddress } from "@/lib/shared/email-address";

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
        {
          waiting: true,
          emailed: result.emailed,
          check: result.check,
          plusOnesLeft:
            result.check && (await plusOnesLeft(requestIdFromFixToken(result.check.fix))).left,
          whatsapp,
          // Their Instagram would have told him who they are.
          message: result.check && !instagram ? messageHostUrl(name) : undefined,
        },
        {
          headers: {
            "Cache-Control": "private, no-store",
            // Only for a new answer: knowing somebody's email is not being them.
            ...(result.check && rememberPhone(requestIdFromFixToken(result.check.fix))),
          },
        },
      );
    }
    return Response.json(
      result.already
        ? { already: true, emailed: result.emailed, whatsapp }
        : {
            already: false,
            emailed: result.emailed,
            ticket: result.ticketId,
            plusOnesLeft: (await plusOnesLeft(result.ticketId)).left,
            redo: createFixToken({ id: result.ticketId, email: email.normalized }),
            whatsapp,
          },
      {
        headers: {
          "Cache-Control": "private, no-store",
          ...(!result.already && rememberPhone(result.ticketId)),
        },
      },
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
