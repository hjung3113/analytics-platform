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
 * The setting can itself change the plot, back and forth: `plots` holds the width that each setting drew for these data at this size of the engine,
 * and none of them is taken twice, so the drawings end. A setting that now draws another width was measured in another font: the history starts anew.
 *
 * Two settings can each fit the plot they draw. `restart` begins new data at `initial`, so they end where a chart opened anew does, for one more
 * drawing. `carry` begins them at the last setting.
 */
export function usePlotFit<T extends number | null>(initial: T, data: unknown, newData: 'restart' | 'carry') {
  const [fit, setFit] = useState<{ value: T; data: unknown; size: string; plots: ReadonlyMap<T, number> }>({ value: initial, data, size: '', plots: new Map() });
  // While rendering, so the first drawing of the new data has it, and data that come back later find nothing left.
  if (newData === 'restart' && fit.data !== data) setFit({ value: initial, data, size: '', plots: new Map() });
  const drawn = fit.value;
  /** Takes the setting that fits `plot`, the width drawn with the setting of this render. */
  const take = useCallback((instance: ECharts, plot: number, value: T) => {
    const size = `${instance.getWidth()}x${instance.getHeight?.()}`;
    setFit(old => {
      // Another setting is on its way: its own drawing is measured next.
      if (old.value !== drawn) return old;
      const history = old.data === data && old.size === size ? old.plots : undefined;
      const known = history?.get(drawn);
      const plots = history && (known === undefined || known === plot) ? history : new Map<T, number>();
      const next = plots.has(value) ? drawn : value;
      return known === plot && next === drawn ? old : { value: next, data, size, plots: new Map(plots).set(drawn, plot) };
    });
  }, [data, drawn]);
  return [drawn, take] as const;
}
