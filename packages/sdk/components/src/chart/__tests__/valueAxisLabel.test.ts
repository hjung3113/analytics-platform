// @vitest-environment node
import * as echarts from 'echarts/core';
import { BarChart, BoxplotChart, CustomChart, LineChart, ScatterChart } from 'echarts/charts';
import { BrushComponent, DataZoomComponent, GridComponent, MarkAreaComponent, MarkLineComponent, ToolboxComponent, TooltipComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import { describe, expect, it } from 'vitest';
import { buildChartOption, resolveChartPalette } from '../buildChartOption';
import { histogramData } from '../histogram';
import { boxPlotData } from '../boxPlotOption';
import { paretoData } from '../paretoOption';
import { scatterData } from '../scatterOption';
import { baselineInput } from '../__fixtures__/baselineInput';
import tallSource from '../__fixtures__/valueAxisTall.json';
import { CHART_ECHARTS_THEME } from '../chartMarks';
import type { BoxPlotSpec, HistogramSpec, ParetoSpec, ScatterSpec } from '../AnalysisChart';
import type { ChartSeries } from '../AnalysisChartFrame';
import { itemAt } from '../../itemAt';

echarts.use([LineChart, BarChart, CustomChart, ScatterChart, BoxplotChart, BrushComponent, DataZoomComponent, GridComponent, MarkAreaComponent, MarkLineComponent, ToolboxComponent, TooltipComponent, SVGRenderer]);

type Label = { hideOverlap?: boolean; formatter?: unknown };
type ValueAxis = { axisLabel?: Label; show?: boolean; min?: unknown; max?: unknown };
type Option = { grid?: unknown; xAxis: unknown; yAxis: ValueAxis | ValueAxis[] };
const axes = (option: unknown) => { const axis = (option as Option).yAxis; return Array.isArray(axis) ? axis : [axis]; };
/** The value axes a reader sees: a hidden layout axis (`show: false`), as the box plot's second one, has no labels. */
const shownAxes = (option: unknown) => axes(option).filter(axis => axis.show !== false);
/** The same option with the overlap hiding off: what the value axes draw without it. */
function unhid(option: unknown) {
  const valueAxes = axes(option).map(axis => ({ ...axis, axisLabel: { ...axis.axisLabel, hideOverlap: false } }));
  return { ...(option as object), yAxis: Array.isArray((option as Option).yAxis) ? valueAxes : valueAxes[0] };
}

const histogram: HistogramSpec = { kind: 'histogram', xUnit: 's', xLabel: 'Duration', values: [0.2, 0.4, 0.6, 0.9, 1.1, 1.4, 1.6, 2.2, 2.9, 3.3] };
/** A histogram whose tallest bin has 77: ECharts' default scale tops at 80; a single split would round that to 100. */
const histogram77: HistogramSpec = { kind: 'histogram', xUnit: 's', xLabel: 'Duration', bins: [{ start: 0, end: 1, count: 3 }, { start: 1, end: 2, count: 77 }] };
const scatter: ScatterSpec = { kind: 'scatter', xUnit: 'mm', xLabel: 'Width', yLabel: 'Duration', points: [{ id: 'p', x: 1, y: 2 }, { id: 'q', x: 3, y: 7.7 }] };
/** The category-cell x axis with grouped rows: the decorator moves the grid to leave room for the cell labels and group spans. */
const groupedScatter: ScatterSpec = { ...scatter, xCategories: { order: ['a', 'b', 'c'], groups: { header: 'Rack', byCategory: new Map([['a', { group: 'R1' }], ['b', { group: 'R1' }], ['c', { group: 'R2' }]]) } },
  points: [{ id: 'a', category: 'a', x: null, y: 12 }, { id: 'b', category: 'b', x: null, y: 2 }, { id: 'c', category: 'c', x: null, y: 3 }] };
const stats = { min: 1, q1: 2, median: 3, q3: 4, max: 5 };
const boxPlot: BoxPlotSpec = { kind: 'boxPlot', whisker: 'minMax', groups: [{ id: 'a', label: 'A', stats }, { id: 'b', label: 'B', stats: { ...stats, max: 7.7, outliers: [9], n: 12 } }] };
const pareto: ParetoSpec = { kind: 'pareto', items: [{ id: 'a', label: 'A', value: 40 }, { id: 'b', label: 'B', value: 30 }, { id: 'c', label: 'C', value: 15 }] };
const line = (values: [string, number][]): ChartSeries[] => [{ id: 'a', name: 'A', color: 'chart-blue', points: values }];
const quarters = (a: number, b: number, c: number, d: number) => line([['Q1', a], ['Q2', b], ['Q3', c], ['Q4', d]]);
const rightLine: ChartSeries = { id: 'b', name: 'B', color: 'chart-series-3', axis: 'right', points: itemAt(quarters(12, 31, 9, 27), 0).points };
const rightAxisOption = { unit: '%', valueFormat: (v: number) => `${v}%` };
const frame = (displayed: ChartSeries[], extra: Record<string, unknown>) => {
  const input = baselineInput({ displayed, xType: 'category', horizontal: false, stacked: false, rowPitch: undefined, activeCategory: undefined, extremes: undefined, markLines: undefined, ...extra });
  return buildChartOption({ ...input, palette: resolveChartPalette(input.displayed) });
};

/** A category label of `count` lines: the grid gives their rows to the x axis, so the plot shrinks below what the chart height suggests. */
const lines = (count: number) => Array.from({ length: count }, (_, i) => `L${i + 1}`).join('\n');
/** The reviewer's repro: a seven-line category leaves the 194px Pareto a 48px plot. */
const multiLinePareto: ParetoSpec = { ...pareto, items: [{ id: 'a', label: lines(7), value: 40 }, pareto.items[1]!, pareto.items[2]!] };
const multiLineBox: BoxPlotSpec = { kind: 'boxPlot', whisker: 'minMax', groups: [{ id: 'a', label: lines(8), stats: { min: 5, q1: 20, median: 30, q3: 40, max: 45 } }, boxPlot.groups[1]!] };
const tallScaleRight: ChartSeries = { ...rightLine, points: itemAt(quarters(85, 60, 30, 95), 0).points };
const multiLineFrame: ChartSeries[] = [line([['Q1', 12], [lines(8), 31], ['Q3', 9], ['Q4', 27]])[0]!, tallScaleRight];
/** The category-cell scatter with a nine-line cell, on its grouped grid or its plain one. */
const multiLineScatter = (groups?: NonNullable<ScatterSpec['xCategories']>['groups']): ScatterSpec => {
  const cell = lines(9);
  return { ...scatter, xCategories: { order: [cell, 'b', 'c'], ...groups }, points: [{ id: 'a', category: cell, x: null, y: 12 }, { id: 'b', category: 'b', x: null, y: 2 }, { id: 'c', category: 'c', x: null, y: 3 }] };
};

/** What main (29b4e2fea) drew on each vertical value axis at `TALL` size, recorded there by a throwaway generator: the labels a reader sees and the extent of each. */
const { width: TALL_WIDTH, height: TALL_HEIGHT, ...mainTall } = tallSource;
type Built = { name: keyof typeof mainTall; option: unknown };
/** Each vertical value axis the rule covers, built as its kind builds it. */
const kinds: Built[] = [
  { name: 'histogram', option: histogramData(histogram, 'en').option([]) },
  { name: 'histogram 77', option: histogramData(histogram77, 'en').option([]) },
  { name: 'scatter', option: scatterData(scatter, 'en', 's').option([]) },
  { name: 'grouped scatter', option: scatterData(groupedScatter, 'en', 's').option([]) },
  { name: 'box plot', option: boxPlotData(boxPlot, 'en', 's').option([]) },
  { name: 'pareto', option: paretoData(pareto, 'en', 'ea').option([]) },
  { name: 'frame line', option: frame(quarters(12, 31, 9, 27), {}) },
  { name: 'frame with a right axis', option: frame([...quarters(12, 31, 9, 27), rightLine], { rightAxis: rightAxisOption }) },
  { name: 'frame fitted line', option: frame(quarters(12, 77, 9, 27), { yFit: true }) },
];

/** A zrender bounding box after its element's transform: `x`, `y` is the top-left corner. */
type Box = { x: number; y: number; width: number; height: number; applyTransform: (m: unknown) => void; clone: () => Box };
type TextElement = { style: { text?: unknown }; getBoundingRect: () => Box; transform: unknown };
type Model = { getComponent: (type: string, i: number) => { axis?: { scale?: { getExtent: () => number[] } }; coordinateSystem?: { getRect: () => Box } } };
type Drawn = { text: string; top: number; bottom: number };
type Read = { labels: (side: 'left' | 'right') => Drawn[]; extent: (axis: number) => [number, number] };
/** Renders an option as `EChart` draws it (the chart theme, 880px wide) and hands back what it drew. */
function draw(option: unknown, height: number, run: (read: Read) => void) {
  const chart = echarts.init(null, CHART_ECHARTS_THEME, { renderer: 'svg', ssr: true, width: TALL_WIDTH, height });
  try {
    chart.setOption({ ...(option as object), animation: false });
    const model = (chart as unknown as { getModel: () => Model }).getModel();
    const plot = model.getComponent('grid', 0).coordinateSystem!.getRect();
    // zrender leaves an ignored element out of its display list, so a hidden label is absent here.
    const texts = chart.getZr().storage.getDisplayList().filter(element => {
      const text = element as unknown as TextElement;
      // A value label is a number, with the Pareto's trailing `%`.
      return typeof text.style?.text === 'string' && Number.isFinite(Number(text.style.text.replace(/%$/, '')));
    }) as unknown as TextElement[];
    const labels = (side: 'left' | 'right') => texts.flatMap(text => {
      const box = text.getBoundingRect().clone();
      if (text.transform) box.applyTransform(text.transform);
      const centre = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      const beside = side === 'left' ? centre.x < plot.x : centre.x > plot.x + plot.width;
      // The axis name sits above the plot: a value label is centred on its split line, inside the plot's rows.
      return beside && centre.y >= plot.y - 1 && centre.y <= plot.y + plot.height + 1 ? [{ text: text.style.text as string, top: box.y, bottom: box.y + box.height }] : [];
    }).sort((a, b) => a.top - b.top);
    run({ labels, extent: axis => model.getComponent('yAxis', axis).axis!.scale!.getExtent() as [number, number] });
  } finally { chart.dispose(); }
}
/** The data extent of each of the first `count` value axes as an option draws it. */
function extents(option: unknown, height: number, count: number): [number, number][] {
  const drawn: [number, number][] = [];
  draw(option, height, read => { for (let axis = 0; axis < count; axis++) drawn.push(read.extent(axis)); });
  return drawn;
}
/** The extent of the first value axis as an option draws it. */
function valueExtent(option: unknown, height: number): [number, number] { return extents(option, height, 1)[0]!; }
/** Adjacent labels may touch (ECharts hides from a real overlap) but never share a row. */
function expectSeparateRows(labels: Drawn[]) {
  for (const pair of labels.slice(1).map((label, i) => [itemAt(labels, i), label])) { const upper = itemAt(pair, 0); const lower = itemAt(pair, 1); expect(lower?.top, `${upper.text} over ${lower?.text}`).toBeGreaterThanOrEqual(upper.bottom - 0.5); }
}
/** What every vertical value axis owes a plot, however short: each axis shows at least `least` labels, no two labels share a row, and hiding moves no extent. */
function expectReadableScale(option: unknown, height: number, least = 1) {
  const all = axes(option);
  const shown = shownAxes(option);
  const plain = extents(unhid(option), height, all.length);
  draw(option, height, ({ labels, extent }) => {
    expect(shown).not.toHaveLength(0);
    for (const [index] of shown.entries()) {
      const side = index === 0 ? 'left' : 'right';
      const visible = labels(side);
      expect(visible.length, `${side} labels`).toBeGreaterThanOrEqual(least);
      expectSeparateRows(visible);
      expect(extent(index)).toEqual(plain[index]);
    }
  });
}

describe('vertical value-axis labels that overlap are hidden (#3462)', () => {
  it('every vertical value axis hides them, over the label settings its kind keeps', () => {
    for (const kind of kinds) for (const [index, axis] of shownAxes(kind.option).entries()) expect(axis.axisLabel?.hideOverlap, `${kind.name} axis ${index}`).toBe(true);
    expect(shownAxes(kinds[2]!.option)[0]!.axisLabel).toMatchObject({ showMinLabel: false, showMaxLabel: false });
    expect(shownAxes(kinds[5]!.option)[1]!.axisLabel?.formatter).toBe('{value}%');
  });

  it('a tall chart draws the value labels and extents main drew', () => {
    for (const kind of kinds) {
      const recorded = mainTall[kind.name];
      expect(shownAxes(kind.option)).toHaveLength(recorded.length);
      draw(kind.option, TALL_HEIGHT, ({ labels, extent }) => {
        for (const [index, axis] of recorded.entries()) {
          expect(labels(index === 0 ? 'left' : 'right').map(label => label.text).sort(), kind.name).toEqual(axis.labels);
          expect(extent(index), kind.name).toEqual(axis.extent);
        }
      });
    }
  });

  it('a histogram of 77 at 122px shows labels that no longer touch and never a 100', () => {
    const option = histogramData(histogram77, 'en').option([]);
    expectReadableScale(option, 122);
    // ECharts' default scale of 0–77 tops at 80, not at 100.
    expect(valueExtent(option, 122)).toEqual([0, 80]);
    draw(option, 122, ({ labels }) => { expect(labels('left').every(label => Number(label.text) <= 40)).toBe(true); });
  });

  it('a scatter at 164px shows a scale of at least two labels inside the fitted extent', () => {
    const option = scatterData(scatter, 'en', 's').option([]);
    expectReadableScale(option, 164, 2);
    draw(option, 164, ({ labels }) => { expect(labels('left').every(label => Number(label.text) > 1.715 && Number(label.text) < 7.985)).toBe(true); });
    expectReadableScale(scatterData(groupedScatter, 'en', 's').option([]), 267, 2);
  });

  it('a short Pareto keeps its percent labels on the right axis, and a short box plot its scale', () => {
    const option = paretoData(pareto, 'en', 'ea').option([]);
    expectReadableScale(option, 120, 2);
    draw(option, 120, ({ labels }) => { expect(labels('right').every(label => label.text.endsWith('%'))).toBe(true); });
    expectReadableScale(boxPlotData(boxPlot, 'en', 's').option([]), 120, 2);
  });

  // A multi-line category takes the grid's rows, so the plot is far shorter than the chart height says. The Frame's vertical
  // grid has no `containLabel`, so its category does not: there the chart itself is short.
  it.each([
    ['Pareto with a seven-line category at 194px', 194, () => paretoData(multiLinePareto, 'en', 'ea').option([])],
    ['box plot with an eight-line category at 194px', 194, () => boxPlotData(multiLineBox, 'en', 's').option([])],
    ['grouped category scatter with a nine-line cell at 250px', 250, () => scatterData(multiLineScatter(groupedScatter.xCategories!.groups), 'en', 's').option([])],
    ['category scatter with a nine-line cell at 234px', 234, () => scatterData(multiLineScatter(), 'en', 's').option([])],
    ['Frame chart with a right axis and an eight-line category at 110px', 110, () => frame(multiLineFrame, { rightAxis: rightAxisOption })],
  ])('%s keeps its value labels apart', (_name, height, option) => { expectReadableScale(option(), height); });

  it('a zoomed Frame chart keeps them apart', () => {
    expectReadableScale(frame(quarters(12, 31, 9, 27), { zoom: [25, 75] }), 130);
  });
});

describe('what the tick-count design broke stays as it is on main', () => {
  it('a negative-only scale keeps the zero endpoint ECharts gives it', () => {
    const negative = quarters(-26, -21, -24, -22);
    const negativeBox: BoxPlotSpec = { kind: 'boxPlot', whisker: 'minMax', groups: [{ id: 'a', label: 'A', stats: { min: -26, q1: -25, median: -24, q3: -23, max: -21 } }] };
    for (const extra of [{}, { yFit: true }, { negativeShares: true }]) expectReadableScale(frame(negative, extra), 150);
    // ECharts includes the zero at the free end of an all-negative scale whose minimum is left open.
    expect(valueExtent(frame(negative, { negativeShares: true }), 150)).toEqual([-30, 0]);
    for (const spec of [negativeBox, { ...negativeBox, whisker: 'tukey' as const }]) {
      const option = boxPlotData(spec, 'en', 's').option([]);
      expectReadableScale(option, 150);
      expect(valueExtent(option, 150)).toEqual([-30, 0]);
    }
  });

  it('a fitted scatter keeps its padded upper bound', () => {
    const option = scatterData(scatter, 'en', 's').option([]);
    const extent = valueExtent(option, 164);
    // 1–7.7 with its 5% padding: not the 1–8 a coarser scale would round it to.
    expect(extent[0]).toBeCloseTo(1.715);
    expect(extent[1]).toBeCloseTo(7.985);
  });

  it('very small finite magnitudes draw a finite scale', () => {
    const tinyScatter: ScatterSpec = { ...scatter, points: [{ id: 'p', x: 1e-9, y: 2e-9 }, { id: 'q', x: 3e-9, y: 7.7e-9 }] };
    const tinyStats = { min: 1e-9, q1: 2e-9, median: 3e-9, q3: 4e-9, max: 5e-9 };
    const tinyPareto: ParetoSpec = { kind: 'pareto', items: [{ id: 'a', label: 'A', value: 1e-9 }, { id: 'b', label: 'B', value: 0.5e-9 }] };
    const drawn: [unknown, number][] = [
      [frame(quarters(1e-9, 2e-9, 1.5e-9, 1.2e-9), {}), 150], [frame(quarters(1e-9, 2e-9, 1.5e-9, 1.2e-9), { yFit: true }), 150],
      [scatterData(tinyScatter, 'en', 's').option([]), 164], [boxPlotData({ kind: 'boxPlot', whisker: 'minMax', groups: [{ id: 'a', label: 'A', stats: tinyStats }] }, 'en', 's').option([]), 150],
      [paretoData(tinyPareto, 'en', 'ea').option([]), 150],
      [histogramData({ ...histogram77, bins: [{ start: 0, end: 1e-9, count: 3 }, { start: 1e-9, end: 2e-9, count: 77 }] }, 'en').option([]), 122],
    ];
    for (const [option, height] of drawn) expect(valueExtent(option, height).every(Number.isFinite), JSON.stringify(valueExtent(option, height))).toBe(true);
  });
});
