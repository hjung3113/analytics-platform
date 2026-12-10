import { addAbortListener } from 'node:events';

/** Queue preview work within the caller's deadline and hold its slot until cleanup settles. */
export function createPreviewAdmission(limit: number) {
  let active = 0;
  const waiters = new Set<() => void>();
  function release() {
    const next = waiters.values().next().value;
    if (next) next();
    else active--;
  }
  return {
    async acquire(signal: AbortSignal): Promise<() => void> {
      signal.throwIfAborted();
      if (active < limit) {
        active++;
        return release;
      }
      return new Promise((resolve, reject) => {
        const grant = () => {
          waiters.delete(grant);
          abort[Symbol.dispose]();
          resolve(release);
        };
        const abort = addAbortListener(signal, () => {
          waiters.delete(grant);
          reject(signal.reason);
        });
        waiters.add(grant);
      });
    },
  };
}
