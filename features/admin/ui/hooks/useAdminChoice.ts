import { useCallback, useState, useSyncExternalStore } from "react";
import {
  adminMemoryKey,
  readAdminMemory,
  savedChoice,
  subscribeAdminMemory,
  writeAdminMemory,
} from "../admin-memory";
import { useAdminScope } from "./useAdminDraftState";

/**
 * How a list is filtered or sorted, still there on the next visit. Only for choices from a fixed
 * list: what someone types goes in `useRemembered`.
 *
 * `linked` is what a link asked for when the list opened. It wins, and is not saved.
 */
export function useAdminChoice<T extends string>(
  name: string,
  initial: T,
  allowed: readonly T[],
  linked?: T,
): [T, (value: T) => void] {
  const key = adminMemoryKey(useAdminScope(), `list:${name}`);
  const [shown, setShown] = useState(linked);
  const saved = useSyncExternalStore(
    subscribeAdminMemory,
    () => readAdminMemory(key),
    // The server cannot know, so the page starts as usual and settles as it wakes up.
    () => null,
  );
  const choose = useCallback(
    (value: T) => {
      setShown((current) => (current === undefined ? current : value));
      writeAdminMemory(key, value === initial ? null : value);
    },
    [key, initial],
  );
  return [shown ?? savedChoice(saved, initial, allowed), choose];
}
