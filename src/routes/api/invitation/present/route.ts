import { createFileRoute } from "@tanstack/react-router";

import { startPresent } from "@/features/event-operations/present.server";
import { failed, readRecord, tooMany } from "@/features/invitation/request.server";
import { getBaseUrlForRequest } from "@/lib/shared/config";

async function handlePOST(request: Request) {
  const limited = await tooMany(request, "present", 20);
  if (limited) return limited;
  const body = await readRecord(request);
  const result = await startPresent(body?.amountMinor, getBaseUrlForRequest(request), body?.design);
  return result.ok
    ? Response.json({ url: result.url }, { headers: { "Cache-Control": "private, no-store" } })
    : failed(result.status, result.error);
}

export const Route = createFileRoute("/api/invitation/present")({
  server: { handlers: { POST: ({ request }) => handlePOST(request) } },
});
