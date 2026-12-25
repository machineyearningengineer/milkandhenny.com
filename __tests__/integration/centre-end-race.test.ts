import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-start", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createServerFn: () => {
    let validate = (value: unknown) => value;
    const builder = {
      validator(next: (value: unknown) => unknown) {
        validate = next;
        return builder;
      },
      handler<T>(handle: (input: { data: never }) => T) {
        return async (input?: { data?: unknown }) =>
          handle({ data: validate(input?.data) as never });
      },
    };
    return builder;
  },
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  Link: "a",
}));
vi.mock("@/lib/platform/redis.server", () => ({ getRedis: () => null }));

import {
  applyCentreActionFn,
  createCentreRoomFn,
  joinCentreRoomFn,
  readCentreSnapshotFn,
} from "@/features/things/centre/centre-room.functions";
import { CentreRoom } from "@/features/things/centre/CentreRoomApp";
import type { CentreAction } from "@/features/things/centre/types";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-08-08T15:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
});

it("offers the host an end race button that the room accepts", async () => {
  const host = await createCentreRoomFn({ data: { hostName: "Abel", difficulty: 1 } });
  const { roomId } = host;
  const guest = await joinCentreRoomFn({
    data: { roomId, joinToken: host.joinToken, name: "Maya" },
  });
  if (!guest.ok) throw new Error(guest.error);
  type Seat = Pick<typeof host, "playerId" | "playerToken">;
  let actions = 0;
  const act = ({ playerId, playerToken }: Seat, action: CentreAction) => {
    actions += 1;
    return applyCentreActionFn({
      data: { roomId, playerId, playerToken, action: { ...action, actionId: `tap-${actions}` } },
    });
  };
  const view = async ({ playerId, playerToken }: Seat) => {
    const read = await readCentreSnapshotFn({
      data: { roomId, playerId, playerToken, lastSequence: 0 },
    });
    if (!read.ok || !read.snapshot) throw new Error("Expected a snapshot");
    const { snapshot } = read;
    const html = renderToStaticMarkup(
      createElement(CentreRoom, {
        roomId,
        credentials: { roomId, playerId, playerToken, expiresAt: snapshot.expiresAt, snapshot },
        onLeft: () => undefined,
      }),
    );
    expect(html).toContain("leave room");
    return { snapshot, button: />end race<\/button>/.test(html) };
  };

  await act(host, { type: "game.start" });
  expect((await view(host)).button).toBe(false);
  await act(host, { type: "arming.set", armed: true });
  await act(guest, { type: "arming.set", armed: true });
  const waiting = await view(host);
  expect(waiting).toMatchObject({ button: false, snapshot: { phase: "countdown" } });

  vi.setSystemTime(waiting.snapshot.course!.startsAt! + 10);
  const racing = await view(host);
  expect(racing).toMatchObject({ button: true, snapshot: { phase: "racing" } });
  expect((await view(guest)).button).toBe(false);

  await expect(
    act(host, { type: "race.end", courseHash: racing.snapshot.course!.hash }),
  ).resolves.toMatchObject({ accepted: true });
  expect(await view(host)).toMatchObject({ button: false, snapshot: { phase: "finished" } });
});
