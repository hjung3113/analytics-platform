import { useCallback, useInsertionEffect, useMemo, useState } from 'react';
import { useTabPlace } from './tabPlace';

/** `left`: what this SDK piece left in its live tab on mount, undefined on a fresh start; `keep`: writes in a layout effect (`undefined` clears). */
export type TabDisplay<T> = { left: T | undefined; keep: (value: T | undefined) => void };

/**
 * Presentation state an SDK piece leaves in its live tab while another tab is shown (#4754).
 * Host-only (`@ap/kernel/host`): for the SDK's own pieces only, not for menus. Never guards leaving and never appears in `unsaved`.
 * Null wherever `useTabWork` is null: a host without `mainTabs`, a board pane, a lent panel, or a preview.
 */
export function useTabDisplay<T>(key: string): TabDisplay<T> | null {
  const target = useTabPlace();
  const store = target?.app.internal.tabMemory.display ?? null;
  const at = target?.at ?? null;
  const [seen, setSeen] = useState(() => ({
    store,
    at,
    key,
    owner: {},
    left: store && at ? store.read(at, key) as T | undefined : undefined,
  }));
  const sameOwner = seen.store === store && seen.at === at && seen.key === key;
  const left = sameOwner ? seen.left : (store && at ? store.read(at, key) as T | undefined : undefined);
  if (!sameOwner) {
    setSeen({ store, at, key, owner: {}, left });
  }
  const { owner } = seen;
  useInsertionEffect(() => {
    if (!store || !at) return;
    store.enter(at, owner);
    return () => { store.leave(at, owner); };
  }, [store, at, owner]);
  const keep = useCallback((value: T | undefined) => {
    if (store && at) store.put(at, owner, key, value);
  }, [store, at, key, owner]);
  return useMemo(() => (store && at ? { left, keep } : null), [store, at, left, keep]);
}
