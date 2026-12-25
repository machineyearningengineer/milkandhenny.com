import { expect, it, vi } from "vitest";

import { AlbumWriteConflictError } from "@/features/media/album-postgres.server";
import { Route } from "@/src/routes/api/admin/albums/$slug/upload/finalize/route";

const runMediaEffect = vi.hoisted(() => vi.fn());
vi.mock("@/features/auth/auth.server", () => ({ requireAuth: async () => null }));
vi.mock("@/features/system/media-worker-runtime.server", () => ({ runMediaEffect }));

it("asks for another try, not a reload, when the album changes during a group save", async () => {
  runMediaEffect.mockRejectedValue(new AlbumWriteConflictError());
  const handlers = Route.options.server?.handlers as unknown as {
    POST: (context: { request: Request; params: { slug: string } }) => Promise<Response>;
  };
  const response = await handlers.POST({
    request: new Request("https://example.test/finalize", {
      method: "POST",
      body: JSON.stringify({ files: [{}] }),
    }),
    params: { slug: "upload-groups" },
  });
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({
    error: "The album changed while these photos were being saved. Try again.",
  });
});
