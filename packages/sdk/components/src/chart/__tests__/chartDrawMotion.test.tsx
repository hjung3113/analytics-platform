import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import * as echarts from 'echarts/core';
import { SVGRenderer } from 'echarts/renderers';
import type { ECharts, SeriesModel } from 'echarts/core';
import type { LineSeriesOption } from 'echarts/charts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyMotionPreference } from '@ap/ui';
import { I18nProvider } from '@ap/kernel';
import { baseTextStyle, EChart } from '../EChart';
import EChartImpl from '../EChartImpl';
import { AnalysisChart } from '../AnalysisChart';
import { AnalysisChartFrame } from '../AnalysisChartFrame';
import { registerSankeySeries } from '../sankeySeries';

echarts.use([SVGRenderer]);
registerSankeySeries();

const WIDTH = 640;
const NARROW = 480;
const HEIGHT = 360;

// The real engine draws with SVG at a fixed size (jsdom has no canvas 2d context).
vi.mock('echarts/core', async importOriginal => {
  const actual = await importOriginal<typeof import('echarts/core')>();
  return {
    ...actual,
    init: vi.fn((el: HTMLElement | null, theme?: string | object | null) => actual.init(el, theme, { renderer: 'svg', width: WIDTH, height: HEIGHT })),
  };
});

const MARK_EXIT = 'leave 200'; // Outgoing line symbols still use the shared SymbolDraw fade.

/** Registered component models that draw nothing of their own, so no shape can show them. */
const UNDRAWN_COMPONENTS: string[] = [];

type SceneElement = ReturnType<ReturnType<ECharts['getZr']>['storage']['getRoots']>[number];
type SceneNode = SceneElement & { childrenRef?(): SceneElement[] };
type StateAnimator = SceneElement['animators'][number] & { __fromStateTransition?: string };

/** Every animation still running on the drawn scene, as sorted `<scope> <ms>` names. */
function motion(chart: ECharts): string[] {
  const zr = chart.getZr();
  const seen = new Set<SceneElement>();
  const names = new Set<string>();
  function visit(element: SceneNode | null | undefined) {
    if (!element || seen.has(element)) return;
    seen.add(element);
    for (const animator of element.animators as StateAnimator[]) {
      const scope = animator.__fromStateTransition ? `state:${animator.__fromStateTransition}` : animator.scope || 'unscoped';
      names.add(`${scope} ${animator.getLoop() ? 'loop' : animator.getMaxTime()}`);
    }
    for (const child of element.childrenRef?.() ?? []) visit(child);
    visit(element.getTextContent());
    visit(element.getTextGuideLine());
    visit(element.getClipPath());
  }
  for (const root of zr.storage.getRoots()) visit(root);
  // A clip outside the walked scene would leave the engine's queue running with nothing named.
  expect(zr.animation.isFinished()).toBe(names.size === 0);
  return [...names].sort();
}

const frame = () => act(async () => { await new Promise(requestAnimationFrame); });
/** Reduce finishes whatever still runs, so the next step starts from a settled chart. */
function settle(chart: ECharts) {
  act(() => applyMotionPreference('reduce'));
  chart.getZr().flush();
  act(() => applyMotionPreference('on'));
}

type Data = { names: string[]; values: number[]; more?: boolean };
const FIRST: Data = { names: ['a', 'b', 'c', 'd', 'e', 'f'], values: [5, 9, 4, 12, 7, 10] };
/** One step per kind of change a query or a page condition makes to a drawn chart. */
const CHANGES: [step: string, data: Data][] = [
  ['the same data again', FIRST],
  ['new values', { names: FIRST.names, values: [8, 3, 11, 6, 13, 2] }],
  ['a dropped mark', { names: FIRST.names.slice(0, 5), values: [8, 3, 11, 6, 13] }],
  ['another condition', { names: ['g', 'h', 'i', 'j', 'k', 'l'], values: [2, 6, 9, 3, 5, 14] }],
  ['an added series', { names: ['g', 'h', 'i', 'j', 'k', 'l'], values: [2, 6, 9, 3, 5, 14], more: true }],
  ['a removed series', { names: ['g', 'h', 'i', 'j', 'k', 'l'], values: [2, 6, 9, 3, 5, 14] }],
];

type Series = Record<string, unknown>;
type Option = Record<string, unknown>;
const items = (d: Data) => d.names.map((name, index) => ({ name, value: d.values[index] }));
const points = (d: Data) => d.names.map((name, index) => ({ name, value: [index * 3 + 1, d.values[index]] }));
const boxes = (d: Data) => d.values.map(value => [value, value + 2, value + 4, value + 6, value + 9]);
const flipped = (d: Data): Data => ({ ...d, values: [...d.values].reverse() });
const line = (d: Data, extra: Series = {}, id = 's'): Series => ({ id, name: id, type: 'line', data: items(d), ...extra });
const bar = (d: Data, extra: Series = {}, id = 's'): Series => ({ id, name: id, type: 'bar', data: items(d), ...extra });
/** A second series appears with `more`, so a step can add and remove one. */
const withMore = (d: Data, first: Series, second: Series): Series[] => (d.more ? [first, second] : [first]);
/** `dataZoom: []` is the mergeable shape the SDK builders declare; without the key every draw is a full rebuild. */
const category = (d: Data, series: Series[], more: Option = {}): Option => ({
  xAxis: { id: 'x', type: 'category', data: d.names }, yAxis: { id: 'y', type: 'value' }, dataZoom: [], ...more, series,
});
const numeric = (series: Series[], more: Option = {}): Option => ({
  xAxis: { id: 'x', type: 'value' }, yAxis: { id: 'y', type: 'value' }, dataZoom: [], ...more, series,
});
const marks = (d: Data) => ({
  markLine: { data: [{ yAxis: d.values[0], name: 'reference' }, { type: 'average', name: 'average' }], label: { show: true } },
  markArea: { silent: true, data: [[{ yAxis: 1 }, { yAxis: d.values[1] }]] },
});
function rectangle(_params: unknown, api: { value(dimension: number): number; coord(point: number[]): number[] }) {
  const [x = 0, y = 0] = api.coord([api.value(0), api.value(1)]);
  const [, base = 0] = api.coord([api.value(0), 0]);
  return { type: 'rect', shape: { x: x - 8, y, width: 16, height: base - y }, style: { fill: 'gray' } };
}

/** `leftovers` lists the engine-fixed effects this shape may show on any draw; an empty list means the scene never moves. */
type Shape = { name: string; option: (d: Data) => Option; leftovers: string[] };
const lineLeftovers = [MARK_EXIT];
const SHAPES: Shape[] = [
  { name: 'line', leftovers: lineLeftovers, option: d => category(d, withMore(d, line(d), line(flipped(d), {}, 't'))) },
  { name: 'line with value labels', leftovers: lineLeftovers, option: d => category(d, withMore(d, line(d, { label: { show: true } }), line(flipped(d), { label: { show: true } }, 't'))) },
  { name: 'line without symbols', leftovers: [], option: d => category(d, withMore(d, line(d, { showSymbol: false }), line(flipped(d), { showSymbol: false }, 't'))) },
  { name: 'stacked step area lines', leftovers: lineLeftovers, option: d => category(d, [line(d, { stack: 'k', step: 'end', areaStyle: {} }), line(flipped(d), { stack: 'k', smooth: true, areaStyle: {} }, 't'), ...(d.more ? [line(d, { stack: 'k' }, 'u')] : [])]) },
  { name: 'line with an end label and marks', leftovers: lineLeftovers, option: d => category(d, withMore(d, line(d, { endLabel: { show: true }, ...marks(d) }), line(flipped(d), {}, 't'))) },
  { name: 'line on a time axis', leftovers: lineLeftovers, option: d => ({ xAxis: { id: 'x', type: 'time' }, yAxis: { id: 'y' }, dataZoom: [], series: withMore(d, { id: 's', type: 'line', data: d.values.map((value, day) => [Date.UTC(2026, 0, 1 + day), value]) }, { id: 't', type: 'line', data: d.values.map((value, day) => [Date.UTC(2026, 0, 1 + day), value + 2]) }) }) },
  { name: 'bar', leftovers: [], option: d => category(d, withMore(d, bar(d), bar(flipped(d), {}, 't'))) },
  { name: 'stacked horizontal bars with labels', leftovers: [], option: d => ({
    yAxis: { id: 'x', type: 'category', data: d.names }, xAxis: { id: 'y', type: 'value' }, dataZoom: [],
    series: [bar(d, { stack: 'k', showBackground: true, label: { show: true } }), bar(flipped(d), { stack: 'k', label: { show: true }, labelLayout: { hideOverlap: true } }, 't'), ...(d.more ? [bar(d, { stack: 'k' }, 'u')] : [])],
  }) },
  { name: 'bar with marks', leftovers: [], option: d => category(d, withMore(d, bar(d, marks(d)), line(flipped(d), { showSymbol: false }, 't'))) },
  { name: 'bar with a declared selection', leftovers: [], option: d => category(d, [bar(d, { selectedMode: 'multiple', data: items(d).map((entry, index) => ({ ...entry, selected: index % 2 === 0 })) })]) },
  { name: 'bar and line on two value axes', leftovers: lineLeftovers, option: d => ({ xAxis: { id: 'x', type: 'category', data: d.names }, yAxis: [{ id: 'y' }, { id: 'y2' }], dataZoom: [], series: [bar(d), line(flipped(d), { yAxisIndex: 1 }, 't'), ...(d.more ? [bar(d, {}, 'u')] : [])] }) },
  { name: 'scatter with labels and marks', leftovers: [], option: d => numeric(withMore(d, { id: 's', type: 'scatter', label: { show: true, formatter: '{b}' }, data: points(d), ...marks(d) }, { id: 't', type: 'scatter', data: points(flipped(d)) })) },
  { name: 'pie with labels', leftovers: [], option: d => ({ series: withMore(d, { id: 's', type: 'pie', radius: '60%', center: ['30%', '50%'], data: items(d) }, { id: 't', type: 'pie', radius: '40%', center: ['75%', '50%'], data: items(flipped(d)) }) }) },
  { name: 'donut without labels', leftovers: [], option: d => ({ series: [{ id: 's', type: 'pie', radius: ['55%', '80%'], selectedMode: false, emphasis: { focus: 'none', scale: false }, label: { show: false }, data: items(d) }] }) },
  { name: 'boxplot with outliers', leftovers: [], option: d => category(d, [{ id: 's', type: 'boxplot', data: boxes(d) }, { id: 't', type: 'scatter', data: d.values.map((value, index) => [index, value + 12]) }, ...(d.more ? [{ id: 'u', type: 'boxplot', data: boxes(flipped(d)) }] : [])]) },
  { name: 'custom', leftovers: [], option: d => numeric(withMore(d, { id: 's', type: 'custom', renderItem: rectangle, data: d.values.map((value, index) => [index, value]) }, { id: 't', type: 'custom', renderItem: rectangle, data: d.values.map((value, index) => [index + 0.4, value]) })) },
  { name: 'sankey as SankeyChart declares it', leftovers: [], option: d => ({ series: [{
    id: 's', type: 'sankey', animation: false, layoutIterations: 0, nodeGap: 0, draggable: false, emphasis: { disabled: true }, label: { show: true },
    data: [{ name: 'in' }, ...d.names.map(name => ({ name }))], links: d.names.map((name, index) => ({ source: 'in', target: name, value: d.values[index] })),
  }] }) },
  { name: 'bar with graphic elements', leftovers: [], option: d => category(d, [bar(d)], { graphic: [
    { id: 'box', type: 'rect', x: d.values[0]! * 10, y: 10, shape: { width: 20, height: 6 } },
    { id: 'note', type: 'text', x: 20, y: d.values[1]! * 5, style: { text: `n=${d.values[0]}` } },
  ] }) },
  // A chart with zoom components is never reused (`applyOption`), so no mark is left to exit.
  { name: 'bar with zoom, Brush, toolbox and an axis tooltip', leftovers: [], option: d => ({
    ...category(d, withMore(d, bar(d), line(flipped(d), {}, 't'))),
    dataZoom: [{ id: 'inside', type: 'inside', start: 0, end: 100 }, { id: 'slider', type: 'slider', start: 0, end: 100 }],
    brush: { xAxisIndex: 0 }, toolbox: { feature: { brush: { type: ['lineX', 'clear'] } } }, tooltip: { trigger: 'axis', axisPointer: { type: 'cross' } },
  }) },
  { name: 'bar, line, pie and boxplot inside baseOption', leftovers: lineLeftovers, option: d => ({ baseOption: category(d, [
    bar(d), line(flipped(d), marks(d), 't'), { id: 'p', type: 'pie', radius: '20%', center: ['85%', '20%'], data: items(d) }, { id: 'b', type: 'boxplot', data: boxes(d) },
  ]) }) },
  { name: 'bar and line with a media branch', leftovers: lineLeftovers, option: d => ({
    ...category(d, [bar(d), line(flipped(d), {}, 't')]),
    media: [{ query: { maxWidth: WIDTH }, option: { grid: { left: 60 }, series: [{ id: 's', barWidth: 8 }] } }],
  }) },
  { name: 'bar and line without a zoom declaration', leftovers: [], option: d => ({ xAxis: { type: 'category', data: d.names }, yAxis: {}, series: withMore(d, { type: 'bar', data: d.values }, { type: 'line', data: [...d.values].reverse() }) }) },
];

describe('chart draw motion under motion On (#4044)', () => {
  beforeEach(() => {
    // Let real animation frames apply lazy options without letting the engine age clips on a busy host.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      measureText: (value: string) => ({ width: String(value).length * 7 }),
    } as CanvasRenderingContext2D);
    act(() => applyMotionPreference('on'));
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.documentElement.removeAttribute('data-motion');
    document.documentElement.removeAttribute('data-theme');
  });

  let drawn = 0;
  function draw(option: Option, { markContinuity = false } = {}) {
    const label = `draw motion ${++drawn}`;
    const tree = (next: Option) => <EChartImpl option={next} ariaLabel={label} markContinuity={markContinuity} />;
    const view = render(tree(option));
    const chart = echarts.getInstanceByDom(view.getByRole('img', { name: label }))!;
    chart.getZr().flush();
    return { chart, redraw: (next: Option) => view.rerender(tree(next)), unmount: view.unmount };
  }
  /** The motion one draw leaves running. A reused chart applies its option on the next frame. */
  async function after(chart: ECharts, step: () => void) {
    settle(chart);
    step();
    chart.getZr().flush();
    await frame();
    return motion(chart);
  }

  async function mountRaw(option: Option) {
    let ready: ECharts | undefined;
    const onReady = (chart: ECharts) => { ready = chart; };
    const tree = (next: Option) => (
      <I18nProvider><EChart option={next} ariaLabel="raw chart" onReady={onReady} /></I18nProvider>
    );
    const view = render(tree(option));
    await waitFor(() => expect(ready).toBeDefined());
    return { chart: ready!, redraw: (next: Option) => view.rerender(tree(next)) };
  }

  const EXIT_DURATION = 250;
  const SHORT_EXIT = 80;
  const RETURN_EARLY = 40;
  const RETURN_LATE = 100;
  const EXIT_FILL = '#12805c';
  const RETURNED_FILL = '#962eae';
  const mergeModes = ['byName', 'byIndex'] as const;
  const mark = (name: string, x: number, fill: string, duration = EXIT_DURATION) => ({
    type: 'rect', name, shape: { x, y: 10, width: 10, height: 10 },
    style: { fill, opacity: 1, leaveTo: { opacity: 0.4 } },
    emphasis: { style: { opacity: 0.9 } },
    updateAnimation: { duration, easing: 'linear' },
  });

  type ExitRenderItem = (_: unknown, api: { getWidth(): number; value(index: number): number }) => Option;
  type ExitDataItem = number | { id: string | number; value: number };

  function drawCustom(renderItem: ExitRenderItem, data: ExitDataItem[] = [1]) {
    const { chart } = draw({
      dataZoom: [], animation: true, animationDuration: 0, stateAnimation: { duration: RETURN_LATE },
      series: [{ id: 'custom-exit', type: 'custom', coordinateSystem: 'none', renderItem, data }],
    }, { markContinuity: true });
    const zr = chart.getZr();
    zr.animation.stop();
    return {
      chart,
      resize: (width: number) => chart.resize({ width, height: HEIGHT }),
      advance: (ms: number) => {
        zr.animation.update();
        vi.setSystemTime(Date.now() + ms);
        zr.animation.update();
      },
      marks: (fill: string) => new DOMParser().parseFromString(chart.renderToSVGString(), 'image/svg+xml')
        .querySelectorAll(`[fill="${fill}"]`),
    };
  }

  function drawChildren(merge: typeof mergeModes[number], { sparse = false, replace = false } = {}) {
    const stay = { type: 'rect', name: 'stay', shape: { x: 10, y: 10, width: 10, height: 10 }, style: { fill: '#253ab8' } };
    const exit = mark('exit', 85, EXIT_FILL);
    const fast = mark('fast', 35, '#b64931', SHORT_EXIT);
    const returned = replace
      ? { type: 'circle', name: 'exit', shape: { cx: 103, cy: 15, r: 5 }, style: { fill: RETURNED_FILL } }
      : { type: 'rect', name: 'exit', shape: { x: 98, y: 10, width: 10, height: 10 }, style: { fill: RETURNED_FILL } };
    return drawCustom((_: unknown, api: { getWidth(): number }) => {
      const width = api.getWidth();
      const children = width === WIDTH ? (sparse ? [stay, fast, exit] : [stay, exit])
        : width > WIDTH ? (sparse ? [stay, null, returned] : [stay, returned]) : [stay];
      return { type: 'group', $mergeChildren: merge, children };
    });
  }

  function expectReturned(marks: ReturnType<typeof drawCustom>['marks'], { replace = false } = {}) {
    expect(marks(EXIT_FILL)).toHaveLength(0);
    const live = marks(RETURNED_FILL);
    expect(live).toHaveLength(1);
    const element = live[0]!;
    expect(Number(element.getAttribute('fill-opacity') ?? 1)).toBe(1);
    if (replace) expect(element.getAttribute('cx')).toBe('103');
    else expect(element.getAttribute('d')).toMatch(/^M98 /);
  }

  it('removes a custom data item after its leave animation', () => {
    const { chart, advance, marks } = drawCustom((_: unknown, api: { value(index: number): number }) =>
      mark('item', api.value(0) * 20, api.value(0) === 2 ? EXIT_FILL : RETURNED_FILL), [1, 2]);
    expect(() => chart.setOption({ series: [{ id: 'custom-exit', data: [1] }] })).not.toThrow();
    advance(RETURN_LATE);
    expect(marks(EXIT_FILL)).toHaveLength(1);
    expect(marks(EXIT_FILL)[0]?.getAttribute('fill-opacity')).toMatch(/^0\./);
    advance(EXIT_DURATION);
    expect(marks(EXIT_FILL)).toHaveLength(0);
    expect(marks(RETURNED_FILL)).toHaveLength(1);
  });

  it.each(mergeModes)('removes a custom group child after its leave animation (%s)', merge => {
    const { resize, advance, marks } = drawChildren(merge);
    expect(() => resize(NARROW)).not.toThrow();
    advance(RETURN_LATE);
    expect(marks(EXIT_FILL)).toHaveLength(1);
    expect(marks(EXIT_FILL)[0]?.getAttribute('fill-opacity')).toMatch(/^0\./);
    advance(EXIT_DURATION);
    expect(marks(EXIT_FILL)).toHaveLength(0);
  });

  it.each(mergeModes.flatMap(merge => [{ merge, replace: false }, { merge, replace: true }]))(
    'keeps returned custom children after their previous exit ($merge, replace=$replace)', ({ merge, replace }) => {
      const { resize, advance, marks } = drawChildren(merge, { replace });
      resize(NARROW);
      advance(RETURN_LATE);
      expect(marks(EXIT_FILL)).toHaveLength(1);
      resize(WIDTH + 1);
      expectReturned(marks, { replace });
      advance(EXIT_DURATION);
      expectReturned(marks, { replace });
    },
  );

  it.each(mergeModes.flatMap(merge => (['highlight', 'export'] as const).map(action => ({ merge, action }))))(
    'removes outgoing custom children after highlight or export ($merge, $action)', async ({ merge, action }) => {
      const { chart, resize, advance, marks } = drawChildren(merge);
      resize(NARROW);
      advance(RETURN_LATE);
      if (action === 'highlight') {
        chart.dispatchAction({ type: 'highlight', seriesIndex: 0, dataIndex: 0 });
        advance(0);
      } else {
        expect(chart.getDataURL()).toMatch(/^data:image\/svg\+xml/);
      }
      resize(NARROW + 1);
      advance(EXIT_DURATION);
      await Promise.resolve();
      expect(marks(EXIT_FILL)).toHaveLength(0);
      expect(chart.getZr().storage.getDisplayList(true, true).some(element => element.name === 'exit')).toBe(false);
      resize(WIDTH + 1);
      expectReturned(marks);
    },
  );

  it.each(mergeModes)('keeps a child returned immediately after SVG export (%s)', merge => {
    const { chart, resize, advance, marks } = drawChildren(merge);
    resize(NARROW);
    advance(RETURN_LATE);
    expect(chart.getDataURL()).toMatch(/^data:image\/svg\+xml/);
    resize(WIDTH + 1);
    expectReturned(marks);
    advance(EXIT_DURATION);
    expectReturned(marks);
  });

  it.each([RETURN_EARLY, RETURN_LATE])('keeps sparse indexed children aligned through exit, return and resize (%dms)', returnAt => {
    const { chart, resize, advance, marks } = drawChildren('byIndex', { sparse: true });
    resize(NARROW);
    advance(returnAt);
    resize(WIDTH + 1);
    expectReturned(marks);
    expect(marks('#b64931')).toHaveLength(0);
    expect(chart.getZr().storage.getDisplayList(true, true).filter(element => element.name === 'exit')).toHaveLength(1);
    advance(EXIT_DURATION);
    expectReturned(marks);
    expect(() => resize(WIDTH + 2)).not.toThrow();
    expectReturned(marks);
    expect(marks('#b64931')).toHaveLength(0);
    expect(marks('#253ab8')).toHaveLength(1);
  });

  const partialMergeModes = [...mergeModes, undefined] as const;
  const PARTIAL_WIDTH = WIDTH + 1;
  const RETURN_WIDTH = WIDTH + 2;
  const PARTIAL_X = 30;
  const RETURN_X = 50;
  const LEAVE_WIDTH = 4;
  const LATEST_OPACITY = 0.1;

  it.each(partialMergeModes)('retains geometry and fill on a typeless custom return after a typed partial update (%s)', merge => {
    const stay = { type: 'rect', name: 'stay', shape: { x: 10, y: 10, width: 10, height: 10 } };
    const { resize, advance, marks } = drawCustom((_, api) => {
      const width = api.getWidth();
      const children: Option[] = [stay];
      if (width === WIDTH) children.push(mark('exit', 0, EXIT_FILL));
      if (width === PARTIAL_WIDTH) children.push({
        type: 'rect', name: 'exit', x: PARTIAL_X, shape: { leaveTo: { width: LEAVE_WIDTH } },
        updateAnimation: { duration: EXIT_DURATION, easing: 'linear' },
      });
      if (width === RETURN_WIDTH) children.push({ name: 'exit', x: RETURN_X, transition: [] });
      return { type: 'group', $mergeChildren: merge, children };
    });
    const expectLive = (x: number) => {
      const live = marks(EXIT_FILL);
      expect(live).toHaveLength(1);
      expect(live[0]?.getAttribute('transform')).toBe(`translate(${x} 0)`);
      expect(live[0]?.getAttribute('d')).toBe('M0 10l10 0l0 10l-10 0Z');
      expect(Number(live[0]?.getAttribute('fill-opacity') ?? 1)).toBe(1);
    };
    resize(PARTIAL_WIDTH);
    advance(EXIT_DURATION);
    expectLive(PARTIAL_X);
    resize(NARROW);
    advance(RETURN_EARLY);
    expect(marks(EXIT_FILL)[0]?.getAttribute('fill-opacity')).toMatch(/^0\./);
    resize(RETURN_WIDTH);
    expectLive(RETURN_X);
    advance(EXIT_DURATION + 1);
    expectLive(RETURN_X);
  });

  it.each(partialMergeModes)('uses the latest leave target and duration after a partial custom update (%s)', merge => {
    const stay = { type: 'rect', name: 'stay', shape: { x: 10, y: 10, width: 10, height: 10 } };
    const { resize, advance, marks } = drawCustom((_, api) => {
      const width = api.getWidth();
      const children: Option[] = [stay];
      if (width === WIDTH) children.push(mark('exit', 0, EXIT_FILL));
      if (width === PARTIAL_WIDTH) children.push({
        type: 'rect', name: 'exit', style: { fill: RETURNED_FILL, opacity: 1, leaveTo: { opacity: LATEST_OPACITY } },
        shape: { leaveTo: { width: LEAVE_WIDTH } }, updateAnimation: { duration: SHORT_EXIT, easing: 'linear' },
      });
      if (width === RETURN_WIDTH) children.push({ name: 'exit', x: RETURN_X, transition: [] });
      return { type: 'group', $mergeChildren: merge, children };
    });
    resize(PARTIAL_WIDTH);
    resize(RETURN_WIDTH);
    resize(NARROW);
    advance(RETURN_EARLY);
    expect(marks(EXIT_FILL)).toHaveLength(0);
    expect(marks(RETURNED_FILL)).toHaveLength(1);
    const halfway = marks(RETURNED_FILL)[0]!;
    expect(halfway.getAttribute('transform')).toBe(`translate(${RETURN_X} 0)`);
    expect(Number(halfway.getAttribute('fill-opacity'))).toBeCloseTo((1 + LATEST_OPACITY) / 2);
    expect(halfway.getAttribute('d')).toBe('M0 10l7 0l0 10l-7 0Z');
    advance(SHORT_EXIT - RETURN_EARLY + 1);
    expect(marks(RETURNED_FILL)).toHaveLength(0);
  });

  it.each(partialMergeModes)('keeps a new exit when an older export abort settles after a typeless return (%s)', async merge => {
    const stay = { type: 'rect', name: 'stay', shape: { x: 10, y: 10, width: 10, height: 10 } };
    const { chart, resize, advance, marks } = drawCustom((_, api) => {
      const width = api.getWidth();
      const children: Option[] = [stay];
      if (width === WIDTH) children.push(mark('exit', 0, EXIT_FILL));
      if (width === RETURN_WIDTH) children.push({ name: 'exit', x: RETURN_X, transition: [] });
      return { type: 'group', $mergeChildren: merge, children };
    });
    resize(NARROW);
    advance(RETURN_EARLY);
    expect(chart.getDataURL()).toMatch(/^data:image\/svg\+xml/);
    resize(RETURN_WIDTH);
    expect(marks(EXIT_FILL)).toHaveLength(1);
    expect(Number(marks(EXIT_FILL)[0]?.getAttribute('fill-opacity') ?? 1)).toBe(1);
    resize(NARROW);
    await Promise.resolve();
    advance(RETURN_EARLY);
    expect(marks(EXIT_FILL)).toHaveLength(1);
    expect(marks(EXIT_FILL)[0]?.getAttribute('transform')).toBe(`translate(${RETURN_X} 0)`);
    expect(marks(EXIT_FILL)[0]?.getAttribute('fill-opacity')).toMatch(/^0\./);
    advance(EXIT_DURATION + 1);
    expect(marks(EXIT_FILL)).toHaveLength(0);
  });

  const KEYED_ID = 7;
  const NEIGHBOR_FILL = '#b64931';
  const PEER_FILL = '#253ab8';
  const KEYED_STEP = 25;
  const NEIGHBOR_DURATION = 3 * EXIT_DURATION;
  const peerItem = { id: 'active', value: 0 };
  const neighborItem = { id: '__proto__', value: -1 };
  const keyedItem = (value: number, id: string | number = KEYED_ID) => ({ id, value });

  function drawKeyedItems(data: ExitDataItem[]) {
    const fixture = drawCustom((_, api) => {
      const value = api.value(0);
      if (value < 0) return mark('neighbor', 10, NEIGHBOR_FILL, NEIGHBOR_DURATION);
      if (value === 0) return mark('peer', 25, PEER_FILL);
      return mark('keyed', value * 30, value === 1 ? EXIT_FILL : RETURNED_FILL);
    }, data);
    return {
      ...fixture,
      update: (data: ExitDataItem[]) => fixture.chart.setOption({ series: [{ id: 'custom-exit', data }] }),
    };
  }

  it('replaces a repeatedly returning data ID while its neighbor is still exiting', () => {
    const { update, advance, marks } = drawKeyedItems([keyedItem(1), neighborItem, peerItem]);
    const expectOnlyCurrent = (value: number) => {
      expect(marks(EXIT_FILL)).toHaveLength(0);
      expect(marks(RETURNED_FILL)).toHaveLength(1);
      expect(marks(RETURNED_FILL)[0]?.getAttribute('d')).toMatch(new RegExp(`^M${value * 30} `));
      expect(marks(RETURNED_FILL)[0]?.hasAttribute('fill-opacity')).toBe(false);
      expect(marks(PEER_FILL)).toHaveLength(1);
    };
    for (const value of [2, 3, 4]) {
      update([peerItem]);
      advance(RETURN_EARLY);
      expect(marks(EXIT_FILL).length + marks(RETURNED_FILL).length).toBe(1);
      expect(marks(NEIGHBOR_FILL)).toHaveLength(1);
      update([keyedItem(value, String(KEYED_ID)), peerItem]);
      expectOnlyCurrent(value);
      advance(KEYED_STEP);
      expectOnlyCurrent(value);
    }
    advance(EXIT_DURATION + 1);
    expectOnlyCurrent(4);
    expect(marks(NEIGHBOR_FILL)).toHaveLength(1);
    advance(NEIGHBOR_DURATION);
    expectOnlyCurrent(4);
    expect(marks(NEIGHBOR_FILL)).toHaveLength(0);
  });

  it('keeps DataDiffer occurrence order when duplicate data IDs return separately', () => {
    const { update, advance, marks } = drawKeyedItems([keyedItem(1), keyedItem(2), peerItem]);
    update([peerItem]);
    advance(RETURN_EARLY);
    update([keyedItem(3), peerItem]);
    expect(marks(EXIT_FILL)).toHaveLength(0);
    expect(Array.from(marks(RETURNED_FILL), el => el.getAttribute('d')).sort()).toEqual([
      'M60 10l10 0l0 10l-10 0Z', 'M90 10l10 0l0 10l-10 0Z',
    ]);
    update([keyedItem(3), keyedItem(4), peerItem]);
    advance(EXIT_DURATION + 1);
    expect(Array.from(marks(RETURNED_FILL), el => el.getAttribute('d')).sort()).toEqual([
      'M120 10l10 0l0 10l-10 0Z', 'M90 10l10 0l0 10l-10 0Z',
    ]);
  });

  it('keeps a returning data item through SVG interruption and a later series replacement', async () => {
    const { chart, update, advance, marks } = drawKeyedItems([keyedItem(1), peerItem]);
    update([peerItem]);
    advance(RETURN_EARLY);
    expect(chart.getDataURL()).toMatch(/^data:image\/svg\+xml/);
    update([keyedItem(2), peerItem]);
    expect(chart.getZr().storage.getDisplayList(true, true).filter(element => element.name === 'keyed')).toHaveLength(1);
    await Promise.resolve();
    expect(marks(EXIT_FILL)).toHaveLength(0);
    expect(marks(RETURNED_FILL)).toHaveLength(1);
    update([peerItem]);
    advance(RETURN_EARLY);
    const series = chart.getOption().series as Option[];
    chart.setOption({ series: [{ ...series[0], id: 'replacement', data: [keyedItem(3), peerItem] }] }, { replaceMerge: ['series'] });
    advance(EXIT_DURATION + 1);
    await Promise.resolve();
    expect(marks(RETURNED_FILL)).toHaveLength(1);
    expect(marks(RETURNED_FILL)[0]?.getAttribute('d')).toMatch(/^M90 /);
    expect(marks(PEER_FILL)).toHaveLength(1);
  });

  it.each(['completion', 'export'] as const)('releases an exited data item before its ID is added again (%s)', async end => {
    const { chart, advance, marks } = drawCustom((_, api) => {
      const value = api.value(0);
      if (value === 0) return mark('peer', 25, PEER_FILL);
      if (value === 1) return mark('keyed', 30, EXIT_FILL);
      return { type: 'rect', name: 'keyed', shape: { x: 60, y: 10, width: 10, height: 10 } };
    }, [keyedItem(1), peerItem]);
    const update = (data: ExitDataItem[]) => chart.setOption({ series: [{ id: 'custom-exit', data }] });
    update([peerItem]);
    advance(RETURN_EARLY);
    if (end === 'export') expect(chart.getDataURL()).toMatch(/^data:image\/svg\+xml/);
    else advance(EXIT_DURATION);
    await Promise.resolve();
    expect(chart.getZr().storage.getDisplayList(true, true).some(element => element.name === 'keyed')).toBe(false);
    update([keyedItem(2), peerItem]);
    expect(marks(EXIT_FILL)).toHaveLength(0);
    expect(chart.getZr().storage.getDisplayList(true).filter(element => element.name === 'keyed')).toHaveLength(1);
    expect(marks(PEER_FILL)).toHaveLength(1);
  });

  it.each(partialMergeModes)('keeps the existing empty-list semantics for custom child matching (%s)', merge => {
    const { resize, advance, marks } = drawCustom((_, api) => ({
      type: 'group', $mergeChildren: merge, children: api.getWidth() === WIDTH ? [mark('exit', 0, EXIT_FILL)] : [],
    }));
    resize(NARROW);
    advance(EXIT_DURATION + 1);
    expect(marks(EXIT_FILL)).toHaveLength(merge === 'byName' ? 0 : 1);
  });

  it('applies SDK UTC to explicit baseOption', async () => {
    const { chart } = await mountRaw({ baseOption: category(FIRST, [bar(FIRST)]) });
    expect(chart.getOption().useUTC).toBe(true);
  });

  it('applies SDK text style to explicit baseOption', async () => {
    const { chart } = await mountRaw({ baseOption: category(FIRST, [bar(FIRST)]) });
    expect(chart.getOption().textStyle).toMatchObject({ ...baseTextStyle });
  });

  it.each([
    ['flat', undefined],
    ['flat', null],
    ['explicit baseOption', undefined],
    ['explicit baseOption', null],
  ] as const)('applies SDK defaults to frozen %s with %s values', async (form, value) => {
    const base = Object.freeze({ ...category(FIRST, [bar(FIRST)]), useUTC: value, textStyle: value });
    const option = form === 'flat' ? base : Object.freeze({ baseOption: base });
    const { chart } = await mountRaw(option);
    const { useUTC, textStyle } = chart.getOption();
    expect({ useUTC, textStyle }).toMatchObject({ useUTC: true, textStyle: baseTextStyle });
    expect(base).toMatchObject({ useUTC: value, textStyle: value });
  });

  it('honors baseOption overrides without mutating input', async () => {
    const textStyle = Object.freeze({ fontFamily: 'monospace', fontSize: 18 });
    const grid = Object.freeze({ left: 52 });
    const baseOption = Object.freeze({ ...category(FIRST, [bar(FIRST)]), useUTC: false, textStyle, grid });
    const option = Object.freeze({ baseOption, useUTC: true, textStyle: { fontFamily: 'serif' } });
    const { chart } = await mountRaw(option);
    expect(chart.getOption()).toMatchObject({ useUTC: false, textStyle, grid: [grid] });
    expect(option).toEqual({
      baseOption: { ...category(FIRST, [bar(FIRST)]), useUTC: false, textStyle, grid },
      useUTC: true,
      textStyle: { fontFamily: 'serif' },
    });
  });

  it('preserves flat and compound option resolution', async () => {
    const flat = { ...category(FIRST, [bar(FIRST)]), grid: { left: 28 } };
    const defaults = { useUTC: true, textStyle: { ...baseTextStyle } };
    const { chart, redraw } = await mountRaw(flat);
    expect(chart.getOption()).toMatchObject({ ...defaults, grid: [{ left: 28 }] });
    const media = Object.freeze([
      Object.freeze({
        query: Object.freeze({ maxWidth: NARROW }),
        option: Object.freeze({ grid: Object.freeze({ left: 70 }), useUTC: false, textStyle: Object.freeze({ fontFamily: 'serif' }) }),
      }),
      Object.freeze({ option: Object.freeze(defaults) }),
    ]);
    redraw({ ...flat, media });
    expect(chart.getOption()).toMatchObject({ ...defaults, grid: [{ left: 28 }] });
    chart.resize({ width: NARROW, height: HEIGHT });
    expect(chart.getOption()).toMatchObject({ useUTC: false, textStyle: { fontFamily: 'serif' }, grid: [{ left: 70 }] });
    chart.resize({ width: WIDTH, height: HEIGHT });
    expect(chart.getOption()).toMatchObject(defaults);
  });

  it('keeps explicit base values and lets a media branch override them', async () => {
    const textStyle = Object.freeze({ fontFamily: 'monospace' });
    const baseOption = Object.freeze({ ...category(FIRST, [bar(FIRST)]), useUTC: false, textStyle });
    const media = Object.freeze([
      Object.freeze({ query: { maxWidth: NARROW }, option: { useUTC: true, textStyle: { fontFamily: 'serif' } } }),
      Object.freeze({ option: { useUTC: false, textStyle } }),
    ]);
    const { chart } = await mountRaw(Object.freeze({ baseOption, media }));
    expect(chart.getOption()).toMatchObject({ useUTC: false, textStyle });
    expect(chart.getOption().textStyle).not.toHaveProperty('color');
    chart.resize({ width: NARROW, height: HEIGHT });
    expect(chart.getOption()).toMatchObject({ useUTC: true, textStyle: { fontFamily: 'serif' } });
    chart.resize({ width: WIDTH, height: HEIGHT });
    expect(chart.getOption()).toMatchObject({ useUTC: false, textStyle });
  });


  it.each(SHAPES)('animates only the remaining stock effects: $name', async shape => {
    const seen: Record<string, string[]> = {};
    for (const [mode, markContinuity] of [['redrawn', false], ['reused', true]] as const) {
      const { chart, redraw, unmount } = draw(shape.option(FIRST), { markContinuity });
      seen[`${mode}: the first draw`] = motion(chart);
      for (const [step, data] of CHANGES) seen[`${mode}: ${step}`] = await after(chart, () => redraw(shape.option(data)));
      seen[`${mode}: a resize`] = await after(chart, () => chart.resize({ width: NARROW, height: HEIGHT }));
      seen[`${mode}: a theme change`] = await after(chart, () => act(() => document.documentElement.setAttribute('data-theme', 'draw-motion-test')));
      unmount();
      document.documentElement.removeAttribute('data-theme');
    }
    const unexpected = Object.fromEntries(Object.entries(seen)
      .map(([step, names]) => [step, names.filter(name => !shape.leftovers.includes(name))] as const)
      .filter(([, names]) => names.length > 0));
    expect(unexpected).toEqual({});
    // Every listed effect is real: a leftover the engine no longer shows must leave this list and Chart §16.
    expect([...new Set(Object.values(seen).flat())].sort()).toEqual([...shape.leftovers].sort());
  });

  it('has a shape for every series and component the SDK registers', () => {
    const drawnSeries = new Set<string>();
    const drawnComponents = new Set<string>();
    for (const shape of SHAPES) {
      const { chart, unmount } = draw({ ...shape.option({ ...FIRST, more: true }) });
      const live = chart.getOption() as Record<string, unknown[] | undefined>;
      for (const series of live.series as { type: string }[]) drawnSeries.add(series.type);
      for (const key of Object.keys(live)) if (Array.isArray(live[key]) && live[key].length > 0 && typeof live[key][0] === 'object') drawnComponents.add(key);
      for (const series of live.series as Series[]) for (const key of ['markLine', 'markArea']) if (series[key]) drawnComponents.add(key);
      unmount();
    }
    // ECharts installs these class registry methods at runtime without exposing them on ComponentModel's type.
    const registry = echarts.ComponentModel as unknown as {
      getClassesByMainType(mainType: string): { type: string }[];
      getAllClassMainTypes(): string[];
    };
    const registeredSeries = registry.getClassesByMainType('series')
      .map(model => model.type.split('.')[1]!).filter(type => !type.startsWith('__')).sort();
    // A series or component type added to `echarts.use` (EChartImpl) needs a shape above before it ships.
    expect([...drawnSeries].sort()).toEqual(registeredSeries);
    expect(registry.getAllClassMainTypes().filter(type => type !== 'series' && !drawnComponents.has(type)).sort()).toEqual(UNDRAWN_COMPONENTS);
  });

  it('paints immediately where the four fixed effects previously ran', async () => {
    const labelled = (d: Data) => category(d, [line(d, { label: { show: true } })]);
    expect(motion(draw(labelled(FIRST)).chart)).toEqual([]);

    const dropped = CHANGES[2]![1];
    const reused = draw(category(FIRST, [bar(FIRST)]), { markContinuity: true });
    expect(await after(reused.chart, () => reused.redraw(category(dropped, [bar(dropped)])))).toEqual([]);
    // A full rebuild can reuse a series view when the raw option has no dataZoom declaration.
    const bare = (d: Data) => ({ xAxis: { type: 'category', data: d.names }, yAxis: {}, series: [{ type: 'bar', data: items(d) }] });
    const rebuilt = draw(bare(FIRST));
    expect(await after(rebuilt.chart, () => rebuilt.redraw(bare(dropped)))).toEqual([]);
    // The SDK's replace-merge redraw also paints the replacement line immediately.
    const redrawn = draw(category(FIRST, [bar(FIRST), line(FIRST, {}, 't')]));
    expect(await after(redrawn.chart, () => redrawn.redraw(category(dropped, [bar(dropped), line(dropped, {}, 't')])))).toEqual([]);

    const selected = (d: Data) => category(d, [bar(d, { selectedMode: 'single', data: items(d).map((entry, index) => ({ ...entry, selected: index === 1 })) })]);
    expect(motion(draw(selected(FIRST)).chart)).toEqual([]);
  });

  const DURATION = 400;
  const declared = { animationDuration: DURATION };
  const OTHER = CHANGES[3]![1];
  const flat = (d: Data, series: Series) => category(d, [series]);
  const pie = (d: Data): Series => ({ id: 's', type: 'pie', data: items(d) });
  const boxplot = (d: Data): Series => ({ id: 's', type: 'boxplot', data: boxes(d) });
  const inMedia = (option: Option, branch: Option) => ({ ...option, media: [{ query: { minWidth: 1 }, option: branch }] });
  it.each([
    ['the root', d => ({ ...flat(d, bar(d)), ...declared })],
    ['the series', d => flat(d, bar(d, declared))],
    ['a media branch', d => inMedia(flat(d, bar(d)), declared)],
    ['a media branch series', d => inMedia(flat(d, bar(d)), { series: [{ id: 's', ...declared }] })],
    ['baseOption', d => ({ baseOption: { ...flat(d, bar(d)), ...declared } })],
    ['a baseOption series', d => ({ baseOption: flat(d, bar(d, declared)) })],
    ['a media branch over baseOption', d => ({ baseOption: flat(d, bar(d)), media: [{ query: { minWidth: 1 }, option: declared }] })],
    ['a pie series', d => ({ series: [{ ...pie(d), ...declared }] })],
    ['a pie series in a media branch', d => inMedia({ series: [pie(d)] }, { series: [{ id: 's', ...declared }] })],
    ['a pie series in baseOption', d => ({ baseOption: { series: [{ ...pie(d), ...declared }] } })],
    ['a boxplot series', d => flat(d, { ...boxplot(d), ...declared })],
    ['a boxplot series in a media branch', d => inMedia(flat(d, boxplot(d)), { series: [{ id: 's', ...declared }] })],
  ] as [string, (d: Data) => Option][])('draws over the duration declared on %s', async (_place, option) => {
    const { chart, redraw } = draw(option(FIRST));
    expect(motion(chart)).toContain(`enter ${DURATION}`);
    // The declaration outlives a theme change: the marks of another condition enter over it too.
    await after(chart, () => act(() => document.documentElement.setAttribute('data-theme', 'draw-motion-test')));
    expect(await after(chart, () => redraw(option(OTHER)))).toContain(`enter ${DURATION}`);
  });

  it.each([['pie', { series: [pie(FIRST)], ...declared }], ['boxplot', { ...flat(FIRST, boxplot(FIRST)), ...declared }]] as [string, Option][])(
    'reads a %s duration from its series only, as the engine does', (_kind, option) => {
      expect(motion(draw(option).chart)).toEqual([]);
    });

  it('draws a reused chart over a declared update duration', async () => {
    const option = (d: Data) => ({ ...category(d, [bar(d)]), animationDurationUpdate: DURATION });
    const { chart, redraw } = draw(option(FIRST), { markContinuity: true });
    expect(await after(chart, () => redraw(option(CHANGES[1]![1])))).toEqual([`update ${DURATION}`]);
  });
  const fixtureSeries = (chart: ECharts, index = 0) =>
    (chart as unknown as { getModel(): { getSeriesByIndex(index: number): SeriesModel } }).getModel().getSeriesByIndex(index);
  const fixtureMark = (chart: ECharts, index: number, seriesIndex = 0) =>
    fixtureSeries(chart, seriesIndex).getData().getItemGraphicEl(index);
  const longData: Data = { names: [...FIRST.names, 'g'], values: [...FIRST.values, 14] };
  const nativeBar = (map: Record<string, boolean>) => bar(FIRST, {
    selectedMode: 'multiple', selectedMap: map,
    select: { itemStyle: { color: '#009900' } },
    emphasis: { itemStyle: { color: '#990099' } }, itemStyle: { color: '#990000' },
  });
  const stateColor = (mark: ReturnType<typeof fixtureMark>) => {
    const { style } = document.createElement('span');
    style.color = (mark as SceneElement & { style: { fill: string } }).style.fill;
    return style.color;
  };

  it('W4044 line symbol has no delayed scale track', () => {
    const { chart } = draw(category(FIRST, [line(FIRST)]));
    expect(fixtureMark(chart, 0).animators.map(anim => [anim.getMaxTime(), anim.getTracks().map(track => track.propName)])).toEqual([]);
  });

  it('W4044 point label has no delayed opacity track', () => {
    const { chart } = draw(category(FIRST, [line(FIRST, { label: { show: true, opacity: 0.75, valueAnimation: true } })]));
    const text = symbolPath(fixtureMark(chart, 0)).getTextContent()!;
    expect.soft(text.style.opacity).toBe(0.75);
    expect(text.animators.flatMap(animator => animator.getTracks().map(track => track.propName))).not.toContain('opacity');
  });

  it('W4044 reused line addition already has no stock scale track', async () => {
    const make = (d: Data) => category(d, [line(d, { animationDurationUpdate: 400 })]);
    const { chart, redraw } = draw(make(FIRST), { markContinuity: true });
    const prior = fixtureMark(chart, 0);
    const running = await after(chart, () => redraw(make({ ...longData, values: [4, ...longData.values.slice(1)] })));
    expect(fixtureMark(chart, 0)).toBe(prior);
    expect(fixtureMark(chart, 6).scaleX).toBe(1);
    expect(fixtureMark(chart, 6).animators).toHaveLength(0);
    expect(running).toContain('update 400');
  });

  it.each(['bar', 'scatter', 'pie'])('W4044 dropped %s mark detaches on its first frame', async type => {
    const make = (d: Data) => type === 'scatter'
      ? numeric([{ id: 's', type, animationDurationUpdate: 400, data: points(d) }])
      : category(d, [{ id: 's', type, animationDurationUpdate: 400, data: items(d) }]);
    const { chart, redraw } = draw(make(FIRST), { markContinuity: true });
    const kept = fixtureMark(chart, 0);
    const dropped = fixtureMark(chart, 5);
    const droppedPath = type === 'scatter'
      ? (dropped as unknown as { getSymbolPath(): typeof dropped }).getSymbolPath() : dropped;
    const running = await after(chart, () => redraw(make(CHANGES[2]![1])));
    expect(fixtureMark(chart, 0)).toBe(kept);
    expect(running).toContain('update 400');
    const keptPath = kept.type === 'group' ? symbolPath(kept) : kept;
    expect.soft(containsMark(chart, keptPath)).toBe(true);
    expect.soft(containsMark(chart, droppedPath)).toBe(false);
    expect.soft(running).not.toContain(MARK_EXIT);
  });

  it('W4044 base and media selection paint immediately in both directions', async () => {
    const explicit = { a: true, b: false };
    const opposite = { a: false, b: true };
    const { chart } = await mountRaw({
      baseOption: category(FIRST, [nativeBar(explicit)]),
      media: [
        { query: { maxWidth: NARROW }, option: { series: [{ id: 's', selectedMap: opposite }] } },
        { option: { series: [{ id: 's', selectedMap: explicit }] } },
      ],
    });
    const colors = () => [stateColor(fixtureMark(chart, 0)), stateColor(fixtureMark(chart, 1))];
    expect.soft(colors()).toEqual(['rgb(0, 153, 0)', 'rgb(153, 0, 0)']);
    expect.soft(stateMotion(chart)).toEqual([]);
    await after(chart, () => chart.resize({ width: NARROW, height: HEIGHT }));
    expect.soft(stateMotion(chart)).toEqual([]);
    expect.soft(colors()).toEqual(['rgb(153, 0, 0)', 'rgb(0, 153, 0)']);
    await after(chart, () => chart.resize({ width: WIDTH, height: HEIGHT }));
    expect.soft(stateMotion(chart)).toEqual([]);
    expect.soft(colors()).toEqual(['rgb(0, 153, 0)', 'rgb(153, 0, 0)']);
  });

  const normalColor = 'rgb(153, 0, 0)';
  const selectedColor = 'rgb(0, 153, 0)';
  const HOVER_DURATION = 170;
  const stateMotion = (chart: ECharts) => motion(chart).filter(name => name.startsWith('state:'));
  const symbolPath = (mark: SceneElement) => (mark as SceneElement & { getSymbolPath(): SceneElement }).getSymbolPath();
  const containsMark = (chart: ECharts, mark: SceneElement) => chart.getZr().storage.getDisplayList(true).some(el => el === mark);
  const expectVisibleSymbol = (chart: ECharts, mark: SceneElement) => {
    expect(containsMark(chart, symbolPath(mark))).toBe(true);
    expect([mark.scaleX, mark.scaleY]).toEqual([1, 1]);
    expect(mark.animators.flatMap(animator => animator.getTracks().map(track => track.propName)))
      .not.toContain('scaleX');
  };

  it('pins the reviewed ECharts release for the fixed effects patch', () => {
    expect(echarts.version).toBe('6.1.0');
  });

  it.each(['Frame', 'Pareto'])('W4044 %s line symbols are full-sized on first paint and after addition', async kind => {
    const tree = (d: Data) => <I18nProvider>{kind === 'Frame'
      ? <AnalysisChartFrame chartId="effects" title="Effects" xType="category" unit="ea"
          series={[{ id: 's', name: 'Series', color: 'chart-series-1', points: d.names.map((name, index) => [name, d.values[index]!]) }]} />
      : <AnalysisChart chartId="effects" title="Effects" unit="ea"
          spec={{ kind: 'pareto', items: d.names.map((id, index) => ({ id, label: id, value: d.values[index]! })) }} />}
    </I18nProvider>;
    const view = render(tree(FIRST));
    const chart = (): ECharts => {
      const instance = echarts.getInstanceByDom(view.getByRole('img', { name: kind === 'Frame' ? 'Effects: Series' : 'Effects' }));
      expect(instance).toBeDefined();
      return instance!;
    };
    const lineIndex = kind === 'Frame' ? 0 : 1;
    await waitFor(() => expect((fixtureSeries(chart(), lineIndex) as SeriesModel<LineSeriesOption>).get('showSymbol')).toBe(true));
    expectVisibleSymbol(chart(), fixtureMark(chart(), 0, lineIndex));
    view.rerender(tree(longData));
    await waitFor(() => expect(fixtureSeries(chart(), lineIndex).getData().count()).toBe(longData.names.length));
    const updated = fixtureSeries(chart(), lineIndex).getData();
    const added = Array.from({ length: updated.count() }, (_, index) => updated.getName(index)).indexOf('g');
    expect(added).toBeGreaterThanOrEqual(0);
    expectVisibleSymbol(chart(), fixtureMark(chart(), added, lineIndex));
  });

  it('W4044 retains a declared line reveal and shows a newly attached value label at its declared opacity', async () => {
    const option = (d: Data, show: boolean) => category(d, [line(d, {
      animationDuration: DURATION,
      animationDurationUpdate: DURATION,
      label: { show, opacity: 0.75 },
    })]);
    const { chart, redraw } = draw(option(FIRST, false), { markContinuity: true });
    expect.soft(motion(chart)).toEqual([`enter ${DURATION}`]);
    await after(chart, () => redraw(option(CHANGES[1]![1], true)));
    const text = symbolPath(fixtureMark(chart, 0)).getTextContent()!;
    expect(text.style.opacity).toBe(0.75);
    expect(text.animators.flatMap(animator => animator.getTracks().map(track => track.propName))).not.toContain('opacity');
    await after(chart, () => redraw(option(FIRST, false)));
    expect(symbolPath(fixtureMark(chart, 0)).getTextContent()?.ignore).toBe(true);
  });

  it('W4044 Frame legend restores only current marks after a hidden data update', async () => {
    const names = ['Primary', 'Secondary'];
    const tree = (d: Data) => <I18nProvider>
      <AnalysisChartFrame chartId="legend-effects" title="Legend effects" unit="ea" xType="category" series={names.map((name, index) => ({
        id: name, name, kind: 'bar', color: 'chart-series-1', points: d.names.map((key, pos) => [key, d.values[pos]! + index]),
      }))} />
    </I18nProvider>;
    const view = render(tree(FIRST));
    await view.findByRole('img', { name: /^Legend effects:/ });
    const instance = () => echarts.getInstanceByDom(view.getByRole('img', { name: /^Legend effects:/ }))!;
    await waitFor(() => expect(fixtureSeries(instance()).name).toBe(names[0]));
    const old = fixtureMark(instance(), 5);
    const toggle = view.getByRole('checkbox', { name: /Primary/ });
    fireEvent.click(toggle);
    await waitFor(() => expect(fixtureSeries(instance()).name).toBe(names[1]));
    expect(containsMark(instance(), old)).toBe(false);
    view.rerender(tree(CHANGES[2]![1]));
    fireEvent.click(toggle);
    await waitFor(() => expect(fixtureSeries(instance()).name).toBe(names[0]));
    expect(fixtureSeries(instance()).getData().count()).toBe(5);
    expect(containsMark(instance(), old)).toBe(false);
  });

  it('W4044 raw selection applies item flags, replaces selected marks, and clears selection when unset', async () => {
    const selectedByItem = nativeBar({});
    delete selectedByItem.selectedMap;
    selectedByItem.data = items(FIRST).map((entry, index) => ({ ...entry, selected: index === 0 }));
    const { chart, redraw } = await mountRaw(category(FIRST, [selectedByItem]));
    const colors = () => [stateColor(fixtureMark(chart, 0)), stateColor(fixtureMark(chart, 1))];
    expect.soft(colors()).toEqual([selectedColor, normalColor]);
    expect.soft(stateMotion(chart)).toEqual([]);
    await after(chart, () => redraw(category(FIRST, [nativeBar({ a: false, b: true })])));
    expect.soft(colors()).toEqual([normalColor, selectedColor]);
    expect.soft(stateMotion(chart)).toEqual([]);
    const reset = nativeBar({});
    delete reset.selectedMap;
    await after(chart, () => redraw(category(FIRST, [reset])));
    expect.soft(colors()).toEqual([normalColor, normalColor]);
    expect.soft(stateMotion(chart)).toEqual([]);
  });

  it.each(['line', 'scatter', 'pie'])('W4044 %s option selection paints on the first frame', type => {
    const series = {
      ...nativeBar({ a: true, b: false }), type, symbol: 'circle', data: type === 'scatter' ? points(FIRST) : items(FIRST),
    };
    const { chart } = draw(type === 'scatter' ? numeric([series]) : category(FIRST, [series]));
    const first = fixtureMark(chart, 0);
    const second = fixtureMark(chart, 1);
    const selected = type === 'pie' ? first : symbolPath(first);
    const normal = type === 'pie' ? second : symbolPath(second);
    expect.soft(stateColor(selected)).toBe(selectedColor);
    expect.soft(stateColor(normal)).toBe(normalColor);
    expect.soft(stateMotion(chart)).toEqual([]);
  });

  it('W4044 reused option selection clears on the first frame and preserves selected-label styling', async () => {
    const make = (map: Record<string, boolean>) => category(FIRST, [{
      ...nativeBar(map),
      label: { show: true, color: '#990000' },
      select: { itemStyle: { color: '#009900' }, label: { color: '#009900' } },
    }]);
    const { chart, redraw } = draw(make({ a: true, b: false }), { markContinuity: true });
    const first = fixtureMark(chart, 0);
    expect.soft(stateColor(first.getTextContent()!)).toBe(selectedColor);
    await after(chart, () => redraw(make({ a: false, b: true })));
    expect(fixtureMark(chart, 0)).toBe(first);
    expect.soft(stateColor(first)).toBe(normalColor);
    expect.soft(stateColor(first.getTextContent()!)).toBe(normalColor);
    expect.soft(stateColor(fixtureMark(chart, 1).getTextContent()!)).toBe(selectedColor);
    expect.soft(stateMotion(chart)).toEqual([]);
  });

  it('W4044 a retained option reset supersedes an in-flight interactive selection', async () => {
    const make = (selected: boolean) => category(FIRST, [{
      ...nativeBar({ a: selected }), stateAnimation: { duration: HOVER_DURATION },
    }]);
    const { chart, redraw } = draw(make(false), { markContinuity: true });
    // A numeric grid change applies the explicit false option when the original option object is otherwise equal.
    chart.dispatchAction({ type: 'select', seriesIndex: 0, dataIndex: 0 });
    await frame();
    expect(stateMotion(chart)).toEqual([`state:select ${HOVER_DURATION}`]);
    redraw({ ...make(false), grid: { left: 50 } });
    await frame();
    expect(stateColor(fixtureMark(chart, 0))).toBe(normalColor);
    expect(stateMotion(chart)).toEqual([]);
    vi.setSystemTime(Date.now() + HOVER_DURATION);
    chart.getZr().animation.update();
    expect(stateColor(fixtureMark(chart, 0))).toBe(normalColor);
  });

  it('W4044 updating the base preserves the active media selection until the query changes', async () => {
    const make = (base: Record<string, boolean>) => ({
      baseOption: category(FIRST, [nativeBar(base)]),
      media: [
        { query: { maxWidth: NARROW }, option: { series: [{ id: 's', selectedMap: { a: false, b: true } }] } },
        { option: { series: [{ id: 's', selectedMap: base }] } },
      ],
    });
    const { chart, redraw } = await mountRaw(make({ a: true, b: false }));
    const colors = () => [stateColor(fixtureMark(chart, 0)), stateColor(fixtureMark(chart, 1))];
    await after(chart, () => chart.resize({ width: NARROW, height: HEIGHT }));
    await after(chart, () => redraw(make({ a: true, b: true })));
    expect.soft(colors()).toEqual([normalColor, selectedColor]);
    expect.soft(stateMotion(chart)).toEqual([]);
    await after(chart, () => chart.resize({ width: WIDTH, height: HEIGHT }));
    expect.soft(colors()).toEqual([selectedColor, selectedColor]);
    expect.soft(stateMotion(chart)).toEqual([]);
  });

  it.each([0, 1])('preserves hover, unhover and interactive changes with declared state duration on bar %s', async index => {
    const { chart } = draw(category(FIRST, [{ ...nativeBar({ a: true }), stateAnimation: { duration: HOVER_DURATION } }]));
    const target = fixtureMark(chart, index);
    const zr = chart.getZr();
    expect(await after(chart, () => zr.trigger('mouseover', { target }))).toContain(`state:${index === 0 ? 'select,emphasis' : 'emphasis'} ${HOVER_DURATION}`);
    expect(await after(chart, () => zr.trigger('mouseout', { target }))).toContain(`state:${index === 0 ? 'select' : '__zr_normal__'} ${HOVER_DURATION}`);
    const action = index === 0 ? 'unselect' : 'select';
    expect(await after(chart, () => chart.dispatchAction({ type: action, seriesIndex: 0, dataIndex: index })))
      .toContain(`state:${index === 0 ? '__zr_normal__' : 'select'} ${HOVER_DURATION}`);
    expect(await after(chart, () => zr.trigger('click', { target })))
      .toContain(`state:${index === 0 ? 'select' : '__zr_normal__'} ${HOVER_DURATION}`);
  });

  it.each(['reduce', 'follow'] as const)('Calm %s settles explicit stock motion on draw and update', async preference => {
    if (preference === 'follow') vi.stubGlobal('matchMedia', (media: string) => ({ matches: media === '(prefers-reduced-motion: reduce)' }));
    act(() => applyMotionPreference(preference));
    const make = (d: Data) => category(d, [
      line(d, { ...declared, label: { show: true }, animationDurationUpdate: DURATION }),
      bar(d, { ...declared, animationDurationUpdate: DURATION }, 'bars'),
      { id: 'dots', type: 'scatter', ...declared, animationDurationUpdate: DURATION, data: items(d) },
      { ...pie(d), id: 'sectors', ...declared, animationDurationUpdate: DURATION },
    ]);
    const { chart, redraw } = draw(make(FIRST), { markContinuity: true });
    expect(motion(chart)).toEqual([]);
    expectVisibleSymbol(chart, fixtureMark(chart, 0));
    const exits = [fixtureMark(chart, 5, 1), symbolPath(fixtureMark(chart, 5, 2)), fixtureMark(chart, 5, 3)];
    redraw(make(CHANGES[2]![1]));
    await frame();
    expect(motion(chart)).toEqual([]);
    for (const exit of exits) expect(containsMark(chart, exit)).toBe(false);
  });

  it('Calm switching mid-transition reaches the settled geometry and empties the queue', () => {
    const { chart } = draw(category(FIRST, [bar(FIRST, declared)]));
    expect(motion(chart)).toContain(`enter ${DURATION}`);
    const { animation } = chart.getZr();
    animation.update();
    vi.setSystemTime(Date.now() + DURATION / 2);
    animation.update();
    const mark = fixtureMark(chart, 0) as SceneElement & { shape: { height: number } };
    const movingHeight = Math.abs(mark.shape.height);
    act(() => applyMotionPreference('reduce'));
    chart.getZr().flush();
    expect(motion(chart)).toEqual([]);
    expect(Math.abs(mark.shape.height)).toBeGreaterThan(movingHeight);
    expect(containsMark(chart, mark)).toBe(true);
  });
});
