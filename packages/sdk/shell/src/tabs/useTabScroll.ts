import { useCallback, useLayoutEffect, useRef } from 'react';
import { motionScroll } from '@ap/ui';
import type { ShownTab } from './liveTabs';

/** What scrolls in the content area: the first screen, the one beside it, and both together where they are stacked. */
const SCROLLERS = ['#platform-main', '[data-side-scroll]', '[data-board-window-area]'];
/** The time a screen gets to fill in under its kept position. Later changes move it as they do on any page. */
const HOLD_MS = 2000;
const TAKES_OVER = ['wheel', 'pointerdown', 'keydown', 'touchmove'];

/**
 * How far each tab was scrolled, for as long as the page lives. All tabs share one scrollport, so without this a tab opens where the one
 * before it stood. A position belongs to the tab and the screens it showed then: every way to another tab, Back too, leads to where those were
 * left, or to the top if they have none. A return to the same tab from an address of no menu starts at the top, as Kernel does it, unless
 * `restore` asked for it. Another screen in the same tab is an ordinary move, which nothing here holds.
 */
export function useTabScroll(shown: ShownTab): { restore: (id: string) => void } {
  const kept = useRef(new Map<string, number[]>());
  const wanted = useRef<string | null>(null);
  const last = useRef<string | null>(null);
  const { tab } = shown;
  const place = shown.screens.length === 0 ? null : JSON.stringify([tab, shown.screens.map(({ menuId, params }) => [menuId, params])]);

  useLayoutEffect(() => {
    if (place === null) return;
    const returns = wanted.current === tab || (last.current !== null && last.current !== tab);
    const positions = returns ? kept.current.get(place) ?? SCROLLERS.map(() => 0) : null;
    wanted.current = null;
    last.current = tab;
    const read = () => SCROLLERS.map(selector => document.querySelector(selector)?.scrollTop ?? 0);
    // While its data comes in, the page is too short for the position, or the browser moves it along with what it stands on. Either would be
    // kept as if the person had scrolled, so the position is held until the person moves.
    let holding = positions !== null;
    let frame = 0;
    const settle = () => {
      holding = false;
      cancelAnimationFrame(frame);
      for (const type of TAKES_OVER) window.removeEventListener(type, settle, true);
    };
    const keep = () => { kept.current.set(place, read()); };
    const onScroll = () => { if (!holding) keep(); };
    document.addEventListener('scroll', onScroll, true);
    if (positions) {
      const until = performance.now() + HOLD_MS;
      const hold = () => {
        for (const [at, selector] of SCROLLERS.entries()) {
          const element = document.querySelector(selector);
          if (element && Math.abs(element.scrollTop - positions[at]) >= 1) motionScroll(element, () => { element.scrollTop = positions[at]; });
        }
        if (positions.some(top => top > 0) && performance.now() < until) frame = requestAnimationFrame(hold);
        else settle();
      };
      for (const type of TAKES_OVER) window.addEventListener(type, settle, true);
      hold();
    } else keep();
    return () => { settle(); document.removeEventListener('scroll', onScroll, true); };
  }, [tab, place]);

  return { restore: useCallback((id: string) => { wanted.current = id; }, []) };
}
