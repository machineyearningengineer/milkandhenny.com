import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { EventsRealtimeService as Realtime } from "@/features/events/events-resources.server";

const mocks = vi.hoisted(() => ({
  subscribe: vi.fn<() => Promise<() => void>>(),
  getTransfer: vi.fn(),
}));

vi.mock("@/features/attendee-access/session.server", () => ({
  openedTicketForReference: async () => ({ eventSlug: "event", ticketId: "ticket" }),
}));
vi.mock("@/features/events/events-resources.server", async () => {
  const { Context } = await import("effect");
  return { EventsRealtimeService: Context.Service("EventsRealtimeService") };
});
// Runs the real effect, so an aborted signal interrupts it as it does in the app.
vi.mock("@/features/events/events-runtime.server", async () => {
  const { EventsRealtimeService } = await import("@/features/events/events-resources.server");
  return {
    runEventsEffect: (effect: Effect.Effect<() => void, unknown, Realtime>, signal?: AbortSignal) =>
      Effect.runPromise(
        Effect.provideService(effect, EventsRealtimeService, {
          subscribeTicket: () => Effect.promise(() => mocks.subscribe()),
        }),
        { signal },
      ),
  };
});
vi.mock("@/features/transfers/media-events.server", () => ({
  subscribeToTransferMediaEvents: () => mocks.subscribe(),
}));
vi.mock("@/features/transfers/store.server", () => ({ getTransfer: mocks.getTransfer }));

import { GET as ticketEvents } from "@/src/routes/api/tickets/$id/arrival/events/route";
import { GET as transferEvents } from "@/src/routes/api/transfers/$id/events/route";

const transfer = { expiresAt: "2999-01-01T00:00:00.000Z", files: [] };
const streams = [
  ["ticket", (request: Request) => ticketEvents(request, "ticket")],
  [
    "transfer",
    (request: Request) => transferEvents(request, { params: Promise.resolve({ id: "transfer" }) }),
  ],
] as const;

describe.each(streams)("%s live updates", (_name, open) => {
  let subscribed: PromiseWithResolvers<() => void>;
  const unsubscribe = vi.fn();
  const settle = () => vi.advanceTimersByTimeAsync(10);

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    subscribed = Promise.withResolvers();
    mocks.subscribe.mockImplementation(() => subscribed.promise);
    mocks.getTransfer.mockResolvedValue(transfer);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  async function start() {
    const request = new AbortController();
    const response = await open(
      new Request("https://example.test/events", { signal: request.signal }),
    );
    await settle();
    expect(mocks.subscribe).toHaveBeenCalledOnce();
    return { request, body: response.body! };
  }

  it("stop when the reader cancels before they start", async () => {
    const { body } = await start();
    await body.cancel();
    subscribed.resolve(unsubscribe);
    await settle();
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stop when the request ends before they start", async () => {
    const { request } = await start();
    request.abort();
    subscribed.resolve(unsubscribe);
    await settle();
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("run until the reader leaves", async () => {
    const { request, body } = await start();
    subscribed.resolve(unsubscribe);
    await settle();
    expect(unsubscribe).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(1);
    await body.cancel();
    request.abort();
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("do not start for a request that has already ended", async () => {
    await open(new Request("https://example.test/events", { signal: AbortSignal.abort() }));
    await settle();
    expect(mocks.subscribe).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});

it("transfer live updates stop when the request ends during the catch-up read", async () => {
  vi.useFakeTimers();
  const unsubscribe = vi.fn();
  const current = Promise.withResolvers<typeof transfer>();
  mocks.subscribe.mockResolvedValue(unsubscribe);
  mocks.getTransfer.mockResolvedValueOnce(transfer).mockReturnValueOnce(current.promise);
  const request = new AbortController();
  await transferEvents(new Request("https://example.test/events", { signal: request.signal }), {
    params: Promise.resolve({ id: "transfer" }),
  });
  await vi.advanceTimersByTimeAsync(10);
  request.abort();
  current.resolve(transfer);
  await vi.advanceTimersByTimeAsync(10);
  expect(unsubscribe).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
  vi.useRealTimers();
});
