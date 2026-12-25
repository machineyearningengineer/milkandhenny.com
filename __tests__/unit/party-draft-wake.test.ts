import { Effect, Layer } from "effect";
import { expect, it, vi } from "vitest";

vi.mock("@/features/things/spelling-party/party-room-engine.server", () => ({
  applyPlayerAction: vi.fn(async () => ({ ok: true, accepted: true })),
  setPartyRoomLockObserver: vi.fn(),
}));

import { gameWorkflowServicesLayer } from "@/features/things/shared/game-workflow-services.server";
import { MultiplayerRealtimeBackplane } from "@/features/things/shared/multiplayer-realtime-backplane.server";
import { MultiplayerTelemetry } from "@/features/things/shared/multiplayer-telemetry.server";
import { PartyRoomService } from "@/features/things/spelling-party/party-room-service.server";
import type { PartyPlayerAction } from "@/features/things/spelling-party/types";

it("wakes the room when an answer is locked, but not for each draft", async () => {
  const published: string[] = [];
  const layer = PartyRoomService.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        MultiplayerTelemetry.layer,
        gameWorkflowServicesLayer,
        Layer.succeed(MultiplayerRealtimeBackplane, {
          mode: "local",
          publish: (channel: string) => Effect.sync(() => published.push(channel)),
          subscribe: () => Effect.succeed(() => undefined),
        }),
      ),
    ),
  );
  const apply = (action: PartyPlayerAction) =>
    Effect.runPromise(
      PartyRoomService.use((service) =>
        service.applyPlayerAction({
          roomId: "ROOM",
          playerId: "maya",
          playerToken: "token",
          action,
        }),
      ).pipe(Effect.provide(layer)),
    );

  await apply({
    actionId: "draft",
    type: "draft.update",
    roundId: "round",
    draft: "CA",
    draftRevision: 2,
  });
  expect(published).toEqual([]);

  await apply({ actionId: "lock", type: "answer.lock", roundId: "round" });
  expect(published).toHaveLength(1);
});
