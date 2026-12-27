import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import * as echarts from 'echarts/core';
import { SVGRenderer } from 'echarts/renderers';
import type { EChartsCoreOption } from 'echarts/core';
import { afterEach, assert, beforeEach, describe, expect, it, vi } from 'vitest';
import { useEffect, useState, type ComponentProps } from 'react';
import { I18nProvider } from '@ap/kernel';
import { useThemeRevision } from '@ap/ui/theme';
import { AnalysisChart, type ChartSpec } from '../AnalysisChart';
import { AnalysisChartFrame } from '../AnalysisChartFrame';
import EChartImpl from '../EChartImpl';
import { chartPointKey } from '../chartStatus';
import { getChartFontGeneration } from '../chartTextMeasure';
import { WorkspacePanelVisibleContext } from '../../workspace/panelContext';

// The hard cases of `EChartImpl.environmentRedraw.test.tsx`. Own file for the same reason: `setPlatformAPI` cannot be undone.
echarts.use([SVGRenderer]);
vi.mock('echarts/core', async importOriginal => {
  const actual = await importOriginal<typeof import('echarts/core')>();
  return { ...actual, init: vi.fn((el: HTMLElement, theme?: string | object | null) => actual.init(el, theme, { renderer: 'svg', width: 320, height: 240 })) };
});

/** Glyph width as a share of the font size, for each font generation. The renderer keeps a width per font string for good. */
const shares = new Map<number, number>();
/** Font generations in which only «AA» is narrower. */
const narrowed = new Set<number>();
/** Font generations in which only «AA» is a little wider, by less than its outline. */
const widened = new Set<number>();
const FALLBACK = 0.6;
const LOADED = 1.2;
echarts.setPlatformAPI({
  measureText: (text: string, font = '12px') => {
    const size = Number.parseFloat(/([\d.]+)px/.exec(font)?.[1] ?? '12');
    const generation = Number(/font-generation-(\d+)/.exec(font)?.[1] ?? 0);
    return { width: [...text].length * size * (text === 'AA' && narrowed.has(generation) ? 0.3 : text === 'AA' && widened.has(generation) ? 0.65 : shares.get(generation) ?? FALLBACK) };
  },
});

const STYLE = '[aria-label] { --text-caption: 12px; } [data-theme="redraw-test"] [aria-label] { --text-caption: 24px; }';
const originalFonts = Object.getOwnPropertyDescriptor(document, 'fonts');
const initialEnv = { ...echarts.env };
let faces: { status: string }[] = [];
let fonts: EventTarget;
beforeEach(async () => {
  faces = [];
  fonts = Object.assign(new EventTarget(), { status: 'loaded', ready: Promise.resolve(), forEach: (visit: (face: { status: string }) => void) => faces.forEach(visit) });
  Object.defineProperty(document, 'fonts', { configurable: true, value: fonts });
  // Every test starts in the fallback widths, under a font name the renderer has not measured in another width.
  const current = getChartFontGeneration();
  if (shares.get(current) !== LOADED && !narrowed.has(current) && !widened.has(current)) return;
  render(<EChartImpl option={{}} ariaLabel="reset" />);
  await loadFont(FALLBACK);
  cleanup();
});
afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute('data-theme');
  Object.assign(echarts.env, initialEnv);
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

const SERIES = { id: 'marks', type: 'scatter', selectedMode: 'multiple', select: { itemStyle: { color: '#123456' } }, data: [{ name: 'a', value: [10, 1] }, { name: 'b', value: [40, 5] }, { name: 'c', value: [70, 9] }] };
const option = (extra: object = {}): EChartsCoreOption => ({
  animation: false, grid: { left: 8, right: 8, top: 10, bottom: 10, containLabel: true },
  xAxis: { type: 'value', min: 0, max: 100 }, yAxis: { type: 'value', min: 0, max: 1000000 },
  dataZoom: [{ id: 'zoom', type: 'inside', xAxisIndex: 0, start: 0, end: 100 }], brush: { xAxisIndex: 0, throttleType: 'fixRate', throttleDelay: 0 },
  series: [SERIES], ...extra,
});
const media = (branch: Record<string, unknown>) => ({ media: [{ query: { minWidth: 1 }, option: branch }] });
type Chart = echarts.ECharts;
type Area = { panelId?: string; coordRange?: unknown; range?: unknown };
type Axis = { name?: string };
type Model = { getComponent: (key: string, index?: number) => { areas: Area[]; brushType?: unknown } & Axis | undefined };
const component = (chart: Chart, key: string, index = 0) => (chart as unknown as { getModel: () => Model }).getModel().getComponent(key, index);
const areas = (chart: Chart, index = 0) => component(chart, 'brush', index)?.areas;
const selectedMap = (chart: Chart, index = 0) => (chart.getOption().series as { selectedMap?: 'all' | Record<string, boolean> }[])[index]?.selectedMap;
const selected = (chart: Chart, index = 0) => Object.entries(selectedMap(chart, index) ?? {}).filter(([, on]) => on).map(([name]) => name);
const selectedColours = (chart: Chart) => chart.getDom().querySelectorAll('path[fill="#123456"]').length;
const gridTop = (chart: Chart) => (chart.getOption().grid as [{ top: number }])[0].top;

/** A chart component that builds its option again for each theme, as the SDK's own do. */
function Rebuilt({ option: base, ...props }: ComponentProps<typeof EChartImpl>) {
  const revision = useThemeRevision();
  return <EChartImpl {...props} option={{ ...base, title: { show: false, text: `${revision}` } }} />;
}
function mount(chartOption: EChartsCoreOption, { Component = EChartImpl, ...props }: Partial<ComponentProps<typeof EChartImpl>> & { Component?: typeof EChartImpl } = {}) {
  const tree = (next: EChartsCoreOption, visible: boolean) => <WorkspacePanelVisibleContext.Provider value={visible}><style>{STYLE}</style><Component option={next} ariaLabel="plot" {...props} /></WorkspacePanelVisibleContext.Provider>;
  const utils = render(tree(chartOption, true));
  const chart = echarts.getInstanceByDom(utils.container.querySelector<HTMLElement>('[role="img"]')!);
  assert(chart);
  /** Counts option applications, without the emptying call that prepares one. */
  const spy = vi.spyOn(chart, 'setOption');
  return {
    ...utils, chart,
    /** A new theme and, in the same commit, another option: what a chart component that builds its option for the theme does. */
    themeWith: async (next: EChartsCoreOption) => { await act(async () => { document.documentElement.setAttribute('data-theme', 'redraw-test'); utils.rerender(tree(next, true)); }); await settle(50); },
    draws: () => spy.mock.calls.filter(([, mode]) => !(mode as { silent?: boolean } | undefined)?.silent).length,
    show: (visible: boolean, next = chartOption) => utils.rerender(tree(next, visible)),
  };
}
const act1 = (chart: Chart, action: { type: string; [key: string]: unknown }) => act(() => { chart.dispatchAction(action); });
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

const select = (chart: Chart, dataIndex: number, seriesIndex = 0) => { act1(chart, { type: 'select', seriesIndex, dataIndex }); };
const [A, B, C] = SERIES.data as [object, object, object];
const series = (extra: object = {}) => ({ ...SERIES, ...extra });
/** Any drawing that ECharts rebuilds in full: `graphic` cannot be merged. */
const rebuilt = (extra: object = {}) => option({ graphic: [], ...extra });

describe('a selection goes only to the same mark (C1)', () => {
  it.each([
    ['a second item takes the name', [A, B, C, { name: 'b', value: [90, 5] }]],
    ['the item goes', [A, C]],
  ])('clears it when %s', async (_name, data) => {
    const { chart, themeWith } = mount(option());
    select(chart, 1);
    await themeWith(option({ series: [series({ data })] }));
    expect(selectedColours(chart)).toBe(0);
  });

  it('clears one of two items that shared the name', async () => {
    const { chart, themeWith } = mount(option({ series: [series({ data: [A, B, { name: 'b', value: [90, 5] }] })] }));
    select(chart, 1);
    await themeWith(option());
    expect(selectedColours(chart)).toBe(0);
  });

  it('does not take the id of an unnamed item for a name', async () => {
    const { chart, themeWith } = mount(option({ series: [series({ data: [{ id: 'new', value: [10, 1] }] })] }));
    select(chart, 0);
    expect(selected(chart)).toEqual(['new']);
    await themeWith(option({ series: [series({ data: [{ name: 'new', value: [20, 2] }] })] }));
    expect(selectedColours(chart)).toBe(0);
  });

  it.each([
    ['on the new side', [A, B, C], [A, B, C, { id: 'b', value: [90, 5] }]],
    ['on the old side', [A, B, C, { id: 'b', value: [90, 5] }], [A, B, C]],
  ])('clears it when an unnamed item has the name as its id %s', async (_name, before, after) => {
    const { chart, themeWith } = mount(rebuilt({ series: [series({ data: before })] }));
    select(chart, 1);
    expect(selected(chart)).toEqual(['b']);
    await themeWith(rebuilt({ series: [series({ data: after })] }));
    expect(selectedColours(chart)).toBe(0);
  });

  it('keeps a whole selected series only while each of its items is one that was selected', async () => {
    for (const [data, kept] of [[[A, B], 'all'], [[A, B, C], undefined]] as const) {
      const { chart, themeWith, unmount } = mount(option({ series: [series({ selectedMode: 'series', data: [A, B] })] }));
      select(chart, 0);
      expect(selectedMap(chart)).toBe('all');
      await themeWith(option({ series: [series({ selectedMode: 'series', data })] }));
      expect(selectedMap(chart)).toBe(kept);
      unmount();
      document.documentElement.removeAttribute('data-theme');
    }
  });

  it.each([
    ['goes', [series()]],
    ['changes its place', [series(), series({ id: 'other' })]],
    ['changes its own declaration', [series({ id: 'other', selectedMode: 'single' }), series()]],
  ])('keeps it when another series %s', async (_name, next) => {
    const { chart, themeWith } = mount(option({ series: [series({ id: 'other' }), series()] }));
    select(chart, 1, 1);
    await themeWith(option({ series: next }));
    expect(selected(chart, next.findIndex(({ id }) => id === 'marks'))).toEqual(['b']);
  });

  it('gives way to a new declaration of its own series, and keeps an item the person took out', async () => {
    const declared = (selectedMapOf: object) => option({ series: [series({ selectedMap: selectedMapOf })] });
    const { chart, themeWith } = mount(declared({ a: true }));
    act1(chart, { type: 'unselect', seriesIndex: 0, dataIndex: 0 });
    await changeTheme();
    expect(selected(chart)).toEqual([]);
    select(chart, 1);
    document.documentElement.removeAttribute('data-theme');
    await settle();
    await themeWith(declared({ c: true }));
    expect(selected(chart)).toEqual(['c']);
  });
});

describe('a brushed area goes only to the axes it was drawn on (C2)', () => {
  const brush = async (chart: Chart, area: object) => { act1(chart, { type: 'brush', areas: [area] }); await settle(); };
  const LINE = { brushType: 'lineX', xAxisIndex: 0, coordRange: [30, 50] };
  const grid = { left: 8, right: 8, top: 10, bottom: 10, containLabel: true };
  const axis = { type: 'value', min: 0, max: 100 };

  it.each([
    ['the grid is another one', { grid: { ...grid, id: 'replacement' } }],
    ['the axis is another one', { xAxis: { ...axis, id: 'other' } }],
    ['the axis measures something else', { xAxis: { type: 'category', data: ['a', 'b'] } }],
    ['the Brush works on another axis', { brush: { yAxisIndex: 0 } }],
    ['the Brush works without an axis', { brush: {} }],
  ])('clears it without a throw when %s', async (_name, next) => {
    const { chart, draws, themeWith } = mount(rebuilt({ grid: { ...grid, id: 'old' } }));
    await brush(chart, LINE);
    expect(areas(chart)).toMatchObject([{ panelId: 'grid--old' }]);
    await themeWith(rebuilt({ grid: { ...grid, id: 'old' }, ...next }));
    expect(draws()).toBe(1);
    expect(areas(chart)).toEqual([]);
  });

  it('keeps an area on its axes and an area in pixels, each in its own Brush', async () => {
    const { chart } = mount(rebuilt({ brush: [{ id: 'coord', xAxisIndex: 0 }, { id: 'pixel' }] }));
    act1(chart, { type: 'brush', brushId: 'coord', areas: [LINE] });
    act1(chart, { type: 'brush', brushId: 'pixel', areas: [{ brushType: 'rect', range: [[20, 30], [30, 50]] }] });
    await settle();
    await changeTheme();
    expect(areas(chart)).toMatchObject([{ coordRange: [30, 50] }]);
    expect(areas(chart, 1)).toMatchObject([{ range: [[20, 30], [30, 50]] }]);
  });

  it('keeps an area in pixels when its Brush gets an axis', async () => {
    const { chart, themeWith } = mount(rebuilt({ brush: { id: 'b' } }));
    await brush(chart, { brushType: 'rect', xAxisIndex: 0, range: [[20, 30], [30, 50]] });
    await themeWith(rebuilt({ brush: { id: 'b', xAxisIndex: 0 } }));
    expect(areas(chart)).toMatchObject([{ range: [[20, 30], [30, 50]] }]);
  });

  it('keeps an area when the Brush names the same axes in another order', async () => {
    const { chart, themeWith } = mount(rebuilt({ brush: { id: 'b', xAxisIndex: 0, yAxisIndex: 0 } }));
    await brush(chart, LINE);
    await themeWith(rebuilt({ brush: { id: 'b', yAxisIndex: 0, xAxisIndex: 0 } }));
    expect(areas(chart)).toMatchObject([{ coordRange: [30, 50] }]);
  });

  it('keeps an area when the Brush names the same axis in another way', async () => {
    const axes = { xAxis: { ...axis, id: 'x' }, yAxis: { type: 'value', id: 'y' } };
    const { chart, themeWith } = mount(option(axes));
    await brush(chart, LINE);
    await themeWith(option({ ...axes, brush: { xAxisId: 'x' } }));
    expect(areas(chart)).toMatchObject([{ coordRange: [30, 50] }]);
  });

  it('clears it when a second axis that the Brush works on is another one', async () => {
    const both = (id: string) => option({ xAxis: [{ ...axis, id: 'x' }, { ...axis, id }], brush: { xAxisIndex: 'all' } });
    const { chart, themeWith } = mount(both('second'));
    await brush(chart, LINE);
    expect(areas(chart)).toHaveLength(1);
    await themeWith(both('different'));
    expect(areas(chart)).toEqual([]);
  });

  it.each([
    ['clears', 'other names lie under it', ['gamma', 'alpha', 'beta'], []],
    ['keeps', 'only names outside it change', ['alpha', 'beta', 'delta', 'epsilon'], [{ coordRange: [0, 1] }]],
  ])('%s an area on names when %s', async (_verb, _name, names, kept) => {
    const named = (data: string[]) => option({ xAxis: { id: 'x', type: 'category', data }, series: [series({ data: [[0, 1], [1, 5], [2, 9]] })] });
    const { chart, themeWith } = mount(named(['alpha', 'beta', 'gamma']));
    await brush(chart, { ...LINE, coordRange: [0, 1] });
    expect(areas(chart)).toMatchObject([{ coordRange: [0, 1] }]);
    await themeWith(named(names));
    expect(areas(chart)).toMatchObject(kept);
    expect(areas(chart)).toHaveLength(kept.length);
  });

  it('clears it when the name the Brush looks for is gone from the axis', async () => {
    const named = (name: string) => rebuilt({ xAxis: { ...axis, id: 'x', name }, brush: { id: 'b', xAxisName: 'old' } });
    const { chart, themeWith } = mount(named('old'));
    await brush(chart, LINE);
    expect(areas(chart)).toMatchObject([{ coordRange: [30, 50] }]);
    await themeWith(named('new'));
    expect(areas(chart)).toEqual([]);
  });

  it.each([
    ['another grid', [0, 1]],
    ['another axis of the same grid', [0, 0]],
  ])('clears it without a throw when the name the Brush looks for moves to %s', async (_name, grids) => {
    const swapped = (swap: boolean) => rebuilt({
      grid: [{ id: 'g1', left: 8, right: 8, top: 10, height: 100 }, { id: 'g2', left: 8, right: 8, top: 125, height: 100 }].slice(0, Math.max(...grids) + 1),
      xAxis: grids.map((gridIndex, n) => ({ ...axis, id: `x${n}`, gridIndex, name: (n === 0) === swap ? 'other' : 'target' })),
      yAxis: [{ type: 'value', gridIndex: 0 }, { type: 'value', gridIndex: 1 }].slice(0, Math.max(...grids) + 1),
      series: grids.map((yAxisIndex, xAxisIndex) => series({ id: `s${xAxisIndex}`, xAxisIndex, yAxisIndex })),
      brush: { id: 'b', xAxisName: 'target' },
    });
    const { chart, themeWith } = mount(swapped(false));
    await brush(chart, LINE);
    expect(areas(chart)).toMatchObject([{ panelId: 'grid--g1', coordRange: [30, 50] }]);
    await themeWith(swapped(true));
    expect(areas(chart)).toEqual([]);
  });
});

const zoom = (chart: Chart) => (chart.getOption().dataZoom as [{ start: number; end: number }]).map(({ start, end }) => [start, end])[0];
/** One input as Edge sends it: the engine hears pointer events. */
const send = (chart: Chart, type: string, x: number, buttons = 1) => {
  act(() => { chart.getDom().querySelector('svg')!.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons, clientX: x, clientY: 100 }), { pointerType: 'mouse', pointerId: 1, isPrimary: true })); });
};

describe('a redraw takes a running drag from the engine (C3, C4)', () => {
  const brushCursor = { brushType: 'lineX', brushMode: 'single' } as const;
  beforeEach(() => { Object.assign(echarts.env, { pointerEventsSupported: true, touchEventsSupported: false }); });

  it.each([['keeps', option], ['rebuilds', rebuilt]] as const)('commits nothing at the release of a Brush whose component the engine otherwise %s', async (_name, shape) => {
    const { chart, draws } = mount(shape(), { brushCursor });
    const ranges = brushEnds(chart);
    send(chart, 'pointerdown', px(chart, 37));
    send(chart, 'pointermove', px(chart, 45));
    expect(areas(chart)).toHaveLength(1);
    await changeTheme();
    expect(draws(), 'at once').toBe(1);
    expect(areas(chart)).toEqual([]);
    send(chart, 'pointermove', px(chart, 53));
    send(chart, 'pointerup', px(chart, 53), 0);
    expect(ranges).toEqual([]);
    expect(areas(chart)).toEqual([]);
    for (const [type, at] of [['pointerdown', 60], ['pointermove', 66], ['pointerup', 72]] as const) send(chart, type, px(chart, at));
    expect(ranges, 'the next drag').toEqual([[60, 72]]);
  });

  it.each([['keeps', option], ['rebuilds', rebuilt]] as const)('leaves a pan at the range it had reached when the engine otherwise %s its zoom', async (_name, shape) => {
    const { chart, draws } = mount(shape());
    act1(chart, { type: 'dataZoom', start: 40, end: 60 });
    await settle();
    send(chart, 'pointerdown', 220);
    send(chart, 'pointermove', 210);
    await settle(120);
    const reached = zoom(chart);
    expect(reached).not.toEqual([40, 60]);
    let moves = 0;
    chart.on('datazoom', () => { moves += 1; });
    await changeTheme();
    expect(draws(), 'at once').toBe(1);
    send(chart, 'pointermove', 180);
    await settle(120);
    send(chart, 'pointerup', 180, 0);
    await settle(120);
    expect(zoom(chart)).toEqual(reached);
    expect(moves).toBe(0);
    send(chart, 'pointerdown', 220);
    send(chart, 'pointermove', 200);
    await settle(120);
    expect(zoom(chart), 'the next pan').not.toEqual(reached);
  });

  it.each([['keeps', option], ['rebuilds', rebuilt]] as const)('lets a pan step that was already timed arrive, and nothing later, when the engine otherwise %s its zoom', async (_name, shape) => {
    const throttled = shape({ dataZoom: [{ id: 'zoom', type: 'inside', xAxisIndex: 0, start: 30, end: 70, throttle: 200 }] });
    const pan = (chart: Chart) => {
      for (const [type, x] of [['mousedown', 200], ['mousemove', 190]] as const) pointer(chart, type, x);
      const first = zoom(chart);
      pointer(chart, 'mousemove', 170);
      expect(zoom(chart), 'the second step waits').toEqual(first);
      return first;
    };
    // Where the same pan ends that nothing cuts.
    const whole = mount(throttled);
    const first = pan(whole.chart);
    await settle(250);
    const reached = zoom(whole.chart);
    expect(reached).not.toEqual(first);
    whole.unmount();

    const { chart } = mount(throttled);
    pan(chart);
    await changeTheme();
    pointer(chart, 'mousemove', 120);
    await settle(250);
    pointer(chart, 'mouseup', 120);
    await settle(250);
    expect(zoom(chart)).toEqual(reached);
  });

  it.each([
    ['the release of another Brush in a connected chart', (first: Chart) => { pointer(first, 'mouseup', px(first, 35)); }],
    ['an action for another Brush', (first: Chart) => { act1(first, { type: 'brush', brushId: 'first', areas: [{ brushType: 'lineX', xAxisIndex: 0, coordRange: [20, 35] }] }); }],
  ])('takes an area still being drawn after %s', async (_name, finish) => {
    const [first, second] = ['first', 'second'].map(id => mount(option({ brush: { id, xAxisIndex: 0 } }), { brushCursor }).chart) as [Chart, Chart];
    echarts.connect([first, second].map(instance => { instance.group = 'two'; return instance; }));
    for (const [chart, from, to] of [[first, 20, 35], [second, 60, 80]] as const) {
      pointer(chart, 'mousedown', px(chart, from));
      pointer(chart, 'mousemove', px(chart, to));
      expect(areas(chart)).toHaveLength(1);
    }
    finish(first);
    await changeTheme();
    echarts.disconnect('two');
    expect(areas(first), 'the finished one').toHaveLength(1);
    expect(areas(second)).toEqual([]);
  });

  it('commits nothing when new data follows the theme before the release', async () => {
    const { chart, draws, show } = mount(option(), { brushCursor });
    const ranges = brushEnds(chart);
    const to = await startDrag(chart);
    await changeTheme();
    show(true, option({ series: [series({ data: [A, B] })] }));
    await settle();
    expect(draws()).toBe(2);
    pointer(chart, 'mouseup', to);
    expect(ranges).toEqual([]);
    expect(areas(chart)).toEqual([]);
  });

  it('keeps the finished areas of a Brush that has several, without the one still drawn', async () => {
    const { chart } = mount(option({ brush: { xAxisIndex: 0, brushMode: 'multiple' } }), { brushCursor: { brushType: 'lineX', brushMode: 'multiple' } as never });
    for (const [type, at] of [['mousedown', 10], ['mousemove', 20], ['mouseup', 20], ['mousedown', 60], ['mousemove', 70]] as const) pointer(chart, type, px(chart, at));
    expect(areas(chart)).toHaveLength(2);
    await changeTheme();
    expect(areas(chart)?.map(({ coordRange }) => (coordRange as number[]).map(Math.round))).toEqual([[10, 20]]);
  });

  it('gives an area that was being moved its place from before', async () => {
    const { chart } = mount(option(), { brushCursor });
    act1(chart, { type: 'brush', areas: [{ brushType: 'lineX', xAxisIndex: 0, coordRange: [30, 50] }] });
    await settle();
    for (const [type, at] of [['mousedown', 40], ['mousemove', 60]] as const) pointer(chart, type, px(chart, at));
    expect(areas(chart)).not.toMatchObject([{ coordRange: [30, 50] }]);
    await changeTheme();
    expect(areas(chart)).toMatchObject([{ coordRange: [30, 50] }]);
    const events: string[] = [];
    for (const name of ['brush', 'brushEnd', 'brushselected']) chart.on(name, () => { events.push(name); });
    for (const [type, at] of [['mousemove', 70], ['mouseup', 70]] as const) pointer(chart, type, px(chart, at));
    expect(events, 'the engine still holds the taken-away area').toEqual([]);
    expect(areas(chart)).toMatchObject([{ coordRange: [30, 50] }]);
  });

  it.each([['keeps', option], ['rebuilds', rebuilt]] as const)('leaves a Brush that an action armed ready, when the engine otherwise %s it', async (_name, shape) => {
    const { chart } = mount(shape());
    const ranges = brushEnds(chart);
    const to = await startDrag(chart);
    await changeTheme();
    pointer(chart, 'mouseup', to);
    expect(ranges).toEqual([]);
    for (const [type, at] of [['mousedown', 60], ['mousemove', 66], ['mouseup', 72]] as const) pointer(chart, type, px(chart, at));
    expect(ranges).toEqual([[60, 72]]);
  });

  it('takes the area being drawn from a connected chart too', async () => {
    const [one, other] = [mount(option(), { brushCursor }), mount(option(), { brushCursor })];
    echarts.connect([one.chart, other.chart].map(instance => { instance.group = 'drag'; return instance; }));
    const ranges = brushEnds(other.chart);
    const to = await startDrag(one.chart);
    expect(areas(other.chart)).toHaveLength(1);
    await changeTheme();
    pointer(one.chart, 'mouseup', to);
    await settle(50);
    echarts.disconnect('drag');
    expect(ranges).toEqual([]);
    expect([areas(one.chart), areas(other.chart)]).toEqual([[], []]);
  });

  it('keeps the areas when new data is drawn between the theme and the option built for it', async () => {
    /** Another shape for the new theme only, so its own redraw is a full one. */
    function Late({ option: base, ...props }: ComponentProps<typeof EChartImpl>) {
      const revision = useThemeRevision();
      const [first] = useState(revision);
      return <EChartImpl {...props} option={revision === first ? base : { ...base, graphic: [] }} />;
    }
    const { chart, draws, show } = mount(option(), { Component: Late });
    act1(chart, { type: 'brush', areas: [{ brushType: 'lineX', xAxisIndex: 0, coordRange: [30, 50] }] });
    await settle();
    document.documentElement.setAttribute('data-theme', 'redraw-test');
    show(true, option({ series: [series({ data: [A, B] })] }));
    expect(draws(), 'the data alone').toBe(1);
    await settle();
    expect(draws()).toBe(2);
    expect(areas(chart)).toMatchObject([{ coordRange: [30, 50] }]);
  });

  it('draws at once and ends the drag of a chart that keeps its marks', async () => {
    const { chart, draws } = mount(option({ dataZoom: [] }), { brushCursor, markContinuity: true });
    const ranges = brushEnds(chart);
    const to = await startDrag(chart);
    await act(async () => { document.documentElement.setAttribute('data-theme', 'redraw-test'); });
    expect(draws()).toBe(1);
    pointer(chart, 'mouseup', to);
    expect(ranges).toEqual([]);
  });

  it('keeps a zoom that a silent action set', async () => {
    const { chart } = mount(option({ dataZoom: [{ id: 'zoom', type: 'inside', xAxisIndex: 0 }] }));
    act(() => { chart.dispatchAction({ type: 'dataZoom', start: 20, end: 80 }, { silent: true }); });
    await changeTheme();
    expect(zoom(chart)).toEqual([20, 80]);
  });
});

describe('a drag goes on through a redraw that is not for a new theme or width', () => {
  const brushCursor = { brushType: 'lineX', brushMode: 'single' } as const;
  it.each([
    ['the same theme set again', async () => { await act(async () => { document.documentElement.setAttribute('data-theme', document.documentElement.getAttribute('data-theme')!); }); }, 0],
    ['a font of equal width', async () => { await loadFont(FALLBACK); }, 0],
    ['an option built again for a font of equal width', async (show: (next: EChartsCoreOption) => void) => { await loadFont(FALLBACK); show(option({ series: [series({ symbolSize: 11 })] })); }, 1],
    ['new data', async (show: (next: EChartsCoreOption) => void) => { show(option({ series: [series({ data: [A, B] })] })); }, 1],
  ] as const)('%s', async (_name, change, applied) => {
    document.documentElement.setAttribute('data-theme', 'before');
    const { chart, draws, show } = mount(option(), { brushCursor });
    const ranges = brushEnds(chart);
    const to = await startDrag(chart);
    await change(next => { show(true, next); });
    await settle();
    expect(draws()).toBe(applied);
    pointer(chart, 'mousemove', to);
    pointer(chart, 'mouseup', to);
    expect(ranges).toEqual([[37, 53]]);
  });
});

describe('the drag of a Frame', () => {
  const hold = new Set<number>();
  beforeEach(() => {
    hold.clear();
    vi.stubGlobal('PointerEvent', class extends MouseEvent {
      pointerId = 1; pointerType = 'mouse'; isPrimary = true;
    });
    Object.assign(echarts.env, { pointerEventsSupported: false, touchEventsSupported: false });
    Object.assign(Element.prototype, { setPointerCapture: (id: number) => { hold.add(id); }, releasePointerCapture: (id: number) => { hold.delete(id); }, hasPointerCapture: (id: number) => hold.has(id) });
    return () => {
      vi.unstubAllGlobals();
      for (const name of ['setPointerCapture', 'hasPointerCapture', 'releasePointerCapture']) Reflect.deleteProperty(Element.prototype, name);
    };
  });
  const CATEGORY = { xType: 'category', series: [{ id: 'a', name: 'A', unit: 's', color: 'chart-blue', kind: 'bar', points: [['A', 1], ['B', 2], ['C', 3]] }] } as const;

  const mountFrame = async (Frame: typeof AnalysisChartFrame = AnalysisChartFrame) => {
    const outputs: unknown[] = [];
    render(<I18nProvider><style>{STYLE}</style><Frame chartId="c" title="Chart" unit="s" {...CATEGORY as unknown as Pick<ComponentProps<typeof AnalysisChartFrame>, 'xType' | 'series'>}
      selectionActions={selection => { outputs.push(selection); return []; }} /></I18nProvider>);
    const image = await screen.findByRole('img', { name: /^Chart/ });
    const chart = await waitFor(() => { const instance = echarts.getInstanceByDom(image); assert(instance); expect(instance.getOption()?.series).toBeDefined(); return instance; });
    fireEvent.click(screen.getByRole('button', { name: '구간 선택' }));
    await settle(50);
    outputs.length = 0;
    const ranges: unknown[] = [];
    chart.on('brushEnd', event => { ranges.push(event); });
    const move = (step: 'down' | 'move' | 'up', x: number) => {
      const init = { bubbles: true, cancelable: true, button: 0, buttons: step === 'up' ? 0 : 1, clientX: x, clientY: 100 };
      const svg = chart.getDom().querySelector('svg')!;
      act(() => { svg.dispatchEvent(new PointerEvent(`pointer${step}`, init)); svg.dispatchEvent(new MouseEvent(`mouse${step}`, init)); });
    };
    move('down', 150);
    move('move', 220);
    expect(areas(chart)).toHaveLength(1);
    expect(hold.size).toBe(1);
    return { chart, ranges, move, analyses: () => outputs.filter(Boolean) };
  };

  it('ends with the redraw for a theme: its release confirms no range, and the next one does', async () => {
    const { ranges, move, analyses } = await mountFrame();
    await changeTheme();
    expect(hold.size, 'the Frame let the pointer go').toBe(0);
    expect(fireEvent.keyDown(window, { key: 'Escape' }), 'Escape is not taken for a drag').toBe(true);
    move('move', 240);
    move('up', 240);
    await settle(50);
    expect(ranges).toEqual([]);
    expect(analyses()).toEqual([]);
    move('down', 150);
    move('move', 240);
    move('up', 240);
    await settle(50);
    expect(ranges, 'the next drag').toHaveLength(1);
    expect(analyses().length, 'and its analysis').toBeGreaterThan(0);
  });

  /** Records each `brushselected` under the new theme, whatever it does to the chart. The theme follows the last move in the same task. */
  const lateEvents = (chart: Chart) => {
    const late: unknown[] = [];
    chart.on('brushselected', event => { if (document.documentElement.hasAttribute('data-theme')) late.push(event); });
    return late;
  };

  it('changes nothing with the `brushselected` that its last move had already timed when the theme cut it', async () => {
    type Marks = NonNullable<ComponentProps<typeof AnalysisChartFrame>['markSelection']>;
    let marks: Omit<Marks, 'onChange'> = { pointKeys: [chartPointKey({ seriesId: 'a', x: 'B' })], range: null };
    const callback = vi.fn<(name: string) => void>();
    const analyse = vi.fn<(input: unknown) => void>();
    function Host(props: ComponentProps<typeof AnalysisChartFrame>) {
      const [state, setState] = useState(marks);
      useEffect(() => { marks = state; }, [state]);
      return <AnalysisChartFrame {...props} nextAnalysis markSelection={{ ...state, onChange: patch => { callback('markSelection'); setState(current => ({ ...current, ...patch })); } }}
        onVisibleSeriesChange={() => { callback('onVisibleSeriesChange'); }} onPointClick={() => { callback('onPointClick'); }}
        pointActivation={{ on: 'dblclick', onActivate: () => { callback('pointActivation'); } }}
        selectionActions={selection => <button type="button" onClick={() => { analyse(selection); }}>analyse</button>} />;
    }
    const { chart, ranges, move } = await mountFrame(Host as typeof AnalysisChartFrame);
    move('up', 220);
    act1(chart, { type: 'dataZoom', start: 10, end: 90 });
    await settle(200);
    /** What the person has, with the input that the next analysis takes. */
    const state = () => {
      analyse.mockClear();
      fireEvent.click(screen.getByRole('button', { name: 'analyse' }));
      return { ...marks, zoom: zoom(chart), input: analyse.mock.calls };
    };
    const before = state();
    expect(before).toEqual({ pointKeys: [chartPointKey({ seriesId: 'a', x: 'B' })], range: { from: 'B', to: 'C' }, zoom: [10, 90], input: [[{ from: 'B', to: 'C' }]] });
    callback.mockClear();
    ranges.length = 0;
    const late = lateEvents(chart);

    move('down', 60);
    move('move', 150);
    expect(areas(chart)).toHaveLength(1);
    await changeTheme();
    expect(areas(chart)).toEqual([]);
    await waitFor(() => { expect(late, 'the late event').toHaveLength(1); });
    await settle(50);
    expect(state(), 'after the late event').toEqual(before);
    expect(areas(chart), 'after the late event').toEqual([]);
    move('up', 150);
    await settle(200);
    expect(state(), 'after the release').toEqual(before);
    expect(areas(chart)).toEqual([]);
    expect(ranges).toEqual([]);
    expect(late).toHaveLength(1);
    expect(callback.mock.calls).toEqual([]);
  });

  it('nor does it in a plain chart, which holds the selection of the engine', async () => {
    const { chart } = mount(option({ brush: { xAxisIndex: 0, throttleType: 'debounce', throttleDelay: 120 } }), { brushCursor: { brushType: 'lineX', brushMode: 'single' } });
    select(chart, 1);
    act1(chart, { type: 'dataZoom', start: 10, end: 90 });
    await settle(200);
    const late = lateEvents(chart);
    const events: string[] = [];
    for (const name of ['brushEnd', 'selectchanged', 'datazoom']) chart.on(name, () => { events.push(name); });
    const to = px(chart, 60);
    pointer(chart, 'mousedown', px(chart, 30));
    pointer(chart, 'mousemove', to);
    expect(areas(chart)).toHaveLength(1);
    await changeTheme();
    await waitFor(() => { expect(late, 'the late event').toHaveLength(1); });
    expect(areas(chart), 'after the late event').toEqual([]);
    pointer(chart, 'mouseup', to);
    await settle(200);
    expect(selected(chart)).toEqual(['b']);
    expect(zoom(chart)).toEqual([10, 90]);
    expect(areas(chart)).toEqual([]);
    expect(events).toEqual([]);
  });

  it('goes on through a font, for which the Frame only fits its names again', async () => {
    const { ranges, move } = await mountFrame();
    await loadFont();
    expect(hold.size).toBe(1);
    move('move', 240);
    move('up', 240);
    expect(ranges).toHaveLength(1);
    expect(hold.size).toBe(0);
  });
});

describe('the Brush of an AnalysisChart that a theme cut', () => {
  const point = (id: string, at: number) => ({ id, label: id, x: at, y: at });
  const cell = (x: string, value: number) => ({ x, y: 'Y', value });
  // The last two keep the others off the edges of the plot.
  const SCATTER: ChartSpec = { kind: 'scatter', xUnit: 's', xLabel: 'X', yLabel: 'Y', points: [point('a', 2), point('b', 5), point('c', 8), point('low', 0), point('high', 10)] };
  const HEATMAP: ChartSpec = { kind: 'heatmap', xLabels: ['a', 'b', 'c'], yLabels: ['Y'], cells: [cell('a', 1), cell('b', 2), cell('c', 3)] };

  it.each([
    ['scatter', SCATTER, [2, 2], [8, 8], ['scatter', 'row', 'c']],
    ['heat map', HEATMAP, [0, 0], [2, 0], ['c', 'Y']],
  ] as const)('gives none of its marks to a click or to the next Brush: %s', async (_name, spec, first, last, key) => {
    const onChange = vi.fn<(keys: readonly string[]) => void>();
    render(<I18nProvider><style>{STYLE}</style><AnalysisChart chartId="c" title="Chart" unit="s" spec={spec} markSelection={{ keys: [], onChange }} /></I18nProvider>);
    const image = await screen.findByRole('img', { name: 'Chart' });
    const chart = await waitFor(() => { const instance = echarts.getInstanceByDom(image); assert(instance); expect(instance.getOption()?.series).toBeDefined(); return instance; });
    fireEvent.click(screen.getByRole('button', { name: '구간 선택' }));
    await settle(50);
    /** One input at a distance in pixels from a mark. */
    const move = (type: 'mousedown' | 'mousemove' | 'mouseup', mark: readonly [number, number], [dx, dy]: readonly [number, number]) => {
      const [x, y] = chart.convertToPixel({ gridIndex: 0 }, [...mark]) as [number, number];
      // The chart takes the press on its way down, before the engine hears it.
      if (type === 'mousedown') fireEvent.pointerDown(image, { button: 0, clientX: x + dx, clientY: y + dy });
      pointer(chart, type, x + dx, y + dy);
    };
    const [from, to, beside] = [[-15, 15], [15, -15], [30, 0]] as const;
    const marks: unknown[] = [];
    chart.on('brushselected', event => { marks.push((event as unknown as { batch: { selected: { dataIndex: number[] }[] }[] }).batch[0]!.selected.flatMap(({ dataIndex }) => dataIndex)); });

    move('mousedown', first, from);
    move('mousemove', first, to);
    await settle(50);
    expect(marks.at(-1), 'the first Brush holds the first mark').toEqual([0]);
    await changeTheme();
    expect(areas(chart)).toEqual([]);
    move('mouseup', first, to);
    await settle(50);
    expect(onChange.mock.calls, 'the release of the cut Brush').toEqual([]);

    move('mousedown', first, beside);
    move('mouseup', first, beside);
    await settle(50);
    expect(onChange.mock.calls.flatMap(([keys]) => keys), 'the click').toEqual([]);
    onChange.mockClear();

    move('mousedown', last, from);
    move('mousemove', last, to);
    move('mouseup', last, to);
    await settle(50);
    expect(onChange.mock.calls, 'the second Brush, only with its own mark').toEqual([[[JSON.stringify(key)]]]);
  });
});

describe('a declared Brush cursor is armed again without a word (C5)', () => {
  const EVENTS = ['brushselected', 'selectchanged', 'datazoom', 'brush', 'brushEnd', 'globalcursortaken'];
  const cursor = { brushType: 'lineX', brushMode: 'single' } as const;
  it.each([
    ['at once', { throttleDelay: 0 }, cursor],
    ['late', { throttleType: 'debounce', throttleDelay: 40 }, cursor],
    ['late, for a silent cursor', { throttleType: 'debounce', throttleDelay: 40 }, { ...cursor, silent: true }],
  ])('with a Brush that reports %s, also to a connected chart', async (_name, throttle, brushCursor) => {
    const other = mount(rebuilt());
    const { chart } = mount(rebuilt({ brush: { xAxisIndex: 0, throttleType: 'fixRate', ...throttle } }), { brushCursor });
    act1(chart, { type: 'brush', areas: [{ brushType: 'lineX', xAxisIndex: 0, coordRange: [30, 50] }] });
    await settle(100);
    echarts.connect([chart, other.chart].map(instance => { instance.group = 'cursor'; return instance; }));
    const events: string[] = [];
    for (const name of EVENTS) for (const instance of [chart, other.chart]) instance.on(name, () => { events.push(name); });
    await changeTheme();
    await settle(100);
    echarts.disconnect('cursor');
    expect(events).toEqual([]);
    const ranges = brushEnds(chart);
    // Far from the area: for a finger, the engine also takes hold of what is near.
    for (const [type, at] of [['mousedown', 80], ['mousemove', 86], ['mouseup', 92]] as const) pointer(chart, type, px(chart, at));
    expect(ranges, 'the next drag brushes').toEqual([[80, 92]]);
  });
});

describe('an open tooltip closes without a word (C6)', () => {
  const EVENTS = ['showtip', 'hidetip', 'mousemove', 'mouseover', 'mouseout', 'updateAxisPointer'];
  const tooltip = (extra: object = {}) => ({ trigger: 'item', transitionDuration: 0, hideDelay: 0, formatter: (point: unknown) => { const { name, value } = [point].flat()[0] as { name: string; value: number[] }; return `tip ${name || value[0]}`; }, ...extra });
  const tip = (container: HTMLElement) => { const box = container.querySelector<HTMLElement>('[data-chart-tooltip] > div'); return box && box.style.visibility !== 'hidden' && box.style.display !== 'none' ? box.textContent || null : null; };
  const hover = async (chart: Chart, value: [number, number]) => {
    const [x, y] = chart.convertToPixel({ gridIndex: 0 }, value) as [number, number];
    pointer(chart, 'mousemove', x, y);
    await settle(70);
  };

  it.each([
    ['of a mark, in an engine that rebuilds it', rebuilt, {}],
    ['of a mark, in an engine that keeps it', option, { id: 'tip' }],
    ['of an axis', option, { id: 'tip', trigger: 'axis' }],
  ] as const)('%s, also for a connected chart, and opens with the next move', async (_name, shape, extra) => {
    const other = mount(shape({ tooltip: tooltip(extra), series: [series({ symbolSize: 40 })] }));
    const { chart, container } = mount(shape({ tooltip: tooltip(extra), series: [series({ symbolSize: 40 })] }));
    await hover(chart, [40, 5]);
    expect(tip(container)).toBe('tip b');
    echarts.connect([chart, other.chart].map(instance => { instance.group = 'tip'; return instance; }));
    const events: string[] = [];
    for (const name of EVENTS) for (const instance of [chart, other.chart]) instance.on(name, () => { events.push(name); });
    await changeTheme();
    await settle(150);
    echarts.disconnect('tip');
    expect(tip(container)).toBeNull();
    expect(events).toEqual([]);
    await hover(chart, [40, 5]);
    expect(tip(container)).toBe('tip b');
  });

  it.each([['stays for good', { alwaysShowContent: true }], ['hides late', { hideDelay: 1200 }]])('also one that %s, and the next one does so again', async (_name, extra) => {
    const { chart, container } = mount(option({ tooltip: tooltip({ id: 'tip', ...extra }), series: [series({ symbolSize: 40 })] }));
    await hover(chart, [40, 5]);
    expect(tip(container)).toBe('tip b');
    const events: string[] = [];
    for (const name of EVENTS) chart.on(name, () => { events.push(name); });
    await changeTheme();
    expect(tip(container)).toBeNull();
    expect(events).toEqual([]);
    await hover(chart, [40, 5]);
    expect(tip(container)).toBe('tip b');
    await hover(chart, [90, 900000]);
    expect(tip(container), 'after the pointer left').toBe('tip b');
  });

  it('when its mark goes', async () => {
    const { chart, container, themeWith } = mount(rebuilt({ tooltip: tooltip({ triggerOn: 'none' }) }));
    act1(chart, { type: 'showTip', seriesIndex: 0, dataIndex: 1 });
    await settle(50);
    expect(tip(container)).toBe('tip b');
    const events: string[] = [];
    chart.on('hidetip', () => { events.push('hidetip'); });
    await themeWith(rebuilt({ tooltip: tooltip({ triggerOn: 'none' }), series: [series({ data: [A, C] })] }));
    expect(tip(container)).toBeNull();
    expect(events).toEqual([]);
  });

  it('and stays closed after a silent action closed it', async () => {
    const { chart, container } = mount(rebuilt({ tooltip: tooltip({ triggerOn: 'none' }) }));
    act1(chart, { type: 'showTip', seriesIndex: 0, dataIndex: 1 });
    await settle();
    act(() => { chart.dispatchAction({ type: 'hideTip' }, { silent: true }); });
    await settle();
    expect(tip(container)).toBeNull();
    await changeTheme();
    await settle(50);
    expect(tip(container)).toBeNull();
  });
});

describe('the `media` of a chart (C7)', () => {
  it('takes the list with the empty places that the engine skips', async () => {
    const holes = { media: [null, undefined, { query: { minWidth: 1 } }, { query: { minWidth: 1 }, option: { grid: { top: 41 } } }] } as unknown as EChartsCoreOption;
    const { chart } = mount(option(holes));
    act1(chart, { type: 'dataZoom', start: 20, end: 80 });
    await changeTheme();
    expect(gridTop(chart)).toBe(41);
    expect(zoom(chart)).toEqual([20, 80]);
  });

  // The next three hold on the chart as it was before #3591 too.
  const BRANCHES = [['a grid', { grid: { top: 37 } }], ['a selection', { series: [{ id: 'marks', selectedMap: { a: true } }] }], ['a zoom', { dataZoom: [{ id: 'zoom', start: 10, end: 90 }] }]] as const;
  const drawn = (chart: Chart) => {
    const { xAxis, series: [marks], grid: [grid], dataZoom: [range] } = chart.getOption() as { xAxis: unknown[]; series: [{ selectedMap?: object }]; grid: [{ top: number }]; dataZoom: [{ start: number; end: number }] };
    return { axes: xAxis.length, selected: marks.selectedMap, top: grid.top, zoom: [range.start, range.end], marks: chart.getZr().storage.getDisplayList(true).length };
  };
  it.each(BRANCHES.flatMap(([name, branch]) => [[`${name}, no \`media\` of its own`, branch, {}], [`${name}, \`media\` of its own`, branch, { media: [{ query: { minWidth: 5000 }, option: { grid: { top: 5 } } }] }]] as const))('leaves a chart as it was when a font arrives and `onReady` added a branch with %s', async (_name, branch, own) => {
    const { chart, draws } = mount(option(own), { onReady: instance => { instance.setOption(media(branch)); } });
    act1(chart, { type: 'dataZoom', start: 20, end: 80 });
    act1(chart, { type: 'select', seriesIndex: 0, name: 'b' });
    const before = drawn(chart);
    await loadFont();
    expect(drawn(chart)).toEqual(before);
    expect(draws()).toBe(0);
  });

  it('leaves a chart as it was when a font arrives and `onReady` added a branch without a condition', async () => {
    const { chart, draws } = mount(option(), { onReady: instance => { instance.setOption({ media: [{ option: { grid: { top: 37 } } }] }); } });
    const before = drawn(chart);
    await loadFont();
    expect(drawn(chart)).toEqual(before);
    expect(draws()).toBe(0);
  });

  it('loses the axes and series of a chart to a branch added in `onReady` when the theme changes (#3672)', async () => {
    const { chart } = mount(option(), { onReady: instance => { instance.setOption(media({ grid: { top: 37 } })); } });
    await changeTheme();
    expect(chart.getOption()).toMatchObject({ xAxis: [], series: [], grid: [{ top: 37 }] });
  });

  it('keeps the same branch and the chart when the option declares it', async () => {
    const { chart } = mount(option(media({ grid: { top: 37 } })));
    act1(chart, { type: 'dataZoom', start: 20, end: 80 });
    const before = drawn(chart);
    await changeTheme();
    expect(drawn(chart)).toMatchObject({ axes: 1, top: 37, zoom: before.zoom });
  });

  it('confirms the accepted ordinary option gap with onReady media (#3672)', async () => {
    const { show, chart } = mount(option(), { onReady: instance => { instance.setOption(media({ grid: { top: 12 } })); } });
    expect(chart.getOption().xAxis).toHaveLength(1);
    show(true, option({ series: [series({ data: [A, B] })] }));
    await settle();
    expect(chart.getOption().xAxis).toEqual([]);
    expect(chart.getOption().series).toEqual([]);
  });
});

it('redraws when one of two parts of a label that were equally wide gets narrower (C8)', async () => {
  const label = { show: true, formatter: '{left|AA}{right|BB}', rich: { left: { color: '#ff0000' }, right: { color: '#0000ff' } } };
  const { draws } = mount(option({ series: [series({ label })] }));
  narrowed.add(getChartFontGeneration() + 1);
  await loadFont(FALLBACK);
  expect(draws()).toBe(1);
});

it('applies nothing when only the shorter line of a label gets narrower (C8)', async () => {
  const { draws } = mount(option({ series: [series({ label: { show: true, formatter: 'AA\nBBBB' } })] }));
  narrowed.add(getChartFontGeneration() + 1);
  await loadFont(FALLBACK);
  expect(draws()).toBe(0);
});

it('redraws when an outlined text grows by less than its outline (C8)', async () => {
  const label = { show: true, formatter: '{left|AA}', rich: { left: { color: '#ff0000', textBorderColor: '#000000', textBorderWidth: 6 } } };
  const { draws } = mount(option({ series: [series({ label })] }));
  widened.add(getChartFontGeneration() + 1);
  await loadFont(FALLBACK);
  expect(draws()).toBe(1);
});

it.each([['of the engine', {}], ['of the option', { textBorderColor: '#000000', textBorderWidth: 6 }]])('applies nothing for an outline %s when no width changed (C8)', async (_name, outline) => {
  const { chart, draws } = mount(option({ series: [series({ label: { show: true, position: 'inside', formatter: 'AA', ...outline } })] }));
  const text = chart.getZr().storage.getDisplayList().find(mark => (mark.style as { text?: string } | undefined)?.text === 'AA');
  expect((text?.style as { lineWidth?: number } | undefined)?.lineWidth).toBe('textBorderWidth' in outline ? 6 : 2);
  await loadFont(FALLBACK);
  expect(draws()).toBe(0);
});

it('measures a font that arrived while the chart was hidden before an image copy (C9)', async () => {
  const { chart, show, draws } = mount(option());
  const before = px(chart, 0);
  show(false);
  await loadFont();
  expect(draws()).toBe(0);
  act(() => { chart.getDataURL({ type: 'svg' }); });
  const copied = px(chart, 0);
  expect(copied).toBeGreaterThan(before);
  show(true);
  await settle();
  expect(px(chart, 0)).toBe(copied);
  expect(draws(), 'once for both').toBe(1);
});
