import { useCallback, useInsertionEffect, useLayoutEffect, useRef } from 'react';
import { isFocusUnclaimed } from '@ap/ui';

/**
 * Keeps keyboard focus from dropping to `document.body` when a conditionally rendered control (or a portaled layer it opened)
 * unmounts while holding focus (#3587, #3600, #3684).
 *
 * Reads `document.activeElement` at the moment React detaches the watched ref (before DOM removal) and, if the focused node is
 * actually disconnected and nothing else claimed focus in the same commit, moves focus via `onFallback` in a layout effect.
 *
 * For a named neighbour that takes the focus of one control. For an area that stays and takes whatever focus is lost inside it, use
 * `useFocusHome` of `@ap/ui`.
 *
 * Call it in a component that outlives the watched node and renders in the commit that removes it: the layout effect runs only then.
 */
export function useDetachFocusFallback(
  onFallback: () => void,
  extraContainers?: () => readonly (HTMLElement | null | undefined)[],
) {
  const current = useRef<HTMLElement | null>(null);
  const lost = useRef<{ active: HTMLElement; watched: HTMLElement } | null>(null);
  const fallbackRef = useRef(onFallback);
  const containersRef = useRef(extraContainers);

  useInsertionEffect(() => {
    fallbackRef.current = onFallback;
    containersRef.current = extraContainers;
  });

  const watch = useCallback((node: HTMLElement | null) => {
    if (node) {
      // StrictMode re-attaches the same element right after its fake detach; withdraw the detach note.
      if (lost.current?.watched === node) lost.current = null;
      current.current = node;
      return;
    }
    const previous = current.current;
    current.current = null;
    if (!previous || lost.current) return;
    const active = document.activeElement;
    if (!(active instanceof HTMLElement)) return;
    const inExtra = containersRef.current?.().some(container => container?.contains(active)) ?? false;
    if (previous.contains(active) || inExtra) {
      lost.current = { active, watched: previous };
    }
  }, []);

  useLayoutEffect(() => {
    const entry = lost.current;
    lost.current = null;
    if (!entry) return;
    if (entry.active.isConnected || !isFocusUnclaimed()) return;
    fallbackRef.current();
  });

  return watch;
}
