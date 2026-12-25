import { useEffect } from "react";

const RETRY_DELAY_MS = 1_000;
const MAX_QUICK_RETRIES = 10;

/**
 * Runs again soon after a failed request, because an open socket sends no hint when it recovers.
 * After several failures in a row the slower safety sync takes over.
 */
export function useRetryAfterFailure(failures: number, run: () => Promise<void>) {
  useEffect(() => {
    if (failures === 0 || failures > MAX_QUICK_RETRIES) return;
    const timer = window.setTimeout(() => void run(), RETRY_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [failures, run]);
}
