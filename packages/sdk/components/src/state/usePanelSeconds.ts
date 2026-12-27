import { useEffect, useState } from 'react';

/** A panel that waits shows its skeleton at once, and says in words that it waits only from here on (06 §19). */
export const ELAPSED_SECONDS = 3;
export const SLOW_SECONDS = 10;
const SECOND_MS = 1000;

/** Whole seconds a panel has waited; a new `cancel` is a new wait. */
export function usePanelSeconds(visible: boolean, cancel?: () => void) {
  const [elapsed, setElapsed] = useState({ visible, cancel, seconds: 0 });
  if (elapsed.visible !== visible || elapsed.cancel !== cancel) setElapsed({ visible, cancel, seconds: 0 });
  useEffect(() => {
    if (!visible) return;
    const start = Date.now();
    const timer = setInterval(() => {
      const seconds = Math.floor((Date.now() - start) / SECOND_MS);
      setElapsed({ visible, cancel, seconds });
      if (seconds >= SLOW_SECONDS) clearInterval(timer);
    }, SECOND_MS);
    return () => clearInterval(timer);
  }, [visible, cancel]);
  return elapsed.seconds;
}
