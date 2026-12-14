import { createContext } from 'react';
import type { ECharts } from 'echarts/core';

export type HeatmapGridSpec = { xCount: number; yCount: number };

export type HeatmapGridState = { spec: HeatmapGridSpec; measured: boolean };

export const heatmapSizeByGrid = new WeakMap<HeatmapGridSpec, [number, number]>();
export const heatmapHoverByDom = new WeakMap<HTMLElement, (point?: [string, string]) => void>();

/** Internal context letting AnalysisChart heatmaps pass cell counts to EChartImpl without changing public EChartProps. */
export const HeatmapGridContext = createContext<HeatmapGridSpec | null>(null);

/** Tracks engine-fitted heatmap grids per chart DOM element so ECharts sizes cells during the first setOption and on resize. */
export const heatmapGridByDom = new WeakMap<HTMLElement, HeatmapGridState>();

export function isHeatmapSizedByEngine(instance: ECharts | null): boolean {
  const dom = instance?.getDom?.();
  return Boolean(dom && heatmapGridByDom.get(dom)?.measured);
}
