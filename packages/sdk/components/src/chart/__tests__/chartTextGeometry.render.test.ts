import type { ECharts, EChartsCoreOption } from 'echarts/core';
import { afterEach, describe, expect, it } from 'vitest';
import { itemAt } from '../../itemAt';
import type { ChartSeries } from '../AnalysisChartFrame';
import { boxPlotData } from '../boxPlotOption';
import { buildChartOption } from '../buildChartOption';
import { setChartTextMeasurer } from '../chartTextMeasure';
import { baselineInput } from '../__fixtures__/baselineInput';
import { buildHeatmapOption, type HeatmapSpec } from '../heatmapOption';
import type { ChartReferenceMark } from '../referenceMarks';
import { topNData } from '../topNBar';
import { engineFor, installTestMeasure, overlaps, read, rooted, widthOf, within, type Box, type Drawing, type DrawnText } from './drawnText';

installTestMeasure();
afterEach(() => { installTestMeasure(); });

const LINE = 12;
const names = (count: number, name = 'Station') => Array.from({ length: count }, (_, i) => `${name} ${i + 101}`);
const topN = (values: readonly number[], { labels = names(values.length), unit = 's', ...more }: { labels?: readonly string[]; unit?: string; referenceMarks?: ChartReferenceMark[]; valueFormat?: (value: number) => string } = {}) =>
  topNData({ kind: 'topNBar', topN: values.length, items: values.map((value, i) => ({ id: String(i), label: itemAt(labels, i), value, colorToken: 'chart-series-1' })), ...more }, 'en', unit).option([]);
const bars = (id: string, categories: readonly string[], values: readonly number[]): ChartSeries => ({ id, name: id, color: 'chart-blue', kind: 'bar', points: categories.map((x, i) => [x, itemAt(values, i)]) });
type More = NonNullable<Parameters<typeof baselineInput>[0]>;
/** Bars of a Frame with every value selected. */
const frame = (values: readonly number[], more: More = {}) => {
  const categories = names(values.length);
  const displayed = more.displayed ?? [bars('a', categories, values)];
  return buildChartOption(baselineInput({
    displayed, categories, stacked: false, extremes: undefined, activeCategory: undefined, markLines: undefined, rowPitch: undefined,
    selectedPointKeys: displayed.flatMap(({ id }) => categories.map(x => JSON.stringify([id, x]))), ...more,
  }));
};
const heatmap = (rows: string[], rowFloor?: number) => {
  const xLabels = ['A', 'B'];
  const cells = rows.flatMap((y, j) => xLabels.map((x, i) => ({ x, y, value: i + j })));
  const spec: HeatmapSpec = { kind: 'heatmap', xLabels, yLabels: rows, cells };
  return buildHeatmapOption({ spec, cells, rows: [], scale: undefined, validThreshold: true, ramp: undefined, plotSize: { width: 0, height: 0 }, heatmapGrid: null, rowFloor, effectiveControlledKey: null, isOutlinedKey: () => false, valueText: String });
};
const boxPlot = (more: { referenceMarks: ChartReferenceMark[] }) => boxPlotData({ kind: 'boxPlot', whisker: 'minMax', groups: names(3).map((label, i) => ({ id: String(i), label, stats: { min: 0.001, q1: 0.002, median: 0.003, q3: 0.004, max: 0.009 } })), ...more }, 'en', 's').option([]);

function drawn<T>(option: EChartsCoreOption, width: number, height: number, visit: (chart: ECharts) => T): T {
  const chart = engineFor(width, height);
  try { chart.setOption(rooted(option)); return visit(chart); } finally { chart.dispose(); }
}
/** What of a text must lie on its bar: all its lines but the free part of the first and the last one. */
const ink = ({ text, box }: DrawnText): Box => {
  const height = (text.split('\n').length - 1) * LINE + 0.7 * LINE;
  return { ...box, y: box.y + (box.height - height) / 2, height };
};
/** Every value lies in its bar or clear of the bars, in the plot, off every other text. */
function expectClear(drawing: Drawing, isValue: (text: string) => boolean) {
  const values = drawing.marks.filter(({ text }) => isValue(text));
  for (const value of values) {
    expect(within(value.box, { ...drawing.plot, y: 0, height: drawing.plot.y + drawing.plot.height }), `${value.text} in the plot`).toBe(true);
    for (const bar of drawing.bars) if (overlaps(bar, value.box)) expect(within(ink(value), bar), `${value.text} is not cut by a bar's end`).toBe(true);
    for (const other of [...drawing.marks, ...drawing.rows, ...drawing.columns]) if (other !== value) expect(overlaps(value.box, other.box), `${value.text} on ${other.text}`).toBe(false);
  }
  return values.length;
}

describe('a declared reference line', () => {
  const VALUE = 0.0051;
  const limits: ChartReferenceMark[] = [{ type: 'line', axis: 'x', value: VALUE, label: 'Target' }];
  const levels: ChartReferenceMark[] = [{ type: 'line', axis: 'y', value: VALUE, label: 'Target' }];
  /** Px of each drawn reference line along the value axis, and where its value stands. */
  const lineAndValue = (chart: ECharts, axis: 'x' | 'y', value = VALUE) => {
    const lines = chart.getZr().storage.getDisplayList(true).flatMap(element => {
      const { type, shape } = element as unknown as { type: string; shape: { x1: number; y1: number } };
      return type === 'ec-line' ? [axis === 'x' ? shape.x1 : shape.y1] : [];
    });
    return { lines, at: Number(chart.convertToPixel(`${axis}Axis`, value)) };
  };
  const pair = [0.013, 0.00715];
  const cases: [string, EChartsCoreOption, 'x' | 'y', number?][] = [
    ['Top N', topN(pair, { referenceMarks: limits }), 'x'],
    ['horizontal bars', frame(pair, { referenceMarks: limits, valueFormat: v => v.toFixed(3) }), 'x'],
    ['vertical bars', frame(pair, { horizontal: false, referenceMarks: levels, valueFormat: v => v.toFixed(3) }), 'y'],
    ['negative bars', frame(pair.map(value => -value), { referenceMarks: [{ type: 'line', axis: 'x', value: -VALUE, label: 'Target' }], valueFormat: v => v.toFixed(3) }), 'x', -VALUE],
    ['negative vertical bars', frame(pair.map(value => -value), { horizontal: false, referenceMarks: [{ type: 'line', axis: 'y', value: -VALUE, label: 'Target' }], valueFormat: v => v.toFixed(3) }), 'y', -VALUE],
    ['zoomed bars', frame([...pair, 0.011, 0.0092], { zoom: [0, 50], referenceMarks: limits, valueFormat: v => v.toFixed(3) }), 'x'],
    ['grouped bars', frame(pair, { displayed: [bars('a', names(2), pair), bars('b', names(2), [0.006, 0.0125])], referenceMarks: limits, valueFormat: v => v.toFixed(3) }), 'x'],
    ['stacked bars', frame(pair, { displayed: [bars('a', names(2), pair), bars('b', names(2), [0.006, 0.0125])], stacked: true, selectedPointKeys: undefined, referenceMarks: limits, valueFormat: v => v.toFixed(3) }), 'x'],
    ['a box plot', boxPlot({ referenceMarks: levels }), 'y'],
  ];
  it.each(cases)('stands at its exact value, clear of the values: %s', (_, option, axis, value) => {
    for (const [width, height] of [[340, 170], [550, 320], [420, 210]] as const) drawn(option, width, height, chart => {
      const { lines, at } = lineAndValue(chart, axis, value);
      expect(lines).toHaveLength(1);
      // The engine draws a thin line on whole px.
      expect(Math.abs(itemAt(lines, 0) - at), `${width}x${height}`).toBeLessThanOrEqual(1);
      expectClear(read(chart), text => / s$/.test(text));
    });
  });
  it('keeps the line that ends the value axis of a chart with a band', () => {
    const marks: ChartReferenceMark[] = [{ type: 'band', axis: 'x', from: 0.001, to: 0.002, label: 'Band' }, { type: 'line', axis: 'x', value: 0.0149, label: 'Target' }];
    drawn(topN([0.013, 0.00715], { referenceMarks: marks }), 550, 320, chart => {
      const { lines, at } = lineAndValue(chart, 'x', 0.0149);
      expect(lines).toHaveLength(1);
      expect(Math.abs(itemAt(lines, 0) - at)).toBeLessThanOrEqual(1);
    });
  });
});

describe('a value on several lines', () => {
  const lines = (value: number) => `${value}\ns`;
  const isValue = (text: string) => /^-?\d+\ns/.test(text);
  const nine = Array.from({ length: 9 }, (_, i) => 100 - i);
  const mixed = [100, 55, 8, -3, -40, -90];
  const two = [bars('a', names(4), [90, 40, 70, 8]), bars('b', names(4), [30, 88, 12, 60])];
  it.each<[string, () => EChartsCoreOption]>([
    ['Top N', () => topN(nine, { valueFormat: lines, unit: '' })],
    ['Top N with a unit', () => topN(nine, { valueFormat: lines })],
    ['horizontal bars', () => frame(nine, { valueFormat: lines, unit: '' })],
    ['vertical bars', () => frame(nine, { horizontal: false, valueFormat: lines, unit: '' })],
    ['horizontal bars of both signs', () => frame(mixed, { valueFormat: lines, unit: '' })],
    ['vertical bars of both signs', () => frame(mixed, { horizontal: false, valueFormat: lines, unit: '' })],
    ['zoomed bars', () => frame(nine, { zoom: [0, 40], valueFormat: lines, unit: '' })],
    ['grouped bars', () => frame([1, 1, 1, 1], { displayed: two, valueFormat: lines, unit: '' })],
    ['grouped vertical bars', () => frame([1, 1, 1, 1], { displayed: two, horizontal: false, valueFormat: lines, unit: '' })],
  ])('is placed as the block that is drawn: %s', (_, option) => {
    let written = 0;
    for (const [width, height] of [[340, 170], [340, 320], [550, 170], [550, 420]] as const) written += drawn(option(), width, height, chart => expectClear(read(chart), isValue));
    expect(written).toBeGreaterThan(0);
  });
  it('keeps off the label of a reference line on several lines', () => {
    for (let value = 50; value <= 100; value += 2) for (const width of [340, 550]) drawn(topN([100, value], { unit: '%', referenceMarks: [{ type: 'line', axis: 'x', value: 70, label: 'Upper\nlimit' }] }), width, 120,
      chart => expectClear(read(chart), text => / %$/.test(text)));
  });
});

describe('the room lent to the grid of a dense chart', () => {
  const dense = () => topN(Array.from({ length: 80 }, (_, i) => 80 - i));
  const gridOf = (chart: ECharts) => (chart as unknown as { getModel: () => { getComponent: (type: string) => { option: Record<string, unknown> } } }).getModel().getComponent('grid').option;
  const declared = { containLabel: true, top: 12, bottom: 12 };
  /** Draws, and runs `during` in the middle of the layout, when the engine asks for the first row name. */
  function drawWith(chart: ECharts, during: () => void) {
    let asked = false;
    setChartTextMeasurer(text => {
      if (!asked && text.startsWith('Station')) { asked = true; during(); }
      return widthOf(text);
    });
    chart.setOption(rooted(dense()));
    expect(asked).toBe(true);
  }
  it('is given back when the pass fails, before any other chart draws', () => {
    const chart = engineFor(340, 170);
    try {
      expect(() => drawWith(chart, () => { throw new Error('Synthetic measuring failure'); })).toThrow('Synthetic measuring failure');
      expect(gridOf(chart)).toMatchObject(declared);
      setChartTextMeasurer(widthOf);
      expect(gridOf(chart)).toEqual(drawn(dense(), 340, 170, other => ({ ...gridOf(other) })));
    } finally { chart.dispose(); }
  });
  it('is given back when the chart is disposed of after a failed first draw', () => {
    const chart = engineFor(340, 170);
    let grid: Record<string, unknown> | undefined;
    expect(() => drawWith(chart, () => { grid = gridOf(chart); throw new Error('Synthetic measuring failure'); })).toThrow();
    chart.dispose();
    expect(grid).toMatchObject(declared);
  });
  it('stays with its chart while another one draws in the middle of the pass', () => {
    const alone = drawn(dense(), 340, 170, chart => read(chart).plot);
    const chart = engineFor(340, 170);
    try {
      drawWith(chart, () => { drawn(topN([3, 2, 1], { labels: ['A', 'B', 'C'] }), 340, 170, () => undefined); });
      expect(read(chart).plot).toEqual(alone);
      expect(gridOf(chart)).toMatchObject(declared);
    } finally { chart.dispose(); }
  });
});

/** Free px between the lines of two row names; a dot counts as its 3px of ink. */
const clearance = (dot: DrawnText, name: DrawnText) => {
  const at = dot.box.y + dot.box.height / 2;
  const [from, to] = [name.box.y, name.box.y + name.box.height];
  return Math.max(from - (at + 1.5), at - 1.5 - to);
};
const rowKinds: [string, (rows: string[]) => EChartsCoreOption][] = [
  ['Top N', rows => topN(rows.map((_, i) => rows.length - i), { labels: rows })],
  ['horizontal bars', rows => frame(rows.map((_, i) => i + 1), { selectedPointKeys: undefined })],
  ['negative bars', rows => frame(rows.map((_, i) => -i - 1), { selectedPointKeys: undefined })],
  ['grouped bars', rows => frame(rows.map(() => 1), { selectedPointKeys: undefined, displayed: [bars('a', rows, rows.map((_, i) => i)), bars('b', rows, rows.map((_, i) => i))] })],
  ['stacked bars', rows => frame(rows.map(() => 1), { selectedPointKeys: undefined, stacked: true, displayed: [bars('a', rows, rows.map((_, i) => i)), bars('b', rows, rows.map((_, i) => i))] })],
  ['a heatmap, from bottom to top', rows => heatmap(rows)],
];
describe.each(rowKinds)('the hidden-row tick of a row that is left out (#4560 M4): %s', (_, build) => {
  it('draws no · placeholder and places a 4px axis tick for each omitted row', () => {
    const chart = engineFor(550, 140);
    let ticksSeen = 0;
    try {
      chart.setOption(rooted(build(names(10))));
      for (let height = 140; height <= 330; height += 3) {
        chart.resize({ width: 550, height });
        const { rows } = read(chart);
        expect(rows.some(({ text }) => text === '·')).toBe(false);
        expect(rows.length).toBeGreaterThan(1);
        const tickCount = (chart.getZr().storage.getDisplayList(true) as unknown as { anid?: string; ignore?: boolean }[])
          .filter(el => el.anid?.startsWith('ticks_') && !el.ignore).length;
        if (rows.length < 10) {
          expect(tickCount, `at ${height}px`).toBe(10 - rows.length);
          ticksSeen += tickCount;
        }
      }
    } finally { chart.dispose(); }
    expect(ticksSeen, 'hidden-row ticks when rows are omitted').toBeGreaterThan(0);
  });
});
it('writes no dot under the names of ten rows at 550x170', () => {
  const { rows } = drawn(topN([10, 9, 8, 7, 6, 5, 4, 3, 2, 1]), 550, 170, read);
  expect(rows.map(({ index }) => index)).toEqual([0, 2, 4, 6, 8]);
  expect(rows.some(({ text }) => text === '·')).toBe(false);
});

describe('rows of a declared height', () => {
  const apart = ({ rows }: Drawing) => rows.forEach((row, i) => rows.slice(i + 1).forEach(other => { expect(overlaps(row.box, other.box, 0.05), `${row.text} on ${other.text}`).toBe(false); }));
  it('lower than a line are thinned: a heatmap', () => {
    const drawing = drawn(heatmap(names(40), 6), 340, 170, read);
    apart(drawing);
    expect(drawing.rows.length).toBeGreaterThan(3);
    expect(drawing.rows.length).toBeLessThan(40);
  });
  it.each<[string, More]>([['plain', {}], ['in groups', { rowGroups: { header: 'Hall', byCategory: new Map(names(30).map(name => [name, { group: 'G' }])) } }]])('lower than a line are thinned: a fixed pitch, %s', (_, more) => {
    const drawing = drawn(frame(names(30).map((_unused, i) => i + 1), { selectedPointKeys: undefined, rowPitch: 24, ...more }), 600, 260, read);
    apart(drawing);
    expect(drawing.rows.length).toBeGreaterThan(3);
    expect(drawing.rows.length).toBeLessThan(30);
  });
  it.each([12, 13, 18])('of a line or more keep every name: %ipx', height => {
    const drawing = drawn(heatmap(names(20), height), 340, height * 20 + 64, read);
    expect(drawing.rows.map(({ text }) => text)).toEqual(names(20));
  });
});

describe('a short name', () => {
  it('may be shared by items of one full name, and by no other', () => {
    const same = 'Station dew point probe A long category';
    const { rows } = drawn(topN([14, 12], { labels: [same, same] }), 340, 170, read);
    expect(rows.map(({ text }) => text)).toEqual([itemAt(rows, 0).text, itemAt(rows, 0).text]);
    expect(itemAt(rows, 0).text).toMatch(/^Station.*…$/);
    const other = drawn(topN([14, 12, 10], { labels: [same, same, 'Packing line of the second hall, north'] }), 340, 170, read).rows.map(({ text }) => text);
    expect(other[0]).toBe(other[1]);
    expect(other[2]).toMatch(/^Packing.*…$/);
  });
});

describe('600 rows', () => {
  it.each([['Top N', 0], ['horizontal bars', 1]] as const)('make no label for unnamed rows and draw 4px ticks only for omitted rows (#4560 M4): %s', (_, kind) => {
    drawn(itemAt(rowKinds, kind)[1](names(600)), 550, 320, chart => {
      const elements: string[] = [];
      const root = chart.getZr().storage.getRoots() as unknown as { traverse?: (visit: (element: { anid?: string }) => void) => void }[];
      for (const group of root) group.traverse?.(element => { if (element.anid) elements.push(element.anid); });
      const named = read(chart).rows.length;
      expect(named).toBeGreaterThan(10);
      expect(elements.filter(id => id.startsWith('label_')).length).toBeLessThan(named + 20);
      const tickCount = elements.filter(id => id.startsWith('ticks_')).length;
      expect(tickCount).toBeGreaterThanOrEqual(600 - named);
      expect(tickCount).toBeLessThanOrEqual(600 - named + 1);
    });
  });
});
