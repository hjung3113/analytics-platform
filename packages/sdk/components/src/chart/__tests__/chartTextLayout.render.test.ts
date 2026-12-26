import type { EChartsCoreOption } from 'echarts/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { boxPlotData } from '../boxPlotOption';
import { buildChartOption } from '../buildChartOption';
import { baselineInput } from '../__fixtures__/baselineInput';
import { token } from '../EChart';
import { buildHeatmapOption, type HeatmapSpec } from '../heatmapOption';
import { paretoData } from '../paretoOption';
import type { ChartReferenceMark } from '../referenceMarks';
import { topNData } from '../topNBar';
import type { ChartSeries } from '../AnalysisChartFrame';
import { itemAt } from '../../itemAt';
import { draw, engineFor, measured, overlaps, read, rooted, installTestMeasure, widthOf, within, type Box, type DrawnText, type Drawing } from './drawnText';

installTestMeasure();
beforeEach(() => { measured.length = 0; });

const STEPS = ['Etch chamber alpha', 'Deposition unit', 'Lithography cell', 'Wet clean bench', 'Implant line', 'Metrology', 'Polish', 'Anneal furnace', 'Probe', 'Packing'];
const names = (count: number) => Array.from({ length: count }, (_, i) => `${itemAt(STEPS, i % STEPS.length)}${i < STEPS.length ? '' : ` ${i}`}`);
const VALUES = [98.4, 71.2, 33.9, 21.5, 12.7, 9.3, 5.1, 2.2, 0.4, 0];
const topN = (labels: readonly string[] = names(10), values: readonly number[] = VALUES, more: { referenceMarks?: ChartReferenceMark[]; valueFormat?: (value: number) => string } = {}): EChartsCoreOption =>
  topNData({ kind: 'topNBar', topN: labels.length, items: labels.map((label, i) => ({ id: String(i), label, value: values[i] ?? 0, colorToken: 'chart-series-1' })), ...more }, 'en', '%').option([], undefined, ['%']);
const pareto = (labels: readonly string[]) => paretoData({ kind: 'pareto', maxItems: labels.length + 1, items: labels.map((label, i) => ({ id: String(i), label, value: labels.length - i })) }, 'en', 'ea').option([], undefined, ['ea']);
const boxPlot = (labels: readonly string[]) => boxPlotData({ kind: 'boxPlot', whisker: 'minMax', groups: labels.map((label, i) => ({ id: String(i), label, stats: { min: 1, q1: 2, median: 3, q3: 4, max: 5 + (i % 3) } })) }, 'en', 's').option([], undefined, ['s']);
const heatmap = (xLabels: string[], yLabels: string[], rowFloor?: number) => {
  const cells = yLabels.flatMap((y, j) => xLabels.map((x, i) => ({ x, y, value: i + j })));
  const spec: HeatmapSpec = { kind: 'heatmap', xLabels, yLabels, cells };
  return buildHeatmapOption({ spec, cells, rows: [], scale: undefined, validThreshold: true, ramp: undefined, plotSize: { width: 0, height: 0 }, heatmapGrid: null, rowFloor, effectiveControlledKey: null, isOutlinedKey: () => false, valueText: String });
};
const series = (categories: readonly string[], values: readonly number[], id = 'a'): ChartSeries => ({ id, name: id, color: 'chart-blue', kind: 'bar', points: categories.map((x, i) => [x, values[i] ?? 0]) });
const frame = (categories: string[], values: readonly number[], more: Parameters<typeof baselineInput>[0] = {}) => buildChartOption(baselineInput({
  displayed: [series(categories, values)], categories, stacked: false, extremes: undefined, activeCategory: undefined, markLines: undefined, rowPitch: undefined, ...more,
}));

/** The values a bar draws: bare numbers in the plot. The ticks stand outside it and the axis name is no number (#4605). */
const valuesOf = ({ marks, plot }: Drawing) => marks.filter(({ text, box }) => /^-?\d+(\.\d+)?( %)?$/.test(text)
  && within({ x: box.x + box.width / 2, y: box.y + box.height / 2, width: 0, height: 0 }, plot));
/** The letters without the free part of their line: a dot is 3px high, digits about 0.7 of the font size. */
const ink = ({ text, box }: DrawnText): Box => { const height = text === '·' ? 3 : text.includes('\n') ? box.height : box.height * 0.7; return { ...box, y: box.y + (box.height - height) / 2, height }; };
const right = ({ x, width }: Box) => x + width;
const SIZES = [[340, 320], [550, 320], [550, 170]] as const;

/** Each value of a bar is whole, and stands inside its bar or clear of every bar, in the plot, off every other text. */
function expectClearValues(drawing: Drawing, values: Drawing['marks'], whole: ReadonlySet<string>) {
  for (const value of values) {
    expect(whole.has(value.text), `${value.text} is whole`).toBe(true);
    expect(within(value.box, drawing.plot), `${value.text} in the plot`).toBe(true);
    const touched = drawing.bars.filter(bar => overlaps(bar, value.box));
    expect(touched.every(bar => within(ink(value), bar)), `${value.text} is not cut by a bar's end`).toBe(true);
    for (const other of [...drawing.marks, ...drawing.rows, ...drawing.columns]) if (other !== value) expect(overlaps(value.box, other.box), `${value.text} on ${other.text}`).toBe(false);
  }
}
function expectClearNames(texts: Drawing['rows'], drawing: Drawing) {
  texts.forEach((name, i) => {
    expect(within(name.box, { x: 0, y: 0, width: drawing.width, height: drawing.height }), `${name.text} on the canvas`).toBe(true);
    const next = texts[i + 1];
    if (next) expect(overlaps(ink(name), ink(next)), `${name.text} on ${next.text}`).toBe(false);
  });
}

describe('Top N at the sizes of a small panel', () => {
  const whole = new Set(VALUES.map(value => value.toFixed(1)));
  it.each(SIZES)('writes each value whole, in its bar or past its end, at %ix%i', (width, height) => {
    const drawing = draw(topN(), width, height);
    const values = valuesOf(drawing);
    expect(values.map(({ text }) => text)).toEqual([...whole]);
    expectClearValues(drawing, values, whole);
    const outside = values.filter(value => !drawing.bars.some(bar => within(ink(value), bar)));
    expect(outside.length).toBeGreaterThan(0);
    expect(new Set(outside.map(({ fill }) => fill))).toEqual(new Set([token('text-primary')]));
  });
  it.each(SIZES)('keeps the row names apart, and draws no dot without half a line around it, at %ix%i', (width, height) => {
    const drawing = draw(topN(), width, height);
    expectClearNames(drawing.rows, drawing);
    // At 170px a row is about 12px high: every other name is written, and a dot between two would touch them.
    expect(drawing.rows).toHaveLength(height < 200 ? 5 : 10);
    expect(drawing.rows.some(({ text }) => text === '·')).toBe(false);
  });
  it('writes a value that is wider than the plot nowhere', () => {
    const drawing = draw(topN(['Etch', 'Polish'], [90, 4], { valueFormat: value => `${value}`.padStart(60, '9') }), 340, 320);
    expect(valuesOf(drawing)).toEqual([]);
  });
  it('moves a value off the label of a reference line', () => {
    for (const value of [40, 60, 76, 79, 81, 84, 90, 99]) {
      const drawing = draw(topN(['Etch', 'Polish'], [value, 20], { referenceMarks: [{ type: 'line', axis: 'x', value: 80, label: 'Limit of the line' }] }), 340, 120);
      expectClearValues(drawing, valuesOf(drawing), new Set([`${value}`, '20']));
    }
  });
  it('writes only what stands clear on 600 bars', () => {
    const values = Array.from({ length: 600 }, (_, i) => 600 - i);
    for (const height of [320, 600 * 26]) {
      const drawing = draw(topN(names(600), values), 550, height);
      const written = valuesOf(drawing);
      // At 320px a row is half a px high: the text of a bar would lie on its neighbours.
      expect(written.length).toBe(height === 320 ? 0 : 600);
      expectClearNames(drawing.rows, drawing);
      expect(drawing.rows.filter(({ text }) => text !== '·').length).toBeGreaterThan(10);
    }
  });
  it('writes the value of a zero and of one lone bar', () => {
    expect(valuesOf(draw(topN(['Etch'], [0]), 340, 120)).map(({ text }) => text)).toEqual(['0']);
    expect(valuesOf(draw(topN(['Etch'], [7]), 340, 120)).map(({ text }) => text)).toEqual(['7']);
  });
});

describe.each([['pareto', pareto], ['box plot', boxPlot], ['vertical bars', (labels: string[]) => frame(labels, labels.map((_, i) => i + 1), { horizontal: false })], ['heatmap', (labels: string[]) => heatmap(labels, ['Row 1', 'Row 2'])]] as const)('the column names of a %s', (kind, build) => {
  it.each(SIZES)('mark each name left out at %ix%i', (width, height) => {
    for (const count of [10, 24]) {
      const drawing = draw(build(names(count)), width, height);
      const pitch = drawing.plot.width / count;
      const every = Math.ceil(36 / pitch);
      expectClearNames(drawing.columns, drawing);
      // Below 36px for every other name, no dot has room between two names (§16 (15)).
      if (every < 3) expect(drawing.columns, `${count} names`).toHaveLength(count);
      const written = drawing.columns.filter(({ text }) => text !== '·');
      expect(written.length).toBeGreaterThanOrEqual(3);
      expect(written.every(({ index = 0 }) => index % every === 0), 'evenly from the first').toBe(true);
    }
  });
  it('take two lines before they are shortened', () => {
    expect(draw(build(['Final inspection', 'Wet clean']), kind === 'pareto' ? 320 : 290, 320).columns.map(({ text }) => text)).toEqual(['Final\ninspection', 'Wet clean']);
  });
  it('stand apart for one, for 600 and for very long names that share a start', () => {
    expect(draw(build(['Etch']), 340, 320).columns.map(({ text }) => text)).toEqual(['Etch']);
    const many = draw(build(names(600)), 550, 320);
    expectClearNames(many.columns, many);
    expect(many.columns.some(({ text }) => text === '·')).toBe(true);
    const long = Array.from({ length: 6 }, (_unused, i) => `A very long name of the same process group number ${i}`);
    const drawing = draw(build(long), 340, 320);
    expectClearNames(drawing.columns, drawing);
    const written = drawing.columns.map(({ text }) => text).filter(text => text !== '·');
    expect(new Set(written).size).toBe(written.length);
  });
});

describe('rows lower than a line', () => {
  it.each([['Top N', (labels: string[]) => topN(labels, labels.map((_, i) => i + 1))], ['horizontal bars', (labels: string[]) => frame(labels, labels.map((_, i) => i + 1))]] as const)('leave the plot its height, and the grid as declared: %s', (_, build) => {
    const few = draw(build(names(12)), 550, 320).plot;
    for (const count of [60, 150, 600]) {
      const chart = engineFor(550, 320);
      try {
        const option = rooted(build(names(count)));
        chart.setOption(option);
        const { plot } = read(chart);
        expect(plot.height, `${count} rows`).toBeCloseTo(few.height);
        expect(plot.y, `${count} rows`).toBeCloseTo(few.y);
        expect((chart.getOption() as { grid: object[] }).grid[0]).toMatchObject(option.grid as object);
      } finally { chart.dispose(); }
    }
  });
});

describe('many columns whose names share a start', () => {
  it.each([['heatmap', (labels: string[]) => heatmap(labels, ['Row 1', 'Row 2'])], ['pareto', pareto]] as const)('have names a reader can tell apart, and dots alone nowhere: %s', (_, build) => {
    const lots = Array.from({ length: 130 }, (_unused, i) => `Before ${i + 1}`);
    for (const [width, height] of SIZES) {
      const drawing = draw(build(lots), width, height);
      expectClearNames(drawing.columns, drawing);
      expect(drawing.columns.filter(({ text }) => text !== '·').length, `${width}x${height}`).toBeGreaterThan(2);
    }
  });
});

describe('the row names of a heatmap and of horizontal bars', () => {
  it.each([['heatmap', (labels: string[]) => heatmap(['A', 'B'], labels)], ['bars', (labels: string[]) => frame(labels, labels.map((_, i) => i + 1))]] as const)('mark each name left out: %s', (_, build) => {
    for (const [width, height] of [...SIZES, [340, 120] as const]) {
      const drawing = draw(build(names(16)), width, height);
      const every = Math.ceil(16 / (drawing.plot.height / 16));
      // M4 (#4560): omitted row names get 4px axis ticks instead of `·` labels.
      expect(drawing.rows.some(({ text }) => text === '·')).toBe(false);
      expect(drawing.rows.map(({ index }) => index)).toEqual(Array.from({ length: Math.ceil(16 / every) }, (_unused, i) => i * every));
      expectClearNames(drawing.rows, drawing);
    }
  });
  it('keeps every row of a declared row height', () => {
    const drawing = draw(heatmap(['A', 'B'], names(20), 12), 340, 12 * 20 + 64);
    expect(drawing.rows.filter(({ text }) => text === '·')).toEqual([]);
  });
  it('shortens a name in a fixed row pitch so that it names one row', () => {
    const labels = ['Process group of the north hall 1', 'Process group of the north hall 2'];
    const drawing = draw(frame(labels, [3, 5], { rowPitch: 26 }), 600, 112);
    const written = drawing.rows.map(({ text }) => text);
    expect(new Set(written).size).toBe(2);
    expect(written.every((text, i) => text.endsWith(String(i + 1)))).toBe(true);
  });
});

describe('the selected value of a plain bar', () => {
  const pick = (categories: string[], values: number[], chosen: string[], more: Parameters<typeof baselineInput>[0] = {}) => frame(categories, values, {
    selectedPointKeys: chosen.map(x => JSON.stringify(['a', x])), ...more,
  });
  it.each([true, false])('stands clear for each value and sign, horizontal=%s', horizontal => {
    const categories = names(6);
    const values = [100, 55, 3, -2, -40, -90];
    for (const [width, height] of SIZES) {
      const drawing = draw(pick(categories, values, categories, { horizontal }), width, height);
      const written = valuesOf(drawing);
      expect(written.length).toBeGreaterThan(0);
      for (const value of written) {
        const touched = drawing.bars.filter(bar => overlaps(bar, value.box));
        expect(touched.every(bar => within(ink(value), bar)), value.text).toBe(true);
        expect(value.box.x).toBeGreaterThanOrEqual(drawing.plot.x - 0.01);
        expect(right(value.box)).toBeLessThanOrEqual(right(drawing.plot) + 0.01);
        for (const other of [...written, ...drawing.rows, ...drawing.columns]) if (other !== value) expect(overlaps(value.box, other.box), `${value.text} on ${other.text}`).toBe(false);
      }
    }
  });
});

describe('a panel that grows', () => {
  /** Reads the values drawn at each step of a growing size, and expects none to be lost. */
  function sweep(option: () => EChartsCoreOption, sizes: (readonly [number, number])[], drawnOf: (drawing: Drawing) => string[], mayLose: (text: string, drawing: Drawing) => boolean = () => false) {
    const chart = engineFor(...itemAt(sizes, 0));
    try {
      chart.setOption(rooted(option()));
      let before: string[] = [];
      for (const [width, height] of sizes) {
        chart.resize({ width, height });
        const drawing = read(chart);
        const now = drawnOf(drawing);
        expect(before.filter(text => !now.includes(text) && !mayLose(text, drawing)), `lost at ${width}x${height}`).toEqual([]);
        before = now;
      }
      return before;
    } finally { chart.dispose(); }
  }
  const widths = Array.from({ length: 60 }, (_, i) => 200 + i * 9);
  const heights = Array.from({ length: 60 }, (_, i) => 90 + i * 5);
  const marks: ChartReferenceMark[] = [{ type: 'line', axis: 'x', value: 40, label: 'Limit' }, { type: 'line', axis: 'x', value: 88, label: 'Target' }];
  const texts = (drawing: Drawing) => valuesOf(drawing).map(({ text }) => text);
  // The bare number a chart writes by itself, and a menu's format that is as wide as a value with its unit (#4605).
  const withPercent = (value: number) => `${value.toFixed(1)} %`;
  it.each([['plain', [], undefined], ['with limits', marks, undefined], ['plain, in the format of a menu', [], withPercent], ['with limits, in the format of a menu', marks, withPercent]] as const)('keeps each value of Top N that was written: %s', (_, referenceMarks, valueFormat) => {
    const option = () => topN(names(10), VALUES, { referenceMarks: [...referenceMarks], valueFormat });
    // The one loss §16 (15) names: in the wider panel a limit runs through the place past the bar, and the bar is too short to hold the value.
    const crossed = (text: string, { plot, bars }: Drawing) => {
      const bar = itemAt(bars, VALUES.indexOf(Number.parseFloat(text)));
      const [from, width, scale] = [right(bar) + 5, widthOf(text), itemAt(bars, 0).width / itemAt(VALUES, 0)];
      return bar.width < width + 10 && referenceMarks.some(mark => { const line = mark.type === 'line' ? plot.x + scale * Number(mark.value) : -Infinity; return line > from - 1 && line < from + width + 1; });
    };
    for (const height of [170, 200, 320]) expect(sweep(option, widths.map(width => [width, height]), texts, crossed).length).toBeGreaterThan(0);
    for (const width of [260, 340, 550]) expect(sweep(option, heights.map(height => [width, height]), texts).length).toBeGreaterThan(0);
  });
  it.each([true, false])('keeps each selected value that was written, horizontal=%s', horizontal => {
    const categories = names(9);
    const option = () => frame(categories, [80, 78, 70, 5, -4, -60, 33, 34, 100], { horizontal, selectedPointKeys: categories.map(x => JSON.stringify(['a', x])) });
    const selected = (drawing: Drawing) => valuesOf(drawing).map(({ text }) => text);
    for (const height of [150, 320]) sweep(option, widths.map(width => [width, height]), selected);
    for (const width of [340, 550]) sweep(option, heights.map(height => [width, height]), selected);
  });
  it.each([['pareto', pareto], ['heatmap', (labels: string[]) => heatmap(labels, ['Row 1', 'Row 2'])]] as const)('keeps each column name while as many columns are named: %s', (_, build) => {
    const chart = engineFor(200, 320);
    try {
      // Names alike in length: each that is chosen has a form, so the places tell the interval.
      chart.setOption(rooted(build(Array.from({ length: 24 }, (_unused, i) => `Lot number ${i + 10}`))));
      let before: number[] = [];
      for (const width of widths) {
        chart.resize({ width, height: 320 });
        const now = read(chart).columns.flatMap(({ text, index }) => text === '·' || index === undefined ? [] : [index]);
        const pace = (places: number[]) => Math.min(...places.slice(1).map((place, i) => place - itemAt(places, i)));
        expect(pace(now), `${width}px`).toBeLessThanOrEqual(pace(before));
        if (pace(now) === pace(before)) expect(before.filter(place => !now.includes(place)), `${width}px`).toEqual([]);
        before = now;
      }
      expect(before.length).toBeGreaterThan(8);
    } finally { chart.dispose(); }
  });
  it('gives the row names one width at every height, whichever of them it draws', () => {
    const labels = Array.from({ length: 16 }, (_, i) => i === 1 ? 'Lithography cell' : `Step ${i}`);
    const widthAt = (height: number) => draw(topN(labels, labels.map((_unused, i) => 20 - i)), 340, height).plot.width;
    expect(new Set(heights.map(widthAt)).size).toBe(1);
  });
  it('keeps the size of a heatmap cell from shrinking', () => {
    const chart = engineFor(200, 200);
    try {
      chart.setOption(rooted(heatmap(names(12), names(8))));
      let before = { width: 0, height: 0 };
      for (const [width, height] of [...widths.map(width => [width, 90] as const), ...heights.map(height => [740, height] as const)]) {
        chart.resize({ width, height });
        const { plot } = read(chart);
        expect(plot.width, `${width}x${height}`).toBeGreaterThanOrEqual(before.width - 0.01);
        expect(plot.height, `${width}x${height}`).toBeGreaterThanOrEqual(before.height - 0.01);
        before = plot;
      }
    } finally { chart.dispose(); }
  });
});

describe('a low panel', () => {
  const steps = ['Chamber pressure drift', 'Wafer edge scratch', 'Particle contamination', 'Film thickness', 'Alignment offset'];
  // Px of the plot before names were fitted (#4604), at the size of a panel and of the canvas its header leaves.
  it.each([['pareto', () => pareto(steps), { 170: 95.5, 104: 29.5 }], ['box plot', () => boxPlot(steps), { 170: 103.5, 104: 37.5 }],
    ['vertical bars', () => frame(steps, VALUES, { horizontal: false }), { 170: 94, 104: 28 }]] as const)('keeps its plot but for less than a line of text: %s', (_, build, before) => {
    const line = 12;
    for (const height of [170, 104] as const) expect(draw(build(), 550, height).plot.height).toBeGreaterThan(before[height] - line);
  });
});

describe('what a redraw measures', () => {
  // The Frame decides the unit's place once and hands it to each option.
  const UNIT_PLACES = { places: [{ unit: 's', room: 48, onAxis: true }], startGap: 8 };
  it.each([['Top N', (picked: string[]) => topNData({ kind: 'topNBar', topN: 10, items: names(10).map((label, i) => ({ id: String(i), label, value: itemAt(VALUES, i), colorToken: 'chart-series-1' as const })) }, 'en', '%').option(picked)],
    ['pareto', () => pareto(names(600))], ['box plot', () => boxPlot(names(100))], ['heatmap', () => heatmap(names(30), names(20))],
    ['vertical bars', (picked: string[]) => frame(names(20), VALUES, { horizontal: false, unitPlaces: UNIT_PLACES, highlightedValues: picked.length ? [itemAt(names(20), 3)] : [] })]] as const)('is nothing for equal inputs and for a change of emphasis: %s', (_, build) => {
    const chart = engineFor(550, 320);
    try {
      chart.setOption(rooted(build([])));
      expect(measured.length).toBeGreaterThan(0);
      measured.length = 0;
      chart.setOption(rooted(build([])), { replaceMerge: ['series', 'xAxis', 'yAxis'] });
      chart.setOption(rooted(build(['1'])), { replaceMerge: ['series', 'xAxis', 'yAxis'] });
      expect(measured).toEqual([]);
    } finally { chart.dispose(); }
  });
  it('writes new names and new values after new data', () => {
    const chart = engineFor(550, 320);
    try {
      chart.setOption(rooted(topN(['Etch', 'Polish'], [9, 1])));
      chart.setOption(rooted(topN(['Anneal', 'Probe'], [8, 2])), { replaceMerge: ['series', 'xAxis', 'yAxis'] });
      const drawing = read(chart);
      expect(drawing.rows.map(({ text }) => text)).toEqual(['Anneal', 'Probe']);
      expect(valuesOf(drawing).map(({ text }) => text)).toEqual(['8', '2']);
    } finally { chart.dispose(); }
  });
});

describe('a zoomed axis', () => {
  it('shortens a name so that it fits none outside the window', () => {
    const categories = ['Etchchamberalpha', 'Polishing', 'Metrology', ...names(7), 'Etchchamberbeta'];
    const chart = engineFor(340, 320);
    try {
      chart.setOption(rooted(frame(categories, categories.map((_, i) => i + 1), { horizontal: false })));
      chart.dispatchAction({ type: 'dataZoom', start: 0, end: 20 });
      expect(read(chart).columns[0]?.text).toMatch(/^Etch.*….*alpha$/);
    } finally { chart.dispose(); }
  });
  it('fits the names of its window, and clears them of the names outside it', () => {
    const categories = [...names(10), 'Etch chamber beta'];
    const chart = engineFor(340, 320);
    try {
      chart.setOption(rooted(frame(categories, categories.map((_, i) => i + 1), { horizontal: false })));
      expect(read(chart).columns.some(({ text }) => text === '·')).toBe(true);
      chart.dispatchAction({ type: 'dataZoom', start: 0, end: 20 });
      const drawing = read(chart);
      expect(drawing.columns.map(({ text }) => text)).toEqual(['Etch chamber\nalpha', 'Deposition\nunit', 'Lithography\ncell']);
    } finally { chart.dispose(); }
  });
});

describe('a label that a consumer declares', () => {
  type Point = { name: string; value: number };
  /** Drawn at 984318d50, before values were placed here. */
  const BASE = [
    ['with its name', ({ name, value }: Point) => `${name} count: ${value}`, [['Small count: 1', 93.5, 206.03], ['Large count: 100', 261.5, 11]]],
    ['as a number', ({ value }: Point) => `${value}`, [['1', 139, 206.03], ['100', 307, 11]]],
  ] as const;
  const LAYOUTS = [['no layout', {}], ['hideOverlap', { labelLayout: { hideOverlap: true } }], ['a function', { labelLayout: () => ({}) }]] as const;
  const stock = (formatter: (point: Point) => string, more: object = {}, axis: object = {}) => ({
    grid: { left: 55, right: 35, top: 28, bottom: 35 }, xAxis: { type: 'category', data: ['Small', 'Large'], ...axis }, yAxis: { type: 'value', max: 100 },
    series: [{ type: 'bar', data: [1, 100], label: { show: true, position: 'top', formatter }, ...more }],
  }) as EChartsCoreOption;
  const placesOf = (drawing: Drawing) => drawing.marks.filter(({ box }) => box.x > drawing.plot.x).map(({ text, box }) => [text, Number(box.x.toFixed(2)), Number(box.y.toFixed(2))]);
  it.each(BASE.flatMap(([name, formatter, places]) => LAYOUTS.map(([layout, more]) => [name, layout, formatter, more, places] as const)))('stays where the engine drew it: %s, %s', (_, _layout, formatter, more, places) => {
    expect(placesOf(draw(stock(formatter, more), 440, 260))).toEqual(places);
  });
  it('is no status of the SDK for its rich text', () => {
    const rich = { status: { backgroundColor: 'red' } };
    const option = { ...stock(() => '{status|a long mark of the consumer}', { data: [1, 1], label: { show: true, position: 'insideRight', formatter: () => '{status|a long mark of the consumer}', rich } }),
      xAxis: { type: 'value', max: 100 }, yAxis: { type: 'category', data: ['Small', 'Large'] } };
    const box = itemAt(draw(option, 440, 260).marks.filter(({ text }) => text.startsWith('a long')), 0).box;
    // 5px before the end of its bar, over the edge of the plot.
    expect(box.x + box.width).toBeCloseTo(55 + 3.5 - 5, 1);
  });
  it('keeps the whole label of its reference line, also beside names that are fitted, and after a chart of the SDK', () => {
    const label = 'A limit of the consumer that is longer than the plot of the chart, by far';
    const option = (axis: object) => stock(String, { markLine: { data: [{ yAxis: 50, name: label }], label: { formatter: '{b}', position: 'insideEndTop' } } }, axis);
    const chart = engineFor(340, 200);
    try {
      for (const axis of [{}, { axisLabel: { fitNames: {} } }]) {
        chart.setOption(rooted(pareto(['Etch', 'Polish'])), { notMerge: true });
        chart.setOption(rooted(option(axis)), { notMerge: true });
        expect(read(chart).marks.map(({ text }) => text)).toContain(label);
      }
    } finally { chart.dispose(); }
  });
  it('is taken room for the values of the SDK', () => {
    const values = (more: object[]) => {
      const option = topN(['Etch', 'Polish'], [90, 60]) as { series: object[] };
      return draw({ ...option, series: [...option.series, ...more] } as EChartsCoreOption, 340, 120).marks.map(({ text }) => text);
    };
    const note = { type: 'scatter', symbolSize: 1, data: [[85, 'Etch']], label: { show: true, position: 'inside', formatter: 'Own note' } };
    expect(values([])).toContain('90');
    expect(values([note])).toContain('Own note');
    expect(values([note])).not.toContain('90');
  });
});
