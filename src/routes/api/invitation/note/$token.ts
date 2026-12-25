import { createFileRoute } from "@tanstack/react-router";

import { failed, readRecord, tooMany } from "@/features/invitation/request.server";
import { eventForNote, saveNote } from "@/features/invitation/store.server";
import { firstName, MAX_NOTE } from "@/features/invitation/types";
import { apiErrorFromRequest } from "@/lib/platform/api-error";

const line = (value: unknown) =>
  typeof value === "string" ? value.replace(/[\s\p{Cc}\p{Cf}]+/gu, " ").trim() : "";

async function handlePOST(request: Request, token: string) {
  // Everyone in the room is behind the same address, so this is a limit on the room.
  const limited = await tooMany(request, "note", 400);
  if (limited) return limited;
  try {
    const eventSlug = await eventForNote(token);
    if (!eventSlug) return failed(404, "The screen's closed.");
    const record = await readRecord(request);
    const name = firstName(line(record?.name));
    const body = line(record?.body);
    if (!body) return failed(400, "Say something first.");
    if (body.length > MAX_NOTE) return failed(400, "Shorter. It has to fit on a wall.");
    if (!name) return failed(400, "Who's it from?");
    await saveNote(eventSlug, name, body);
    return Response.json({ ok: true }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return apiErrorFromRequest(request, "invitation.note", "That didn't send. Try again.", error);
  }
}

export const Route = createFileRoute("/api/invitation/note/$token")({
  server: { handlers: { POST: ({ request, params }) => handlePOST(request, params.token) } },
});
