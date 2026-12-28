import type { ECharts, EChartsCoreOption } from 'echarts/core';
import { useCallback, useState } from 'react';

const drawnOptions = new WeakMap<ECharts, EChartsCoreOption>();
/** Names the option an engine is about to draw. */
export function markDrawnOption(instance: ECharts, option: EChartsCoreOption) { drawnOptions.set(instance, option); }
/** Whether the engine still shows an earlier option: a dock holds the drawing of a reopened panel back for a frame. */
export function drawsOlderOption(instance: ECharts, option: EChartsCoreOption) {
  const drawn = drawnOptions.get(instance);
  return drawn !== undefined && drawn !== option;
}

/**
 * A setting of the option that is read off the drawn plot, after every drawing: whichever drawing is measured first, the last one decides.
 * The setting can itself change the plot, back and forth: `tried` are the values used for these data at this size of the engine, and none of them
 * is taken twice, so the drawings end.
 *
 * Two settings can each fit the plot they draw. `restart` begins new data at `initial`, so they end where a chart opened anew does, for one more
 * drawing. `carry` begins them at the last setting.
 */
export function usePlotFit<T extends number | null>(initial: T, data: unknown, newData: 'restart' | 'carry') {
  const [fit, setFit] = useState<{ value: T; data: unknown; size: string; tried: readonly T[] }>({ value: initial, data, size: '', tried: [] });
  const startOf = useCallback((old: typeof fit) => newData === 'restart' && old.data !== data ? initial : old.value, [newData, data, initial]);
  const take = useCallback((instance: ECharts, value: T) => {
    const size = `${instance.getWidth()}x${instance.getHeight?.()}`;
    setFit(old => {
      const current = startOf(old), same = old.data === data && old.size === size;
      const tried = same ? old.tried : [current];
      if (!tried.includes(value)) return { value, data, size, tried: [...tried, value] };
      return same ? old : { value: current, data, size, tried };
    });
  }, [data, startOf]);
  return [startOf(fit), take] as const;
}
