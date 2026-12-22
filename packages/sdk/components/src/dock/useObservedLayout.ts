import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react';
import { observe, observing } from '../observation';
import type { Box } from './dockSashGesture';
import { measureDock, type dockGeometry, type DrawnGroup } from './layoutGeometry';

type Drawing = { geometry: ReturnType<typeof dockGeometry>; groups: readonly DrawnGroup[]; at?: number };

/** What a drawing shows on a surface of `size`. A floating panel reports its stored rectangle. */
function shown({ geometry, groups }: Drawing, size: Box) {
  const boxes = new Map(measureDock(geometry, size).groups.map(({ group, box }) => [group, box]));
  const maximized = groups.some(entry => entry.hidden);
  return groups.filter(entry => !entry.hidden).map(({ group, float }) => ({
    panels: group.panels,
    active: group.active,
    box: float ? { x: float.x, y: float.y, width: float.width, height: float.height }
      : maximized ? { x: 0, y: 0, ...size } : boxes.get(group),
  }));
}

/**
 * States each committed drawing that differs from the last one, for a page that opted in (`observation.ts`). Both are laid out on the
 * current surface, so a new surface size alone is not a new layout. The surface size comes from the dock's own observer, which calls the
 * returned function; drawings committed before its first report wait for it and keep their own time.
 */
export function useObservedLayout(dock: string, size: RefObject<Box | null>, geometry: Drawing['geometry'], groups: Drawing['groups']) {
  const waiting = useRef<Drawing[]>([]);
  const last = useRef<Drawing | null>(null);
  const report = useCallback(() => {
    const box = size.current;
    const latest = waiting.current.at(-1);
    if (!box || !latest) return;
    if (box.width <= 0 || box.height <= 0) {
      // Nothing was drawn on a surface without area: only what is left when it gets one counts, from then on.
      waiting.current = [{ geometry: latest.geometry, groups: latest.groups }];
      return;
    }
    for (const next of waiting.current.splice(0)) {
      const before = last.current;
      last.current = next;
      const drawn = shown(next, box);
      if (before && JSON.stringify(shown(before, box)) === JSON.stringify(drawn)) continue;
      observe('dock-layout', () => ({ dock, first: before === null, groups: drawn }), next.at);
    }
  }, [dock, size]);
  useLayoutEffect(() => {
    if (!observing()) return;
    waiting.current.push({ geometry, groups, at: performance.now() });
    report();
  }, [geometry, groups, report]);
  return report;
}
