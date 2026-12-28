import type { ECharts } from 'echarts/core';
import { useCallback, useEffect, useState } from 'react';

/**
 * A setting of the option that is read off the drawn plot, after every drawing: whichever drawing is measured first, the last one decides.
 * The setting can itself change the plot, back and forth: `tried` are the values taken for these data at this width of the engine, and none of them
 * is taken twice, so the drawings end.
 */
export function usePlotFit<T extends number | null>(initial: T, data: unknown) {
  const [fit, setFit] = useState<{ value: T; width: number; tried: readonly T[] }>({ value: initial, width: 0, tried: [] });
  const take = useCallback((instance: ECharts, value: T) => {
    const width = instance.getWidth();
    setFit(old => {
      const tried = old.width === width ? old.tried : [];
      return value === old.value || tried.includes(value) ? old : { value, width, tried: [...tried, value] };
    });
  }, []);
  useEffect(() => { setFit(old => old.tried.length === 0 ? old : { ...old, tried: [] }); }, [data]);
  return [fit.value, take] as const;
}
