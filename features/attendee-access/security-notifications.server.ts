import { createHash, randomUUID } from "node:crypto";

import { sendEmail } from "@/lib/platform/email.server";
import { query } from "@/lib/platform/postgres.server";
import { escapeEmailHtml, renderBrandedEmail } from "@/lib/shared/email-design";
import { BASE_URL, CONTACT_EMAIL } from "@/lib/shared/config";
import { secureLink, type AddedCredential } from "./secure-link.server";

export async function sendPersonSecurityNotice(input: {
  personId: string;
  subject: string;
  message: string;
  /** Something that can now sign in. The email then carries a button that takes it away again. */
  added?: AddedCredential;
}): Promise<void> {
  try {
    const undo = input.added && secureLink(input.added);
    const action = undo
      ? { label: "This wasn't me", url: undo }
      : { label: "Check my account", url: `${BASE_URL}/my` };
    const note = undo
      ? `That button removes it and signs out every device. It works for 30 days. If this was you, there's nothing to do.`
      : `If this wasn't you, check your passkeys and emails there, then tell me at ${CONTACT_EMAIL}.`;
    const recipients = await query<{ email_address: string }>(
      `select distinct email_address
         from event_person_identifiers
        where person_id = $1 and kind = 'email' and verified_at is not null
          and historical_until is null and email_address is not null`,
      [input.personId],
    );
    if (recipients.length === 0) return;
    const eventId = randomUUID();
    await Promise.all(
      recipients.map(async ({ email_address: email }) => {
        const text = [
          input.subject,
          "",
          input.message,
          "",
          `${action.label}: ${action.url}`,
          "",
          note,
          "",
          "— milk & henny",
        ].join("\n");
        const html = renderBrandedEmail({
          origin: BASE_URL,
          label: "sign-in security",
          title: input.subject,
          contentHtml: `<p style="margin:0">${escapeEmailHtml(input.message)}</p>`,
          action,
          note,
        });
        await sendEmail(
          { channel: "access", to: email, subject: input.subject, text, html },
          {
            idempotencyKey: `security-notice:${eventId}:${createHash("sha256").update(email).digest("hex")}`,
            kind: "security-notice",
            source: "system",
          },
        );
      }),
    );
  } catch {
    // A notification failure must not strand a completed credential change.
  }
}
