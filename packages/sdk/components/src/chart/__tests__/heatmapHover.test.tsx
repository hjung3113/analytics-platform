import { act, cleanup, render, waitFor } from '@testing-library/react';
import * as echarts from 'echarts/core';
import { CustomChart, ScatterChart } from 'echarts/charts';
import { BrushComponent, GridComponent, ToolboxComponent, TooltipComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import type { ECharts } from 'echarts/core';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { readColorToken } from '@ap/ui/theme';
import { installResizeObserver } from '../../dock/__tests__/harness';
import { AnalysisChart } from '../AnalysisChart';
import { CHART_MARKS } from '../chartMarks';
import { heatmapStates } from '../heatmap.design';
import { heatmapHoverByDom } from '../heatmapGridContext';

echarts.use([ScatterChart, CustomChart, BrushComponent, GridComponent, ToolboxComponent, TooltipComponent, SVGRenderer]);

const state = vi.hoisted(() => ({ charts: [] as ECharts[] }));

vi.mock('echarts/core', async importOriginal => {
  const actual = await importOriginal<typeof import('echarts/core')>();
  return {
    ...actual,
    init: vi.fn((el: HTMLElement | null, theme?: string | object | null) => {
      const instance = actual.init(el, theme, { renderer: 'svg', width: 420, height: 240 });
      state.charts.push(instance);
      return instance;
    }),
  };
});

const observer = installResizeObserver();
beforeAll(() => { observer.resize(1200, 600); });
afterAll(() => { observer.restore(); });
beforeEach(() => {
  observer.resize(1200, 600);
  state.charts.length = 0;
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function hoverRects(chart: ECharts) {
  const display = chart.getZr().storage.getDisplayList(true) as unknown as {
    type?: string;
    style?: { fill?: string; stroke?: string; opacity?: number; lineWidth?: number };
  }[];
  return display.filter(
    item =>
      item.type === 'rect'
      && item.style?.fill === 'none'
      && item.style?.stroke === readColorToken('chart-selection-outline')
      && item.style?.opacity === CHART_MARKS.heatmapHoverOpacity,
  );
}

describe('heatmap hover Rect on the real EChartImpl engine (#4132)', () => {
  it('draws a hover Rect with heatmapHoverWidth and heatmapHoverOpacity on an unselected cell and clears it on leave', async () => {
    const hoverDesign = heatmapStates.hover;
    if ('reason' in hoverDesign) throw new Error('hover must be rendered');
    render(<I18nProvider><AnalysisChart chartId="heat-hover" title={hoverDesign.sample.title} unit={hoverDesign.sample.unit} spec={hoverDesign.sample.spec} /></I18nProvider>);
    await waitFor(() => expect(state.charts.length).toBeGreaterThan(0));
    const chart = state.charts[0]!;
    const dom = chart.getDom();

    await waitFor(() => expect(heatmapHoverByDom.get(dom)).toBeTypeOf('function'));
    act(() => heatmapHoverByDom.get(dom)?.(['A', 'SYN']));

    const rects = hoverRects(chart);
    expect(rects).toHaveLength(1);
    expect(rects[0]?.style).toMatchObject({
      fill: 'none',
      stroke: readColorToken('chart-selection-outline'),
      opacity: CHART_MARKS.heatmapHoverOpacity,
      lineWidth: CHART_MARKS.heatmapHoverWidth,
    });

    act(() => heatmapHoverByDom.get(dom)?.());
    expect(hoverRects(chart)).toHaveLength(0);
  });

  it('does not add a hover Rect when mouseover targets an already-selected cell', async () => {
    const design = heatmapStates['hover-on-selected'];
    if ('reason' in design) throw new Error('hover-on-selected must be rendered');
    render(<I18nProvider><AnalysisChart chartId="heat-hover-selected" title={design.sample.title} unit={design.sample.unit} spec={design.sample.spec} /></I18nProvider>);
    await waitFor(() => expect(state.charts.length).toBeGreaterThan(0));
    const chart = state.charts[0]!;

    // Trigger ECharts mouseover through the chart's registered listener on the selected cell (index 0).
    const listeners = (chart as unknown as { _$handlers?: Record<string, { h: (p: unknown) => void }[]> })._$handlers?.mouseover ?? [];
    expect(listeners.length).toBeGreaterThan(0);
    act(() => {
      for (const entry of listeners) entry.h({ componentType: 'series', seriesIndex: 0, dataIndex: 0 });
    });
    expect(hoverRects(chart)).toHaveLength(0);

    // Moving to the unselected cell (index 1) draws the hover Rect.
    act(() => {
      for (const entry of listeners) entry.h({ componentType: 'series', seriesIndex: 0, dataIndex: 1 });
    });
    expect(hoverRects(chart)).toHaveLength(1);
  });

  // #4531: zrender keeps the cell it last hovered when the pointer leaves the canvas, so a return to that cell sends no `mouseover`.
  it('outlines the same cell again when the pointer left the chart straight from it, and draws nothing while it stays inside', async () => {
    const design = heatmapStates.hover;
    if ('reason' in design) throw new Error('hover must be rendered');
    render(<I18nProvider><AnalysisChart chartId="heat-return" title={design.sample.title} unit={design.sample.unit} spec={design.sample.spec} /></I18nProvider>);
    await waitFor(() => expect(state.charts[0]?.getOption()?.series).toBeDefined());
    const chart = state.charts[0]!;
    const handler = chart.getZr().handler as unknown as { dispatch(type: string, event: unknown): void; mouseout(event: unknown): void };
    const [zrX, zrY] = chart.convertToPixel('grid', ['A', 'SYN']) as [number, number];
    const move = (dx = 0) => act(() => { handler.dispatch('mousemove', Object.assign(new MouseEvent('mousemove'), { zrX: zrX + dx, zrY })); });

    move();
    expect(hoverRects(chart)).toHaveLength(1);
    const draw = vi.spyOn(chart, 'convertToPixel');
    move(1);
    expect(draw, 'a move inside the outlined cell does no work').not.toHaveBeenCalled();
    act(() => { handler.dispatch('mouseout', Object.assign(new MouseEvent('mouseout'), { zrX: -1, zrY: -1 })); });
    expect(hoverRects(chart)).toHaveLength(0);
    move();
    expect(hoverRects(chart)).toHaveLength(1);
  });

  // #4531: the engine drops the outline whenever it sizes the cells again, and the pointer may not have left the cell.
  it.each(['a resize', 'a data redraw'])('outlines the cell under the pointer again after %s', async cause => {
    const design = heatmapStates.hover;
    if ('reason' in design) throw new Error('hover must be rendered');
    const { spec } = design.sample;
    const node = (next: typeof spec) => <I18nProvider><AnalysisChart chartId="heat-redraw" title={design.sample.title} unit={design.sample.unit} spec={next} /></I18nProvider>;
    const { rerender } = render(node(spec));
    await waitFor(() => expect(state.charts[0]?.getOption()?.series).toBeDefined());
    const chart = state.charts[0]!;
    const move = () => act(() => {
      const [zrX, zrY] = chart.convertToPixel('grid', ['A', 'SYN']) as [number, number];
      chart.getZr().handler.dispatch('mousemove', Object.assign(new MouseEvent('mousemove'), { zrX, zrY }));
    });
    move();
    expect(hoverRects(chart)).toHaveLength(1);
    if (cause === 'a resize') act(() => { chart.resize({ width: 500, height: 260 }); });
    else rerender(node({ ...spec, cells: spec.cells.map(cell => ({ ...cell, value: (cell.value ?? 0) + 1 })) }));
    await waitFor(() => expect(hoverRects(chart)).toHaveLength(0));
    move();
    expect(hoverRects(chart)).toHaveLength(1);
  });
});
