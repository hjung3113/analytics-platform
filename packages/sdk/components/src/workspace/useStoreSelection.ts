import { useCallback, useRef, useSyncExternalStore } from 'react';
import type { ExternalStore } from './state/externalStore';

/**
 * Subscribes a React component to a slice of an `ExternalStore`.
 * Kept in one file beside `state/externalStore.ts` so it can be replaced by
 * the shared hook from `perf/4443-interactions` once merged.
 */
export function useStoreSelection<T, S>(
  store: ExternalStore<T>,
  select: (value: T) => S,
  isEqual: (a: S, b: S) => boolean = Object.is,
): S {
  const cached = useRef<{ has: true; value: S } | { has: false }>({ has: false });
  const getSnapshot = useCallback(() => {
    const next = select(store.get());
    if (cached.current.has && isEqual(cached.current.value, next)) return cached.current.value;
    cached.current = { has: true, value: next };
    return next;
  }, [store, select, isEqual]);
  return useSyncExternalStore(store.subscribe, getSnapshot, getSnapshot);
}
