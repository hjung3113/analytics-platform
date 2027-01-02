import autoAnimate from '@formkit/auto-animate';
import { type RefCallback, useCallback, useRef } from 'react';
import { readMotionTiming } from './motion.js';
import { subscribeMotion } from './motionPreference.js';

/**
 * Keeps what the reader sees in place while rows above it come, go or change height, for a list that scrolls itself. The browser's own
 * anchoring cannot: the exit animation puts a removed row back for a moment, and a row that moves away takes the view along. Of the
 * rows in view, the one that moved least stays where it was. At the top nothing is held, so a new first row shows.
 */
function holdView(list: HTMLElement): () => void {
  if (!/auto|scroll/.test(getComputedStyle(list).overflowY)) return () => {};
  const overflowAnchor = list.style.overflowAnchor;
  list.style.overflowAnchor = 'none';
  let at = 0;
  let seen: [row: HTMLElement, top: number][] = [];
  // `offsetTop` is the place in the layout, without the transform of a running animation. A leaving row is out of the flow.
  const rows = () => ([...list.children] as HTMLElement[]).filter((row) => row.style.position !== 'absolute');
  // Without a position of its own, the list and its rows are both measured from the same ancestor.
  const topOf = (row: HTMLElement) => row.offsetTop - (row.offsetParent === list ? 0 : list.offsetTop + list.clientTop);
  const look = () => {
    at = list.scrollTop;
    seen = rows()
      .filter((row) => topOf(row) + row.offsetHeight > at && topOf(row) < at + list.clientHeight)
      .map((row) => [row, topOf(row)]);
  };
  const hold = () => {
    const now = new Set(rows());
    const moves = seen.filter(([row]) => now.has(row)).map(([row, top]) => topOf(row) - top);
    // Treat the old position clamped to the new end as untouched, even if the screen scrolled there in the same update.
    const untouched = list.scrollTop === Math.min(at, list.scrollHeight - list.clientHeight);
    if (at > 0 && untouched && moves.length > 0) {
      list.scrollTop = at + moves.reduce((least, move) => (Math.abs(move) < Math.abs(least) ? move : least));
    }
    look();
  };
  const sizes = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(hold);
  sizes?.observe(list);
  let measured = new Set<HTMLElement>();
  const measureRows = () => {
    const current = new Set(rows());
    for (const row of measured) if (!current.has(row)) sizes?.unobserve(row);
    for (const row of current) if (!measured.has(row)) sizes?.observe(row, { box: 'border-box' });
    measured = current;
  };
  look();
  measureRows();
  const changes = new MutationObserver(() => {
    hold();
    measureRows();
  });
  changes.observe(list, { childList: true, subtree: true, characterData: true });
  list.addEventListener('scroll', look, { passive: true });
  return () => {
    changes.disconnect();
    sizes?.disconnect();
    list.removeEventListener('scroll', look);
    list.style.overflowAnchor = overflowAnchor;
  };
}

/** Attach only to bounded lists; remount this boundary when its resource/context changes. */
export function useListMotion(): RefCallback<HTMLElement> {
  const detach = useRef<(() => void) | null>(null);
  return useCallback((element) => {
    detach.current?.();
    detach.current = null;
    if (!element) return;
    let controller: ReturnType<typeof autoAnimate> | null = null;
    function sync() {
      const { durationMs, easing } = readMotionTiming('base', 'standard');
      if (durationMs === 0) {
        controller?.destroy?.();
        controller = null;
      } else if (!controller && element) {
        // The shared preference already resolved the OS value and any explicit override.
        controller = autoAnimate(element, { duration: durationMs, easing, disrespectUserMotionPreference: true });
      }
    }
    sync();
    const unsubscribe = subscribeMotion(sync);
    // After autoAnimate, so its observer has already put leaving rows out of the flow.
    const release = holdView(element);
    detach.current = () => {
      release();
      unsubscribe();
      controller?.destroy?.();
    };
  }, []);
}
