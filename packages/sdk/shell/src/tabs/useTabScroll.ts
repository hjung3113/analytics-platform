import { useCallback, useLayoutEffect, useRef } from 'react';
import { motionScroll } from '@ap/ui';
import type { ShownTab } from './liveTabs';

/** What scrolls in the content area: the first screen, and the one beside it. */
const SCROLLERS = ['#platform-main', '[data-side-scroll]'];
/** The time a screen gets to fill in under its kept position. Later changes move it as they do on any page. */
const HOLD_MS = 2000;
const TAKES_OVER = ['wheel', 'pointerdown', 'keydown', 'touchmove'];

/**
 * How far each tab was scrolled, for as long as the page lives. All tabs share one scrollport, so without this a tab opens where the one
 * before it stood. Every way to another tab, Back too, leads to where it was left, or to the top if it shows another menu by now. A return to
 * the same tab from an address of no menu starts at the top, as Kernel does it, unless `restore` asked for it.
 */
export function useTabScroll(shown: ShownTab): { restore: (id: string) => void } {
  const kept = useRef(new Map<string, { menuId: string; at: number[] }>());
  const wanted = useRef<string | null>(null);
  const last = useRef<string | null>(null);
  const menuId = shown.screens.at(0)?.menuId;
  const on = menuId === undefined ? null : shown.tab;
  const menu = useRef(menuId);
  useLayoutEffect(() => { menu.current = menuId; }, [menuId]);

  useLayoutEffect(() => {
    if (on === null) return;
    const left = kept.current.get(on);
    const returns = wanted.current === on || (last.current !== null && last.current !== on);
    const positions = returns ? (left && left.menuId === menu.current ? left.at : SCROLLERS.map(() => 0)) : null;
    wanted.current = null;
    last.current = on;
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
    const keep = () => { if (menu.current !== undefined) kept.current.set(on, { menuId: menu.current, at: read() }); };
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
  }, [on]);

  return { restore: useCallback((id: string) => { wanted.current = id; }, []) };
}
