import { multiplayerActionFingerprint } from "../shared/useReliableMultiplayerAction";

type Action = Record<string, unknown>;

interface QueuedAction {
  action: Action;
  fingerprint: string;
  /** Where the game was when this was tapped. Null when the action is not about a round. */
  moment: string | null;
  done: Promise<boolean>;
  settle: (delivered: boolean) => void;
}

/**
 * Sends a player's taps one at a time, in the order they were made. A second tap made before the
 * first has come back waits its turn: choosing somebody else and then locking in has to lock in the
 * second choice. Each promise says whether the room took that action.
 */
export function createLiarsActionQueue({
  dispatch,
  moment,
  onMissed,
}: {
  dispatch: (action: Action) => Promise<boolean>;
  moment: () => string | null;
  /** The game moved on before a waiting tap could be sent. */
  onMissed: () => void;
}) {
  let waiting: QueuedAction[] = [];
  let last: QueuedAction | null = null;
  let running = false;

  const drop = (unwanted: (queued: QueuedAction) => boolean) => {
    for (const queued of waiting.filter(unwanted)) queued.settle(false);
    waiting = waiting.filter((queued) => !unwanted(queued));
    last = waiting.at(-1) ?? null;
  };

  const run = async () => {
    running = true;
    for (let next = waiting.shift(); next; next = waiting.shift()) {
      if (next.moment !== null && next.moment !== moment()) {
        next.settle(false);
        onMissed();
        continue;
      }
      const delivered = await dispatch(next.action).catch(() => false);
      next.settle(delivered);
      // A lock must not go out behind the choice it was meant to lock.
      if (!delivered) drop((queued) => queued.moment !== null);
    }
    running = false;
    last = null;
  };

  return {
    send(action: Action): Promise<boolean> {
      const fingerprint = multiplayerActionFingerprint(action);
      // The same tap twice in a row is one tap.
      if (last?.fingerprint === fingerprint) return last.done;
      let settle: QueuedAction["settle"] = () => undefined;
      const done = new Promise<boolean>((resolve) => void (settle = resolve));
      last = { action, fingerprint, moment: "round" in action ? moment() : null, done, settle };
      waiting.push(last);
      if (!running) void run();
      return done;
    },
    clear() {
      drop(() => true);
    },
  };
}
