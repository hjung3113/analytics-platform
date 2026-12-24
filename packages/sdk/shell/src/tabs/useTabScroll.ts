import { useCallback, useLayoutEffect, useRef } from 'react';
import { followScrollOffset } from '@ap/components';
import { motionScroll } from '@ap/ui';
import type { ShownTab } from './liveTabs';

/** What scrolls in the content area, shared by all tabs: the first screen, the one beside it, and both together, only while they are stacked. */
const PORTS = { main: '#platform-main', side: '[data-side-scroll]', both: '[data-board-window-area]' };
type Port = keyof typeof PORTS;
/** How far each scrollport stood. `both` is missing until the screens were stacked. */
type Place = Partial<Record<Port, number>>;
/**
 * What a scrollport does as a screen is shown: goes to its place (`return`), to the top (`top`), or is left to Kernel and the browser (`stay`).
 * `restack`: the screens were stacked after they were shown. `again`: React runs the effect once more for the same screens (StrictMode).
 * Kernel can have moved the page for the next ones by then, so what was written down counts.
 */
type Arrival = 'return' | 'top' | 'stay' | 'restack' | 'again';

/** How long a place is tried for once nothing loads any more. */
const FOLLOW_MS = 1000;
/** What starts a scroll by the person. */
const PERSON_SCROLLS = ['wheel', 'touchstart', 'keydown', 'pointerdown'];

/** The conditions of a query, however the address writes them: Kernel encodes an address anew when it takes hidden keys out of it. */
const conditionsOf = (query: string) => {
  const pairs = new URLSearchParams(query);
  pairs.sort();
  return pairs.toString();
};
/** The tab and its screens with their whole conditions; null at an address of no menu. */
const keyOf = ({ tab, screens }: ShownTab) => (screens.length === 0 ? null
  : JSON.stringify([tab, ...screens.map(({ menuId, params, query, carried }) => [menuId, params, conditionsOf(query), carried])]));

/** Brings one scrollport to its place and writes down in `place` where it stands from then on. Gives what ends both. */
function keepPlace(port: Port, place: Place, arrival: Arrival): () => void {
  const element = document.querySelector<HTMLElement>(PORTS[port]);
  if (!element) return () => {};
  const kept = place[port];
  const note = () => { place[port] = element.scrollTop; };
  // What the page or the browser does on the way to the place is not where the person left the tab.
  let noting = true;
  const onScroll = () => { if (noting) note(); };
  const noteAgain = () => {
    noting = true;
    for (const type of PERSON_SCROLLS) element.removeEventListener(type, noteAgain, true);
  };
  let stop = () => {};
  // The top needs no content to load, so a page that is stacked late is not held there against its own scroll.
  if (kept !== undefined && (arrival === 'return' || (arrival === 'restack' && kept > 0))) {
    noting = false;
    stop = followScrollOffset(element, kept, {
      until: { ms: FOLLOW_MS },
      waitWhile: () => element.querySelector('[aria-busy="true"]') !== null,
      onEnd: ({ reason }) => {
        // The page is shorter than the place for now: it stays the place until the person scrolls.
        if (reason === 'expired') for (const type of PERSON_SCROLLS) element.addEventListener(type, noteAgain, { capture: true, passive: true });
        else noting = true;
      },
    });
  } else if (arrival !== 'again' || kept === undefined) {
    if (arrival !== 'stay' && arrival !== 'again' && (arrival !== 'restack' || kept !== undefined)) motionScroll(element, () => { element.scrollTop = 0; });
    note();
  }
  element.addEventListener('scroll', onScroll);
  return () => {
    stop();
    noteAgain();
    element.removeEventListener('scroll', onScroll);
  };
}

/**
 * Remembers where each tab was left, and brings it back there. The places live as long as the list is drawn. A place belongs to the tab and
 * the whole conditions of its screens. Only another tab than the one drawn before goes to its place, or the same tab that the list itself
 * brought back from an address of no menu (`onReturn`). By any other way from there it starts at its top, and a move inside a tab is
 * Kernel's and the browser's.
 */
export function useTabScroll(shown: ShownTab, stacked: boolean): { onReturn: (tab: string) => void } {
  const { tab } = shown;
  const key = keyOf(shown);
  const places = useRef(new Map<string, Place>());
  /** The tab and the screens drawn last, and whether an address of no menu was shown since. */
  const drawn = useRef<{ tab: string; key: string | null; away: boolean }>({ tab, key: null, away: key === null });
  const returned = useRef<string | null>(null);
  const arrival = useRef<Arrival>('stay');

  // Clean-ups run before any effect of the commit, so nothing of the new key is read or written while a follow of the old one goes on.
  useLayoutEffect(() => {
    const byList = returned.current === tab;
    returned.current = null;
    if (key === null) {
      drawn.current.away = true;
      return;
    }
    const known = places.current.get(key);
    const { tab: before, key: shownKey, away } = drawn.current;
    drawn.current = { tab, key, away: false };
    if (shownKey === key && !away) arrival.current = 'again';
    else if (before === tab && !away) arrival.current = 'stay';
    else arrival.current = known && (before !== tab || byList) ? 'return' : 'top';
    const place = known ?? {};
    places.current.set(key, place);
    // Also while the screens stand side by side: once they are stacked, they start at the top of both.
    if (arrival.current === 'top') place.both = 0;
    const ends = [keepPlace('main', place, arrival.current), keepPlace('side', place, arrival.current)];
    return () => { for (const end of ends) end(); };
  }, [tab, key]);
  // Apart from the two inner ones, whose way to their place goes on when the layout changes.
  useLayoutEffect(() => {
    const how = arrival.current;
    arrival.current = 'restack';
    const place = key === null ? undefined : places.current.get(key);
    if (stacked && place) return keepPlace('both', place, how);
  }, [key, stacked]);

  return { onReturn: useCallback((id: string) => { returned.current = id; }, []) };
}
