import { describe, expect, it, vi } from "vitest";

import { createLiarsActionQueue } from "../../features/things/liars/liars-action-queue";

const vote = (targetId: string) => ({ type: "vote.cast", round: 1, targetId });
const lock = { type: "vote.lock", round: 1 };
const words = { type: "words.last", text: "it was them" };

function table() {
  const sent: Array<Record<string, unknown>> = [];
  const replies: Array<(delivered: boolean | Error) => void> = [];
  const game = { moment: "vote:1" };
  const onMissed = vi.fn();
  const queue = createLiarsActionQueue({
    dispatch: (action) => {
      sent.push(action);
      return new Promise((resolve, reject) =>
        replies.push((reply) => (reply instanceof Error ? reject(reply) : resolve(reply))),
      );
    },
    moment: () => game.moment,
    onMissed,
  });
  const reply = async (delivered: boolean | Error) => {
    replies.shift()!(delivered);
    await new Promise((resolve) => setTimeout(resolve));
  };
  return { game, onMissed, queue, reply, sent };
}

describe("a player's taps in a hidden-role game", () => {
  it("sends every tap in order, one at a time", async () => {
    const { queue, reply, sent } = table();
    const results = [vote("a"), vote("b"), vote("a"), lock].map(queue.send);
    expect(sent).toEqual([vote("a")]);
    for (let index = 0; index < 4; index += 1) await reply(true);
    expect(sent).toEqual([vote("a"), vote("b"), vote("a"), lock]);
    expect(await Promise.all(results)).toEqual([true, true, true, true]);
  });

  it("treats the same tap twice in a row as one", async () => {
    const { queue, reply, sent } = table();
    const first = queue.send(lock);
    expect(queue.send({ round: 1, type: "vote.lock" })).toBe(first);
    await reply(true);
    expect(sent).toEqual([lock]);
    void queue.send(lock);
    expect(sent).toHaveLength(2);
  });

  it.each([false, new Error("offline")])(
    "does not lock in when the choice before it failed (%s), but still sends last words",
    async (failure) => {
      const { queue, reply, sent } = table();
      const results = [vote("a"), lock, words].map(queue.send);
      await reply(failure);
      expect(sent).toEqual([vote("a"), words]);
      await reply(true);
      expect(await Promise.all(results)).toEqual([false, false, true]);
    },
  );

  it("does not carry a waiting tap into the next part of the game", async () => {
    const { game, onMissed, queue, reply, sent } = table();
    const results = [vote("a"), vote("b"), words].map(queue.send);
    game.moment = "vote:2";
    await reply(true);
    expect(sent).toEqual([vote("a"), words]);
    expect(onMissed).toHaveBeenCalledTimes(1);
    await reply(true);
    expect(await Promise.all(results)).toEqual([true, false, true]);
  });

  it("forgets waiting taps when the player leaves", async () => {
    const { queue, reply, sent } = table();
    const results = [vote("a"), words].map(queue.send);
    queue.clear();
    await reply(true);
    expect(sent).toEqual([vote("a")]);
    expect(await Promise.all(results)).toEqual([true, false]);
  });
});
