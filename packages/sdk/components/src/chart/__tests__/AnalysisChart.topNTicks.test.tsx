import { cleanup, render, waitFor } from '@testing-library/react';
import * as echarts from 'echarts/core';
import { BarChart } from 'echarts/charts';
import { GridComponent, MarkLineComponent, TooltipComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { AnalysisChart, type TopNBarSpec } from '../AnalysisChart';
import { topNData } from '../topNBar';

echarts.use([BarChart, GridComponent, MarkLineComponent, TooltipComponent, SVGRenderer]);

/** A narrow panel: after the row-name column (160px), the numeric axis area is about 100px. */
const NARROW_WIDTH = 260;
const WIDE_WIDTH = 900;
const items = [61725, 49380, 45675, 37035, 32100, 24690, 12345].map((value, i) => ({ id: String(i), label: `Step ${i}`, value, colorToken: 'chart-series-1' as const }));
const spec: TopNBarSpec = { kind: 'topNBar', items, defaultExpanded: true };

type Box = { x: number; y: number; width: number; height: number; clone: () => Box; applyTransform: (m: number[]) => void };
type TextEl = { type: string; ignore?: boolean; invisible?: boolean; style: { text?: string }; transform?: number[]; getBoundingRect: () => Box };
type ChartLike = { getWidth: () => number; getModel: () => { getComponent: (name: string) => { axis: { getViewLabels: () => { formattedLabel: string }[] } } }; getZr: () => { storage: { getDisplayList: () => unknown[] } } };
/** An element without a `transform` sits at the origin. */
const IDENTITY = [1, 0, 0, 1, 0, 0];
type Option = { xAxis: { splitNumber?: number; axisLabel: { hideOverlap?: boolean } } };

const state = vi.hoisted(() => ({ charts: [] as ChartLike[], options: [] as Option[] }));

vi.mock('echarts/core', async importOriginal => {
  const actual = await importOriginal<typeof import('echarts/core')>();
  return {
    ...actual,
    init: vi.fn((el: HTMLElement | null, theme?: string | object | null, opts?: { width?: number; height?: number }) => {
      const instance = actual.init(el, theme, { renderer: 'svg', width: opts?.width ?? NARROW_WIDTH, height: opts?.height ?? 240 });
      const origSetOption = instance.setOption.bind(instance);
      instance.setOption = ((option: Parameters<typeof origSetOption>[0], setOpts?: Parameters<typeof origSetOption>[1]) => {
        state.options.push(option as unknown as Option);
        return origSetOption(option, setOpts);
      }) as typeof instance.setOption;
      state.charts.push(instance as unknown as ChartLike);
      return instance;
    }),
  };
});

// jsdom has no canvas: a null context makes zrender size text with its own per-glyph estimate (as the other raw-engine tests do).
beforeEach(() => { state.charts = []; state.options = []; vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

/**
 * The x-axis tick labels the engine drew: zrender's display list holds one `tspan` element per laid-out label (ECharts 6), and ECharts' `hideOverlap` hides a
 * label by setting `ignore: true` (AxisBuilder), which `Displayable.shouldBePainted` never paints. A box is the non-ignored element's
 * bounding rect in chart px.
 */
function drawnXLabels(chart: ChartLike) {
  const tickTexts = new Set(chart.getModel().getComponent('xAxis').axis.getViewLabels().map(label => label.formattedLabel));
  return (chart.getZr().storage.getDisplayList() as TextEl[])
    .filter(el => el.type === 'tspan' && !el.ignore && !el.invisible && tickTexts.has(el.style.text ?? ''))
    .map(el => { const box = el.getBoundingRect().clone(); box.applyTransform(el.transform ?? IDENTITY); return box; })
    .sort((a, b) => a.x - b.x);
}

it('draws no overlapping x-axis tick labels in a narrow panel (#3467)', async () => {
  render(<I18nProvider><AnalysisChart chartId="topn-ticks" title="Ranking" unit="s" spec={spec} /></I18nProvider>);
  // ECharts loads as its own chunk; the instance exists once its plot is mounted.
  await waitFor(() => { expect(state.charts.at(-1)?.getWidth()).toBe(NARROW_WIDTH); });
  const chart = state.charts.at(-1)!;
  // The first option is laid out before the width is measured; the fitted one follows it.
  await waitFor(() => { expect(state.options.at(-1)?.xAxis.splitNumber).toBeDefined(); });
  await waitFor(() => { expect(drawnXLabels(chart).length).toBeGreaterThan(0); });
  const boxes = drawnXLabels(chart);
  const gaps = boxes.slice(1).map((box, i) => +(box.x - (boxes[i].x + boxes[i].width)).toFixed(1));
  expect(gaps.every(gap => gap >= 0), `label lefts ${boxes.map(box => box.x.toFixed(1))}, rights ${boxes.map(box => (box.x + box.width).toFixed(1))}`).toBe(true);
  // The measured width reached the projection: the Frame's rule over the 100px left for the axis (260 - 160).
  expect(state.options.at(-1)?.xAxis.splitNumber).toBe(1);
  expect(state.options.at(-1)?.xAxis.axisLabel.hideOverlap).toBe(true);
});

it('keeps ECharts defaults in a wide panel and without a measured width', () => {
  const wide = topNData(spec, 'en', 's').option([], WIDE_WIDTH).xAxis as Option['xAxis'];
  expect(wide.splitNumber).toBeUndefined();
  expect(wide.axisLabel.hideOverlap).toBeUndefined();
  expect((topNData(spec, 'en', 's').option([]).xAxis as Option['xAxis']).splitNumber).toBeUndefined();
});

it('fits the tick count to a narrow width at option level', () => {
  const narrow = topNData(spec, 'en', 's').option([], NARROW_WIDTH).xAxis as Option['xAxis'];
  expect(narrow.splitNumber).toBe(Math.max(1, Math.floor((NARROW_WIDTH - 160) / 64)));
  expect(narrow.axisLabel.hideOverlap).toBe(true);
  // Overlap hiding joins the theme's label style; it does not replace it.
  const wide = topNData(spec, 'en', 's').option([], WIDE_WIDTH).xAxis as { axisLabel: Record<string, unknown> };
  expect(narrow.axisLabel).toEqual({ ...wide.axisLabel, hideOverlap: true });
  expect(wide.axisLabel.color).toBeDefined();
});
