import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import type { DockOutside, DockPlace } from './dockTypes';
import type { DrawnGroup } from './layoutGeometry';

/** The drawn layouts whose content stands outside them (`DockLayoutProps.outside`). */
type OutsideDock = {
  /** The element with content of this layout that `element` is in. */
  contentAround: (element: Element) => HTMLElement | null;
  /** Tab goes on from the end (`backward`: the start) of that content. */
  leave: (content: HTMLElement, backward: boolean) => boolean;
};
const docks = new Set<OutsideDock>();

/** The content around `element` that belongs to a layout elsewhere in the page: a layout inside it hands its last step to that one. */
export function outsideContentAround(element: Element): { content: HTMLElement; leave: (backward: boolean) => boolean } | null {
  for (const dock of docks) {
    const content = dock.contentAround(element);
    if (content) return { content, leave: backward => dock.leave(content, backward) };
  }
  return null;
}

/** Takes the contents without the focus out of the Tab order until the browser has made the step of the key that is being handled. */
export function skipForOneStep(contents: readonly HTMLElement[]) {
  const skipped = contents.filter(content => !content.contains(document.activeElement) && !content.hasAttribute('inert'));
  for (const content of skipped) content.setAttribute('inert', '');
  setTimeout(() => { for (const content of skipped) content.removeAttribute('inert'); }, 0);
}

/** Answers the keys pressed in the content of a layout that stands outside it. `onKey` runs once nothing in the page took the key. */
export function useOutsideDock(on: boolean, dock: OutsideDock, onKey: (event: KeyboardEvent, content: HTMLElement) => void) {
  const live = useRef({ dock, onKey });
  useLayoutEffect(() => { live.current = { dock, onKey }; });
  useEffect(() => {
    if (!on) return;
    const own: OutsideDock = { contentAround: element => live.current.dock.contentAround(element), leave: (content, backward) => live.current.dock.leave(content, backward) };
    const onKeyDown = (event: KeyboardEvent) => {
      const content = !event.defaultPrevented && event.target instanceof Element ? own.contentAround(event.target) : null;
      if (content) live.current.onKey(event, content);
    };
    docks.add(own);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      docks.delete(own);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [on]);
}

/** Tells the host where each panel's content belongs: after each drawing, and as the places change their size without one. */
export function useOutsidePlaces({ outside, ready, slots, groups, visible }: {
  outside: DockOutside | undefined; ready: boolean; slots: RefObject<ReadonlyMap<string, HTMLElement>>; groups: readonly DrawnGroup[]; visible: ReadonlySet<string>;
}) {
  const live = useRef({ outside, ready, groups, visible });
  const report = useCallback(() => {
    const { outside, ready, groups, visible } = live.current;
    // Outside cards need places from the measured layout before they can be drawn.
    if (!outside || !ready) return;
    // From a place up: the root's own ref is set only after this has run for the first drawing.
    const base = Array.from(slots.current.values()).at(0)?.closest('[data-dock-layout]')?.getBoundingClientRect();
    if (!base) return;
    outside.onPlaces(groups.flatMap(({ key, group }): DockPlace[] => {
      const slot = slots.current.get(key);
      const lone = group.panels.length === 1;
      const rect = (lone ? slot?.closest('[data-dock-group]') : slot)?.getBoundingClientRect();
      return rect ? group.panels.map(panelId => ({
        panelId, left: rect.left - base.left, top: rect.top - base.top, width: rect.width, height: rect.height, visible: visible.has(panelId), lone,
      })) : [];
    }));
  }, [slots]);
  const on = outside !== undefined && ready;
  useLayoutEffect(() => {
    live.current = { outside, ready, groups, visible };
    report();
    return () => { live.current.ready = false; };
  }, [outside, ready, groups, visible, report]);
  useLayoutEffect(() => {
    if (!on || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(report);
    for (const { key } of groups) { const slot = slots.current.get(key); if (slot) observer.observe(slot); }
    return () => { observer.disconnect(); };
  }, [on, groups, slots, report]);
}
