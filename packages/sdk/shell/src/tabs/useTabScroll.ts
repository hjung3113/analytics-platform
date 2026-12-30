import { useCallback, useLayoutEffect, useRef } from 'react';
import { followScrollOffset } from '@ap/components';
import { buildQuery, parseQuery, type Pair } from '@ap/contracts';
import { drawnPane, recordPlace, sidePlace, type Place as RecordPlace } from '@ap/kernel/host';
import { motionScroll } from '@ap/ui';
import { MAIN_PANE } from '../frame/sideSplit';
import type { ShownTab } from './liveTabs';

/** What scrolls in the content area: the first screen, each side screen by its id, and two together, only while they are stacked. */
type Port = RecordPlace | 'both';
function elementOf(port: 'both' | null, pane: string): HTMLElement | undefined {
  if (port === null && pane === MAIN_PANE) return document.getElementById('platform-main') ?? undefined;
  if (port === 'both') return document.querySelector<HTMLElement>('[data-board-window-area]') ?? undefined;
  return Array.from(document.querySelectorAll<HTMLElement>('[data-side-scroll]')).find(({ dataset }) => dataset.sideScroll === pane);
}
/** How far a scrollport stood. `due`: it was not back there yet, so where it stands now is not where the person left it. */
type Spot = { top: number; due: boolean };
/** `both` is missing until the screens were stacked. */
type Place = Partial<Record<Port, Spot>>;
/**
 * What a scrollport does as a screen is shown: goes to its place (`return`), to the top (`top`), or is left to Kernel and the browser (`stay`).
 * `restack`: the screens were stacked after they were shown. `again`: React runs the effect once more for the same screens (StrictMode).
 * Kernel can have moved the page for the next ones by then, so what was written down counts.
 */
type Arrival = 'return' | 'top' | 'stay' | 'restack' | 'again';

/** How long a place is tried for once nothing loads any more. */
const FOLLOW_MS = 1000;
const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);

const byName = (pairs: Pair[]): Pair[] => {
  const all = new URLSearchParams(pairs);
  all.sort();
  return [...all];
};
/**
 * The conditions of a query, however the address writes them: the global Context as Kernel reads and writes it, then the page's keys by
 * name, each with its values in their order. An address Kernel cannot read counts as it is written.
 */
const conditionsOf = (query: string) => {
  try {
    const { global, extras } = parseQuery(query);
    return buildQuery(global, byName(extras));
  } catch {
    return JSON.stringify(byName([...new URLSearchParams(query)]));
  }
};
/** The tab and its screens with their whole conditions; null at an address of no menu. */
const keyOf = ({ tab, first, sideIds, screens }: ShownTab) => (screens.length === 0 ? null
  : JSON.stringify([tab, first, sideIds, ...screens.map(({ menuId, params, query, carried }) => [menuId, params, conditionsOf(query), carried])]));

/** Calls `onGesture` for what the person scrolls `element` with, whether it moves or not: a wheel, a finger, a scroll key, its own scrollbar. */
function onScrollGesture(element: HTMLElement, onGesture: () => void): () => void {
  const key = ({ key, target }: KeyboardEvent) => {
    const edits = target instanceof HTMLElement && (target.isContentEditable || target.matches('input, textarea, select'));
    if (SCROLL_KEYS.has(key) && !edits) onGesture();
  };
  // A press on a scrollbar has the scrollport itself as its target, between the box of its content and its border, which is as wide on each side.
  const press = ({ target, button, offsetX, offsetY }: PointerEvent) => {
    const { clientWidth, clientHeight, clientLeft, clientTop, offsetWidth, offsetHeight } = element;
    const onRail = (offsetX >= clientWidth && offsetX < offsetWidth - 2 * clientLeft) || (offsetY >= clientHeight && offsetY < offsetHeight - 2 * clientTop);
    if (target === element && button === 0 && onRail) onGesture();
  };
  const how = { capture: true, passive: true };
  element.addEventListener('wheel', onGesture, how);
  element.addEventListener('touchmove', onGesture, how);
  element.addEventListener('keydown', key, how);
  element.addEventListener('pointerdown', press, how);
  return () => {
    element.removeEventListener('wheel', onGesture, how);
    element.removeEventListener('touchmove', onGesture, how);
    element.removeEventListener('keydown', key, how);
    element.removeEventListener('pointerdown', press, how);
  };
}

/** Brings one scrollport to its place and writes down in `place` where it stands from then on. Gives what ends both. */
function keepPlace(element: HTMLElement, port: Port, place: Place, arrival: Arrival): () => void {
  const kept = place[port];
  let width = element.clientWidth;
  let height = element.clientHeight;
  /** The clamped `scrollTop` after the scrollport grew without a user scroll; null once restored or superseded by a scroll. */
  let clampedAt: number | null = null;
  const note = () => {
    clampedAt = null;
    width = element.clientWidth;
    height = element.clientHeight;
    place[port] = { top: element.scrollTop, due: false };
  };
  let stop = () => {};
  // The top needs no content to load, so a page that is stacked late is not held there against its own scroll.
  if (kept && (arrival === 'return' || (arrival === 'restack' && kept.top > 0) || (arrival === 'again' && kept.due))) {
    kept.due = true;
    stop = followScrollOffset(element, kept.top, {
      until: { ms: FOLLOW_MS },
      waitWhile: () => element.querySelector('[aria-busy="true"]') !== null,
      // Too short for its place, or the person pressed something before it was there: it stays the place until a scroll gesture.
      onEnd: () => { kept.due = Math.abs(element.scrollTop - kept.top) > 1; },
    });
  } else if (arrival !== 'again' || !kept) {
    if (arrival !== 'stay' && arrival !== 'again' && (arrival !== 'restack' || kept)) motionScroll(element, () => { element.scrollTop = 0; });
    note();
  }
  const onResize = () => {
    const nextWidth = element.clientWidth;
    const nextHeight = element.clientHeight;
    const grew = nextHeight > height || nextWidth > width;
    const shrank = nextHeight < height || nextWidth < width;
    width = nextWidth;
    height = nextHeight;
    const saved = place[port];
    if (!saved) return;
    if (grew && saved.top > element.scrollTop + 1) {
      clampedAt = element.scrollTop;
      saved.due = true;
    } else if (shrank && clampedAt !== null) {
      motionScroll(element, () => { element.scrollTop = saved.top; });
      if (Math.abs(element.scrollTop - saved.top) <= 1) {
        clampedAt = null;
        saved.due = false;
      } else {
        clampedAt = element.scrollTop;
      }
    }
  };
  const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(onResize);
  observer?.observe(element);
  // The first gesture gives the place up for where the scrollport stands now, and from then on every scroll is written down.
  const stopWatching = onScrollGesture(element, () => {
    clampedAt = null;
    if (!place[port]?.due) return;
    stop();
    note();
  });
  const onScroll = () => {
    const saved = place[port];
    if ((element.clientHeight > height || element.clientWidth > width) && saved && saved.top > element.scrollTop + 1) {
      width = element.clientWidth;
      height = element.clientHeight;
      clampedAt = element.scrollTop;
      saved.due = true;
      return;
    }
    if (clampedAt !== null) {
      if (Math.abs(element.scrollTop - clampedAt) <= 1) return;
      note();
      return;
    }
    if (!saved?.due) note();
  };
  element.addEventListener('scroll', onScroll);
  return () => {
    stop();
    observer?.disconnect();
    stopWatching();
    element.removeEventListener('scroll', onScroll);
  };
}

/**
 * Remembers where each tab was left, and brings it back there. The places live as long as the list is drawn. A place belongs to the tab and
 * the whole conditions of its screens. Another tab than the one drawn before goes to its place. From an address of no menu a tab does so only
 * when the list itself brought it back (`onReturn`), and by any other way it starts at its top. Within a tab, a record that moves
 * to a different scrollport takes its offset along. A pane that is not in front binds to its scrollport as it comes forward (`inFront`).
 */
export function useTabScroll(shown: ShownTab, stacked: boolean, inFront: readonly string[]): { onReturn: (tab: string) => void } {
  const { tab, first } = shown;
  const key = keyOf(shown);
  const sideIds = JSON.stringify(shown.sideIds ?? []);
  const places = useRef(new Map<string, Place>());
  /** The tab and the screens drawn last, and whether an address of no menu was shown since. */
  const drawn = useRef<{ tab: string; key: string | null; away: boolean; first?: string; sides: string[] }>({ tab, key: null, away: key === null, sides: [] });
  const returned = useRef<string | null>(null);
  const arrival = useRef<Arrival>('stay');
  const arrivals = useRef(new Map<RecordPlace, Arrival>());
  const stackedArrival = useRef<Arrival>('stay');
  /** The panes of the drawn screens that were brought to their place, with what ends it. */
  const followed = useRef(new Map<RecordPlace, () => void>());

  // Clean-ups run before any effect of the commit, so nothing of the new key is read or written while a follow of the old one goes on.
  useLayoutEffect(() => {
    const byList = returned.current === tab;
    returned.current = null;
    if (key === null) {
      drawn.current.away = true;
      return;
    }
    const known = places.current.get(key);
    const { tab: before, key: shownKey, away, first: oldFirst, sides: oldSides } = drawn.current;
    const sides = JSON.parse(sideIds) as string[];
    drawn.current = { tab, key, away: false, first, sides };
    if (shownKey === key && !away) arrival.current = 'again';
    else if (before === tab && !away) arrival.current = 'stay';
    else arrival.current = known && (!away || byList) ? 'return' : 'top';
    const place = known ?? {};
    arrivals.current.clear();
    if (arrival.current === 'stay' && shownKey !== null) {
      const previous = places.current.get(shownKey);
      for (const pane of [MAIN_PANE, ...sides]) {
        const record = recordPlace(first, pane === MAIN_PANE ? 'main' : sidePlace(pane));
        const oldPane = drawnPane(record, oldFirst, id => oldSides.includes(id));
        if (oldPane === undefined) {
          delete place[record];
          arrivals.current.set(record, 'top');
        } else if (oldPane !== pane) {
          const spot = previous?.[record];
          if (spot) place[record] = { ...spot };
          else delete place[record];
          arrivals.current.set(record, 'return');
        }
      }
    }
    places.current.set(key, place);
    // Also while the screens stand side by side: once they are stacked, they start at the top of both.
    if (arrival.current === 'top') place.both = { top: 0, due: false };
    stackedArrival.current = arrival.current;
    const ends = followed.current;
    return () => {
      for (const end of ends.values()) end();
      ends.clear();
    };
  }, [tab, key, first, sideIds]);
  const panes = JSON.stringify(inFront);
  useLayoutEffect(() => {
    const place = key === null ? undefined : places.current.get(key);
    if (!place) return;
    if (panes === '[]' && followed.current.size > 0) {
      for (const end of followed.current.values()) end();
      followed.current.clear();
      arrival.current = 'return';
    }
    for (const pane of JSON.parse(panes) as string[]) {
      const element = elementOf(null, pane);
      const record = recordPlace(first, pane === MAIN_PANE ? 'main' : sidePlace(pane));
      if (followed.current.has(record) || !element) continue;
      followed.current.set(record, keepPlace(element, record, place, arrivals.current.get(record) ?? arrival.current));
      arrivals.current.delete(record);
    }
  }, [tab, key, first, panes]);
  // Apart from the two inner ones, whose way to their place goes on when the layout changes.
  useLayoutEffect(() => {
    const how = stackedArrival.current;
    stackedArrival.current = 'restack';
    const place = key === null ? undefined : places.current.get(key);
    const element = stacked && elementOf('both', '');
    if (element && place) return keepPlace(element, 'both', place, how);
  }, [key, stacked]);

  return { onReturn: useCallback((id: string) => { returned.current = id; }, []) };
}
