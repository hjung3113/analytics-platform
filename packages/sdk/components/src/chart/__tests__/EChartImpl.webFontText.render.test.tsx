import { act, cleanup, render, renderHook } from '@testing-library/react';
import * as echarts from 'echarts/core';
import { BarChart, LineChart } from 'echarts/charts';
import { BrushComponent, GridComponent, LegendComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { ECharts, EChartsCoreOption } from 'echarts/core';
import EChartImpl from '../EChartImpl';
import { getChartFontGeneration, useChartFontGeneration } from '../chartTextMeasure';

// Own file: `setPlatformAPI` replaces zrender's measurer for the whole module and cannot be undone.
echarts.use([BarChart, LineChart, BrushComponent, GridComponent, LegendComponent, SVGRenderer]);

// The real engine draws with SVG at a fixed size (jsdom has no canvas 2d context).
vi.mock('echarts/core', async importOriginal => {
  const actual = await importOriginal<typeof import('echarts/core')>();
  return {
    ...actual,
    init: vi.fn((el: HTMLElement | null, theme?: string | object | null) => (
      actual.init(el, theme, { renderer: 'svg', width: 320, height: 200 })
    )),
  };
});

/** A web font that arrives after the first draw: 10px a glyph in the fallback face, 7px once the default chart family has loaded. */
function simulateWebFont() {
  const original = Object.getOwnPropertyDescriptor(document, 'fonts');
  let resolveReady!: () => void;
  const ready = new Promise<void>(resolve => { resolveReady = resolve; });
  const fonts = Object.assign(new EventTarget(), { status: 'loading', ready });
  Object.defineProperty(document, 'fonts', { configurable: true, value: fonts });
  let loaded = false;
  echarts.setPlatformAPI({
    measureText: (text: string, font?: string) => ({ width: [...text].length * (loaded && font?.includes('Inter Variable') ? 7 : 10) }),
  });
  onTestFinished(() => {
    if (original) Object.defineProperty(document, 'fonts', original);
    else Reflect.deleteProperty(document, 'fonts');
  });
  return async () => {
    await act(async () => {
      loaded = true;
      fonts.status = 'loaded';
      fonts.dispatchEvent(new Event('loadingdone'));
      resolveReady();
    });
    // Wait for the renderer after React's effect.
    await act(async () => { await new Promise(requestAnimationFrame); });
  };
}

// 9 glyphs: 90px in the fallback face, 63px loaded; the axis gives each label 72px, so only the fallback width cuts it.
const option = (categories: string[]) => ({
  animation: false,
  xAxis: { type: 'category', data: categories, axisLabel: { width: 72, overflow: 'truncate', interval: 0 } },
  yAxis: { type: 'value' },
  series: [{ type: 'bar', data: categories.map((_, n) => n + 1) }],
});

const axisTexts = (container: HTMLElement, prefix: string) =>
  Array.from(container.querySelectorAll('svg text'), text => text.textContent ?? '').filter(text => text.startsWith(prefix));
// ECharts' default truncation ellipsis.
const cut = (texts: string[]) => texts.some(text => text.endsWith('...'));

afterEach(cleanup);

describe('chart text after a web font arrives (#3658)', () => {
  it('redraws a mounted chart with the loaded widths', async () => {
    const loadFont = simulateWebFont();
    const categories = ['Mounted-A', 'Mounted-B'];
    const { container } = render(<EChartImpl option={option(categories)} ariaLabel="mounted" />);
    expect(cut(axisTexts(container, 'Moun')), 'fallback face cuts the label').toBe(true);

    await loadFont();
    expect(axisTexts(container, 'Moun'), 'loaded face draws every label whole').toEqual(categories);
  });

  it('measures again in a chart mounted after the font arrived, where an earlier chart cached the fallback widths', async () => {
    const loadFont = simulateWebFont();
    const categories = ['Again-001', 'Again-002'];
    // The earlier chart stays mounted, so the new one mounts in the generation the arrival set and draws in its first commit.
    const first = render(<EChartImpl option={option(categories)} ariaLabel="first" />);
    expect(cut(axisTexts(first.container, 'Agai')), 'fallback face cuts the label').toBe(true);

    await loadFont();
    const next = render(<EChartImpl option={option(categories)} ariaLabel="next" />);
    expect(axisTexts(next.container, 'Agai'), 'a new chart does not reuse the fallback widths').toEqual(categories);
  });

  it('mounts a chart whose first draw has the loaded widths when the fonts arrived while no chart was mounted', async () => {
    const loadFont = simulateWebFont();
    const categories = ['Later-001', 'Later-002'];
    const first = render(<EChartImpl option={option(categories)} ariaLabel="first" />);
    expect(cut(axisTexts(first.container, 'Late')), 'fallback face cuts the label').toBe(true);
    first.unmount();

    await loadFont();
    const next = render(<EChartImpl option={option(categories)} ariaLabel="next" />);
    expect(axisTexts(next.container, 'Late'), 'the first draw does not reuse the fallback widths').toEqual(categories);
  });

  it('counts one font load once although `ready` settles before its `loadingdone`', async () => {
    const original = Object.getOwnPropertyDescriptor(document, 'fonts');
    let resolveReady!: () => void;
    const fonts = Object.assign(new EventTarget(), { status: 'loading', ready: new Promise<void>(resolve => { resolveReady = resolve; }) });
    Object.defineProperty(document, 'fonts', { configurable: true, value: fonts });
    const { unmount } = renderHook(() => useChartFontGeneration({ enabled: true }));
    try {
      const before = getChartFontGeneration();
      await act(async () => { fonts.status = 'loaded'; resolveReady(); });
      act(() => { fonts.dispatchEvent(new Event('loadingdone')); });
      expect(getChartFontGeneration() - before).toBe(1);
    } finally {
      unmount();
      if (original) Object.defineProperty(document, 'fonts', original);
      else Reflect.deleteProperty(document, 'fonts');
    }
  });

  it('sends the new font generation in the first engine call after a missed loadingdone', () => {
    const original = Object.getOwnPropertyDescriptor(document, 'fonts');
    const face = { status: 'loading' };
    const fonts = Object.assign(new EventTarget(), {
      status: 'loading',
      ready: Promise.resolve(),
      forEach: (visit: (face: { status: string }) => void) => visit(face),
    });
    Object.defineProperty(document, 'fonts', { configurable: true, value: fonts });
    onTestFinished(() => {
      if (original) Object.defineProperty(document, 'fonts', original);
      else Reflect.deleteProperty(document, 'fonts');
    });
    const draw = option(['First-001', 'First-002']);
    const first = render(<EChartImpl option={draw} ariaLabel="first" />);
    const expectedGeneration = getChartFontGeneration() + 1;
    face.status = fonts.status = 'loaded';
    first.unmount();
    fonts.dispatchEvent(new Event('loadingdone'));

    const init = vi.mocked(echarts.init);
    const create = init.getMockImplementation()!;
    const calls: EChartsCoreOption[] = [];
    init.mockImplementationOnce((...args) => {
      const chart = create(...args);
      const setOption = chart.setOption.bind(chart);
      vi.spyOn(chart, 'setOption').mockImplementation((next, mode) => {
        calls.push(next);
        setOption(next, mode);
      });
      return chart;
    });
    render(<EChartImpl option={draw} ariaLabel="next" />);

    expect(calls[0]?.textStyle?.fontFamily).toContain(`'font-generation-${expectedGeneration}'`);
    expect(getChartFontGeneration()).toBe(expectedGeneration);
  });

  it('draws the first chart of a set already loaded once, with the counted generation', async () => {
    const original = Object.getOwnPropertyDescriptor(document, 'fonts');
    const fonts = Object.assign(new EventTarget(), {
      status: 'loaded',
      ready: Promise.resolve(),
      forEach: (visit: (face: { status: string }) => void) => visit({ status: 'loaded' }),
    });
    Object.defineProperty(document, 'fonts', { configurable: true, value: fonts });
    onTestFinished(() => {
      if (original) Object.defineProperty(document, 'fonts', original);
      else Reflect.deleteProperty(document, 'fonts');
    });
    const init = vi.mocked(echarts.init);
    const create = init.getMockImplementation()!;
    const calls: EChartsCoreOption[] = [];
    init.mockImplementationOnce((...args) => {
      const chart = create(...args);
      const setOption = chart.setOption.bind(chart);
      vi.spyOn(chart, 'setOption').mockImplementation((next, mode) => {
        calls.push(next);
        setOption(next, mode);
      });
      return chart;
    });
    const expectedGeneration = getChartFontGeneration() + 1;
    render(<EChartImpl option={option(['Ready-001', 'Ready-002'])} ariaLabel="ready" />);
    await act(async () => { await document.fonts.ready; });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.textStyle?.fontFamily).toContain(`'font-generation-${expectedGeneration}'`);
  });
});

describe('interaction state across a web font arrival (#3658)', () => {
  // No dataZoom: a full option application would rebuild every model (notMerge). Hidden axis labels keep the plot in place
  // while the fonts change, so the drag's pixels map to the same values before and after.
  const plot = {
    animation: false,
    grid: { left: 20, right: 20, top: 20, bottom: 20 },
    xAxis: { type: 'value', min: 0, max: 100, axisLabel: { show: false } },
    yAxis: { type: 'value', min: 0, max: 100, axisLabel: { show: false } },
    brush: { xAxisIndex: 0, brushType: 'lineX', brushMode: 'single' },
    series: [{ type: 'line', selectedMode: 'single', data: [[10, 20], [50, 60], [90, 30]] }],
  };
  const pointer = (chart: ECharts, type: 'mousedown' | 'mousemove' | 'mouseup', x: number, y: number) => {
    act(() => chart.getZr().handler.dispatch(type, Object.assign(new MouseEvent(type), { zrX: x, zrY: y })));
  };

  it('ends a Brush drag that a font arrival interrupted once, with its whole range', async () => {
    const loadFont = simulateWebFont();
    const { getByRole } = render(<EChartImpl option={plot} ariaLabel="brush" brushCursor={{ brushType: 'lineX', brushMode: 'single' }} />);
    const chart = echarts.getInstanceByDom(getByRole('img'))!;
    const brushEnd = vi.fn();
    chart.on('brushend', brushEnd);
    const [startX, y] = chart.convertToPixel({ gridIndex: 0 }, [37, 50]) as [number, number];
    const [middleX] = chart.convertToPixel({ gridIndex: 0 }, [45, 50]) as [number, number];
    const [endX] = chart.convertToPixel({ gridIndex: 0 }, [53, 50]) as [number, number];
    pointer(chart, 'mousedown', startX, y);
    pointer(chart, 'mousemove', middleX, y);

    await loadFont();
    pointer(chart, 'mousemove', endX, y);
    pointer(chart, 'mouseup', endX, y);

    expect(brushEnd).toHaveBeenCalledTimes(1);
    const [{ areas }] = brushEnd.mock.calls[0] as [{ areas: { coordRange: [number, number] }[] }];
    expect(areas).toHaveLength(1);
    expect(areas[0]!.coordRange[0]).toBeCloseTo(37);
    expect(areas[0]!.coordRange[1]).toBeCloseTo(53);
  });

  it('keeps a point the engine selected', async () => {
    const loadFont = simulateWebFont();
    const { getByRole } = render(<EChartImpl option={plot} ariaLabel="selection" />);
    const chart = echarts.getInstanceByDom(getByRole('img'))!;
    const series = () => (chart as unknown as { getModel(): { getSeriesByIndex(i: number): { isSelected(i: number): boolean } } }).getModel().getSeriesByIndex(0);
    act(() => { chart.dispatchAction({ type: 'select', seriesIndex: 0, dataIndex: 1 }); });
    expect(series().isSelected(1)).toBe(true);

    await loadFont();
    expect(series().isSelected(1), 'still selected after the redraw').toBe(true);
  });

  type SeriesModel = { isSelected(i: number): boolean };
  const seriesModel = (chart: ECharts) => (chart as unknown as { getModel(): { getSeriesByIndex(i: number): SeriesModel } }).getModel().getSeriesByIndex(0);
  const zoomed = (categories: string[], media?: EChartsCoreOption['media']): EChartsCoreOption => ({
    ...option(categories),
    // No filtering, so the selected index stays in the data whatever the zoom window.
    dataZoom: [{ id: 'z', type: 'inside', filterMode: 'none', start: 0, end: 100 }],
    series: [{ id: 's', type: 'bar', selectedMode: 'single', data: categories.map((_, n) => n + 1) }],
    media,
  });
  // Two active branches redeclare the series with another type, so re-mounting them would build a new series model.
  const branches = [
    { query: { minWidth: 1 }, option: { dataZoom: [{ id: 'z', start: 10, end: 90 }], series: [{ id: 's', type: 'bar', selectedMode: 'single' }] } },
    { query: { minWidth: 10 }, option: { series: [{ id: 's', type: 'line', selectedMode: 'single' }] } },
  ];

  it('makes no engine call on a chart holding media: same series model, selection and zoom, and the arrival is still counted', async () => {
    const loadFont = simulateWebFont();
    const { getByRole } = render(<EChartImpl option={zoomed(['Media-A', 'Media-B', 'Media-C'], branches)} ariaLabel="media" />);
    const chart = echarts.getInstanceByDom(getByRole('img'))!;
    expect(chart.getOption().dataZoom).toMatchObject([{ start: 10, end: 90 }]);
    act(() => { chart.dispatchAction({ type: 'select', seriesIndex: 0, dataIndex: 1 }); });
    act(() => { chart.dispatchAction({ type: 'dataZoom', dataZoomId: 'z', start: 30, end: 60 }); });
    const model = seriesModel(chart);
    expect(model.isSelected(1)).toBe(true);
    const setOption = vi.spyOn(chart, 'setOption');
    const generation = getChartFontGeneration();

    await loadFont();

    expect(getChartFontGeneration()).toBe(generation + 1);
    expect(setOption).not.toHaveBeenCalled();
    expect(seriesModel(chart)).toBe(model);
    expect(seriesModel(chart).isSelected(1)).toBe(true);
    expect(chart.getOption().dataZoom).toMatchObject([{ start: 30, end: 60 }]);
  });

  it('drops the media branches of an option that no longer declares media, so a later font merge keeps the zoom and selection', async () => {
    const loadFont = simulateWebFont();
    const categories = ['Drop-A', 'Drop-B', 'Drop-C'];
    const { getByRole, rerender } = render(<EChartImpl option={zoomed(categories, branches)} ariaLabel="dropped" />);
    const chart = echarts.getInstanceByDom(getByRole('img'))!;
    rerender(<EChartImpl option={zoomed(categories, undefined)} ariaLabel="dropped" />);
    act(() => { chart.dispatchAction({ type: 'select', seriesIndex: 0, dataIndex: 1 }); });
    act(() => { chart.dispatchAction({ type: 'dataZoom', dataZoomId: 'z', start: 30, end: 60 }); });

    await loadFont();

    expect(chart.getOption().dataZoom).toMatchObject([{ start: 30, end: 60 }]);
    expect(seriesModel(chart).isSelected(1)).toBe(true);
    expect(chart.getOption().textStyle?.fontFamily).toContain(`'font-generation-${getChartFontGeneration()}'`);
  });

  it('keeps a user zoom across the font merge of a chart without media', async () => {
    const loadFont = simulateWebFont();
    const { getByRole } = render(<EChartImpl option={zoomed(['Plain-A', 'Plain-B'])} ariaLabel="plain" />);
    const chart = echarts.getInstanceByDom(getByRole('img'))!;
    act(() => { chart.dispatchAction({ type: 'dataZoom', dataZoomId: 'z', start: 30, end: 60 }); });

    await loadFont();

    expect(chart.getOption().dataZoom).toMatchObject([{ start: 30, end: 60 }]);
    expect(chart.getOption().textStyle?.fontFamily).toContain(`'font-generation-${getChartFontGeneration()}'`);
  });

  it('removes the reduced-motion override on the next full apply after a font merge', async () => {
    const loadFont = simulateWebFont();
    let reduced = true;
    vi.stubGlobal('matchMedia', vi.fn((query: string) => ({
      matches: reduced && query === '(prefers-reduced-motion: reduce)',
    })));
    onTestFinished(() => { vi.unstubAllGlobals(); });
    const draw = () => ({
      xAxis: { type: 'value' },
      yAxis: { type: 'value' },
      series: [{ type: 'line', data: [[20, 30], [40, 60]] }],
      dataZoom: [{ id: 'z', type: 'inside', start: 0, end: 100 }],
    });
    const { getByRole, rerender } = render(<EChartImpl option={draw()} ariaLabel="motion" />);
    const chart = echarts.getInstanceByDom(getByRole('img'))!;
    expect(chart.getOption().animation).toBe(false);
    reduced = false;

    await loadFont();
    rerender(<EChartImpl option={draw()} ariaLabel="motion" />);

    expect(chart.getOption().animation).not.toBe(false);
  });
});
