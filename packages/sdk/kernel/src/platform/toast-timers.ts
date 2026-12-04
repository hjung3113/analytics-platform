const RETAINED_TOASTS = 3;

type ToastTimer = { durationMs: number; timer?: ReturnType<typeof setTimeout> };

export function createToastTimers(gen: string, onExpire: (id: number) => void) {
  const entries = new Map<number, ToastTimer>();
  let retired = false;

  function stop(entry: ToastTimer) {
    clearTimeout(entry.timer);
    delete entry.timer;
  }

  function arm(id: number, entry: ToastTimer) {
    stop(entry);
    if (!Number.isFinite(entry.durationMs)) return;
    entry.timer = setTimeout(() => {
      entries.delete(id);
      onExpire(id);
    }, entry.durationMs);
  }

  function forget(id: number) {
    const entry = entries.get(id);
    if (!entry) return;
    stop(entry);
    entries.delete(id);
  }

  return {
    gen,
    isRetired: () => retired,
    start(id: number, durationMs: number) {
      for (const old of [...entries.keys()].slice(0, -RETAINED_TOASTS)) forget(old);
      const entry = { durationMs };
      entries.set(id, entry);
      arm(id, entry);
    },
    forget,
    hold(id: number, held: boolean) {
      const entry = entries.get(id);
      if (!entry) return;
      if (held) stop(entry);
      else arm(id, entry);
    },
    retire() {
      retired = true;
      for (const id of entries.keys()) forget(id);
    },
  };
}
