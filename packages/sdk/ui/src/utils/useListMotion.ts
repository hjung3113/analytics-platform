import autoAnimate from '@formkit/auto-animate';
import { type RefCallback, useCallback, useRef } from 'react';
import { readMotionTiming } from './motion.js';
import { subscribeMotion } from './motionPreference.js';

export interface ListMotionOptions {
  /**
   * Whose reading position is held: the list's own when it scrolls itself (`self`, default), or that of the nearest box that scrolls
   * around it (`ancestor`), for rows that stand inside another part, such as the body of a `ListTable`.
   */
  scroller?: 'self' | 'ancestor';
}

const scrolls = (element: HTMLElement) => /auto|scroll/.test(getComputedStyle(element).overflowY);

function scrollerOf(list: HTMLElement, where: NonNullable<ListMotionOptions['scroller']>): HTMLElement | null {
  let box: HTMLElement | null = list;
  while (box !== null && !scrolls(box)) box = where === 'ancestor' ? box.parentElement : null;
  return box;
}

const unanchored = new WeakMap<HTMLElement, { lists: number; own: string }>();

/** Turns the browser's own anchoring off in a scroller while any list in it holds the view, and gives its inline value back after the last. */
function withoutAnchoring(scroller: HTMLElement): () => void {
  const held = unanchored.get(scroller) ?? { lists: 0, own: scroller.style.overflowAnchor };
  held.lists += 1;
  unanchored.set(scroller, held);
  scroller.style.overflowAnchor = 'none';
  return () => {
    held.lists -= 1;
    if (held.lists > 0) return;
    unanchored.delete(scroller);
    scroller.style.overflowAnchor = held.own;
  };
}

/**
 * Keeps what the reader sees in place while rows above it come, go or change height. The browser's own anchoring cannot: the exit
 * animation puts a removed row back for a moment, and a row that moves away takes the view along. Of the rows in view, the one that
 * moved least stays where it was. At the top nothing is held, so a new first row shows.
 */
function holdView(list: HTMLElement, where: NonNullable<ListMotionOptions['scroller']>): () => void {
  const found = scrollerOf(list, where);
  if (found === null) return () => {};
  const scroller = found;
  const giveAnchoringBack = withoutAnchoring(scroller);
  let at = 0;
  let seen: [row: HTMLElement, top: number][] = [];
  // `offsetTop` is the place in the layout, without the transform of a running animation. A leaving row is out of the flow.
  const rows = () => ([...list.children] as HTMLElement[]).filter((row) => row.style.position !== 'absolute');
  /** The place of a row in what the scroller scrolls, through every box between them that has a position of its own. */
  const topOf = (row: HTMLElement) => {
    let top = row.offsetTop;
    let origin = row.offsetParent;
    while (origin instanceof HTMLElement && origin !== scroller && scroller.contains(origin)) {
      top += origin.offsetTop + origin.clientTop;
      origin = origin.offsetParent;
    }
    // Without a position of its own, the scroller is measured from the same ancestor.
    return origin === scroller ? top : top - scroller.offsetTop - scroller.clientTop;
  };
  const look = () => {
    at = scroller.scrollTop;
    seen = rows()
      .map((row): [HTMLElement, number] => [row, topOf(row)])
      .filter(([row, top]) => top + row.offsetHeight > at && top < at + scroller.clientHeight);
  };
  const hold = () => {
    const now = new Set(rows());
    const moves = seen.filter(([row]) => now.has(row)).map(([row, top]) => topOf(row) - top);
    // Treat the old position clamped to the new end as untouched, even if the screen scrolled there in the same update.
    const untouched = scroller.scrollTop === Math.min(at, scroller.scrollHeight - scroller.clientHeight);
    if (at > 0 && untouched && moves.length > 0) {
      scroller.scrollTop = at + moves.reduce((least, move) => (Math.abs(move) < Math.abs(least) ? move : least));
    }
    look();
  };
  const sizes = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(hold);
  sizes?.observe(scroller);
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
  scroller.addEventListener('scroll', look, { passive: true });
  return () => {
    changes.disconnect();
    sizes?.disconnect();
    scroller.removeEventListener('scroll', look);
    giveAnchoringBack();
  };
}

/** Attach only to bounded lists; remount this boundary when its resource/context changes. */
export function useListMotion({ scroller = 'self' }: ListMotionOptions = {}): RefCallback<HTMLElement> {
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
    const release = holdView(element, scroller);
    detach.current = () => {
      release();
      unsubscribe();
      controller?.destroy?.();
    };
  }, [scroller]);
}
