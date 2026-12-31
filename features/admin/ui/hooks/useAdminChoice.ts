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

/** Short category, event and tag identifiers. Leave searches and partial free text out of storage. */
export function useAdminFilterKey(name: string, linked = false): [string, (value: string) => void] {
  const key = adminMemoryKey(useAdminScope(), "list:" + name);
  const [input, setInput] = useState<string | undefined>(linked ? "" : undefined);
  const saved = useSyncExternalStore(
    subscribeAdminMemory,
    () => readAdminMemory(key),
    () => null,
  );
  const change = useCallback(
    (next: string) => {
      setInput(next);
      writeAdminMemory(key, filterKey(next.trim()));
    },
    [key],
  );
  return [input ?? filterKey(saved) ?? "", change];
}
function filterKey(value: string | null) {
  return value && /^[a-z0-9][a-z0-9_.:-]{0,79}$/i.test(value) ? value : null;
}

/** Display toggles only. Never use this for consent, recipient selection or permissions. */
export function useAdminToggle(
  name: string,
  initial = false,
): [boolean, (next: boolean | ((current: boolean) => boolean)) => void] {
  const [value, choose] = useAdminChoice(name, initial ? "on" : "off", ["on", "off"] as const);
  const active = value === "on";
  return [
    active,
    useCallback(
      (next: boolean | ((current: boolean) => boolean)) => {
        const enabled = typeof next === "function" ? next(active) : next;
        choose(enabled ? "on" : "off");
      },
      [active, choose],
    ),
  ];
}
