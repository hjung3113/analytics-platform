import { BrushComponent } from 'echarts/components';
import * as echarts from 'echarts/core';
import type { EChartsCoreOption } from 'echarts/core';
import { describe, expect, it } from 'vitest';
import { itemAt } from '../../itemAt';
import type { ChartSeries } from '../AnalysisChartFrame';
import { assignNoteLevels } from '../annotationLayout';
import { boxPlotData } from '../boxPlotOption';
import { buildChartOption } from '../buildChartOption';
import { resolveRowTotals } from '../chartValueLabels';
import { baselineInput, type BaselineOverrides } from '../__fixtures__/baselineInput';
import { buildHeatmapOption, type HeatmapSpec } from '../heatmapOption';
import { paretoData } from '../paretoOption';
import type { ChartReferenceMark } from '../referenceMarks';
import { topNData } from '../topNBar';
import { engineFor, installTestMeasure, overlaps, rooted } from './drawnText';
import { lineStarts, markBoxes, NOTE, textOwners, type Owner, type Role } from './textOwners';

installTestMeasure();
echarts.use([BrushComponent]);

const rowNames = (count: number) => Array.from({ length: count }, (_, i) => `R${i}`);
type Values = readonly (number | null)[];
type More = BaselineOverrides & {
  /** Selected points and points with a status, as series and row. */
  picked?: readonly (readonly [number, number])[]; flagged?: readonly (readonly [number, number])[];
  notes?: number; ranged?: boolean; kinds?: readonly ChartSeries['kind'][]; sums?: boolean;
};
/** Series of a Frame, stacked unless told otherwise, with row R0 noted and ranged. */
function frame(series: readonly Values[], { picked = [], flagged = [], notes = 0, ranged, kinds = [], sums, ...more }: More = {}) {
  const categories = rowNames(itemAt(series, 0).length);
  const ids = ['a', 'b', 'c'];
  const displayed = series.map((values, n): ChartSeries => ({ id: itemAt(ids, n), name: itemAt(ids, n).toUpperCase(), color: 'chart-blue', kind: kinds[n] ?? 'bar', points: categories.map((x, i) => [x, itemAt(values, i)]) }));
  const noteSpans = Array.from({ length: notes }, () => ({ from: 0, to: 0 }));
  const flags = new Set(flagged.map(([n, row]) => JSON.stringify([itemAt(ids, n), `R${row}`])));
  const { palette } = baselineInput();
  return (width: number) => buildChartOption(baselineInput({
    palette: { ...palette, theme: { ...palette.theme, referenceBand: { color: 'band', opacity: 0.12 } } },
    displayed, categories, stacked: true, chartWidth: width, extremes: undefined, activeCategory: undefined, markLines: undefined, rowPitch: undefined, lang: 'en',
    selectedPointKeys: picked.map(([n, row]) => JSON.stringify([itemAt(ids, n), `R${row}`])),
    pointStatus: point => flags.has(JSON.stringify([point.seriesId, point.x])) ? { tone: 'warning', label: 'Attention', marker: '!' } : undefined,
    annotations: noteSpans.map(() => ({ text: NOTE, from: 'R0', to: 'R0' })), noteSpans, noteLevels: assignNoteLevels(noteSpans),
    selection: ranged ? { from: 'R0', to: 'R0' } : null,
    totals: sums ? resolveRowTotals({ displayed, categories, mayClientSum: true, allShown: true }) : undefined, ...more,
  }));
}
const segments = { valueLabels: 'segment' } as const;
const totals = { valueLabels: 'both', sums: true } as const;
const plain = { stacked: false } as const;
const upright = { horizontal: false } as const;
const line = (value: number, axis: 'x' | 'y' = 'x', label = 'Target'): ChartReferenceMark => ({ type: 'line', axis, value, label });
const band = (from: number, to: number, axis: 'x' | 'y' = 'x', label = 'Band'): ChartReferenceMark => ({ type: 'band', axis, from, to, label });
const marks = (...referenceMarks: ChartReferenceMark[]) => ({ referenceMarks });
const ends = (text: string, ...rows: string[]) => ({ rowLabels: { name: 'Tag', byCategory: new Map(rows.map(row => [row, text])) } });
const inGroups = (count: number) => ({ rowGroups: { header: 'Hall', byCategory: new Map(rowNames(count).map((row, i) => [row, { group: `G${i}` }])) } });

const topN = (values: readonly number[], labels: readonly string[], more: { referenceMarks?: ChartReferenceMark[]; valueFormat?: (value: number) => string } = {}) => () =>
  topNData({ kind: 'topNBar', topN: values.length, items: values.map((value, i) => ({ id: String(i), label: itemAt(labels, i), value, colorToken: 'chart-series-1' })), ...more }, 'en', 's').option([]);
const pareto = (values: readonly number[], referenceMarks: ChartReferenceMark[]) => () =>
  paretoData({ kind: 'pareto', maxItems: values.length + 1, items: values.map((value, i) => ({ id: String(i), label: `Item ${i}`, value })), referenceMarks }, 'en', 'ea').option([]);
const boxPlot = (unknown: number, referenceMarks: ChartReferenceMark[]) => () => boxPlotData({ kind: 'boxPlot', whisker: 'minMax', referenceMarks,
  groups: [...Array.from({ length: unknown }, (_, i) => ({ id: `u${i}`, label: `U${i}`, stats: null })), { id: 'k', label: 'K', stats: { min: 0, q1: 20, median: 40, q3: 60, max: 100 } }] }, 'en', 's').option([]);
const heatmap = (xLabels: string[], yLabels: string[], referenceMarks: ChartReferenceMark[]) => () => {
  const cells = yLabels.flatMap(y => xLabels.map(x => ({ x, y, value: 1234 })));
  const spec: HeatmapSpec = { kind: 'heatmap', xLabels, yLabels, cells, referenceMarks };
  return buildHeatmapOption({ spec, cells, rows: [], scale: undefined, validThreshold: true, ramp: undefined, plotSize: { width: 0, height: 0 }, heatmapGrid: null, rowFloor: undefined, effectiveControlledKey: null, isOutlinedKey: () => false, valueText: String });
};

const STATIONS = ['Station 101', 'Station 102'];
const limit = 'Upper specification limit\nReview threshold';
const lines = (value: number) => `${value}\nseconds`;
type Case = [name: string, size: readonly [number, number], option: (width: number) => EChartsCoreOption, roles: string];
/** One small chart for each pair of painters that can meet, and what a panel with room for all draws of it. */
const cases: Case[] = [
  ['the stack of the review', [550, 320], frame([[100, 74, 57, 20], [25, 60, 40, 80]], { ...segments, valueFormat: lines, ...marks(line(2, 'x', limit)) }), 'NTUSR'],
  ['the same stack below zero', [550, 320], frame([[-100, -74, -57, -20], [-25, -60, -40, -80]], { ...segments, valueFormat: lines, ...marks(line(-2, 'x', limit)) }), 'NTUSR'],
  ['the same stack in groups', [550, 320], frame([[100, 74, 57, 20], [25, 60, 40, 80]], { ...segments, ...inGroups(4), valueFormat: lines, ...marks(line(2, 'x', 'Target')) }), 'NTUGSR'],
  ['Top N of milliseconds', [340, 170], topN([0.013, 0.00715], STATIONS, marks(line(0.0051))), 'NTPR'],
  ['Top N in a band', [340, 170], topN([90, 40, 8], ['A', 'B', 'C'], marks(line(45), band(30, 60))), 'NTPRB'],
  ['a segment under a limit', [340, 170], frame([[100], [100]], { ...segments, ...marks(line(45)) }), 'NTUSR'],
  ['a selected segment under a limit', [340, 170], frame([[100], [100]], { ...segments, picked: [[0, 0]], ...marks(line(45)) }), 'NTUSIR'],
  ['segments in a band', [340, 120], frame([[50], [50]], { ...segments, ...marks(line(20), band(15, 35)) }), 'NTUSRB'],
  ['a selected segment in a band', [340, 120], frame([[50], [50]], { ...segments, picked: [[0, 0]], ...marks(line(20), band(15, 35)) }), 'NTUSIRB'],
  ['a chip past its stack', [340, 120], frame([[10], [1]], { ...segments, picked: [[1, 0]], notes: 2, ...marks(line(13), band(0, 30)) }), 'NTUSIRBA'],
  ['segments under notes', [340, 120], frame([[100], [10]], { ...segments, notes: 2 }), 'NTUSA'],
  ['a selected segment under notes', [340, 120], frame([[100], [10]], { ...segments, picked: [[0, 0]], notes: 2 }), 'NTUSIA'],
  ['a selected column in the range', [340, 170], frame([[100]], { ...plain, ...upright, picked: [[0, 0]], ranged: true }), 'NTUVQ'],
  ['a selected column under a note', [340, 170], frame([[100]], { ...plain, ...upright, picked: [[0, 0]], notes: 1 }), 'NTUVA'],
  ['two selected bars of one low row', [340, 90], frame([[100], [100]], { ...plain, rowPitch: 30, picked: [[0, 0], [1, 0]] }), 'NTUV'],
  ['a selected bar beside a status', [340, 90], frame([[100], [100]], { ...plain, rowPitch: 30, picked: [[0, 0]], flagged: [[1, 0]] }), 'NTUVK'],
  ['a selected bar above the range', [340, 90], frame([[100], [100]], { ...plain, rowPitch: 30, picked: [[1, 0]], ranged: true }), 'NTUVQ'],
  ['a selected bar beside a declared end', [340, 110], frame([[1, 1, 100]], { ...plain, picked: [[0, 1]], ...ends('Tag', 'R0') }), 'NTUVD'],
  ['a selected bar beside an empty row', [340, 110], frame([[null, 1, 100]], { ...plain, picked: [[0, 1]], emptyCategoryLabel: 'Empty' }), 'NTUVE'],
  ['a selected bar beside a long unit', [340, 110], frame([[100]], { ...plain, unit: 'milliseconds', picked: [[0, 0]] }), 'NTUV'],
  ['a status beside a long unit', [340, 110], frame([[100], [100]], { ...plain, unit: 'milliseconds', flagged: [[1, 0]] }), 'NTUK'],
  ['segments beside a long unit', [340, 110], frame([[100], [100]], { ...segments, unit: 'milliseconds' }), 'NTUS'],
  ['a selected segment beside a unit', [340, 110], frame([[100], [100]], { ...segments, unit: 'seconds', picked: [[1, 0]] }), 'NTUSI'],
  ['a chip beside a unit', [340, 110], frame([[1], [1]], { ...segments, unit: 'seconds', picked: [[0, 0]], ...marks(band(0, 4)) }), 'NTUSIB'],
  ['a segment beside a status', [340, 170], frame([[100], [1]], { ...segments, flagged: [[1, 0]], ...marks(band(0, 750)) }), 'NTUSKB'],
  ['a selected segment beside a status', [340, 170], frame([[90], [1]], { ...segments, picked: [[0, 0]], flagged: [[1, 0]], ...marks(band(0, 470)) }), 'NTUIKB'],
  ['segments under a total on three lines', [340, 127], frame([[100, 10], [100, 1]], { ...totals, valueFormat: v => v === 11 ? '11\nsec\ntotal' : `${v}` }), 'NTUSO'],
  ['a selected segment under a total on three lines', [340, 127], frame([[100, 10], [100, 1]], { ...totals, picked: [[0, 0]], valueFormat: v => v === 11 ? '11\nsec\ntotal' : `${v}` }), 'NTUSIO'],
  ['a chip above a declared end on three lines', [340, 123], frame([[1, 10], [1, 1]], { ...segments, picked: [[0, 0]], ...ends('Tag\nlong\nline', 'R1'), ...marks(band(0, 100)) }), 'NTUSCDB'],
  ['segments above an empty row on three lines', [340, 127], frame([[100, null], [100, null]], { ...segments, emptyCategoryLabel: 'Empty\nlong\nline', ...marks(band(0, 500)) }), 'NTUSEB'],
  ['a chip above an empty row on three lines', [340, 123], frame([[1, null], [1, null]], { ...segments, picked: [[0, 0]], emptyCategoryLabel: 'Empty\nlong\nline', ...marks(band(0, 100)) }), 'NTUSCEB'],
  ['segments above the range', [340, 103], frame([[100, 100], [100, 100]], { ...segments, ranged: true }), 'NTUSQ'],
  ['a chip above the range', [340, 103], frame([[90, 90], [1, 1]], { ...segments, picked: [[1, 0]], ranged: true }), 'NTUSQC'],
  ['totals above the range', [340, 103], frame([[100, 100], [100, 100]], { ...totals, ranged: true, ...marks(band(0, 240)) }), 'NTUSOBQ'],
  ['a selected segment under notes and the range', [340, 170], frame([[100], [100]], { ...upright, picked: [[1, 0]], unit: '', notes: 3, ranged: true }), 'NTIAQ'],
  ['a status under notes and the range', [340, 170], frame([[100], [100]], { ...upright, flagged: [[1, 0]], unit: '', notes: 3, ranged: true }), 'NTKAQ'],
  ['a selected column under a line point', [340, 170], frame([[100, 40], [100, 90]], { ...plain, ...upright, kinds: ['bar', 'line'], picked: [[0, 0], [1, 0], [0, 1]], flagged: [[1, 0]] }), 'NTUVM'],
  ['the same under a note and the range', [340, 170], frame([[100], [100]], { ...plain, ...upright, kinds: ['bar', 'line'], picked: [[0, 0], [1, 0]], notes: 1, ranged: true }), 'NTUVMAQ'],
  ['a selected segment under a line point', [340, 170], frame([[100], [35]], { ...upright, explicitStack: true, kinds: ['bar', 'line'], unit: '', picked: [[0, 0], [1, 0]] }), 'NTIM'],
  ['a status under a line point', [340, 170], frame([[100], [35]], { ...plain, ...upright, kinds: ['bar', 'line'], unit: '', flagged: [[0, 0]], picked: [[1, 0]] }), 'NTKM'],
  ['a chip under a line point', [340, 170], frame([[100], [100]], { ...upright, explicitStack: true, kinds: ['bar', 'line'], unit: '', picked: [[0, 0]], flagged: [[1, 0]], ...marks(band(0, 175, 'y')) }), 'NTIMB'],
  ['a line point on a limit', [340, 170], frame([[100], [100]], { ...plain, ...upright, kinds: ['bar', 'line'], picked: [[1, 0]], ...marks(line(100, 'y', 'Above annual average')) }), 'NTUMR'],
  ['statuses on tiny pieces', [340, 170], frame([[1], [1]], { flagged: [[0, 0], [1, 0]], ...marks(band(0, 100)) }), 'NTUKB'],
  ['a long limit across grouped rows', [340, 84], frame([[100], [100]], { ...totals, ...inGroups(1), ...marks(line(0, 'y', 'A limit that is longer than the plot is')) }), 'NTUGSOR'],
  ['a band at the edge of grouped rows', [340, 84], frame([[100], [100]], { ...totals, ...inGroups(1), ...marks(band(0, 2, 'x', 'Average threshold')) }), 'NTUGSOB'],
  ['a pile of notes', [340, 120], frame([[100], [100]], { ...upright, notes: 6 }), 'NTUA'],
  ['lanes', [340, 170], frame([[10, 10], [100, 100]], { ...segments, startAlign: true, picked: [[1, 1]] }), 'NLSI'],
  ['lanes of percent', [340, 170], frame([[60, 20], [40, 80]], { ...segments, percent: true, picked: [[0, 1]] }), 'NTUSI'],
  ['totals under a limit', [340, 170], frame([[100], [100]], { ...totals, ...marks(line(200)) }), 'NTUSOR'],
  ['a glyph on a limit', [340, 120], frame([[50], [1]], { ...segments, flagged: [[1, 0]], notes: 2, ...marks(line(40), band(0, 100)) }), 'NTUSKRBA'],
  ['the mark of a category on a segment', [340, 170], frame([[100], [100]], { ...segments, categoryValueMarks: { label: 'Median', byCategory: new Map([['R0', 50]]) } }), 'NTUS'],
  ['a selected segment on a line point', [340, 170], frame([[100, 100], [50, 10]], { ...upright, explicitStack: true, kinds: ['bar', 'line'], unit: '', picked: [[0, 0], [1, 0], [0, 1]] }), 'NTIM'],
  ['a selected column on a line point', [340, 170], frame([[90], [110]], { ...plain, ...upright, kinds: ['bar', 'line'], unit: '', picked: [[0, 0], [1, 0]] }), 'NTVM'],
  ['a zoomed stack', [340, 170], frame([[90, 70, 50, 30], [10, 30, 50, 70]], { ...segments, zoom: [0, 50], picked: [[0, 1]], ...marks(line(55)) }), 'NTUSIR'],
  ['a Pareto with a second limit', [340, 170], pareto([100, 40, 10], [line(80, 'y', 'Goal')]), 'NTUR'],
  ['unknown boxes', [180, 170], boxPlot(2, [line(40, 'y', 'Weekly threshold'), band(0, 55, 'y')]), 'NTUXRB'],
  ['a heatmap with a long limit', [200, 110], heatmap(['A', 'B'], ['Row'], [line(0, 'x', 'Target mark')]), 'NHR'],
  ['a low heatmap with a band', [200, 108], heatmap(['A'], ['Row 1', 'Row 2'], [band(0, 0, 'x', 'Band')]), 'NHB'],
];

/** The texts that are placed or fitted: these meet nothing. */
const FITTED = new Set<Role>(['N', 'P', 'V', 'S', 'I', 'C']);
const meetings = (owners: readonly Owner[]) => owners.flatMap((a, i) => owners.slice(i + 1).flatMap(b => overlaps(a.box, b.box) ? [{ pair: [a.role, b.role].sort().join('–'), words: `${a.role} ${a.text} / ${b.role} ${b.text}`, fitted: FITTED.has(a.role) || FITTED.has(b.role) }] : []));

const FIXED = 'neither is fitted by the rule: a reference, note, unit or end does not move in this change';
const LOW = 'the plot is lower than two lines of text, and neither is fitted by the rule';
const PILE = 'three and more notes on one row are written below each other, past the plot and over the names';
/** Pairs that still meet, each in the one chart that shows it. A pair that no longer meets there has to leave the list. */
const EXCEPTIONS: [chart: string, pair: string, reason: string][] = [
  ['the same stack below zero', 'R–U', FIXED],
  ['segments in a band', 'B–R', FIXED],
  ['a selected segment in a band', 'B–R', FIXED],
  ['a chip past its stack', 'A–B', FIXED],
  ['a chip past its stack', 'A–R', FIXED],
  ['a chip past its stack', 'B–R', FIXED],
  ['a status beside a long unit', 'K–U', FIXED],
  ['totals above the range', 'O–O', LOW],
  ['a selected column under a line point', 'M–M', FIXED],
  ['the same under a note and the range', 'A–M', FIXED],
  ['the same under a note and the range', 'A–Q', FIXED],
  ['the same under a note and the range', 'M–Q', FIXED],
  ['a line point on a limit', 'M–R', FIXED],
  ['statuses on tiny pieces', 'K–K', FIXED],
  ['a long limit across grouped rows', 'O–U', LOW],
  ['a band at the edge of grouped rows', 'O–U', LOW],
  ['a pile of notes', 'A–N', PILE],
  ['totals under a limit', 'O–R', FIXED],
  ['totals under a limit', 'R–U', FIXED],
  ['a glyph on a limit', 'A–B', FIXED],
  ['a glyph on a limit', 'A–K', FIXED],
  ['a glyph on a limit', 'A–R', FIXED],
  ['a glyph on a limit', 'B–K', FIXED],
  ['a glyph on a limit', 'B–R', FIXED],
  ['a glyph on a limit', 'K–R', FIXED],
  ['a Pareto with a second limit', 'R–R', FIXED],
  ['unknown boxes', 'B–R', FIXED],
  ['unknown boxes', 'B–X', FIXED],
  ['unknown boxes', 'R–X', FIXED],
  ['unknown boxes', 'X–X', FIXED],
  ['a heatmap with a long limit', 'H–R', FIXED],
  ['a low heatmap with a band', 'B–H', FIXED],
];

function ownersOf(option: EChartsCoreOption, [width, height]: readonly [number, number]) {
  const chart = engineFor(width, height);
  try { chart.setOption(rooted(option)); return textOwners(chart); } finally { chart.dispose(); }
}

describe('every text clears every other text on its canvas', () => {
  it.each(cases)('%s', (name, size, option, roles) => {
    const roomy = ownersOf(option(1400), [1400, 900]);
    expect([...new Set(roomy.map(({ role }) => role))].sort(), 'what a roomy panel draws').toEqual([...roles].sort());
    const listed = EXCEPTIONS.filter(([chart]) => chart === name).map(([, pair]) => pair).sort();
    const met = meetings(ownersOf(option(size[0]), size));
    expect(met.filter(({ pair, fitted }) => fitted && !listed.includes(pair)).map(({ words }) => words), 'a fitted text on another one').toEqual([]);
    expect([...new Set(met.map(({ pair }) => pair))].sort(), 'exactly the listed exceptions').toEqual(listed);
  });
  it.each(cases)('at the sizes of a small panel: %s', (name, _, option) => {
    for (const size of [[340, 170], [340, 320], [550, 170], [550, 320]] as const) {
      expect(meetings(ownersOf(option(size[0]), size)).filter(({ fitted }) => fitted).map(({ words }) => words), size.join('x')).toEqual([]);
    }
  });
  it.each(cases)('keeps the values off the marks: %s', (_, own, option) => {
    for (const size of [own, [340, 170], [340, 320], [550, 170], [550, 320]] as const) {
      const chart = engineFor(size[0], size[1]);
      try {
        chart.setOption(rooted(option(size[0])));
        const marks = markBoxes(chart);
        expect(textOwners(chart).filter(({ role, box }) => FITTED.has(role) && role !== 'N' && marks.some(mark => overlaps(mark, box))).map(({ role, text }) => `${role} ${text}`), size.join('x')).toEqual([]);
      } finally { chart.dispose(); }
    }
  });
  it.each(cases)('draws after a resize what a new chart draws: %s', (_, own, option) => {
    const chart = engineFor(1400, 900);
    try {
      const made = option(own[0]);
      chart.setOption(rooted(made));
      for (const [width, height] of [own, [1400, 900], [340, 90], [550, 320]] as const) {
        chart.resize({ width, height });
        expect(textOwners(chart), `${width}x${height}`).toEqual(ownersOf(option(own[0]), [width, height]));
      }
    } finally { chart.dispose(); }
  });
  it('leaves nothing of a value on the bar that gets another one', () => {
    const chart = engineFor(340, 170);
    const values = [[1, 100], [1, 100]];
    const [selected, stacked] = [{ ...plain, picked: [[0, 0], [1, 0]] } as const, { flagged: [[0, 0], [1, 0]] } as const];
    try {
      const draw = (more: More) => chart.setOption(rooted(frame(values, more)(340)), { replaceMerge: ['series', 'xAxis', 'yAxis'] });
      draw(selected); draw(stacked);
      expect(textOwners(chart)).toEqual(ownersOf(frame(values, stacked)(340), [340, 170]));
      draw(segments);
      expect(textOwners(chart)).toEqual(ownersOf(frame(values, segments)(340), [340, 170]));
    } finally { chart.dispose(); }
  });
  it('sees a mark of each kind', () => {
    const count = (name: string) => {
      const chart = engineFor(1400, 900);
      try { chart.setOption(rooted(itemAt(cases.filter(each => each[0] === name), 0)[2](1400))); return markBoxes(chart).length; } finally { chart.dispose(); }
    };
    expect(['the mark of a category on a segment', 'a selected segment on a line point', 'a segment under a limit'].map(count)).toEqual([1, 1, 0]);
  });
  it.each([0.0051, 0.0149])('draws a reference line, and so its label, at the declared value %d', value => {
    const chart = engineFor(340, 170);
    try {
      chart.setOption(rooted(topN([0.013, 0.00715], STATIONS, marks(line(value)))()));
      expect(lineStarts(chart).map(({ x }) => x)).toEqual([expect.closeTo(chart.convertToPixel({ xAxisIndex: 0 }, value), 6)]);
    } finally { chart.dispose(); }
  });
  /** The one size at which a value goes, because something other than its room changes there. */
  const LOST: Record<string, readonly [size: string, value: string, reason: string]> = {
    'two selected bars of one low row': ['484x90', '100 s', 'the value axis ends at 100 and no longer at 120, so the bars reach the edge of the plot'],
    'a selected bar beside a status': ['484x90', '100 s', 'the value axis ends at 100 and no longer at 120, so the bars reach the edge of the plot'],
    'a chip above the range': ['340x128', '1 s', 'the label of the range is drawn from here on, and not in a lower panel'],
  };
  it.each(cases)('loses no value when the panel grows: %s', (name, size, option) => {
    const VALUES = new Set<Role>(['P', 'V', 'S', 'I', 'C']);
    const written = (width: number, height: number) => {
      const counts = new Map<string, number>();
      // A chip adds the name of its series to the value.
      for (const { role, text } of ownersOf(option(width), [width, height])) if (VALUES.has(role)) { const value = role === 'C' ? text.replace(/^[A-C] /, '') : text; counts.set(value, (counts.get(value) ?? 0) + 1); }
      return counts;
    };
    const [width, height] = [Math.min(size[0], 340), Math.min(size[1], 170)];
    const lost: string[] = [];
    for (const grown of [(step: number) => [width + step * 9, height] as const, (step: number) => [width, height + step * 5] as const]) {
      let before = written(width, height);
      for (let step = 1; step <= 40; step += 1) {
        const now = written(...grown(step));
        for (const [value, count] of before) if ((now.get(value) ?? 0) < count) lost.push(`${grown(step).join('x')} ${value}`);
        before = now;
      }
    }
    expect(lost).toEqual(LOST[name] ? [LOST[name].slice(0, 2).join(' ')] : []);
  });
  it.each([['bars side by side', plain, 'V'], ['a stack', {}, 'CI'], ['a stack with its values', segments, 'CI']] as const)('keeps each value where it is while a Brush is dragged and after a hover: %s', (_, more, roles) => {
    const chart = engineFor(340, 200);
    try {
      const picked = ([0, 1] as const).flatMap(n => [0, 1, 2].map(row => [n, row] as const));
      chart.setOption(rooted({ ...frame([[100, 5, 50], [40, 3, 90]], { ...more, picked })(340), brush: { yAxisIndex: 0, brushMode: 'single' } }));
      const before = textOwners(chart);
      expect([...new Set(before.map(({ role }) => role).filter(role => FITTED.has(role) && role !== 'N'))].sort().join('')).toBe(roles);
      chart.dispatchAction({ type: 'brush', areas: [{ brushType: 'lineY', yAxisIndex: 0, coordRange: [0, 1] }] });
      expect(textOwners(chart)).toEqual(before);
      for (const type of ['highlight', 'downplay']) chart.dispatchAction({ type, seriesIndex: 0, dataIndex: 1 });
      expect(textOwners(chart)).toEqual(before);
    } finally { chart.dispose(); }
  });
  it('lists each exception once, with its chart and reason', () => {
    expect(EXCEPTIONS.filter(([chart]) => !cases.some(([name]) => name === chart))).toEqual([]);
    expect(new Set(EXCEPTIONS.map(([chart, pair]) => `${chart} ${pair}`)).size).toBe(EXCEPTIONS.length);
    expect(EXCEPTIONS.every(([, , reason]) => reason.length > 0)).toBe(true);
    expect(FIXED).not.toBe('');
  });
});
