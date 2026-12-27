import { useEffect, useState } from "react";

/** What was typed or picked in a list, still there after a refresh. It lasts as long as the browser tab. */
export function useRemembered<T extends string>(
  key: string,
  initial: T,
  allowed?: readonly T[],
): [T, (value: T) => void] {
  const storageKey = `mah-admin-list:${key}`;
  const [value, setValue] = useState(initial);
  useEffect(() => {
    // A link that asks for something particular wins over what was here before.
    if (initial && !allowed) return;
    try {
      const saved = sessionStorage.getItem(storageKey) as T | null;
      if (saved !== null && (!allowed || allowed.includes(saved))) setValue(saved);
    } catch {
      // Private browsing: it just isn't remembered.
    }
    // Only when the list first opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storageKey]);
  const remember = (next: T) => {
    setValue(next);
    try {
      sessionStorage.setItem(storageKey, next);
    } catch {
      // As above.
    }
  };
  return [value, remember];
}
