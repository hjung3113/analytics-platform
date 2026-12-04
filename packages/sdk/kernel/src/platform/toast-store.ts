import type { Toast } from './types';

const TOAST_LIMIT = 4;
const DEFAULT_DURATION_MS = 5000;
const NO_TOASTS: readonly Toast[] = [];

type Entry = { toast: Toast; durationMs: number; timer?: ReturnType<typeof setTimeout> };

export function createToastStore(gen: string) {
  const entries = new Map<number, Entry>();
  const listeners = new Set<() => void>();
  let snapshot = NO_TOASTS;
  let retired = false;

  function publish() {
    snapshot = Array.from(entries.values(), entry => entry.toast);
    for (const listener of listeners) listener();
  }

  function stop(entry: Entry) {
    clearTimeout(entry.timer);
    delete entry.timer;
  }

  function remove(id: number) {
    const entry = entries.get(id);
    if (!entry) return false;
    stop(entry);
    entries.delete(id);
    return true;
  }

  function dismiss(id: number) {
    if (remove(id)) publish();
  }

  function arm(entry: Entry) {
    if (Number.isFinite(entry.durationMs)) entry.timer = setTimeout(() => dismiss(entry.toast.id), entry.durationMs);
  }

  return {
    gen,
    get: () => snapshot,
    isRetired: () => retired,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    add(toast: Toast, durationMs?: number) {
      if (retired) return false;
      const entry: Entry = { toast, durationMs: durationMs ?? (toast.action ? Infinity : DEFAULT_DURATION_MS) };
      entries.set(toast.id, entry);
      if (entries.size > TOAST_LIMIT) {
        const oldest = entries.keys().next();
        if (!oldest.done) remove(oldest.value);
      }
      arm(entry);
      publish();
      return true;
    },
    dismiss,
    hold(id: number, held: boolean) {
      const entry = entries.get(id);
      if (!entry) return;
      stop(entry);
      if (!held) arm(entry);
    },
    retire() {
      retired = true;
      for (const entry of entries.values()) stop(entry);
      entries.clear();
      snapshot = NO_TOASTS;
      // The Provider has replaced this store or unmounted. Its old subscribers no longer need updates.
      listeners.clear();
    },
  };
}
