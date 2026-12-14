import { useLayoutEffect, useRef } from 'react';
import { prefersReducedMotion, readMotionTiming, subscribeMotion } from '@ap/ui';

type RowPosition = { top: number; motion?: { animation: Animation; offset: number } };

function settleRows(positions: ReadonlyMap<string, RowPosition>) {
  for (const position of positions.values()) {
    position.motion?.animation.cancel();
    delete position.motion;
  }
}

/** Interpolate the position of retained rows whenever their keys change order. Values update on the current render. */
export function useRowOrderMotion(keys: readonly string[], options?: { dragUpdate?: object }) {
  const body = useRef<HTMLTableSectionElement>(null);
  const previous = useRef<{ keys: readonly string[]; positions: Map<string, RowPosition> }>({ keys: [], positions: new Map() });
  const dragUpdate = options?.dragUpdate;
  const followsDrag = options !== undefined;
  const lastDragUpdate = useRef<object | undefined>(undefined);
  useLayoutEffect(() => {
    const stop = () => settleRows(previous.current.positions);
    const unsubscribe = subscribeMotion(() => { if (prefersReducedMotion()) stop(); });
    return () => { unsubscribe(); stop(); };
  }, []);
  useLayoutEffect(() => {
    const dragChanged = lastDragUpdate.current !== dragUpdate;
    const animate = !followsDrag || (!!dragUpdate && dragChanged);
    lastDragUpdate.current = dragUpdate;
    const { keys: oldKeys, positions: old } = previous.current;
    if (keys.length === oldKeys.length && keys.every((key, index) => key === oldKeys[index])) {
      if (dragChanged && !dragUpdate) settleRows(old);
      return;
    }
    const rows = Array.from(body.current?.rows ?? []);
    if (rows.length !== keys.length) return;
    const timing = animate ? readMotionTiming('fast', 'standard') : null;
    // Read all current positions before creating animations, to avoid forcing a layout for each row.
    const next = rows.map((row, index) => ({ row, key: keys[index], top: row.offsetTop }));
    const positions = new Map<string, RowPosition>();
    for (const { row, key, top } of next) {
      if (key === undefined) continue;
      const prior = old.get(key);
      let motion = prior?.motion;
      if (!timing?.durationMs || prior?.top !== top) {
        const progress = motion?.animation.effect?.getComputedTiming().progress ?? 1;
        const offset = (prior ? prior.top - top : 0) + (motion?.offset ?? 0) * (1 - progress);
        motion?.animation.cancel();
        motion = timing?.durationMs && offset && typeof row.animate === 'function'
          ? { offset, animation: row.animate([{ translate: `0 ${offset}px` }, { translate: '0 0' }], { duration: timing.durationMs, easing: timing.easing }) }
          : undefined;
      }
      positions.set(key, { top, motion });
    }
    for (const [key, { motion }] of old) if (!positions.has(key)) motion?.animation.cancel();
    previous.current = { keys, positions };
  }, [keys, dragUpdate, followsDrag]);
  return body;
}
