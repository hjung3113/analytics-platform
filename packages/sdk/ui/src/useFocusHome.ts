import { useCallback, useEffect, useRef, type FocusEvent } from 'react';

/**
 * Makes an element that stays on screen the home of keyboard focus for everything inside it: when the focused control goes away
 * and nothing else takes the focus, the home does. The controls need no ref and no word of their own.
 *
 * When one named neighbour must take the focus of one control instead, `@ap/components` has an internal hook for it, and the home takes
 * over if that neighbour is gone too.
 *
 * Spread the result last, so a prop of yours that it would replace is a type error.
 *
 * React reports focus through portals, so an open option list counts as inside. The innermost home that is still there wins.
 */
export function useFocusHome<T extends HTMLElement>() {
  const home = useRef<T>(null);
  const watching = useRef<MutationObserver | null>(null);
  const stop = useCallback(() => { watching.current?.disconnect(); watching.current = null; }, []);
  useEffect(() => stop, [stop]);

  const onFocus = useCallback((event: FocusEvent<T>) => {
    stop();
    const held = event.target as Element;
    const root = held.ownerDocument;
    if (held === home.current) return;
    // Runs after the commit and its layout effects, before paint, so whoever claims focus in that commit keeps it.
    const take = () => { if (root.activeElement === root.body) home.current?.focus({ preventScroll: true }); };
    // A closing dialog, drawer or menu gives focus back to its opener in a timer, if focus is still on the body: it goes first.
    const inLayer = !home.current?.contains(held);
    const observer = new MutationObserver(() => {
      if (held.isConnected) return;
      stop();
      if (inLayer) setTimeout(() => setTimeout(take)); else take();
    });
    observer.observe(root.body, { childList: true, subtree: true });
    watching.current = observer;
  }, [stop]);
  const onBlur = useCallback((event: FocusEvent<T>) => {
    // The browser is on its way to another control: taking focus now would cancel that.
    if (event.relatedTarget) { stop(); return; }
    const left = event.target as Element;
    const mine = watching.current;
    // Blur also comes when the window loses focus and, in some browsers, when the control is removed. Neither ends the watch.
    queueMicrotask(() => {
      if (left.isConnected && left.ownerDocument.activeElement !== left && watching.current === mine) stop();
    });
  }, [stop]);

  return { ref: home, tabIndex: -1, onFocus, onBlur } as const;
}
