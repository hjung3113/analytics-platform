import { act, cleanup, render, renderHook } from '@testing-library/react';
import * as echarts from 'echarts/core';
import { BarChart } from 'echarts/charts';
import { GridComponent, LegendComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { EChartsCoreOption } from 'echarts/core';
import EChartImpl from '../EChartImpl';
import { getChartFontGeneration, useChartFontGeneration } from '../chartTextMeasure';

// Own file: `setPlatformAPI` replaces zrender's measurer for the whole module and cannot be undone.
echarts.use([BarChart, GridComponent, LegendComponent, SVGRenderer]);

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
  it('measures a drawn chart again at its next option application after the font arrived', async () => {
    const loadFont = simulateWebFont();
    const categories = ['Mounted-A', 'Mounted-B'];
    const { container, rerender } = render(<EChartImpl option={option(categories)} ariaLabel="mounted" />);
    expect(cut(axisTexts(container, 'Moun')), 'fallback face cuts the label').toBe(true);

    await loadFont();
    rerender(<EChartImpl option={option(categories)} ariaLabel="mounted" />);
    expect(axisTexts(container, 'Moun'), 'loaded face draws every label whole').toEqual(categories);
  });

  it('moves no running Brush or zoom of a drawn chart for a font arrival, and measures its labels when the Brush ends (#3672)', async () => {
    const loadFont = simulateWebFont();
    const categories = ['Quiet-001', 'Quiet-002', 'Quiet-003'];
    const { container, getByRole } = render(<EChartImpl ariaLabel="quiet" option={{
      ...option(categories), dataZoom: [{ type: 'inside', yAxisIndex: 0, start: 10, end: 90 }], brush: { xAxisIndex: 0 },
      series: [{ id: 'bars', type: 'bar', selectedMode: 'single', data: categories.map((name, n) => ({ name, value: n + 1 })) }],
    }} />);
    const chart = echarts.getInstanceByDom(getByRole('img'))!;
    const ranges: unknown[] = [];
    chart.on('brushEnd', event => { ranges.push(...(event as { areas: { range: unknown }[] }).areas.map(area => area.range)); });
    act(() => {
      chart.dispatchAction({ type: 'dataZoom', start: 20, end: 80 });
      chart.dispatchAction({ type: 'select', seriesIndex: 0, name: 'Quiet-002' });
      chart.dispatchAction({ type: 'takeGlobalCursor', key: 'brush', brushOption: { brushType: 'lineX', brushMode: 'single' } });
    });
    await act(async () => { await new Promise(requestAnimationFrame); });
    const pointer = (type: 'mousedown' | 'mousemove' | 'mouseup', x: number) => {
      act(() => { chart.getZr().handler.dispatch(type, Object.assign(new MouseEvent(type), { zrX: x, zrY: 100 })); });
    };
    const kept = () => {
      const { dataZoom, series } = chart.getOption();
      expect(dataZoom).toMatchObject([{ start: 20, end: 80 }]);
      expect(series).toMatchObject([{ selectedMap: { 'Quiet-002': true } }]);
    };
    const setOption = vi.spyOn(chart, 'setOption');
    const generation = getChartFontGeneration();
    pointer('mousedown', 120);
    pointer('mousemove', 150);

    await loadFont();

    expect(getChartFontGeneration()).toBe(generation + 1);
    expect(setOption).not.toHaveBeenCalled();
    kept();
    pointer('mousemove', 180);
    pointer('mouseup', 180);
    expect(ranges).toEqual([[120, 180]]);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(axisTexts(container, 'Quie'), 'loaded face draws every label whole').toEqual(categories);
    kept();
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
