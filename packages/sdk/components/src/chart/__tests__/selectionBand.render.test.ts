// @vitest-environment node
import * as echarts from 'echarts/core';
import { BarChart, CustomChart, LineChart, ScatterChart } from 'echarts/charts';
import { BrushComponent, DataZoomComponent, GridComponent, MarkAreaComponent, MarkLineComponent, ToolboxComponent, TooltipComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import { afterEach, expect, it } from 'vitest';
import { buildChartOption, resolveChartPalette, type ChartOptionInput } from '../buildChartOption';
import { CHART_MARKS } from '../chartMarks';
import { baselineInput } from '../__fixtures__/baselineInput';

echarts.use([BarChart, CustomChart, ScatterChart, LineChart, BrushComponent, DataZoomComponent, GridComponent, MarkAreaComponent, MarkLineComponent, ToolboxComponent, TooltipComponent, SVGRenderer]);

let chart: echarts.ECharts;
afterEach(() => { chart.dispose(); });

type Shape = { type: string; z: number; style?: { fill?: string; opacity?: number }; getBoundingRect(): { x: number; y: number; width: number; height: number }; getComputedTransform(): number[] | null };
type Axis = { dataToCoord(value: number): number; toGlobalCoord(coord: number): number; getBandWidth(): number };
type Model = { getComponent(name: string): { axis: Axis; coordinateSystem: { getRect(): { x: number; y: number; width: number; height: number } } } };

/** Draws the real option at 800x300 and reads the painted band back, whatever mark paints it. */
function draw(over: Partial<ChartOptionInput>) {
  const input = baselineInput({ stacked: false, rowPitch: undefined, extremes: undefined, markLines: undefined, chartWidth: 800, ...over } as Parameters<typeof baselineInput>[0]);
  const palette = resolveChartPalette(input.displayed);
  chart = echarts.init(null, null, { renderer: 'svg', ssr: true, width: 800, height: 300 });
  chart.setOption({ ...buildChartOption({ ...input, palette }), animation: false, useUTC: true });
  const horizontal = !!input.horizontal;
  const model = (chart as unknown as { getModel(): Model }).getModel();
  const grid = model.getComponent('grid').coordinateSystem.getRect();
  const axis = model.getComponent(horizontal ? 'yAxis' : 'xAxis').axis;
  const shapes = chart.getZr().storage.getDisplayList(true) as unknown as Shape[];
  const bands = shapes.flatMap((shape, order) => {
    if (shape.style?.fill !== palette.selection || shape.style.opacity !== CHART_MARKS.rangeBandOpacity) return [];
    const { x, y, width, height } = shape.getBoundingRect();
    const move = shape.getComputedTransform();
    const [left, top] = [x + (move?.[4] ?? 0), y + (move?.[5] ?? 0)];
    return [{ order, along: horizontal ? [top, top + height] : [left, left + width], across: horizontal ? [left, left + width] : [top, top + height] }];
  });
  const plot = horizontal ? [grid.y, grid.y + grid.height] : [grid.x, grid.x + grid.width];
  const slot = (index: number) => {
    const centre = axis.toGlobalCoord(axis.dataToCoord(index));
    return [centre - axis.getBandWidth() / 2, centre + axis.getBandWidth() / 2] as const;
  };
  return { bands, slot, plot, grid, horizontal, firstBar: shapes.findIndex(shape => shape.z === 2) };
}

const ROWS = ['A', 'B', 'C', 'D', 'E'];
const category = (horizontal: boolean, from: string, to: string, over: Partial<ChartOptionInput> = {}) => draw({
  horizontal, xType: 'category', zoom: [0, 100], categories: ROWS, selection: { from, to },
  displayed: [{ id: 'a', name: 'A', color: 'chart-blue', kind: 'bar', points: ROWS.map((x, i) => [x, i + 3]) }], ...over,
} as Partial<ChartOptionInput>);

/** `first` and `last` are the outermost selected categories the reader can see. */
const CATEGORY_CASES = [
  { name: 'one category', from: 'B', to: 'B', first: 1, last: 1, zoom: [0, 100] },
  { name: 'several categories', from: 'B', to: 'D', first: 1, last: 3, zoom: [0, 100] },
  { name: 'the first category', from: 'A', to: 'A', first: 0, last: 0, zoom: [0, 100] },
  { name: 'the last category', from: 'E', to: 'E', first: 4, last: 4, zoom: [0, 100] },
  { name: 'a reversed range', from: 'D', to: 'B', first: 1, last: 3, zoom: [0, 100] },
  { name: 'a zoom that hides the first boundary', from: 'A', to: 'D', first: 2, last: 3, zoom: [50, 100] },
  { name: 'a zoom that hides the last boundary', from: 'B', to: 'E', first: 1, last: 2, zoom: [0, 50] },
  { name: 'one category beside a zoomed edge', from: 'C', to: 'C', first: 2, last: 2, zoom: [50, 100] },
] as const;

it.each([true, false].flatMap(horizontal => CATEGORY_CASES.map(row => ({ ...row, horizontal, axis: horizontal ? 'horizontal' : 'vertical' }))))(
  'covers $name from outer edge to outer edge on $axis bars, behind them (#4531)', ({ horizontal, from, to, first, last, zoom }) => {
    const { bands, slot, plot, grid, firstBar } = category(horizontal, from, to, { zoom: [...zoom] as [number, number] });
    expect(bands).toHaveLength(1);
    const [band] = bands;
    // The row axis runs downwards from the first row, so the lower index is the smaller coordinate on both axes.
    expect(band!.along[0]).toBeCloseTo(slot(first)[0], 3);
    expect(band!.along[1]).toBeCloseTo(slot(last)[1], 3);
    expect(band!.along[0]).toBeGreaterThanOrEqual(plot[0]! - 0.001);
    expect(band!.along[1]).toBeLessThanOrEqual(plot[1]! + 0.001);
    const across = horizontal ? [grid.x, grid.x + grid.width] : [grid.y, grid.y + grid.height];
    expect(band!.across).toEqual([expect.closeTo(across[0]!, 3), expect.closeTo(across[1]!, 3)]);
    expect(firstBar).toBeGreaterThan(band!.order);
  });

it.each([undefined, { header: 'Equipment', byCategory: new Map(ROWS.map((x, n) => [x, { group: n < 2 ? 'One' : 'Two', label: x }])) }])(
  'covers whole rows on a fixed row pitch, across a group border too (#4531)', rowGroups => {
    const { bands, slot } = category(true, 'B', 'C', { rowPitch: 40, rowGroups });
    expect(bands.map(band => band.along)).toEqual([[expect.closeTo(slot(1)[0], 3), expect.closeTo(slot(2)[1], 3)]]);
  });

it('draws no band when Zoom shows none of the selected categories', () => {
  expect(category(true, 'A', 'B', { zoom: [70, 100] }).bands).toEqual([]);
  chart.dispose();
  expect(category(false, 'E', 'E', { zoom: [0, 50] }).bands).toEqual([]);
});

it('draws no band for a range whose category is no longer on the axis', () => {
  expect(category(true, 'B', 'gone').bands).toEqual([]);
});

const hour = (n: number) => `2026-11-18T${String(n).padStart(2, '0')}:00:00`;
const time = (kind: 'bar' | 'line', from: number, to: number, over: { zoom?: [number, number]; buckets?: number } = {}) => draw({
  horizontal: false, xType: 'time', zoom: over.zoom ?? [0, 100], selection: { from: hour(from), to: hour(to) },
  displayed: [{ id: 'a', name: 'A', color: 'chart-blue', kind, points: Array.from({ length: over.buckets ?? 6 }, (_, i) => [hour(i), i + 3]) }],
} as Partial<ChartOptionInput>);

// Pixels measured before #4531. Bars stand centred on their bucket's start.
it.each([
  { name: 'bars in the middle', kind: 'bar', from: 2, to: 3, at: [355, 477] },
  { name: 'the first bar', kind: 'bar', from: 0, to: 1, at: [113, 234] },
  { name: 'a line in the middle', kind: 'line', from: 2, to: 3, at: [343, 489] },
  { name: 'the first point of a line', kind: 'line', from: 0, to: 1, at: [52, 198] },
  { name: 'bars from before a zoomed edge', kind: 'bar', from: 1, to: 3, at: [52, 260], zoom: [40, 100] },
  { name: 'a line from before a zoomed edge', kind: 'line', from: 1, to: 3, at: [52, 295], zoom: [40, 100] },
] as { name: string; kind: 'bar' | 'line'; from: number; to: number; at: number[]; zoom?: [number, number] }[])('keeps the pixels of $name on a time axis (#4531)', ({ kind, from, to, at, zoom }) => {
  const { bands } = time(kind, from, to, { zoom });
  expect(bands.map(band => band.along.map(Math.round))).toEqual([at]);
});

it.each([
  { name: 'the last bar', kind: 'bar', from: 5, to: 6, at: [719, 780] },
  { name: 'the last two bars', kind: 'bar', from: 4, to: 6, at: [598, 780] },
  // A line's last point stands on the plot's right edge, so nothing of its bucket is left to cover.
  { name: 'the last point of a line', kind: 'line', from: 5, to: 6, at: [772, 780] },
  { name: 'the last two points of a line', kind: 'line', from: 4, to: 6, at: [634, 780] },
] as const)('covers a time range that ends after $name up to the plot edge (#4531)', ({ kind, from, to, at }) => {
  const { bands } = time(kind, from, to);
  expect(bands.map(band => band.along.map(Math.round))).toEqual([at]);
});

it('draws no band when Zoom shows none of the selected time range', () => {
  expect(time('bar', 0, 1, { zoom: [60, 100] }).bands).toEqual([]);
});

// Six hourly points: the axis spans five hours, so 60% ends exactly on the fourth point and a little less ends just before it.
it.each([59.9, 59.97, 59.999])('draws no band for a time range that starts after a visible end of %s percent (#4531)', end => {
  expect(time('line', 3, 4, { zoom: [0, end] }).bands).toEqual([]);
});

it('keeps the strip of a time range whose first point is the visible end (#4531)', () => {
  expect(time('line', 3, 4, { zoom: [0, 60] }).bands.map(band => band.along.map(Math.round))).toEqual([[772, 780]]);
});

it.each(['bar', 'line'] as const)('shows the band of the only bucket of a %s chart (#4531)', kind => {
  const { bands, plot } = time(kind, 0, 1, { buckets: 1 });
  expect(bands).toHaveLength(1);
  expect(bands[0]!.along[1]! - bands[0]!.along[0]!).toBeGreaterThanOrEqual(8);
  expect(bands[0]!.along[1]).toBeLessThanOrEqual(plot[1]!);
});
