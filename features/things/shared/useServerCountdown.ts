import { useEffect, useState } from "react";

/** A countdown that ticks against the server clock rather than a local one. */
export function useServerCountdown(endsAt: number | null, clockOffset: number, active: boolean) {
  const [remainingMs, setRemainingMs] = useState(0);

  useEffect(() => {
    if (!active || endsAt === null) {
      setRemainingMs(0);
      return;
    }
    const tick = () => setRemainingMs(Math.max(0, endsAt - (Date.now() + clockOffset)));
    tick();
    const timer = window.setInterval(tick, 100);
    return () => window.clearInterval(timer);
  }, [active, clockOffset, endsAt]);

  return remainingMs;
}
