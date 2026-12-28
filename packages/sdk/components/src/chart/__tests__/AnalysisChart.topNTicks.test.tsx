import { act, cleanup, render, waitFor } from '@testing-library/react';
import * as echarts from 'echarts/core';
import { BarChart } from 'echarts/charts';
import { GridComponent, MarkLineComponent, TooltipComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { PanelHost } from '../../dock/PanelHost';
import { WorkspacePanelVisibleContext } from '../../workspace/panelContext';
import { AnalysisChart, type ChartSpec, type TopNBarSpec } from '../AnalysisChart';
import * as grid from '../heatmapGridContext';
import { topNData } from '../topNBar';
import { fittedSplit, MIN_TICK_PITCH } from '../valueAxisTicks';
import { itemAt } from '../../itemAt';

echarts.use([BarChart, GridComponent, MarkLineComponent, TooltipComponent, SVGRenderer]);

// Load the renderer with the test file so chart mount does not pay for the cold import.
await import('../EChartImpl');

/** A narrow panel whose drawn plot cannot hold five tick labels at the Frame's 64px pitch. */
const NARROW_WIDTH = 260;
const WIDE = 900;
const items = [61725, 49380, 45675, 37035, 32100, 24690, 12345].map((value, i) => ({ id: String(i), label: `Step ${i}`, value, colorToken: 'chart-series-1' as const }));
const spec: TopNBarSpec = { kind: 'topNBar', items, defaultExpanded: true };

type Box = { x: number; y: number; width: number; height: number; clone: () => Box; applyTransform: (m: number[]) => void };
type TextEl = { type: string; ignore?: boolean; invisible?: boolean; style: { text?: string }; transform?: number[]; getBoundingRect: () => Box };
type ChartLike = { getWidth: () => number; getDom: () => HTMLElement; getModel: () => { getComponent: (name: string) => { coordinateSystem?: { getRect: () => { width: number } }; axis: { getViewLabels: () => { formattedLabel: string }[] } } }; getZr: () => { storage: { getDisplayList: () => unknown[] } } };
/** An element without a `transform` sits at the origin. */
const IDENTITY = [1, 0, 0, 1, 0, 0];
type Option = { xAxis: { splitNumber?: number; axisLabel: { hideOverlap?: boolean } } };

/** `width` is what a mocked engine's container measures; `resizes` counts engine resizes, apart from `setOption`. */
const state = vi.hoisted(() => ({ width: 0, charts: [] as ChartLike[], options: [] as Option[], resizes: 0, observers: new Map<Element, { callback: ResizeObserverCallback; observer: ResizeObserver }>() }));

vi.mock('echarts/core', async importOriginal => {
  const actual = await importOriginal<typeof import('echarts/core')>();
  return {
    ...actual,
    init: vi.fn((el: HTMLElement | null, theme?: string | object | null, opts?: { width?: number; height?: number }) => {
      const instance = actual.init(el, theme, { renderer: 'svg', width: opts?.width ?? state.width, height: opts?.height ?? 240 });
      const origSetOption = instance.setOption.bind(instance);
      instance.setOption = ((option: Parameters<typeof origSetOption>[0], setOpts?: Parameters<typeof origSetOption>[1]) => {
        state.options.push(option as unknown as Option);
        return origSetOption(option, setOpts);
      }) as typeof instance.setOption;
      const origResize = instance.resize.bind(instance);
      instance.resize = opts => { state.resizes += 1; return origResize(opts); };
      state.charts.push(instance as unknown as ChartLike);
      return instance;
    }),
  };
});

// jsdom has no canvas: a null context makes zrender size text with its own per-glyph estimate (as the other raw-engine tests do).
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class implements ResizeObserver {
    constructor(private readonly callback: ResizeObserverCallback) {}
    observe(target: Element) { state.observers.set(target, { callback: this.callback, observer: this }); }
    unobserve(target: Element) { state.observers.delete(target); }
    disconnect() {
      for (const [target, { observer }] of state.observers) if (observer === this) this.unobserve(target);
    }
  });
  state.charts = []; state.options = []; state.resizes = 0; state.observers.clear(); state.width = NARROW_WIDTH;
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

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
  await act(() => vi.dynamicImportSettled());
  await waitFor(() => { expect(state.charts.at(-1)?.getWidth()).toBe(NARROW_WIDTH); });
  const chart = state.charts.at(-1)!;
  // The first option is laid out before the width is measured; the fitted one follows it.
  await waitFor(() => { expect(state.options.at(-1)?.xAxis.splitNumber).toBeDefined(); });
  // At least two labels: a gap is a property of a pair, and `every` over no gaps would pass unpainted (#3467 review C3).
  await waitFor(() => { expect(drawnXLabels(chart).length).toBeGreaterThanOrEqual(2); });
  const boxes = drawnXLabels(chart);
  const gaps = boxes.slice(1).map((box, i) => +(box.x - (itemAt(boxes, i)?.x + itemAt(boxes, i)?.width)).toFixed(1));
  expect(gaps.every(gap => gap >= 0), `label lefts ${boxes.map(box => box.x.toFixed(1))}, rights ${boxes.map(box => (box.x + box.width).toFixed(1))}`).toBe(true);
  // The drawn plot width reached the projection: the Frame's rule over the grid ECharts laid out.
  const plotWidth = chart.getModel().getComponent('grid').coordinateSystem!.getRect().width;
  expect(state.options.at(-1)?.xAxis.splitNumber).toBe(fittedSplit(plotWidth));
  expect(state.options.at(-1)?.xAxis.axisLabel.hideOverlap).toBe(true);
});

it('keeps ECharts defaults in a wide panel and without a measured width', () => {
  const wide = topNData(spec, 'en', 's').option([], null).xAxis as Option['xAxis'];
  expect(wide.splitNumber).toBeUndefined();
  expect(wide.axisLabel.hideOverlap).toBeUndefined();
  expect((topNData(spec, 'en', 's').option([]).xAxis as Option['xAxis']).splitNumber).toBeUndefined();
});

it('fits the tick count to a narrow width at option level', () => {
  const narrow = topNData(spec, 'en', 's').option([], fittedSplit(NARROW_WIDTH - 160)).xAxis as Option['xAxis'];
  expect(narrow.splitNumber).toBe(1);
  expect(narrow.axisLabel.hideOverlap).toBe(true);
  // Overlap hiding joins the theme's label style; it does not replace it.
  const wide = topNData(spec, 'en', 's').option([], null).xAxis as { axisLabel: Record<string, unknown> };
  expect(narrow.axisLabel).toEqual({ ...wide.axisLabel, hideOverlap: true });
  expect(wide.axisLabel.color).toBeDefined();
});

/** The drawn plot width of the latest engine. */
const plotWidthOf = (chart: ChartLike) => chart.getModel().getComponent('grid').coordinateSystem!.getRect().width;
/** Lets the effects and timers behind the last state change run, so a missing extra draw cannot hide behind a pending one. */
const settle = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 40)); }); };
const ranked = (labels: string[]): TopNBarSpec => ({ kind: 'topNBar', defaultExpanded: true, items: labels.map((label, i) => ({ id: String(i), label, value: (i + 1) * 1000, colorToken: 'chart-series-1' as const })) });
const SHORT_NAMES = ['A', 'B', 'C', 'D'];
const TRUNCATED_NAMES = ['Operation step with a name longer than the 112px label column', 'Another operation step with a long name', 'Third operation step name', 'Fourth'];
/** The tick count the last option sets: ECharts' own (`null`) or the fitted one. */
const splitOf = () => { const { splitNumber } = state.options.at(-1)!.xAxis; return splitNumber ?? null; };
/** Mounts at `width` and waits until the engine drew its first option and whatever follows it. */
async function mountAt(width: number, spec: TopNBarSpec) {
  state.width = width;
  const view = render(<I18nProvider><AnalysisChart chartId="topn-ticks-engine" title="Ranking" unit="s" spec={spec} /></I18nProvider>);
  await act(() => vi.dynamicImportSettled());
  await waitFor(() => { expect(state.options.length).toBeGreaterThan(0); });
  await settle();
  return view;
}
/** The container changes width: what `EChart`'s `ResizeObserver` callback reports to the chart. */
async function resizeTo(width: number) {
  state.width = width;
  const target = state.charts.at(-1)!.getDom();
  const { callback, observer } = state.observers.get(target)!;
  const contentRect = new DOMRect(0, 0, width, 240);
  const boxes = [{ inlineSize: contentRect.width, blockSize: contentRect.height }];
  const entry: ResizeObserverEntry = { target, contentRect, borderBoxSize: boxes, contentBoxSize: boxes, devicePixelContentBoxSize: boxes };
  act(() => { callback([entry], observer); });
  await settle();
}

it.each([
  { names: SHORT_NAMES, width: 420, expected: null },
  { names: TRUNCATED_NAMES, width: 490, expected: 4 },
] as const)('sets the tick count by the drawn plot, not a fixed column, at $width px to $expected ticks (#3467)', async ({ names, width, expected }) => {
  await mountAt(width, ranked(names));
  const last = state.options.at(-1)!;
  expect((last.xAxis.splitNumber ?? null)).toBe(expected);
  expect(last.xAxis.axisLabel.hideOverlap === true).toBe(expected !== null);
  // The grid ECharts drew, under the Frame's rule, is what the option carries; a fixed 160px deduction reads another band.
  expect(fittedSplit(plotWidthOf(state.charts.at(-1)!))).toBe(expected);
  expect(Math.max(1, Math.floor((width - 160) / MIN_TICK_PITCH)) !== expected).toBe(true);
});

it('rebuilds the option only when the tick setting changes (#3467)', async () => {
  await mountAt(NARROW_WIDTH, spec);
  const draws = state.options.length;
  const narrowSplit = splitOf();
  expect(narrowSplit).toBe(fittedSplit(plotWidthOf(state.charts.at(-1)!)));
  // Same band: one more tick still does not fit. Nothing re-reads the layout at a width already measured.
  const chart = state.charts.at(-1)!;
  const readModel = vi.spyOn(chart, 'getModel');
  const readGrid = vi.spyOn(grid, 'chartGridRect');
  const resizes = state.resizes;
  await resizeTo(NARROW_WIDTH + 5);
  expect(chart.getWidth()).toBe(NARROW_WIDTH + 5);
  expect(state.resizes).toBe(resizes + 1);
  // The positive delivery flushes `finished` before `onResize`; both can read the grid before React commits the new width.
  expect(readGrid).toHaveBeenCalled();
  expect(readGrid.mock.calls.length).toBeLessThanOrEqual(2);
  expect(readModel.mock.calls.length - readGrid.mock.calls.length).toBeLessThanOrEqual(2);
  expect(splitOf()).toBe(narrowSplit);
  expect(state.options.length).toBe(draws);
  readModel.mockClear();
  readGrid.mockClear();
  await resizeTo(NARROW_WIDTH + 5);
  expect(readModel).not.toHaveBeenCalled();
  expect(readGrid).not.toHaveBeenCalled();
  expect(state.resizes).toBe(resizes + 1);
  expect(state.options.length).toBe(draws);
  await resizeTo(WIDE);
  expect(splitOf()).toBeNull();
  expect(state.options.length).toBe(draws + 1);
  await resizeTo(NARROW_WIDTH);
  expect(splitOf()).toBe(narrowSplit);
  expect(state.options.length).toBe(draws + 2);
});

it('adds no draw after the first on a wide mount (#3467)', async () => {
  await mountAt(WIDE, spec);
  expect(splitOf()).toBeNull();
  expect(state.options.length).toBe(1);
});

it('starts a reopened plot from ECharts defaults and fits it to its own measurement (#3467)', async () => {
  const first = await mountAt(NARROW_WIDTH, spec);
  expect(splitOf()).not.toBeNull();
  first.unmount();
  await mountAt(WIDE, spec);
  expect(splitOf()).toBeNull();
  cleanup();
  const second = await mountAt(WIDE, spec);
  expect(splitOf()).toBeNull();
  second.unmount();
  await mountAt(NARROW_WIDTH, spec);
  expect(splitOf()).toBe(fittedSplit(plotWidthOf(state.charts.at(-1)!)));
});

it('measures again for new rows at the same width (#3467)', async () => {
  // Short row names leave room for ECharts' own ticks; names at the truncation cap (112px) leave four.
  const view = await mountAt(490, ranked(SHORT_NAMES));
  expect(splitOf()).toBeNull();
  state.width = 490;
  view.rerender(<I18nProvider><AnalysisChart chartId="topn-ticks-engine" title="Ranking" unit="s" spec={ranked(TRUNCATED_NAMES)} /></I18nProvider>);
  await waitFor(() => { expect(splitOf()).toBe(4); });
  expect(fittedSplit(plotWidthOf(state.charts.at(-1)!))).toBe(4);
});

it('fits ticks to rows changed while a dock panel is hidden', async () => {
  state.width = 490;
  const shortRows = ranked(SHORT_NAMES);
  const longRows = ranked(TRUNCATED_NAMES);
  const panel = (visible: boolean, rows: TopNBarSpec) => (
    <I18nProvider>
      <WorkspacePanelVisibleContext.Provider value={visible}>
        <AnalysisChart chartId="dock-topn-ticks" title="Ranking" unit="s" spec={rows} />
      </WorkspacePanelVisibleContext.Provider>
    </I18nProvider>
  );
  const view = render(panel(true, shortRows));
  await act(() => vi.dynamicImportSettled());
  await waitFor(() => expect(state.options).toHaveLength(1));
  await settle();
  const chart = state.charts.at(-1)!;
  expect(splitOf()).toBeNull();
  expect(fittedSplit(plotWidthOf(chart))).toBeNull();
  const draws = state.options.length;

  view.rerender(panel(false, shortRows));
  view.rerender(panel(false, longRows));
  await settle();
  expect(state.options).toHaveLength(draws);

  view.rerender(panel(true, longRows));
  await waitFor(() => expect(fittedSplit(plotWidthOf(chart))).toBe(4));
  expect(chart.getWidth()).toBe(490);
  await waitFor(() => expect(splitOf()).toBe(4));
});

// A dock holds the first drawing of a reopened panel back for a frame, and the plot on the screen until then is the one of the old rows.
it.each([300, 460])('fits ticks to rows changed while a dock keeps the panel hidden, as a panel opened anew (%ipx)', async width => {
  // Other values too: wide numbers take room from the plot as long names do.
  const names = ranked(TRUNCATED_NAMES), longRows: TopNBarSpec = { ...names, items: names.items.map(item => ({ ...item, value: (item.value ?? 0) * 1e7 })) };
  await mountAt(width, longRows);
  const anew = splitOf();
  cleanup();
  state.options = [];
  const dock = (visible: boolean, rows: TopNBarSpec) => (
    <I18nProvider>
      <PanelHost id="ranking" instanceId="dock" visible={visible} geometry="same" mergeChartHead={false} fitPeek={false} onEdit={() => {}}
        panel={{ id: 'ranking', title: 'Ranking', render: () => <AnalysisChart chartId="dock-topn-reveal" title="Ranking" unit="s" spec={rows} /> }} />
    </I18nProvider>
  );
  const view = render(dock(true, ranked(SHORT_NAMES)));
  await waitFor(() => { expect(state.options.length).toBeGreaterThan(0); });
  await settle();
  expect(splitOf()).not.toBe(anew);
  view.rerender(dock(false, longRows));
  await settle();
  view.rerender(dock(true, longRows));
  await waitFor(() => { expect(splitOf()).toBe(anew); }, { timeout: 500 });
});

// Both 2 and 3 ticks fit the plot they themselves draw here, so a start from the old rows' ticks would decide which one stays.
const WIDE_VALUES = [4e10, 3e10, 2e10, 1e10];
const wideRows = (names: (i: number) => string): TopNBarSpec => ({ ...spec, items: WIDE_VALUES.map((value, i) => ({ id: String(i), label: names(i), value, colorToken: 'chart-series-1' as const })) });
const longNames = wideRows(i => `A step whose name is longer than its column ${i}`), shortNames = wideRows(i => 'ABCD'.charAt(i));
const chartOf = (rows: TopNBarSpec) => <I18nProvider><AnalysisChart chartId="topn-restart" title="Ranking" unit="s" spec={rows} /></I18nProvider>;

it('starts new rows from the default ticks, in a hidden dock panel and in a visible one', async () => {
  await mountAt(NARROW_WIDTH, longNames);
  const long = splitOf();
  cleanup();
  await mountAt(NARROW_WIDTH, shortNames);
  const short = splitOf();
  cleanup();
  expect(short).not.toBe(long);

  const dock = (visible: boolean, rows: TopNBarSpec) => (
    <PanelHost id="ranking" instanceId="dock" visible={visible} geometry="same" mergeChartHead={false} fitPeek={false} onEdit={() => {}}
      panel={{ id: 'ranking', title: 'Ranking', render: () => chartOf(rows) }} />
  );
  state.options = [];
  const view = render(<I18nProvider>{dock(true, longNames)}</I18nProvider>);
  await waitFor(() => { expect(splitOf()).toBe(long); });
  await settle();
  view.rerender(<I18nProvider>{dock(false, shortNames)}</I18nProvider>);
  await settle();
  view.rerender(<I18nProvider>{dock(true, shortNames)}</I18nProvider>);
  await waitFor(() => { expect(splitOf()).toBe(short); }, { timeout: 500 });
  await settle();
  expect(splitOf()).toBe(short);
  cleanup();

  const shown = await mountAt(NARROW_WIDTH, longNames);
  for (const [rows, split] of [[shortNames, short], [longNames, long], [shortNames, short]] as const) {
    shown.rerender(chartOf(rows));
    await settle();
    await waitFor(() => { expect(splitOf()).toBe(split); }, { timeout: 500 });
  }
});

it('starts from the default ticks when a collapsed chart opens with other rows', async () => {
  await mountAt(NARROW_WIDTH, shortNames);
  const short = splitOf();
  cleanup();
  const view = await mountAt(NARROW_WIDTH, { ...longNames, expanded: true });
  expect(splitOf()).not.toBe(short);
  view.rerender(chartOf({ ...shortNames, expanded: false }));
  await settle();
  view.rerender(chartOf({ ...shortNames, expanded: true }));
  await settle();
  await waitFor(() => { expect(splitOf()).toBe(short); }, { timeout: 500 });
});

it('starts from the default ticks for other values that are written alike', async () => {
  const valueFormat = (value: number) => `${Math.round(value / 1e12)} T`;
  const small = { ...shortNames, valueFormat }, tiny = { ...small, items: [400, 300, 200, 100].map((value, i) => ({ ...itemAt(small.items, i), value })) };
  await mountAt(NARROW_WIDTH, small);
  const anew = splitOf();
  cleanup();
  const view = await mountAt(NARROW_WIDTH, tiny);
  expect(splitOf()).not.toBe(anew);
  view.rerender(chartOf(small));
  await settle();
  expect(splitOf()).toBe(anew);
});

it('starts from the default ticks when only the names on the axis differ from the rows before', async () => {
  // The table names both last rows alike; the axis writes the grouped one shorter.
  const grouped: TopNBarSpec = { ...shortNames, categoryTopN: { count: 3 }, reaggregation: 'sum',
    items: [4e10, 3e10, 2e10, 6e9, 4e9].map((value, i) => ({ id: String(i), label: 'ABCDE'.charAt(i), value, colorToken: 'chart-series-1' as const })) };
  const { csvValues } = topNData(grouped, 'ko', 's');
  const plain: TopNBarSpec = { ...shortNames, items: shortNames.items.map((item, i) => ({ ...item, label: String(itemAt(itemAt(csvValues, i), 0)) })) };
  expect(topNData(plain, 'ko', 's').csvValues).toEqual(csvValues);
  const width = 280;
  await mountAt(width, grouped);
  const anew = splitOf();
  cleanup();
  const view = await mountAt(width, plain);
  expect(splitOf()).not.toBe(anew);
  view.rerender(chartOf(grouped));
  await settle();
  expect(splitOf()).toBe(anew);
});

const noRows: TopNBarSpec = { ...shortNames, items: [] };
const donut: ChartSpec = { kind: 'donut', slices: [{ id: 'a', label: 'A', value: 1 }] };
it.each([
  ['collapsed', { ...shortNames, expanded: false }],
  ['empty', noRows],
  ['another kind', donut],
])('starts a new engine from the default ticks when the same rows return after the chart was %s', async (_, between) => {
  await mountAt(NARROW_WIDTH, shortNames);
  const anew = splitOf();
  cleanup();
  const open = { ...shortNames, expanded: true };
  const view = await mountAt(240, open);
  expect(splitOf()).not.toBe(anew);
  view.rerender(<I18nProvider><AnalysisChart chartId="topn-restart" title="Ranking" unit="s" spec={between} /></I18nProvider>);
  await settle();
  state.width = NARROW_WIDTH;
  const draws = state.options.length;
  view.rerender(chartOf(open));
  await waitFor(() => { expect(state.options.length).toBeGreaterThan(draws); });
  await settle();
  expect(state.charts.at(-1)!.getWidth()).toBe(NARROW_WIDTH);
  expect(state.options[draws]!.xAxis.splitNumber).toBeUndefined();
  expect(splitOf()).toBe(anew);
});

it('keeps the fitted ticks when equal rows arrive as a new object', async () => {
  const view = await mountAt(NARROW_WIDTH, shortNames);
  await settle();
  const draws = state.options.length;
  view.rerender(<I18nProvider><AnalysisChart chartId="topn-ticks-engine" title="Ranking" unit="s" spec={{ ...shortNames, items: shortNames.items.map(item => ({ ...item })) }} /></I18nProvider>);
  await settle();
  expect(state.options).toHaveLength(draws);
});
