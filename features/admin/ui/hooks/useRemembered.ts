import { useAdminScope } from "./useAdminDraftState";
import { useEffect, useState } from "react";

/** What was typed in a list, still there after a refresh. It lasts as long as the browser tab. */
export function useRemembered(key: string, initial: string): [string, (value: string) => void] {
  const storageKey = `mah-admin-list:${useAdminScope()}:${key}`;
  const [value, setValue] = useState(initial);
  useEffect(() => {
    // A link that asks for something particular wins over what was here before.
    setValue(initial);
    if (initial) return;
    try {
      const saved = sessionStorage.getItem(storageKey);
      if (saved !== null) setValue(saved);
    } catch {
      // Private browsing: it just isn't remembered.
    }
    // Only when the list first opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storageKey]);
  const remember = (next: string) => {
    setValue(next);
    try {
      sessionStorage.setItem(storageKey, next);
    } catch {
      // As above.
    }
  };
  return [value, remember];
}
