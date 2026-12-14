import { createContext } from 'react';
import type { ECharts } from 'echarts/core';

export type HeatmapGridSpec = { xCount: number; yCount: number };

export type HeatmapGridState = { spec: HeatmapGridSpec; measured: boolean };

export const heatmapSizeByGrid = new WeakMap<HeatmapGridSpec, [number, number]>();
export const heatmapHoverByDom = new WeakMap<HTMLElement, (point?: [string, string]) => void>();

/** Internal context letting AnalysisChart heatmaps pass cell counts to EChartImpl without changing public EChartProps. */
export const HeatmapGridContext = createContext<HeatmapGridSpec | null>(null);

/** The visible stage height when the rendered bottom gutter is shown in the sticky column axis. */
export const HeatmapClipHeightContext = createContext<number | undefined>(undefined);

/** Tracks engine-fitted heatmap grids per chart DOM element so ECharts sizes cells during the first setOption and on resize. */
export const heatmapGridByDom = new WeakMap<HTMLElement, HeatmapGridState>();

export function isHeatmapSizedByEngine(instance: ECharts | null): boolean {
  const dom = instance?.getDom?.();
  return Boolean(dom && heatmapGridByDom.get(dom)?.measured);
}

/** The scroll window in engine coordinates, available only while a copied axis is displayed. */
export function visibleHeatmapRows(axis: HTMLCanvasElement | null) {
  const viewport = axis?.parentElement;
  if (!axis || axis.hidden || !viewport) return;
  const top = viewport.scrollTop;
  const viewportBottom = top + viewport.clientHeight;
  return { top, bottom: viewportBottom - axis.offsetHeight, viewportBottom };
}

/** Match ECharts' pointer offset while fitting the HTML tooltip into the scrollport, including the pinned strip. */
export function heatmapTooltipPosition(
  axis: HTMLCanvasElement | null, [x, y]: number[], { viewSize, contentSize }: { viewSize: number[]; contentSize: number[] },
): [number, number] | undefined {
  const window = visibleHeatmapRows(axis);
  if (!window || x === undefined || y === undefined) return;
  const [width = 0, height = 0] = contentSize;
  const { top, viewportBottom } = window;
  const gap = 20; // ECharts' default distance from the pointer.
  return [
    x + width + gap + 2 > (viewSize[0] ?? 0) ? x - width - gap : x + gap,
    Math.max(top, Math.min(viewportBottom - height, y + gap + height > viewportBottom ? y - height - gap : y + gap)),
  ];
}

/** Copy the engine's bottom gutter at its native pixel ratio. The live plot and full-image export keep their original geometry. */
export function copyHeatmapColumnAxis(instance: ECharts, axis: HTMLCanvasElement, gridBottom: number): number {
  const viewportHeight = axis.parentElement?.clientHeight;
  const chartHeight = instance.getHeight();
  if (!viewportHeight || viewportHeight >= chartHeight) return 0;
  const layers = Array.from(instance.getDom().querySelectorAll('canvas'));
  const source = layers[0];
  const gutter = chartHeight - Math.floor(gridBottom);
  if (!source?.width || !source.height || gutter <= 0 || gutter >= chartHeight) return 0;
  const pixels = Math.round(source.height * gutter / chartHeight);
  const context = axis.getContext('2d');
  if (!context || pixels <= 0) return 0;
  if (axis.width !== source.width) axis.width = source.width;
  if (axis.height !== pixels) axis.height = pixels;
  context.clearRect(0, 0, axis.width, pixels);
  for (const layer of layers) {
    // ZRender stacks full-size canvases. A layer it has not sized yet contributes no pixels.
    if (layer.width !== source.width || layer.height !== source.height) continue;
    context.drawImage(layer, 0, layer.height - pixels, layer.width, pixels, 0, 0, layer.width, pixels);
  }
  return gutter;
}
