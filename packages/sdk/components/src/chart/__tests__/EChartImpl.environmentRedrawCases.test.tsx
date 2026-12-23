import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import * as echarts from 'echarts/core';
import { SVGRenderer } from 'echarts/renderers';
import type { EChartsCoreOption } from 'echarts/core';
import { afterEach, assert, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import { I18nProvider } from '@ap/kernel';
import { useThemeRevision } from '@ap/ui/theme';
import { AnalysisChartFrame } from '../AnalysisChartFrame';
import EChartImpl from '../EChartImpl';
import { getChartFontGeneration } from '../chartTextMeasure';
import { commitDockPanelGeometry, deferDockPanelReveal } from '../../dock/panelGeometry';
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
const FALLBACK = 0.6;
const LOADED = 1.2;
echarts.setPlatformAPI({
  measureText: (text: string, font = '12px') => {
    const size = Number.parseFloat(/([\d.]+)px/.exec(font)?.[1] ?? '12');
    const generation = Number(/font-generation-(\d+)/.exec(font)?.[1] ?? 0);
    return { width: [...text].length * size * (text === 'AA' && narrowed.has(generation) ? 0.3 : shares.get(generation) ?? FALLBACK) };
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
  if (shares.get(getChartFontGeneration()) !== LOADED) return;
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
function mount(chartOption: EChartsCoreOption, { Component = EChartImpl, ...props }: Partial<ComponentProps<typeof EChartImpl>> & { Component?: typeof EChartImpl | typeof Rebuilt } = {}) {
  const tree = (next: EChartsCoreOption, visible: boolean) => <WorkspacePanelVisibleContext.Provider value={visible}><style>{STYLE}</style><div data-dock-panel=""><Component option={next} ariaLabel="plot" {...props} /></div></WorkspacePanelVisibleContext.Provider>;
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
});

describe('a redraw that waits always gets its end (C3)', () => {
  type Press = { pointerId?: number; pointerType?: string; button?: number; buttons?: number; isPrimary?: boolean; target?: EventTarget };
  beforeEach(() => {
    vi.stubGlobal('PointerEvent', class extends MouseEvent {
      pointerId: number; pointerType: string; isPrimary: boolean;
      constructor(type: string, init: PointerEventInit = {}) { super(type, init); this.pointerId = init.pointerId ?? 0; this.pointerType = init.pointerType ?? ''; this.isPrimary = init.isPrimary ?? false; }
    });
    return () => { vi.unstubAllGlobals(); };
  });
  const engineHears = (input: 'mouse' | 'pointer' | 'touch') => { Object.assign(echarts.env, { pointerEventsSupported: input === 'pointer', touchEventsSupported: input === 'touch' }); };
  /** One input as the browser sends it. Only the chart's surface hears it from inside. */
  const send = (chart: Chart, type: string, x: number, { target, ...init }: Press = {}) => {
    const event = { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: 100, pointerId: 1, pointerType: 'mouse', isPrimary: true, ...init };
    const at = target ?? chart.getDom().querySelector('svg')!;
    act(() => {
      if (type.startsWith('touch')) at.dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), { touches: [], targetTouches: [{ clientX: x, clientY: 100 }], changedTouches: [{ clientX: x, clientY: 100 }] }));
      else at.dispatchEvent(type.startsWith('pointer') || type === 'lostpointercapture' ? new PointerEvent(type, event) : new MouseEvent(type, event));
    });
  };
  type Kind = 'Brush' | 'pan';
  const zoom = (chart: Chart) => (chart.getOption().dataZoom as [{ start: number; end: number }]).map(({ start, end }) => [start, end])[0];
  /** A press and a move that start a Brush drag or a pan, with a theme that waits for it. */
  const waiting = async (hears: 'mouse' | 'pointer' | 'touch', kind: Kind = 'Brush') => {
    const pointerType = hears === 'touch' ? 'touch' : 'mouse';
    engineHears(hears);
    const page = mount(rebuilt());
    const { chart } = page;
    if (kind === 'Brush') await arm(chart);
    else act1(chart, { type: 'dataZoom', start: 40, end: 60 });
    await settle();
    const ranges = brushEnds(chart);
    const [from, to] = kind === 'Brush' ? [px(chart, 37), px(chart, 45)] : [200, 170];
    const both = (step: 'down' | 'move' | 'up', x: number, press: Press = {}) => {
      send(chart, `pointer${step}`, x, { pointerType, buttons: step === 'up' ? 0 : 1, ...press });
      if (hears === 'mouse') send(chart, `mouse${step}`, x, { buttons: step === 'up' ? 0 : 1, ...press });
      if (hears === 'touch') send(chart, `touch${{ down: 'start', move: 'move', up: 'end' }[step]}`, x, press);
    };
    both('down', from);
    both('move', to);
    if (kind === 'pan') {
      await settle(120);
      expect(zoom(chart), 'the engine pans').not.toEqual([40, 60]);
    }
    await changeTheme();
    expect(page.draws()).toBe(0);
    return { ...page, ranges, both };
  };
  const drawnOnce = async (draws: () => number) => {
    await settle(50);
    expect(draws()).toBe(1);
    await settle(100);
    expect(draws(), 'never twice').toBe(1);
  };

  const KINDS = ['Brush', 'pan'] as const;
  it.each(KINDS.flatMap(kind => (['mouse', 'pointer'] as const).map(hears => [kind, hears] as const)))('redraws after a release of a %s outside the chart, in an engine that hears %s events', async (kind, hears) => {
    const { chart, draws, ranges, both } = await waiting(hears, kind);
    both('up', px(chart, 53), { target: document.body });
    // Without a layout in jsdom, the engine reads a point outside its element as the left edge.
    expect(ranges).toEqual(kind === 'Brush' ? [[0, 37]] : []);
    await drawnOnce(draws);
  });

  it.each(KINDS)('redraws after a release of a %s in the chart', async kind => {
    const { draws, both } = await waiting('mouse', kind);
    both('up', 180);
    await drawnOnce(draws);
  });

  it.each(KINDS.flatMap(kind => (['blur', 'pointermove'] as const).map(type => [kind, type] as const)))('redraws after a release of a %s outside the window, told by %s', async (kind, type) => {
    const { chart, draws } = await waiting('mouse', kind);
    if (type === 'blur') act(() => { window.dispatchEvent(new Event('blur')); });
    else send(chart, type, 180, { buttons: 0 });
    await drawnOnce(draws);
  });

  it.each(KINDS)('waits through Escape for the release of a %s, which a chart outside a Frame does not cancel', async kind => {
    const { chart, draws, both } = await waiting('mouse', kind);
    fireEvent.keyDown(chart.getDom(), { key: 'Escape' });
    await settle(50);
    expect(draws()).toBe(0);
    both('up', 180);
    await drawnOnce(draws);
  });

  it.each(KINDS)('redraws a chart hidden in a %s when it is shown again', async kind => {
    const { draws, show } = await waiting('mouse', kind);
    show(false);
    await settle(50);
    expect(draws()).toBe(0);
    show(true);
    await drawnOnce(draws);
  });

  it.each(KINDS)('redraws with the dock when a %s ends while the dock holds the chart', async kind => {
    const { container, draws, both } = await waiting('mouse', kind);
    const dock = container.querySelector('[data-dock-panel]')!;
    deferDockPanelReveal(dock, true);
    both('up', 180);
    await settle(50);
    expect(draws()).toBe(0);
    deferDockPanelReveal(dock, false);
    act(() => { commitDockPanelGeometry([dock]); });
    await drawnOnce(draws);
  });

  it.each(KINDS.flatMap(kind => (['closed', 'unmounted'] as const).map(end => [kind, end] as const)))('draws nothing after the chart of a %s is %s', async (kind, end) => {
    const { chart, draws, unmount } = await waiting('mouse', kind);
    if (end === 'closed') act(() => { chart.dispose(); });
    else unmount();
    act(() => { window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, pointerType: 'mouse' })); window.dispatchEvent(new MouseEvent('mouseup', { button: 0 })); });
    await settle(50);
    expect(chart.isDisposed()).toBe(true);
    expect(draws()).toBe(0);
  });

  it('waits for the pointer that began, not for another one', async () => {
    const { chart, draws, both } = await waiting('touch');
    both('down', 200, { pointerId: 2, isPrimary: false });
    both('up', 200, { pointerId: 2, isPrimary: false });
    await settle(50);
    expect(draws(), 'the first finger is still down').toBe(0);
    both('up', px(chart, 53));
    await drawnOnce(draws);
  });

  it('redraws after the button that began is up, whatever other button is still down', async () => {
    const { chart, draws, ranges } = await waiting('mouse');
    send(chart, 'pointermove', px(chart, 45), { button: 2, buttons: 3 });
    send(chart, 'mousedown', px(chart, 45), { button: 2, buttons: 3 });
    await settle(20);
    expect(draws()).toBe(0);
    send(chart, 'pointermove', px(chart, 53), { buttons: 2 });
    send(chart, 'mouseup', px(chart, 53), { buttons: 2 });
    expect(ranges).toHaveLength(1);
    await drawnOnce(draws);
  });

  it.each(KINDS.flatMap(kind => ['pointercancel', 'lostpointercapture'].map(type => [kind, type] as const)))('redraws a %s after %s of its pointer, and not of another one', async (kind, type) => {
    const { chart, draws } = await waiting('mouse', kind);
    send(chart, type, 0, { pointerId: 2 });
    await settle(20);
    expect(draws()).toBe(0);
    send(chart, type, 0);
    await drawnOnce(draws);
  });

  it.each(KINDS)('redraws a %s after `restore`, which ends the drag, while the pointer rests', async kind => {
    const { chart, draws, both } = await waiting('mouse', kind);
    const plot = px(chart, 0);
    act1(chart, { type: 'restore' });
    await settle(50);
    // One application of `restore` itself, and the waiting one.
    expect(draws()).toBe(2);
    expect(px(chart, 0)).not.toBe(plot);
    both('up', 200);
    await settle(50);
    expect(draws()).toBe(2);
  });

  it('redraws after Escape cancels the drag of a Frame, while the pointer rests', async () => {
    engineHears('mouse');
    // As in a browser, the capture ends with a word only at the next pointer event, which never comes.
    Object.assign(Element.prototype, { setPointerCapture() {}, releasePointerCapture() {}, hasPointerCapture: () => true });
    try {
      render(<I18nProvider><style>{STYLE}</style><AnalysisChartFrame chartId="c" title="Chart" unit="s" xType="category"
        series={[{ id: 'a', name: 'A', unit: 's', color: 'chart-blue', kind: 'bar', points: [['A', 1], ['B', 2], ['C', 3]] }]} /></I18nProvider>);
      const image = await screen.findByRole('img', { name: /^Chart/ });
      const chart = await waitFor(() => { const instance = echarts.getInstanceByDom(image); assert(instance); expect(instance.getOption()?.series).toBeDefined(); return instance; });
      fireEvent.click(screen.getByRole('button', { name: '구간 선택' }));
      await settle(50);
      const spy = vi.spyOn(chart, 'setOption');
      const draws = () => spy.mock.calls.filter(([, mode]) => !(mode as { silent?: boolean } | undefined)?.silent).length;
      for (const [kind, x] of [['down', 150], ['move', 220]] as const) { send(chart, `pointer${kind}`, x, { buttons: 1 }); send(chart, `mouse${kind}`, x, { buttons: 1 }); }
      await changeTheme();
      expect(draws()).toBe(0);
      fireEvent.keyDown(window, { key: 'Escape' });
      await drawnOnce(draws);
    } finally {
      for (const name of ['setPointerCapture', 'hasPointerCapture', 'releasePointerCapture']) Reflect.deleteProperty(Element.prototype, name);
    }
  });
});

describe('a second arrival leaves the waiting redraw waiting (C4)', () => {
  const equalFont = () => loadFont(FALLBACK);
  it.each([
    ['a theme, then a font of equal width', EChartImpl, [changeTheme, equalFont]],
    ['a theme, then a wider font, for an option built again', Rebuilt, [changeTheme, loadFont]],
    ['a theme, then a font of equal width, for an option built again', Rebuilt, [changeTheme, equalFont]],
    ['a font, then one with the old widths', EChartImpl, [loadFont, equalFont]],
    ['a font, a theme and a font', EChartImpl, [loadFont, changeTheme, equalFont]],
  ] as const)('%s', async (_name, Component, changes) => {
    const { chart, draws } = mount(rebuilt(), { Component });
    const ranges = brushEnds(chart);
    const to = await startDrag(chart);
    for (const change of changes) {
      await change();
      expect(draws()).toBe(0);
    }
    pointer(chart, 'mousemove', to);
    pointer(chart, 'mouseup', to);
    expect(ranges).toEqual([[37, 53]]);
    await settle(100);
    expect(draws()).toBe(1);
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

describe('an open tooltip stays on its mark or closes (C6)', () => {
  const EVENTS = ['showtip', 'hidetip', 'mousemove', 'mouseover', 'mouseout', 'updateAxisPointer'];
  const tooltip = (extra: object = {}) => ({ trigger: 'item', transitionDuration: 0, hideDelay: 0, formatter: (point: unknown) => { const { name, value } = [point].flat()[0] as { name: string; value: number[] }; return `tip ${name || value[0]}`; }, ...extra });
  const tip = (container: HTMLElement) => { const box = container.querySelector<HTMLElement>('[data-chart-tooltip] > div'); return box && box.style.visibility !== 'hidden' && box.style.display !== 'none' ? box.textContent || null : null; };
  const listen = (chart: Chart) => { const events: string[] = []; for (const name of EVENTS) chart.on(name, () => { events.push(name); }); return events; };
  const hover = async (chart: Chart, value: [number, number]) => {
    const [x, y] = chart.convertToPixel({ gridIndex: 0 }, value) as [number, number];
    pointer(chart, 'mousemove', x, y);
    await settle(70);
  };

  it.each([[10, 'rebuilds', rebuilt, {}], [120, 'rebuilds', rebuilt, {}], [10, 'keeps', option, { id: 'tip' }], [120, 'keeps', option, { id: 'tip' }]] as const)('keeps it on the hovered mark of %s px without an event when the engine %s its tooltip', async (symbolSize, _name, shape, id) => {
    const { chart, container } = mount(shape({ tooltip: tooltip(id), series: [series({ symbolSize })] }));
    await hover(chart, [10, 1]);
    expect(tip(container)).toBe('tip a');
    const events = listen(chart);
    await changeTheme();
    await settle(150);
    expect(tip(container)).toBe('tip a');
    expect(events).toEqual([]);
  });

  it('keeps it on the same value of an axis whose items have no name', async () => {
    const data = [[10, 1], [40, 5], [70, 9]];
    const line = { id: 'line', type: 'line' };
    const { chart, container, themeWith } = mount(rebuilt({ tooltip: tooltip({ trigger: 'axis' }), series: [{ ...line, data }] }));
    await hover(chart, [40, 5]);
    expect(tip(container)).toBe('tip 40');
    const events = listen(chart);
    await themeWith(rebuilt({ tooltip: tooltip({ trigger: 'axis' }), series: [{ ...line, data: [[5, 1], ...data] }] }));
    await settle(150);
    expect(tip(container)).toBe('tip 40');
    expect(events).toEqual([]);
  });

  it.each([
    ['goes', [A, C]],
    ['shares its name', [A, B, C, { name: 'b', value: [90, 5] }]],
  ])('closes it when its mark %s', async (_name, data) => {
    const { chart, container, themeWith } = mount(rebuilt({ tooltip: tooltip({ triggerOn: 'none' }) }));
    act1(chart, { type: 'showTip', seriesIndex: 0, dataIndex: 1 });
    await settle(50);
    expect(tip(container)).toBe('tip b');
    await themeWith(rebuilt({ tooltip: tooltip({ triggerOn: 'none' }), series: [series({ data })] }));
    await settle(150);
    expect(tip(container)).toBeNull();
  });

  it('closes it on a line or a point beside the data, whose number counts something else', async () => {
    const { chart, container } = mount(rebuilt({ tooltip: tooltip(), series: [series({ markLine: { symbol: 'none', lineStyle: { width: 20 }, data: [{ name: 'limit', xAxis: 55 }] } })] }));
    await hover(chart, [55, 500000]);
    expect(tip(container)).toMatch(/^tip limit/);
    await changeTheme();
    await settle(150);
    expect(tip(container)).toBeNull();
  });

  it('leaves it closed after the pointer left or a consumer hid it during the redraw', async () => {
    for (const leave of [(chart: Chart) => { chart.dispatchAction({ type: 'hideTip' }); }, (chart: Chart) => { setTimeout(() => { chart.getZr().handler.dispatch('mouseout', { zrX: -1, zrY: -1 }); }); }]) {
      const { chart, container, unmount } = mount(rebuilt({ tooltip: tooltip(), series: [series({ symbolSize: 120 })] }));
      await hover(chart, [10, 1]);
      expect(tip(container)).toBe('tip a');
      const once = () => { chart.off('rendered', once); leave(chart); };
      chart.on('rendered', once);
      await changeTheme();
      await settle(150);
      expect(tip(container)).toBeNull();
      unmount();
      document.documentElement.removeAttribute('data-theme');
    }
  });
});

describe('a `media` branch of a consumer comes through as the engine took it (C7)', () => {
  const add = (chartOption: EChartsCoreOption, entry: { query?: object; option: Record<string, unknown> }) => mount(chartOption, { onReady: instance => { instance.setOption({ media: [entry] }); } });

  it('ignores a branch the engine refused during its own pass', async () => {
    const { chart } = mount(option(), { onInit: instance => {
      const once = () => { instance.off('rendered', once); instance.setOption(media({ grid: { top: 37 } })); };
      instance.on('rendered', once);
    } });
    expect(gridTop(chart)).toBe(10);
    await changeTheme();
    expect(gridTop(chart)).toBe(10);
  });

  it('keeps the values of the call when the caller changes its object later', async () => {
    const branch = { grid: { top: 37 } };
    const { chart } = add(option(), { query: { minWidth: 1 }, option: branch });
    branch.grid.top = 70;
    await changeTheme();
    expect(gridTop(chart)).toBe(37);
  });

  it('keeps a branch with a condition when only a default is added, in the colours of the new theme', async () => {
    const branch = (name: string) => option(media({ grid: { top: 37 }, xAxis: { name } }));
    const { chart, themeWith } = add(branch('old'), { option: { grid: { top: 70 } } });
    expect(gridTop(chart)).toBe(37);
    await themeWith(branch('new'));
    expect(gridTop(chart)).toBe(37);
    expect(component(chart, 'xAxis')?.name).toBe('new');
    await act(async () => { document.documentElement.removeAttribute('data-theme'); });
    await themeWith(branch('newer'));
    expect(component(chart, 'xAxis')?.name, 'and of the one after').toBe('newer');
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
