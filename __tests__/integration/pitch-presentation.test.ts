import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type { PitchControllerCredentials } from "@/features/things/pitches/types";

vi.mock("@/lib/platform/redis.server", () => ({ getRedis: () => null }));

const publishedDeck = {
  id: "p_1234567890123456789012",
  ownerName: "Alice",
  ownerEmail: "alice@example.com",
  title: "A public pitch",
  lifecycle: "active" as const,
  draftDocument: {
    schemaVersion: 2 as const,
    slides: [],
  },
  draftVersion: 1,
  publishedDocument: {
    schemaVersion: 2 as const,
    slides: [
      {
        id: "slide_123456",
        name: "One",
        version: 1,
        updatedAt: 1,
        durationMs: 15_000,
        elements: [],
        assetIds: {},
        mediaClips: [],
      },
      {
        id: "slide_234567",
        name: "Two",
        version: 1,
        updatedAt: 1,
        durationMs: 15_000,
        elements: [],
        assetIds: {},
        mediaClips: [],
      },
    ],
  },
  publishedVersion: 1,
  draftExpiresAt: new Date(Date.now() + 60_000).toISOString(),
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  publishedAt: new Date().toISOString(),
};

vi.mock("@/features/things/pitches/store.server", () => ({
  readPublicPitchDeck: vi.fn(async (deckId: string) =>
    deckId === publishedDeck.id ? publishedDeck : null,
  ),
}));

describe("pitch presentation rooms", () => {
  beforeAll(() => {
    process.env.NODE_ENV = "test";
  });
  afterEach(() => vi.useRealTimers());

  it("keeps controllers private, requires approval, and applies actions once", async () => {
    const {
      approvePresentationController,
      controlPresentation,
      createPresentationRoom,
      joinPresentation,
      readPresentation,
    } = await import("@/features/things/pitches/presentation.server");

    const room = await createPresentationRoom("Pitch Night");
    const joined = await joinPresentation(room.credentials.roomId, "Bob");
    expect(joined.ok).toBe(true);
    if (!joined.ok) return;

    const publicSnapshot = await readPresentation(room.credentials.roomId);
    expect(publicSnapshot.ok && publicSnapshot.value.controllers).toEqual([]);

    const pendingControl = await controlPresentation({
      roomId: room.credentials.roomId,
      credential: joined.value.controllerToken,
      controllerId: joined.value.controllerId,
      actionId: "action_pending",
      action: { type: "select", deckId: publishedDeck.id },
    });
    expect(pendingControl).toMatchObject({ ok: false, status: 403 });

    const approved = await approvePresentationController({
      roomId: room.credentials.roomId,
      hostToken: room.credentials.hostToken,
      controllerId: joined.value.controllerId,
      approved: true,
    });
    expect(approved.ok).toBe(true);

    const selected = await controlPresentation({
      roomId: room.credentials.roomId,
      credential: joined.value.controllerToken,
      controllerId: joined.value.controllerId,
      actionId: "action_select",
      action: { type: "select", deckId: publishedDeck.id },
    });
    expect(selected.ok && selected.value.slideIndex).toBe(0);

    const advanced = await controlPresentation({
      roomId: room.credentials.roomId,
      credential: room.credentials.hostToken,
      actionId: "action_advance",
      action: { type: "go", direction: 1 },
    });
    expect(advanced.ok && advanced.value.slideIndex).toBe(1);
    if (!advanced.ok) return;

    const replay = await controlPresentation({
      roomId: room.credentials.roomId,
      credential: room.credentials.hostToken,
      actionId: "action_advance",
      action: { type: "go", direction: 1 },
    });
    expect(replay.ok && replay.value.revision).toBe(advanced.value.revision);
    expect(replay.ok && replay.value.slideIndex).toBe(1);
  });

  async function fullRoom() {
    const presentation = await import("@/features/things/pitches/presentation.server");
    const { credentials } = await presentation.createPresentationRoom("Pitch Night");
    const remotes: PitchControllerCredentials[] = [];
    for (let index = 0; index < 12; index += 1) {
      const joined = await presentation.joinPresentation(credentials.roomId, `Phone ${index}`);
      if (!joined.ok) throw new Error(joined.error);
      remotes.push(joined.value);
    }
    const decide = (index: number, approved: boolean) =>
      presentation.approvePresentationController({
        roomId: credentials.roomId,
        hostToken: credentials.hostToken,
        controllerId: remotes[index].controllerId,
        approved,
      });
    const names = async () => {
      const view = await presentation.readPresentation(credentials.roomId, {
        hostToken: credentials.hostToken,
      });
      return view.ok ? view.value.controllers.map((controller) => controller.name) : [];
    };
    return { ...presentation, roomId: credentials.roomId, remotes, decide, names };
  }

  it("gives a denied remote's place to the next phone", async () => {
    const room = await fullRoom();
    expect(await room.joinPresentation(room.roomId, "Late")).toMatchObject({ status: 409 });
    await room.decide(3, false);
    expect(await room.joinPresentation(room.roomId, "Late")).toMatchObject({ ok: true });
    expect(await room.names()).toHaveLength(12);
    expect(await room.names()).not.toContain("Phone 3");
  });

  it("gives up requests nobody is waiting on, but keeps phones that still are", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const room = await fullRoom();
    await room.decide(0, true);
    for (let minute = 0; minute < 6; minute += 1) {
      vi.setSystemTime(Date.now() + 60_000);
      const waiting = await room.readPresentation(room.roomId, room.remotes[1]);
      expect(waiting.ok).toBe(true);
    }
    expect(await room.joinPresentation(room.roomId, "Late")).toMatchObject({ ok: true });
    expect(await room.names()).toEqual(["Phone 0", "Phone 1", "Late"]);
  });

  it("still refuses a thirteenth remote when all twelve are approved", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const room = await fullRoom();
    for (let index = 0; index < 12; index += 1) await room.decide(index, true);
    vi.setSystemTime(Date.now() + 10 * 60_000);
    expect(await room.joinPresentation(room.roomId, "Late")).toMatchObject({ status: 409 });
  });
});
