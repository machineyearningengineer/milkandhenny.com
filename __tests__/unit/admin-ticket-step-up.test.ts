import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ requireAdminStepUp: vi.fn() }));

vi.mock("@/features/auth/auth.server", () => ({
  requireAuthWithPayload: vi.fn(async () => ({ actorType: "admin", actorId: "grant-1" })),
  requireAdminStepUp: mocks.requireAdminStepUp,
}));

import { Route } from "@/src/routes/api/admin/events/$slug/tickets/route";

beforeEach(() => {
  mocks.requireAdminStepUp.mockReset();
});

it("can still read what was asked when it checks a named admin again", async () => {
  mocks.requireAdminStepUp.mockImplementation(async (request: Request) => {
    const body = (await request.json()) as { action: string };
    return Response.json({ error: "Confirm it's you", action: body.action }, { status: 403 });
  });
  const handlers = Route.options.server?.handlers as unknown as Record<
    string,
    (input: { request: Request; params: { slug: string } }) => Promise<Response>
  >;
  const response = await handlers.POST({
    request: new Request("http://localhost/api/admin/events/party/tickets", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "cancel-invitation", invitationId: "invite-1" }),
    }),
    params: { slug: "party" },
  });
  expect(response.status).toBe(403);
  expect(await response.json()).toMatchObject({ action: "cancel-invitation" });
});
