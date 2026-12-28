import type { ECharts, EChartsCoreOption } from 'echarts/core';
import { useCallback, useState } from 'react';
import { getChartFontGeneration } from './chartTextMeasure';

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
 * The setting can itself change the plot, back and forth: `tried` are the values used for these data at this size of the engine in this font, and
 * none of them is taken twice, so the drawings end.
 *
 * Two settings can each fit the plot they draw. `restart` begins new data at `initial`, so they end where a chart opened anew does, for one more
 * drawing. `carry` begins them at the last setting.
 */
export function usePlotFit<T extends number | null>(initial: T, data: unknown, newData: 'restart' | 'carry') {
  const [fit, setFit] = useState<{ value: T; data: unknown; drawnAs: string; tried: readonly T[] }>({ value: initial, data, drawnAs: '', tried: [] });
  // While rendering, so the first drawing of the new data has it, and data that come back later find nothing left.
  if (newData === 'restart' && fit.data !== data) setFit({ value: initial, data, drawnAs: '', tried: [] });
  const take = useCallback((instance: ECharts, value: T) => {
    const drawnAs = `${instance.getWidth()}x${instance.getHeight?.()}:${getChartFontGeneration()}`;
    setFit(old => {
      const same = old.data === data && old.drawnAs === drawnAs;
      const tried = same ? old.tried : [old.value];
      if (!tried.includes(value)) return { value, data, drawnAs, tried: [...tried, value] };
      return same ? old : { value: old.value, data, drawnAs, tried };
    });
  }, [data]);
  return [fit.value, take] as const;
}
