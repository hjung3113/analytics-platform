import { useLayoutEffect, useRef } from 'react';
import { readMotionTiming } from '@ap/ui';

type RowPosition = { top: number; motion?: { animation: Animation; offset: number } };

/** Interpolate the position of retained rows whenever their keys change order. Values update on the current render. */
export function useRowOrderMotion(keys: readonly string[]) {
  const body = useRef<HTMLTableSectionElement>(null);
  const previous = useRef<{ keys: readonly string[]; positions: Map<string, RowPosition> }>({ keys: [], positions: new Map() });
  useLayoutEffect(() => {
    const { keys: oldKeys, positions: old } = previous.current;
    if (keys.length === oldKeys.length && keys.every((key, index) => key === oldKeys[index])) return;
    const rows = Array.from(body.current?.rows ?? []);
    if (rows.length !== keys.length) return;
    const timing = readMotionTiming('fast', 'standard');
    // Read all current positions before creating animations, to avoid forcing a layout for each row.
    const next = rows.map((row, index) => ({ row, key: keys[index]!, top: row.offsetTop }));
    const positions = new Map<string, RowPosition>();
    for (const { row, key, top } of next) {
      const prior = old.get(key);
      let motion = prior?.motion;
      if (!timing.durationMs || prior?.top !== top) {
        const progress = motion?.animation.effect?.getComputedTiming().progress ?? 1;
        const offset = (prior ? prior.top - top : 0) + (motion?.offset ?? 0) * (1 - progress);
        motion?.animation.cancel();
        motion = timing.durationMs && offset && typeof row.animate === 'function'
          ? { offset, animation: row.animate([{ translate: `0 ${offset}px` }, { translate: '0 0' }], { duration: timing.durationMs, easing: timing.easing }) }
          : undefined;
      }
      positions.set(key, { top, motion });
    }
    for (const [key, { motion }] of old) if (!positions.has(key)) motion?.animation.cancel();
    previous.current = { keys, positions };
  }, [keys]);
  return body;
}
