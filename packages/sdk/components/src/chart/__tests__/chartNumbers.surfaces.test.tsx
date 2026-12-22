import type { ReactNode } from 'react';
import * as echarts from 'echarts';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { AnalysisChart, type ChartSpec } from '../AnalysisChart';
import { AnalysisChartFrame, type AnalysisChartFrameProps, type ChartSeries } from '../AnalysisChartFrame';
import type { EChartProps } from '../EChart';
import { chartPointKey } from '../chartStatus';
import { DeclaredQueryPanelContext } from '../../workspace/panelContext';

/** Which surface shows a menu's text, and that none is written where no surface shows it (#4578). */
let plot: EChartProps;
vi.mock('../EChartImpl', () => ({
  loadSankeySeries: () => import('../sankeySeries'),
  default: (props: EChartProps) => { plot = props; return <div role="img" aria-label={props.ariaLabel} />; },
}));
afterEach(cleanup);

type Format = (value: number) => string;
const named = (values: number[]) => values.map((value, i) => ({ id: `i${i}`, label: `Item ${i}`, value }));
const chart = (spec: ChartSpec, more: object = {}) => <AnalysisChart chartId="numbers" title="Numbers" unit="s" spec={spec} chrome="standard" {...more} />;
const bar = (id: string, values: number[], more: Partial<ChartSeries> = {}): ChartSeries =>
  ({ id, name: id.toUpperCase(), color: id === 'a' ? 'chart-blue' : 'chart-series-1', kind: 'bar', unit: 's', points: values.map((value, i) => [`R${i}`, value]), ...more });
const frame = (more: Partial<AnalysisChartFrameProps>) => <AnalysisChartFrame {...({ chartId: 'numbers', title: 'Numbers', xType: 'category', unit: 's', chrome: 'standard', ...more } as AnalysisChartFrameProps)} />;
const STACK = { orientation: 'horizontal', stacked: true, reaggregation: 'sum', horizontal: { valueLabels: 'both' } } as const;

const heatmap = (valueFormat: Format | undefined, more: object = {}): ChartSpec => ({ kind: 'heatmap', xLabels: ['x0', 'x1'], yLabels: ['y0'],
  cells: [{ x: 'x0', y: 'y0', value: 1000, reading: { label: 'High' } }, { x: 'x1', y: 'y0', value: 20 }],
  scale: { type: 'diverging', domain: [0, 1000], pivot: 10 }, selectedCell: { x: 'x0', y: 'y0' }, valueFormat, ...more });
const sankey = (valueFormat: Format | undefined): ChartSpec => ({ kind: 'sankey', valueFormat, items: ['a', 'b', 'c', 'd'].map(id => ({ id, label: id.toUpperCase() })), paths: [
  { steps: ['a', 'c'], value: 30 }, { steps: ['b', 'c'], value: 50 }, { steps: ['a', 'd'], value: 7 }, { steps: ['b', 'd'], value: 11 },
] });
const box = (valueFormat: Format | undefined): ChartSpec => ({ kind: 'boxPlot', whisker: 'minMax', valueFormat, groups: [{ id: 'a', label: 'A', stats: { min: 1, q1: 2, median: 3, q3: 4, max: 5, outliers: [9], n: 7 } }] });
const histogram = (valueFormat: Format | undefined, more: object = {}): ChartSpec => ({ kind: 'histogram', xLabel: 'Time', xUnit: 's', valueFormat, bins: [{ start: 0, end: 1, count: 3 }, { start: 1, end: 2, count: 4 }], ...more });
const scatter = (valueFormat: Format | undefined): ChartSpec => ({ kind: 'scatter', xLabel: 'Size', yLabel: 'Time', xUnit: 'mm', valueFormat, points: [{ id: 'p', x: 1, y: 12 }, { id: 'q', x: 2, y: 34 }] });
const categories = (valueFormat: Format | undefined): ChartSpec => ({ kind: 'scatter', xLabel: 'Lot', yLabel: 'Time', xUnit: '', valueFormat, points: [{ id: 'p', x: null, y: 12, category: 'one' }], xCategories: { order: ['one'], jitter: 0, bounds: new Map([['one', { lower: 1, upper: 20 }]]) } });
const topN = (valueFormat: Format | undefined, more: object = {}): ChartSpec => ({ kind: 'topNBar', defaultExpanded: true, valueFormat, onItemClick: () => {}, items: named([30, 20]).map(item => ({ ...item, colorToken: 'chart-series-1' as const })), ...more });
const picked = (seriesId: string, x: string) => ({ pointKeys: [chartPointKey({ seriesId, x })], range: null, onChange: () => {} });
const stacked = (more: Partial<AnalysisChartFrameProps>) => frame({ ...STACK, series: [bar('a', [12, 15, 611, 614]), bar('b', [23, 25, 721, 722])], onPointClick: () => {}, ...more } as Partial<AnalysisChartFrameProps>);

const wrap = (node: ReactNode, declared = false) => <I18nProvider>
  {declared ? <DeclaredQueryPanelContext.Provider value={{ trust: null, lang: 'ko' }}>{node}</DeclaredQueryPanelContext.Provider> : node}
</I18nProvider>;
async function mount(node: ReactNode, declared = false) {
  const view = render(wrap(node, declared));
  await screen.findByRole('img');
  return { ...view, update: (next: ReactNode) => { view.rerender(wrap(next, declared)); } };
}

type Datum = { value?: unknown; label?: { formatter?: unknown } } | number | null;
type Series = { id?: string; type?: string; label?: { formatter?: unknown }; data?: Datum[] };
const drawn = () => plot.option.series as Series[];
/** Every label the plot paints, read through the option the engine holds. */
const labels = () => drawn().flatMap(series => (series.data ?? []).map(datum => {
  const own = typeof datum === 'object' ? datum : null;
  const formatter = own?.label?.formatter ?? series.label?.formatter;
  return typeof formatter === 'function' ? (formatter as (p: object) => string)({ data: datum, value: own ? own.value : datum }) : typeof formatter === 'string' ? formatter : '';
})).join(' | ');
const itemTip = (params: object = {}) => (plot.option.tooltip as { formatter: (p: object) => string }).formatter({ componentType: 'series', dataType: 'node', seriesIndex: 0, dataIndex: 0, ...params });
const axisTip = () => (plot.option.tooltip as { formatter: (items: object[]) => string }).formatter(
  drawn().flatMap((series, seriesIndex) => series.type === 'bar' ? [{ seriesId: series.id, seriesIndex, dataIndex: 0 }] : []));
const attributes = () => [...document.querySelectorAll('[aria-label], [title]')].flatMap(node => [node.getAttribute('aria-label') ?? '', node.getAttribute('title') ?? '']).join(' | ');
const tables = () => [...document.querySelectorAll('table')].map(table => table.textContent).join(' | ');
const page = () => { const copy = document.body.cloneNode(true) as HTMLElement; copy.querySelectorAll('table').forEach(table => { table.remove(); }); return copy.textContent ?? ''; };
const zoom = (start: number, end: number) => { act(() => plot.onEvents?.datazoom?.({}, { getOption: () => ({ dataZoom: [{ start, end }] }) } as never)); };

/** The plot rectangle the real engine lays out from the option the Frame sends. */
function plotRect() {
  const engine = echarts.init(null, null, { renderer: 'svg', ssr: true, width: 550, height: 320 });
  try {
    engine.setOption({ ...plot.option, animation: false });
    const model = (engine as unknown as { getModel: () => { getComponent: (name: string) => { coordinateSystem: { getRect: () => { x: number; y: number; width: number; height: number } } } } }).getModel();
    const { x, y, width, height } = model.getComponent('grid').coordinateSystem.getRect();
    return { x, y, width, height };
  } finally { engine.dispose(); }
}

type Surface = 'table' | 'tooltip' | 'labels' | 'page' | 'names';
const surfaces = (tip: () => string): Record<Surface, string> => ({ table: tables(), tooltip: tip(), labels: labels(), page: page(), names: attributes() });
const old: Format = value => `old${value}`;
const fresh: Format = value => `new${value}`;

/** `shows` names the surfaces that carry menu text for the kind. `page` is the legend, centre, summary and point picker. */
const CASES: [string, (format: Format) => ReactNode, Surface[], (() => string)?][] = [
  ['Top N', format => chart(topN(format)), ['table', 'tooltip', 'labels', 'page']],
  ['donut', format => chart({ kind: 'donut', slices: named([3, 5]), valueFormat: format }), ['table', 'tooltip', 'page']],
  ['Pareto', format => chart({ kind: 'pareto', items: named([3, 5]), valueFormat: format }), ['table', 'tooltip', 'page']],
  ['box plot', format => chart(box(format)), ['table', 'tooltip']],
  ['histogram', format => chart(histogram(format, { selectedBin: { start: 0, end: 1 } })), ['table', 'tooltip', 'page']],
  ['scatter', format => chart(scatter(format)), ['table', 'tooltip']],
  ['category scatter', format => chart(categories(format)), ['table', 'tooltip']],
  ['heatmap', format => chart(heatmap(format)), ['table', 'tooltip', 'labels', 'page', 'names']],
  ['Sankey', format => chart(sankey(format)), ['table', 'tooltip', 'labels', 'page', 'names']],
  ['stacked Frame', format => stacked({ valueFormat: format, markSelection: picked('a', 'R0') }), ['table', 'tooltip', 'labels', 'page'], axisTip],
  ['Frame with bounds and a right axis', format => frame({ valueFormat: format, onPointClick: () => {}, series: [bar('a', [12, 15]), bar('b', [2, 5], { axis: 'right', unit: 'ratio' })],
    vertical: { bounds: new Map([['R0', { lower: 1, upper: 20 }]]), rightAxis: { unit: 'ratio', valueFormat: format } } }), ['table', 'tooltip', 'page'], axisTip],
];

describe('a new format function reaches every surface (#4578)', () => {
  it.each(CASES.flatMap(([name, node, shows, tip]) => [false, true].map(declared => [name, declared ? 'in a declared panel' : 'on its own', node, shows, tip ?? itemTip, declared] as const)))(
    '%s %s', async (_, __, node, shows, tip, declared) => {
      const view = await mount(node(old), declared);
      fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
      const more = screen.queryByRole('button', { name: /더보기/ });
      if (more) fireEvent.click(more);
      const before = surfaces(tip);
      for (const surface of shows) expect(before[surface], surface).toMatch(/old-?\d/);
      view.update(node(fresh));
      const after = surfaces(tip);
      for (const [surface, text] of Object.entries(after)) expect(text, surface).not.toMatch(/old-?\d/);
      for (const surface of Object.keys(before) as Surface[]) expect(after[surface], surface).toBe(before[surface].replace(/old(?=-?\d)/g, 'new'));
    });
});

describe('a text is written only where it is seen (#4578)', () => {
  it('a heatmap with its table closed writes no cell on an unchanged render', async () => {
    const xLabels = Array.from({ length: 50 }, (_, i) => `x${i}`);
    const yLabels = Array.from({ length: 40 }, (_, i) => `y${i}`);
    const cells = yLabels.flatMap((y, row) => xLabels.map((x, column) => ({ x, y, value: row * 50 + column + 1 })));
    const valueFormat = vi.fn(String);
    const spec: ChartSpec = { kind: 'heatmap', xLabels, yLabels, cells, scale: { type: 'sequential', domain: [-10000, 10000] }, valueFormat };
    const view = await mount(chart(spec));
    valueFormat.mockClear();
    view.update(chart(spec));
    const cellCalls = valueFormat.mock.calls.filter(([value]) => Number(value) >= 1 && Number(value) <= 2000);
    expect(cellCalls).toHaveLength(0);
    // What is left is the colour legend on screen.
    expect(valueFormat.mock.calls.length).toBeGreaterThan(0);
    // The minimal chrome keeps the legend in a closed popover.
    view.update(chart(spec, { chrome: 'minimal' }));
    valueFormat.mockClear();
    view.update(chart(spec, { chrome: 'minimal' }));
    expect(valueFormat).not.toHaveBeenCalled();
  });

  it.each<[string, (format: Format) => ChartSpec, number[]]>([
    ['box plot', box, []], ['histogram', histogram, []], ['scatter', scatter, []], ['category scatter', categories, []],
    ['Pareto', valueFormat => ({ kind: 'pareto', items: named([3, 5]), valueFormat }), [8]],
    ['collapsed Top N', valueFormat => topN(valueFormat, { defaultExpanded: false }), []],
    ['Sankey', sankey, [37, 61, 80, 18, 98]],
  ])('a %s with its table closed and no tooltip open writes only what is drawn', async (name, spec, seen) => {
    const valueFormat = vi.fn(String);
    render(wrap(chart(spec(valueFormat))));
    if (name !== 'collapsed Top N') await screen.findByRole('img');
    expect([...new Set(valueFormat.mock.calls.map(([value]) => value))].sort((a, b) => a - b)).toEqual([...seen].sort((a, b) => a - b));
  });

  it('a zoomed stack writes segments and totals only for the rows in the window', async () => {
    const valueFormat = vi.fn(String);
    const view = await mount(stacked({ valueFormat }));
    valueFormat.mockClear();
    zoom(0, 35);
    view.update(stacked({ valueFormat }));
    const written = new Set(valueFormat.mock.calls.map(([value]) => value));
    for (const value of [12, 23, 35, 15, 25, 40]) expect(written, `${value}`).toContain(value);
    for (const value of [611, 614, 721, 722, 1332, 1336]) expect(written, `${value}`).not.toContain(value);
    expect(labels()).toContain('35');
    expect(labels()).not.toContain('1336');
    zoom(0, 100);
    expect(labels()).toContain('1336');
  });

  it('a selected bar outside the window writes no label', async () => {
    const valueFormat = vi.fn(String);
    const selected = { valueFormat, markSelection: picked('b', 'R3'), horizontal: { valueLabels: 'total' } } satisfies Partial<AnalysisChartFrameProps>;
    const view = await mount(stacked(selected));
    zoom(0, 35);
    valueFormat.mockClear();
    view.update(stacked(selected));
    // Once for the line under the plot that names the chosen point, and not for the plot.
    expect(screen.getByText(/R3 · B · 722/)).toBeVisible();
    expect(valueFormat.mock.calls.filter(([value]) => value === 722)).toHaveLength(1);
  });

  it.each([undefined, true])('a zoomed stack keeps its plot rectangle and writes no unseen total (totalUnit %s)', async totalUnit => {
    const write = (value: number) => value > 1000 ? `${value} and a long tail` : String(value);
    const valueFormat = vi.fn(write);
    const more = { valueFormat, horizontal: { valueLabels: 'total', totalUnit } } satisfies Partial<AnalysisChartFrameProps>;
    const view = await mount(stacked(more));
    const full = plotRect();
    valueFormat.mockClear();
    for (const [start, end] of [[0, 70], [0, 35], [10, 45], [0, 20]] as const) {
      zoom(start, end);
      view.update(stacked(more));
      expect(labels()).not.toContain('1336');
      expect(plotRect(), `${start}-${end}`).toEqual(full);
    }
    const written = new Set(valueFormat.mock.calls.map(([value]) => value));
    expect(written).toContain(35);
    expect(written).not.toContain(1336);
    // Still zoomed: a new function and new data each find a new width.
    const longer = (value: number) => `${write(value)}${value > 1000 ? ' that goes on' : ''}`;
    view.update(stacked({ ...more, valueFormat: longer }));
    const wider = plotRect();
    expect(wider.width).toBeLessThan(full.width);
    // A hidden series changes the totals and not the digits.
    view.update(stacked({ ...more, valueFormat: longer, visibleSeriesIds: ['a'] }));
    expect(plotRect().width).toBeGreaterThan(full.width);
    view.update(stacked({ ...more, valueFormat: longer }));
    expect(plotRect()).toEqual(wider);
    view.update(stacked({ ...more, valueFormat: longer, series: [bar('a', [12, 15, 61, 64]), bar('b', [23, 25, 72, 73])] }));
    expect(plotRect().width).toBeGreaterThan(full.width);
  });

  const readings = () => [bar('a', [12, 15, 611, 614]), bar('b', [23, 25, 721, 722])];
  const serverTotals = () => new Map([['R0', 36], ['R1', 41], ['R2', 1333], ['R3', 1337]]);
  it.each<[string, () => Partial<AnalysisChartFrameProps>, number[], number[]]>([
    ['shown series', () => ({ visibleSeriesIds: ['a', 'b'] }), [35, 40], [1332, 1336]],
    ['shown series and readings', () => ({ visibleSeriesIds: ['a', 'b'], series: readings() }), [35, 40], [1332, 1336]],
    ['readings and declared totals', () => ({ reaggregation: undefined, series: readings(), serverTotals: serverTotals() }), [36, 41], [1333, 1337]],
  ])('a zoomed stack given new but equal %s writes nothing for the rows outside the window', async (_, equal, seen, unseen) => {
    const valueFormat = vi.fn(String);
    const view = await mount(stacked({ ...equal(), valueFormat }));
    // Every total was written once for the room.
    for (const value of unseen) expect(valueFormat).toHaveBeenCalledWith(value);
    zoom(0, 35);
    valueFormat.mockClear();
    view.update(stacked({ ...equal(), valueFormat }));
    const written = valueFormat.mock.calls.map(([value]) => value);
    for (const value of seen) expect(written, `${value}`).toContain(value);
    expect(written.filter(value => [611, 614, 721, 722, ...unseen].includes(value))).toEqual([]);
  });

  it('a selected point outside the window of a time axis writes no label', async () => {
    const days = [1, 2, 3, 4].map(day => `2026-07-0${day}T00:00:00`);
    const valueFormat = vi.fn(String);
    const series = [bar('a', [], { kind: 'line', points: days.map((day, i) => [day, 700 + i]) })];
    const selected = { xType: 'time', series, valueFormat, onPointClick: () => {}, markSelection: picked('a', '2026-07-04T00:00:00') } as Partial<AnalysisChartFrameProps>;
    const view = await mount(frame(selected));
    expect(labels()).toContain('703');
    zoom(0, 67);
    valueFormat.mockClear();
    view.update(frame(selected));
    expect(labels()).not.toContain('703');
    // Once for the line under the plot that names the chosen point, and not for the plot.
    expect(valueFormat.mock.calls.filter(([value]) => value === 703)).toHaveLength(1);
    // The window's last bucket is still drawn.
    zoom(33, 100);
    expect(labels()).toContain('703 s');
  });
});
