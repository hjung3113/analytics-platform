import { inspect } from 'node:util';
import { useContext, useEffect } from 'react';
import { cleanup, render } from '@testing-library/react';
import type { ECharts } from 'echarts/core';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { AnalysisChart, type ChartSpec } from '../AnalysisChart';
import type { EChartProps } from '../EChart';
import { HeatmapGridContext, heatmapSizeByGrid, type HeatmapGridSpec } from '../heatmapGridContext';

/**
 * The whole ECharts option of each category kind, as the mounted chart passes it to the renderer (#4560). A change to a kind's option code
 * that is not meant to be seen leaves this recording as it is.
 */
const PLOT = { x: 0, y: 0, width: 280, height: 160 };
const instance = {
  isDisposed: () => false,
  getWidth: () => PLOT.width,
  getModel: () => ({ getComponent: () => ({ coordinateSystem: { getRect: () => PLOT } }) }),
} as unknown as ECharts;

const drawn = vi.hoisted(() => ({ option: undefined as unknown, grid: null as HeatmapGridSpec | null }));
vi.mock('../EChart', async importOriginal => {
  const Plot = ({ option, onReady }: EChartProps) => {
    drawn.option = option;
    drawn.grid = useContext(HeatmapGridContext);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the engine reports readiness once per instance
    useEffect(() => { onReady?.(instance); }, []);
    return null;
  };
  return { ...await importOriginal<typeof import('../EChart')>(), EChart: Plot, EChartInternal: Plot };
});

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

type Call = { args: unknown; result: unknown };
type Callback = (...args: unknown[]) => unknown;
type Series = { data?: unknown[] };

const EXTENTS = [{ min: 2, max: 9.37 }, { min: -4.25, max: 0 }, { min: 0, max: 0 }];
/** Cell sizes that fit the whole label, only part of it, and nothing; `null` is a cell the engine has not sized. */
const CELL_SIZES: ([number, number] | null)[] = [null, [120, 60], [40, 24], [22, 22], [6, 6]];
const renderApi = (bin: unknown[]) => ({
  value: (dimension: number) => bin[dimension],
  coord: ([x, y]: number[]) => [(x ?? 0) * 10, 200 - (y ?? 0) * 2],
  visual: (key: string) => `visual:${key}`,
});

/** What a function in the option returns for the inputs the renderer gives it. A snapshot prints the function itself only as `[Function]`. */
function calls(fn: Callback, path: string[], series: Series[], datum: unknown): Call[] {
  const run = (...args: unknown[]): Call => ({ args, result: fn(...args) });
  const key = path.at(-1);
  if (path[0] === 'tooltip' && key === 'formatter') {
    // One index past the data: a hover off the kind's items shows nothing.
    return series.flatMap((item, seriesIndex) => Array.from({ length: (item.data?.length ?? 0) + 1 }, (_, dataIndex) => run({ seriesIndex, dataIndex })));
  }
  if (path[0] === 'tooltip' && key === 'position') return [run([10, 20], null, null, null, { viewSize: [280, 160], contentSize: [80, 20] })];
  if (key === 'min' || key === 'max') return EXTENTS.map(extent => run(extent));
  if (key === 'renderItem') {
    return (series[Number(path[1])]?.data ?? []).map((item, dataIndex) => {
      const value = Array.isArray(item) ? item as unknown[] : (item as { value: unknown[] }).value;
      return { args: dataIndex, result: fn({ dataIndex, coordSys: { type: 'cartesian2d', ...PLOT } }, renderApi(value)) };
    });
  }
  if (key === 'formatter' && path[0] === 'series') {
    const { grid } = drawn;
    if (grid) {
      return CELL_SIZES.map(size => {
        if (size) heatmapSizeByGrid.set(grid, size); else heatmapSizeByGrid.delete(grid);
        return { args: size, result: fn() };
      });
    }
    if (datum !== undefined) return [{ args: 'datum', result: fn({ data: datum }) }];
    return (series[0]?.data ?? [undefined]).map(data => ({ args: data === undefined ? undefined : 'datum', result: fn({ data }) }));
  }
  throw new Error(`No call recorded for the function at ${path.join('.')}`);
}

function record(value: unknown, series: Series[], path: string[] = [], datum?: unknown): unknown {
  if (typeof value === 'function') return { calls: calls(value as Callback, path, series, datum) };
  if (Array.isArray(value)) return value.map((item: unknown, index) => record(item, series, [...path, String(index)], path.at(-1) === 'data' ? item : datum));
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, record(item, series, [...path, key], datum)]));
}

const LONG = 'Synthetic unit with a very long name that no narrow panel can print whole';
const digits = (value: number) => `~${value.toFixed(2)}`;
const warning = { tone: 'warning', label: 'Watch', reason: 'near the limit' } as const;
const danger = { tone: 'danger', label: 'Over' } as const;
const neutral = { tone: 'neutral', label: 'Hold' } as const;

const heatmap = {
  kind: 'heatmap', xLabels: ['X1', 'X2', LONG], yLabels: ['Y1', LONG],
  cells: [
    { x: 'X1', y: 'Y1', value: null }, { x: 'X2', y: 'Y1', value: 0 }, { x: LONG, y: 'Y1', value: -12.345 },
    { x: 'X1', y: LONG, value: 48.5, status: warning }, { x: 'X2', y: LONG, value: null, status: neutral }, { x: LONG, y: LONG, value: 17.25, status: danger, reading: { label: 'Checked', reason: 'by hand' } },
  ],
} satisfies ChartSpec;
const slices = [{ id: 'zero', label: 'Zero', value: 0 }, { id: 'long', label: LONG, value: 33.333 }, { id: 'own', label: 'Own colour', value: 12, color: 'chart-teal' as const }];
const scatter = {
  kind: 'scatter', xUnit: 'mm', xLabel: 'Width', yLabel: 'Depth',
  groups: [{ id: 'a', label: 'A' }, { id: 'b', label: LONG, color: 'chart-teal' }],
  points: [
    { id: 'p1', x: 0, y: 0, group: 'a' }, { id: 'p2', x: -3.5, y: 7.123, group: 'a', label: LONG },
    { id: 'p3', x: 4, y: null, group: 'b' }, { id: 'p4', x: 2, y: -1.5, group: 'b' }, { id: 'p5', x: 1, y: 2 },
  ],
} satisfies ChartSpec;
const scatterMarks = [
  { type: 'line', axis: 'x', value: 5, label: 'X limit' }, { type: 'line', axis: 'y', value: 9, label: 'Y limit', tone: 'danger' },
  { type: 'band', axis: 'y', from: 1, to: 3, label: 'Usual' },
] as const;
const box = {
  kind: 'boxPlot', whisker: 'tukey',
  groups: [
    { id: 'a', label: 'A', stats: { min: -2, q1: 0, median: 1.5, q3: 4, max: 9, outliers: [-7.25, 14], n: 40 } },
    { id: 'none', label: 'None', stats: null },
    { id: 'long', label: LONG, stats: { min: 1, q1: 2, median: 3.123, q3: 4, max: 5 } },
  ],
} satisfies ChartSpec;
const pareto = { kind: 'pareto', items: [{ id: 'long', label: LONG, value: 337.4667 }, { id: 'b', label: 'B', value: 60.1 }, { id: 'c', label: 'C', value: 8 }, { id: 'zero', label: 'Zero', value: 0 }] } satisfies ChartSpec;
const topN = {
  kind: 'topNBar', expanded: true, legend: [{ label: 'Kind', colorToken: 'chart-blue' }],
  items: [{ id: 'long', label: LONG, value: 337.46666666666664, colorToken: 'chart-blue' }, { id: 'b', label: 'B', value: 8.04, colorToken: 'chart-teal' }, { id: 'zero', label: 'Zero', value: 0, colorToken: 'chart-series-3' }],
} satisfies ChartSpec;
const histogram = {
  kind: 'histogram', xUnit: 's', xLabel: LONG,
  bins: [{ start: -2, end: 0, count: 3 }, { start: 0, end: 2.5, count: 0 }, { start: 2.5, end: 5, count: 21 }, { start: 5, end: 7.5, count: 9 }],
  binStatus: bin => bin.start >= 2.5 ? danger : undefined,
} satisfies ChartSpec;

const cases: [name: string, spec: ChartSpec][] = [
  ['heatmap', heatmap],
  ['heatmap: selected cell, valueFormat, border status, row floor and marks', {
    ...heatmap, selectedCell: { x: 'X1', y: LONG }, valueFormat: digits, statusDisplay: 'border', minRowHeight: 40,
    referenceMarks: [{ type: 'line', axis: 'x', value: 1, label: 'Change' }],
  }],
  ['heatmap: selected null cell and its own null label', { ...heatmap, selectedCell: { x: 'X1', y: 'Y1' }, nullLabel: 'No reading' }],
  ['heatmap: diverging', { ...heatmap, scale: { type: 'diverging', pivot: 5 } }],
  ['heatmap: diverging, higher is better', { ...heatmap, scale: { type: 'diverging', pivot: 5, domain: [0, 20], lowerIsBetter: false } }],
  ['heatmap: threshold', { ...heatmap, scale: { type: 'threshold', breaks: [0, 20], labels: ['Low', 'Middle', 'High'] } }],
  ['heatmap: threshold out of order', { ...heatmap, scale: { type: 'threshold', breaks: [20, 0], labels: ['Low', 'Middle', 'High'] } }],
  ['heatmap: categories', {
    ...heatmap, categories: [{ id: 'ok', label: { ko: '정상', en: 'Fine' }, tone: 'success' }, { id: 'bad', label: { ko: '이상', en: 'Bad' }, tone: 'danger' }],
    cells: heatmap.cells.map((cell, index) => ({ ...cell, category: ['ok', 'bad', 'undeclared'][index % 3] })),
  }],
  ['donut', { kind: 'donut', slices }],
  ['donut: selection, valueFormat, unclassified rest', { kind: 'donut', slices, total: 60, selectedId: 'long', valueFormat: digits }],
  ['top N', topN],
  ['top N: selection, other and marks', { ...topN, selectedId: 'long', reaggregation: 'sum', categoryTopN: { count: 1, other: true }, referenceMarks: [{ type: 'line', axis: 'x', value: 400, label: 'Limit' }] }],
  ['scatter', scatter],
  ['scatter: selection, valueFormat, quiet and marks', { ...scatter, selectedId: 'p2', valueFormat: digits, density: 'quiet', referenceMarks: scatterMarks }],
  ['box plot', box],
  ['box plot: selection and marks', { ...box, selectedId: 'a', referenceMarks: [{ type: 'line', axis: 'y', value: 21.337, label: 'Limit' }, { type: 'band', axis: 'y', from: -9, to: 2, label: 'Usual' }] }],
  ['Pareto', pareto],
  ['Pareto: selection, other, target and marks', { ...pareto, selectedId: 'long', maxItems: 3, cumulativeTarget: 0.9, referenceMarks: [{ type: 'line', axis: 'y', value: 50, label: 'Half' }] }],
  ['histogram', histogram],
  ['histogram: selection, continuity, shared maximum and marks', {
    ...histogram, selectedBin: { start: 2.5, end: 5 }, markContinuity: true, yMax: 33.3,
    referenceMarks: [{ type: 'line', axis: 'x', value: -3.2, label: 'Low limit', id: 'low' }, { type: 'line', axis: 'x', value: 6, label: 'High limit', id: 'high', tone: 'danger' }, { type: 'band', axis: 'x', from: 0, to: 2, label: 'Usual' }],
  }],
];

it.each(cases)('%s', (_name, spec) => {
  render(<I18nProvider><AnalysisChart chartId="recorded" title="Recorded" unit="min" spec={spec} /></I18nProvider>);
  const option = drawn.option as { series: Series[] };
  // Objects that fit share a line: the default layout prints one value per line and makes this recording far longer.
  expect(inspect(record(option, option.series), { depth: Infinity, maxArrayLength: null, maxStringLength: null, breakLength: 180, compact: 4, sorted: true })).toMatchSnapshot();
});
