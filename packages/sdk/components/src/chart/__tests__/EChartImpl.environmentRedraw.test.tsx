import { act, cleanup, fireEvent, render } from '@testing-library/react';
import * as echarts from 'echarts/core';
import { SVGRenderer } from 'echarts/renderers';
import type { EChartsCoreOption } from 'echarts/core';
import { afterEach, assert, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import { I18nProvider } from '@ap/kernel';
import { AnalysisChartFrame } from '../AnalysisChartFrame';
import EChartImpl from '../EChartImpl';
import { getChartFontGeneration } from '../chartTextMeasure';
import { useThemeRevision } from '@ap/ui/theme';
import { WorkspacePanelVisibleContext } from '../../workspace/panelContext';

// Own file: `setPlatformAPI` replaces zrender's measurer for the whole module and cannot be undone.
echarts.use([SVGRenderer]);
const WIDTH = 320;
vi.mock('echarts/core', async importOriginal => {
  const actual = await importOriginal<typeof import('echarts/core')>();
  return { ...actual, init: vi.fn((el: HTMLElement, theme?: string | object | null) => actual.init(el, theme, { renderer: 'svg', width: 320, height: 240 })) };
});

/** Glyph width as a share of the font size, for each font generation. The renderer keeps a width per font string for good. */
const shares = new Map<number, number>();
const FALLBACK = 0.6;
const LOADED = 1.2;
echarts.setPlatformAPI({
  measureText: (text: string, font = '12px') => {
    const size = Number.parseFloat(/([\d.]+)px/.exec(font)?.[1] ?? '12');
    return { width: [...text].length * size * (shares.get(Number(/font-generation-(\d+)/.exec(font)?.[1] ?? 0)) ?? FALLBACK) };
  },
});

const STYLE = '[aria-label] { --text-caption: 12px; } [data-theme="redraw-test"] [aria-label] { --text-caption: 24px; }';
const originalFonts = Object.getOwnPropertyDescriptor(document, 'fonts');
let faces: { status: string }[] = [];
let fonts: EventTarget;
beforeEach(async () => {
  faces = [];
  fonts = Object.assign(new EventTarget(), { status: 'loaded', ready: Promise.resolve(), forEach: (visit: (face: { status: string }) => void) => faces.forEach(visit) });
  Object.defineProperty(document, 'fonts', { configurable: true, value: fonts });
  // Every test starts in the fallback widths, under a font name the renderer has not measured in another width.
  if (shares.get(getChartFontGeneration()) !== LOADED) return;
  render(<EChartImpl option={{}} ariaLabel="reset" />);
  await loadFont(FALLBACK);
  cleanup();
});
afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute('data-theme');
  if (originalFonts) Object.defineProperty(document, 'fonts', originalFonts);
  else Reflect.deleteProperty(document, 'fonts');
});

const settle = (ms = 0) => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)); await new Promise(requestAnimationFrame); });
const changeTheme = async () => { await act(async () => { document.documentElement.setAttribute('data-theme', 'redraw-test'); }); await settle(); };
const loadFont = async (share = LOADED) => {
  shares.set(getChartFontGeneration() + 1, share);
  await act(async () => { faces.push({ status: 'loaded' }); fonts.dispatchEvent(new Event('loadingdone')); });
  await settle();
};
const CAUSES = [['theme', changeTheme], ['font', () => loadFont()]] as const;

const SERIES = { id: 'marks', type: 'scatter', selectedMode: 'multiple', select: { itemStyle: { color: '#123456' } }, data: [{ name: 'a', value: [10, 1] }, { name: 'b', value: [40, 5] }, { name: 'c', value: [70, 9] }] };
const option = (extra: object = {}): EChartsCoreOption => ({
  animation: false, grid: { left: 8, right: 8, top: 10, bottom: 10, containLabel: true },
  xAxis: { type: 'value', min: 0, max: 100 }, yAxis: { type: 'value', min: 0, max: 1000000 },
  dataZoom: [{ id: 'zoom', type: 'inside', xAxisIndex: 0, start: 0, end: 100 }], brush: { xAxisIndex: 0, throttleType: 'fixRate', throttleDelay: 0 },
  series: [SERIES], ...extra,
});
const media = (branch: Record<string, unknown>) => ({ media: [{ query: { minWidth: 1 }, option: branch }] });
const SHAPES: [string, EChartsCoreOption][] = [
  ['plain', option()],
  ['graphic', option({ graphic: [] })],
  ['media', option(media({ grid: { top: 12 } }))],
  ['media that declares a selection', option(media({ series: [{ id: 'marks', selectedMap: { a: true } }] }))],
];

type Model = { getComponent: (key: string) => { areas: { coordRange: number[] }[] } | undefined };
type Chart = echarts.ECharts;
const state = (chart: Chart) => {
  const { dataZoom: [zoom], series: [series] } = chart.getOption() as { dataZoom: [{ start: number; end: number }]; series: [{ selectedMap?: Record<string, boolean> }] };
  return {
    zoom: [zoom.start, zoom.end].map(Math.round),
    selected: Object.entries(series.selectedMap ?? {}).filter(([, on]) => on).map(([name]) => name),
    areas: (chart as unknown as { getModel: () => Model }).getModel().getComponent('brush')?.areas.map(area => area.coordRange.map(Math.round)),
  };
};
const selectedColours = (chart: Chart) => chart.getDom().querySelectorAll('path[fill="#123456"]').length;

/** A chart component that builds its option again for each theme, as the SDK's own do. */
function Rebuilt({ option: base, ...props }: ComponentProps<typeof EChartImpl>) {
  const revision = useThemeRevision();
  return <EChartImpl {...props} option={{ ...base, title: { show: false, text: `${revision}` } }} />;
}
function mount(chartOption: EChartsCoreOption, { Component = EChartImpl, ...props }: Partial<ComponentProps<typeof EChartImpl>> & { Component?: typeof EChartImpl | typeof Rebuilt } = {}) {
  const tree = (next: EChartsCoreOption, visible: boolean) => <WorkspacePanelVisibleContext.Provider value={visible}><style>{STYLE}</style><Component option={next} ariaLabel="plot" {...props} /></WorkspacePanelVisibleContext.Provider>;
  const utils = render(tree(chartOption, true));
  const chart = echarts.getInstanceByDom(utils.getByRole('img'));
  assert(chart);
  /** Counts option applications, without the emptying call that prepares one. */
  const spy = vi.spyOn(chart, 'setOption');
  return {
    ...utils, chart,
    draws: () => spy.mock.calls.filter(([, mode]) => !(mode as { silent?: boolean } | undefined)?.silent).length,
    show: (visible: boolean, next = chartOption) => utils.rerender(tree(next, visible)),
  };
}
const act1 = (chart: Chart, action: { type: string; [key: string]: unknown }) => act(() => { chart.dispatchAction(action); });
const arrange = async (chart: Chart) => {
  // Before the zoom, which leaves mark `a` out of the plot.
  act1(chart, { type: 'unselect', seriesIndex: 0, name: 'a' });
  act1(chart, { type: 'dataZoom', start: 20, end: 80 });
  act1(chart, { type: 'select', seriesIndex: 0, name: 'b' });
  act1(chart, { type: 'brush', areas: [{ brushType: 'lineX', xAxisIndex: 0, coordRange: [30, 50] }] });
  await settle(150);
};
const ARRANGED = { zoom: [20, 80], selected: ['b'], areas: [[30, 50]] };

const pointer = (chart: Chart, type: 'mousedown' | 'mousemove' | 'mouseup', x: number, y = 100) => {
  act(() => { chart.getZr().handler.dispatch(type, Object.assign(new MouseEvent(type, { button: 0 }), { zrX: x, zrY: y })); });
};
const px = (chart: Chart, value: number) => (chart.convertToPixel({ gridIndex: 0 }, [value, 500000]) as [number, number])[0];
const arm = async (chart: Chart) => {
  act1(chart, { type: 'takeGlobalCursor', key: 'brush', brushOption: { brushType: 'lineX', brushMode: 'single' } });
  await settle();
};
const brushEnds = (chart: Chart) => {
  const ranges: number[][] = [];
  chart.on('brushEnd', event => { ranges.push(...(event as { areas: { coordRange: number[] }[] }).areas.map(area => area.coordRange.map(Math.round))); });
  return ranges;
};
const startDrag = async (chart: Chart) => {
  await arm(chart);
  const to = px(chart, 53);
  pointer(chart, 'mousedown', px(chart, 37));
  pointer(chart, 'mousemove', px(chart, 45));
  return to;
};

describe('a redraw for a new theme or an arrived font keeps what the person did (#3591, #3672)', () => {
  describe.each(CAUSES)('%s', (cause, change) => {
    it.each(SHAPES)('keeps zoom, selection and brushed areas, and sends no event: %s', async (_name, chartOption) => {
      const { chart, draws } = mount(chartOption);
      await arrange(chart);
      expect(state(chart)).toEqual(ARRANGED);
      const events: string[] = [];
      for (const name of ['brushselected', 'selectchanged', 'datazoom', 'brush', 'brushEnd']) chart.on(name, () => { events.push(name); });
      const plot = px(chart, 20);

      await change();
      await settle(150);

      expect(draws()).toBe(1);
      expect(px(chart, 20), 'the labels moved the plot').not.toBe(plot);
      expect(state(chart)).toEqual(ARRANGED);
      expect(selectedColours(chart)).toBe(1);
      expect(events).toEqual([]);
    });

    it.each(SHAPES)('lets a running Brush drag end where it was drawn, then redraws once: %s', async (_name, chartOption) => {
      const { chart, draws } = mount(chartOption);
      const ranges = brushEnds(chart);
      const to = await startDrag(chart);
      await change();
      expect(draws()).toBe(0);
      const plot = px(chart, 0);
      pointer(chart, 'mousemove', to);
      pointer(chart, 'mouseup', to);
      expect(ranges).toEqual([[37, 53]]);
      await settle(50);
      expect(draws()).toBe(1);
      expect(px(chart, 0)).not.toBe(plot);
      expect(state(chart).areas).toEqual([[37, 53]]);
      await settle(150);
      expect(draws(), 'never twice').toBe(1);
    });

    it('waits for a pan and keeps its range', async () => {
      const { chart, draws } = mount(option());
      act1(chart, { type: 'dataZoom', start: 40, end: 60 });
      await settle();
      pointer(chart, 'mousedown', 200);
      pointer(chart, 'mousemove', 180);
      await change();
      expect(draws()).toBe(0);
      pointer(chart, 'mousemove', 150);
      await settle(120);
      const { zoom } = state(chart);
      expect(zoom).not.toEqual([40, 60]);
      pointer(chart, 'mouseup', 150);
      await settle(50);
      expect(draws()).toBe(1);
      expect(state(chart).zoom).toEqual(zoom);
    });

    it.each(['pointercancel', 'lostpointercapture', 'touchcancel', 'blur'])('redraws once after %s takes the pointer away', async type => {
      const { chart, draws } = mount(option());
      await startDrag(chart);
      await change();
      expect(draws()).toBe(0);
      await act(async () => { (type === 'blur' ? window : chart.getDom()).dispatchEvent(new Event(type, { bubbles: type !== 'blur' })); });
      await settle(50);
      expect(draws()).toBe(1);
      await settle(150);
      expect(draws()).toBe(1);
    });

    it('waits through Escape for the release, then redraws once', async () => {
      const { chart, draws } = mount(option());
      const to = await startDrag(chart);
      await change();
      fireEvent.keyDown(chart.getDom(), { key: 'Escape' });
      await settle(50);
      expect(draws()).toBe(0);
      pointer(chart, 'mouseup', to);
      await settle(50);
      expect(draws()).toBe(1);
    });

    it('redraws once when the chart is shown again after it was hidden in the drag', async () => {
      const { chart, draws, show } = mount(option());
      await startDrag(chart);
      await change();
      show(false);
      await settle(50);
      expect(draws()).toBe(0);
      show(true);
      await settle(50);
      expect(draws()).toBe(1);
      show(false);
      show(true);
      await settle(50);
      expect(draws()).toBe(1);
    });

    it('draws nothing after an unmount in the drag', async () => {
      const { chart, draws, unmount } = mount(option());
      await startDrag(chart);
      await change();
      unmount();
      await act(async () => { window.dispatchEvent(new MouseEvent('mouseup', { button: 0 })); });
      await settle(50);
      expect(chart.isDisposed()).toBe(true);
      expect(draws()).toBe(0);
    });

    it.each(['getDataURL', 'renderToCanvas'] as const)('takes a picture by %s in the drag without ending it or drawing what waits', async method => {
      const { chart, draws } = mount(option());
      const ranges = brushEnds(chart);
      const to = await startDrag(chart);
      await change();
      // The SVG renderer has no canvas to copy. What the chart draws first is under test.
      try { chart[method]({}); } catch { /* no canvas */ }
      expect(draws()).toBe(0);
      pointer(chart, 'mousemove', to);
      pointer(chart, 'mouseup', to);
      expect(ranges).toEqual([[37, 53]]);
      await settle(50);
      expect(draws()).toBe(1);
    });

    it.each(['item', 'axis'])('keeps an open tooltip of the %s trigger on its mark', async trigger => {
      const { chart, container } = mount(option({ tooltip: { trigger, animation: false, transitionDuration: 0, formatter: (point: unknown) => `tip ${([point].flat()[0] as { name: string }).name}` } }));
      act1(chart, { type: 'showTip', seriesIndex: 0, dataIndex: 1 });
      await settle(50);
      const tip = () => Array.from(container.querySelectorAll<HTMLElement>('[data-chart-tooltip] > div'), node => [node.textContent, node.style.visibility !== 'hidden']);
      expect(tip()).toEqual([['tip b', true]]);
      const shown: unknown[] = [];
      chart.on('showtip', event => { shown.push(event); });
      await change();
      await settle(100);
      expect(tip()).toEqual([['tip b', true]]);
      expect(shown, 'not announced again').toEqual([]);
    });

    it('clears a selection that only a position names, instead of moving it to another mark', async () => {
      const { id: _id, ...withoutId } = SERIES;
      const unnamed = { ...SERIES, data: SERIES.data.map(({ value }) => ({ value })) };
      for (const [series, share] of [[withoutId, LOADED], [unnamed, FALLBACK]] as const) {
        const { chart, unmount } = mount(option({ series: [series] }));
        act1(chart, { type: 'select', seriesIndex: 0, dataIndex: 1 });
        await settle();
        expect(selectedColours(chart)).toBe(1);
        await (cause === 'theme' ? change() : loadFont(share));
        expect(selectedColours(chart)).toBe(0);
        unmount();
        document.documentElement.removeAttribute('data-theme');
      }
    });

    it.each([
      ['another selection', { series: [{ id: 'marks', type: 'scatter', selectedMap: { a: true } }] }],
      ['another zoom', { dataZoom: [{ id: 'zoom', start: 10, end: 90 }] }],
      ['nothing the person changed', { grid: { top: 12 } }],
    ])('keeps the state, the chart and the branch for a branch added through `onReady` that declares %s', async (_name, branch) => {
      const { chart, draws } = mount(option(), { onReady: instance => { instance.setOption(media(branch)); } });
      await arrange(chart);
      await change();
      expect(draws()).toBe(1);
      expect(state(chart)).toEqual(ARRANGED);
      expect(chart.getOption().xAxis).toHaveLength(1);
      if ('grid' in branch) expect(chart.getOption().grid).toMatchObject([{ top: 12 }]);
    });
  });

  it('keeps the state and the drag of a chart that builds its option again for the theme', async () => {
    const settled = mount(option({ graphic: [] }), { Component: Rebuilt });
    await arrange(settled.chart);
    await changeTheme();
    expect(state(settled.chart)).toEqual(ARRANGED);
    settled.unmount();
    document.documentElement.removeAttribute('data-theme');

    const { chart, draws } = mount(option({ graphic: [] }), { Component: Rebuilt });
    const ranges = brushEnds(chart);
    const to = await startDrag(chart);
    await changeTheme();
    pointer(chart, 'mousemove', to);
    pointer(chart, 'mouseup', to);
    await settle(50);
    expect(ranges).toEqual([[37, 53]]);
    expect(draws()).toBe(1);
  });

  it.each([['theme first', [changeTheme, loadFont]], ['font first', [loadFont, changeTheme]]] as const)('redraws once for a theme and a font in one drag: %s', async (_name, changes) => {
    const { chart, draws } = mount(option());
    const ranges = brushEnds(chart);
    const to = await startDrag(chart);
    for (const change of changes) await change();
    expect(draws()).toBe(0);
    pointer(chart, 'mousemove', to);
    pointer(chart, 'mouseup', to);
    await settle(150);
    expect(ranges).toEqual([[37, 53]]);
    expect(draws()).toBe(1);
    const label = Array.from(chart.getDom().querySelectorAll<SVGTextElement>('svg text')).find(text => text.textContent === '1,000,000');
    assert(label);
    expect(label.style.fontSize).toBe('24px');
    expect(px(chart, 0), 'room for the arrived width').toBeGreaterThan(9 * 24 * LOADED);
  });

  it('applies new data at once in a drag and still draws the waiting theme once', async () => {
    const { chart, draws, show } = mount(option());
    await startDrag(chart);
    await changeTheme();
    show(true, option({ series: [{ ...SERIES, data: SERIES.data.slice(0, 2) }] }));
    await settle();
    expect(draws()).toBe(1);
    pointer(chart, 'mouseup', px(chart, 53));
    await settle(150);
    expect(draws()).toBe(1);
  });

  it('applies no option for a font that changes no width', async () => {
    const { chart, draws } = mount(option());
    const generation = getChartFontGeneration();
    await loadFont(FALLBACK);
    expect(getChartFontGeneration()).toBe(generation + 1);
    expect(draws()).toBe(0);
    expect(px(chart, 100)).toBeLessThan(WIDTH);
  });

  it('gives a chart opened before the fonts settled the arrived widths (C9 of #3672)', async () => {
    const { chart } = mount(option());
    const before = px(chart, 0);
    await loadFont();
    expect(px(chart, 0) - before).toBeCloseTo(9 * 12 * (LOADED - FALLBACK), 0);
  });

  it('leaves the keyboard reading position and every live region alone', async () => {
    const points: [string, number][] = [['R1', 1], ['R2', 2], ['R3', 3]];
    const utils = render(<I18nProvider><style>{STYLE}</style><AnalysisChartFrame chartId="reading" title="Reading" xType="category" unit="ea"
      series={[{ id: 'a', name: 'A', unit: 'ea', color: 'chart-blue', kind: 'bar', points }]} onPointClick={() => {}} /></I18nProvider>);
    await settle(50);
    const picker = await utils.findByRole('combobox', { name: /지점|point/i });
    assert(picker instanceof HTMLSelectElement);
    picker.focus();
    fireEvent.change(picker, { target: { value: picker.options[1]!.value } });
    const { value } = picker;
    const spoken: string[] = [];
    const observer = new MutationObserver(records => { for (const { target } of records) { const live = (target instanceof Element ? target : target.parentElement)?.closest('[aria-live], [role="status"], [role="alert"]'); if (live) spoken.push(live.textContent ?? ''); } });
    observer.observe(document.body, { childList: true, characterData: true, subtree: true });
    await changeTheme();
    await loadFont();
    await settle(100);
    observer.disconnect();
    expect(picker.isConnected && document.activeElement === picker).toBe(true);
    expect(picker.value).toBe(value);
    expect(spoken).toEqual([]);
  });
});
