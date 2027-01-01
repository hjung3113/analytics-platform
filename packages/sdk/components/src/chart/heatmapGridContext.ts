import { createContext } from 'react';
import type { ECharts } from 'echarts/core';

export type HeatmapGridSpec = { xCount: number; yCount: number };

export type HeatmapGridState = { spec: HeatmapGridSpec; measured: boolean };

export const heatmapSizeByGrid = new WeakMap<HeatmapGridSpec, [number, number]>();
/** The laid-out plot width of the engine that draws this heatmap. During its layout pass, the width that pass has reached. */
export const heatmapPlotWidthByGrid = new WeakMap<HeatmapGridSpec, () => number | undefined>();
export const heatmapHoverByDom = new WeakMap<HTMLElement, (point?: [string, string]) => void>();

/** Internal context letting AnalysisChart heatmaps pass cell counts to EChartImpl without changing public EChartProps. */
export const HeatmapGridContext = createContext<HeatmapGridSpec | null>(null);

/** Tracks engine-fitted heatmap grids per chart DOM element so ECharts sizes cells during the first setOption and on resize. */
export const heatmapGridByDom = new WeakMap<HTMLElement, HeatmapGridState>();

export function isHeatmapSizedByEngine(instance: ECharts | null): boolean {
  const dom = instance?.getDom?.();
  return Boolean(dom && heatmapGridByDom.get(dom)?.measured);
}

/** Opts a row-floor plot into pinning its column axis when it overflows. */
export const HeatmapColumnAxisContext = createContext<number | null>(null);

/** The strip host marks the scroll viewport even when the axis renderer is unavailable. */
export const heatmapColumnAxisHostByDom = new WeakMap<HTMLElement, HTMLElement>();

export function visibleHeatmapRows(instance: ECharts | null) {
  if (!instance) return;
  const dom = instance.getDom?.();
  const axis = dom && heatmapColumnAxisHostByDom.get(dom);
  const viewport = axis?.parentElement;
  if (!axis || !viewport) return;
  const height = viewport.clientHeight;
  if (!height || height >= instance.getHeight()) return;
  const top = viewport.scrollTop;
  const viewportBottom = top + height;
  return { top, bottom: viewportBottom - (axis.hidden ? 0 : axis.offsetHeight), viewportBottom };
}

/** Scrolls only the plot, using the grid already drawn for this row. */
export function revealHeatmapRow(instance: ECharts, label: string, rowCount: number): boolean {
  const axis = heatmapColumnAxisHostByDom.get(instance.getDom());
  const viewport = axis?.parentElement;
  const grid = chartGridRect(instance);
  if (!axis || !viewport?.clientHeight || !grid?.height) return false;
  const center = Number(instance.convertToPixel('yAxis', label));
  if (!Number.isFinite(center)) return false;
  const room = viewport.clientHeight - (axis.hidden ? 0 : axis.offsetHeight);
  const half = grid.height / rowCount / 2;
  const rowTop = center - half;
  const rowBottom = center + half;
  if (rowTop < viewport.scrollTop || half * 2 > room) viewport.scrollTop = rowTop;
  else if (rowBottom > viewport.scrollTop + room) viewport.scrollTop = rowBottom - room;
  return true;
}

const TOOLTIP_POINTER_GAP = 20; // ECharts' default distance from the pointer.

export function heatmapTooltipPosition(
  instance: ECharts | null, [x, y]: number[], { viewSize, contentSize }: { viewSize: number[]; contentSize: number[] },
): [number, number] | undefined {
  const window = visibleHeatmapRows(instance);
  if (!window || x === undefined || y === undefined) return;
  const [width = 0, height = 0] = contentSize;
  const { top, viewportBottom } = window;
  const gap = TOOLTIP_POINTER_GAP;
  const preferredTop = y + gap + height > viewportBottom ? y - height - gap : y + gap;
  const fittedTop = Math.max(top, Math.min(viewportBottom - height, preferredTop));
  return [x + width + gap + 2 > (viewSize[0] ?? 0) ? x - width - gap : x + gap, fittedTop];
}

/** ECharts' laid-out grid is available on the runtime model after option application. */
export function chartGridRect(instance: ECharts | null) {
  type Grid = { coordinateSystem?: { getRect: () => { x: number; y: number; width: number; height: number } } };
  const model = (instance as unknown as { getModel?: () => { getComponent: (name: string) => Grid | undefined } })?.getModel?.();
  return model?.getComponent('grid')?.coordinateSystem?.getRect();
}
