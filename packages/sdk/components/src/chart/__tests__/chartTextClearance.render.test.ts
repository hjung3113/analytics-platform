import { BrushComponent } from 'echarts/components';
import * as echarts from 'echarts/core';
import type { EChartsCoreOption } from 'echarts/core';
import { describe, expect, it } from 'vitest';
import { itemAt } from '../../itemAt';
import type { ChartSeries } from '../AnalysisChartFrame';
import { assignNoteLevels } from '../annotationLayout';
import { boxPlotData } from '../boxPlotOption';
import { buildChartOption } from '../buildChartOption';
import { CHART_MARKS } from '../chartMarks';
import { frameUnitPlaces, unitLineText, unitTexts } from '../chartUnit';
import { resolveRowTotals } from '../chartValueLabels';
import { baselineInput, type BaselineOverrides } from '../__fixtures__/baselineInput';
import { buildHeatmapOption, type HeatmapSpec } from '../heatmapOption';
import { paretoData } from '../paretoOption';
import type { ChartReferenceMark } from '../referenceMarks';
import { topNData } from '../topNBar';
import { engineFor, installTestMeasure, overlaps, read, rooted, within, type Box } from './drawnText';
import { lineStarts, markBoxes, NOTE, paintedLeaves, textOwners, type Leaf, type Owner, type Role } from './textOwners';

installTestMeasure();
echarts.use([BrushComponent]);

const rowNames = (count: number) => Array.from({ length: count }, (_, i) => `R${i}`);
type Values = readonly (number | null)[];
type More = BaselineOverrides & {
  /** Selected points and points with a status, as series and row. */
  picked?: readonly (readonly [number, number])[]; flagged?: readonly (readonly [number, number])[];
  notes?: number; ranged?: boolean; kinds?: readonly ChartSeries['kind'][]; sums?: boolean;
};
/** The bars as wide as the theme of the product draws them, so that each selection ring stands on its bar. */
const themed = (option: EChartsCoreOption): EChartsCoreOption => {
  const { barMaxWidth, barGap, barCategoryGap } = CHART_MARKS;
  return { ...option, series: (option.series as { type?: string }[]).map(each => each.type === 'bar' ? { barMaxWidth, barGap, barCategoryGap, ...each } : each) };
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
  topNData({ kind: 'topNBar', topN: values.length, items: values.map((value, i) => ({ id: String(i), label: itemAt(labels, i), value, colorToken: 'chart-series-1' })), ...more }, 'en', 's').option([], undefined, ['s']);
const pareto = (values: readonly number[], referenceMarks: ChartReferenceMark[]) => () =>
  paretoData({ kind: 'pareto', maxItems: values.length + 1, items: values.map((value, i) => ({ id: String(i), label: `Item ${i}`, value })), referenceMarks }, 'en', 'ea').option([], undefined, ['ea']);
const boxPlot = (unknown: number, referenceMarks: ChartReferenceMark[]) => () => boxPlotData({ kind: 'boxPlot', whisker: 'minMax', referenceMarks,
  groups: [...Array.from({ length: unknown }, (_, i) => ({ id: `u${i}`, label: `U${i}`, stats: null })), { id: 'k', label: 'K', stats: { min: 0, q1: 20, median: 40, q3: 60, max: 100 } }] }, 'en', 's').option([], undefined, ['s']);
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
  ['Top N of milliseconds', [340, 170], topN([0.013, 0.00715], STATIONS, marks(line(0.0051))), 'NTUPR'],
  ['Top N in a band', [340, 170], topN([90, 40, 8], ['A', 'B', 'C'], marks(line(45), band(30, 60))), 'NTUPRB'],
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
  ['a selected bar beside a long unit', [340, 110], frame([[100]], { ...plain, unit: 'milliseconds', picked: [[0, 0]] }), 'NTV'],
  ['a status beside a long unit', [340, 110], frame([[100], [100]], { ...plain, unit: 'milliseconds', flagged: [[1, 0]] }), 'NTK'],
  ['segments beside a long unit', [340, 110], frame([[100], [100]], { ...segments, unit: 'milliseconds' }), 'NTS'],
  ['a selected segment beside a unit', [340, 110], frame([[100], [100]], { ...segments, unit: 'seconds', picked: [[1, 0]] }), 'NTSI'],
  ['a chip beside a unit', [340, 110], frame([[1], [1]], { ...segments, unit: 'seconds', picked: [[0, 0]], ...marks(band(0, 4)) }), 'NTSIB'],
  ['a segment beside a status', [340, 170], frame([[100], [1]], { ...segments, flagged: [[1, 0]], ...marks(band(0, 750)) }), 'NTUSKB'],
  ['a selected segment beside a status', [340, 170], frame([[90], [1]], { ...segments, picked: [[0, 0]], flagged: [[1, 0]], ...marks(band(0, 470)) }), 'NTUIKB'],
  ['segments under a total on three lines', [340, 127], frame([[100, 10], [100, 1]], { ...totals, valueFormat: v => v === 11 ? '11\nsec\ntotal' : `${v}` }), 'NTUSO'],
  ['a selected segment under a total on three lines', [340, 127], frame([[100, 10], [100, 1]], { ...totals, picked: [[0, 0]], valueFormat: v => v === 11 ? '11\nsec\ntotal' : `${v}` }), 'NTUSIO'],
  ['a chip above a declared end on three lines', [340, 123], frame([[1, 10], [1, 1]], { ...segments, picked: [[0, 0]], ...ends('Tag\nlong\nline', 'R1'), ...marks(band(0, 100)) }), 'NTUSCDB'],
  ['a chip below a declared end on three lines', [340, 123], frame([[10, 1], [1, 1]], { ...segments, picked: [[0, 1]], ...ends('T\nlong\nlast', 'R0'), ...marks(band(200, 400)) }), 'NTUSCDB'],
  ['segments above an empty row on three lines', [340, 127], frame([[100, null], [100, null]], { ...segments, emptyCategoryLabel: 'Empty\nlong\nline', ...marks(band(0, 500)) }), 'NTUSEB'],
  ['a chip above an empty row on three lines', [340, 123], frame([[1, null], [1, null]], { ...segments, picked: [[0, 0]], emptyCategoryLabel: 'Empty\nlong\nline', ...marks(band(0, 100)) }), 'NTUCEB'],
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
  ['a long limit across grouped rows', [340, 84], frame([[100], [100]], { ...totals, ...inGroups(1), ...marks(line(0, 'y', 'A limit that is longer than the plot is')) }), 'NTUGOR'],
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
const FITTED = new Set<Role>(['N', 'P', 'V', 'S', 'I', 'C', 'X']);
const meetings = (owners: readonly Owner[]) => owners.flatMap((a, i) => owners.slice(i + 1).flatMap(b => overlaps(a.box, b.box) ? [{ pair: [a.role, b.role].sort().join('–'), words: `${a.role} ${a.text} / ${b.role} ${b.text}`, fitted: FITTED.has(a.role) || FITTED.has(b.role) }] : []));

const FIXED = 'neither is fitted by the rule: a reference, note, unit or end does not move in this change';
const LOW = 'the plot is lower than two lines of text, and neither is fitted by the rule';
const PILE = 'three and more notes on one row are written below each other, past the plot and over the names';
/** Pairs that still meet, each in the one chart that shows it. A pair that no longer meets there has to leave the list. */
const EXCEPTIONS: [chart: string, pair: string, reason: string][] = [
  ['segments in a band', 'B–R', FIXED],
  ['a selected segment in a band', 'B–R', FIXED],
  ['a chip past its stack', 'A–B', FIXED],
  ['a chip past its stack', 'A–R', FIXED],
  ['a chip past its stack', 'B–R', FIXED],
  ['totals above the range', 'O–O', LOW],
  ['a selected column under a line point', 'M–M', FIXED],
  ['the same under a note and the range', 'A–M', FIXED],
  ['the same under a note and the range', 'A–Q', FIXED],
  ['the same under a note and the range', 'M–Q', FIXED],
  ['a line point on a limit', 'M–R', FIXED],
  ['a pile of notes', 'A–N', PILE],
  ['totals under a limit', 'O–R', FIXED],
  ['a glyph on a limit', 'A–B', FIXED],
  ['a glyph on a limit', 'B–R', FIXED],
  ['unknown boxes', 'B–R', FIXED],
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
  /** The rows whose unit has no room at the axis: it is on the page, once, and not on the canvas. */
  it.each([
    ['a selected bar beside a long unit', 'milliseconds'], ['a status beside a long unit', 'milliseconds'], ['segments beside a long unit', 'milliseconds'],
    ['a selected segment beside a unit', 'seconds'], ['a chip beside a unit', 'seconds'],
  ] as const)('says a unit the axis has no room for on the unit line: %s', (name, unit) => {
    const { rowPitch, rowLabelWidth } = baselineInput({ rowPitch: undefined });
    const { names, line } = unitTexts(frameUnitPlaces({ unit, horizontal: true, lanes: false, rowPitch, rowLabelWidth, min: 0 }).places, 'en');
    expect([names, unitLineText(line)]).toEqual([[''], `Unit: ${unit}`]);
    const [, size, option] = itemAt(cases.filter(each => each[0] === name), 0);
    for (const at of [size, [1400, 900]] as const) expect(ownersOf(option(at[0]), at).filter(({ text }) => text.includes(unit))).toEqual([]);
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
    'two selected bars of one low row': ['484x90', '100', 'the value axis ends at 100 and no longer at 120, so the bars reach the edge of the plot'],
    'a selected bar beside a status': ['484x90', '100', 'the value axis ends at 100 and no longer at 120, so the bars reach the edge of the plot'],
    'a chip above the range': ['340x128', '1', 'the label of the range is drawn from here on, and not in a lower panel'],
  };
  it.each(cases)('loses no value when the panel grows: %s', (name, size, option) => {
    const VALUES = new Set<Role>(['P', 'V', 'S', 'I', 'C']);
    const written = (width: number, height: number) => {
      const counts = new Map<string, number>();
      // A chip adds the name of its series to the value.
      for (const { role, text } of ownersOf(themed(option(width)), [width, height])) if (VALUES.has(role)) { const value = role === 'C' ? text.replace(/^[A-C] /, '') : text; counts.set(value, (counts.get(value) ?? 0) + 1); }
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
  /** The option without the marks of the SDK, so each text stays where the engine draws it. */
  const unplaced = (option: EChartsCoreOption): EChartsCoreOption => {
    const strip = (value: unknown): unknown => Array.isArray(value) ? value.map(strip)
      : value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype ? Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'fitText').map(([key, each]) => [key, strip(each)])) : value;
    return strip(option) as EChartsCoreOption;
  };
  const shared = (a: Box, b: Box) => Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  /** The px² that statuses take of each other. */
  const covered = (owners: readonly Owner[]) => {
    const statuses = owners.filter(({ role }) => role === 'K');
    return statuses.reduce((sum, a, i) => sum + statuses.slice(i + 1).reduce((more, b) => more + shared(a.box, b.box), 0), 0);
  };
  const tiny = (values: readonly number[], more: More = {}) => frame(values.map(value => [value]), { flagged: values.map((_, n) => [n, 0] as const), ...marks(band(0, 100)), ...more });
  // Px² where each status stood at the end of its piece before layout (band 0..100 ends at 120 at narrow splitNumber 3 for even engine ticks, #4560; frameless 16x12 status chip, #4560 D3).
  it.each([['the listed pieces', tiny([1, 1]), 109.05], ['a stack of 3.5 and 3.5', tiny([3.5, 3.5]), 51.68]] as const)('covers no status with another one: %s', (_, option, before) => {
    expect(covered(ownersOf(unplaced(option(340)), [340, 170])), 'where the engine draws them').toBeCloseTo(before, 1);
    const owners = ownersOf(option(340), [340, 170]);
    expect(owners.filter(({ role }) => role === 'K')).toHaveLength(2);
    expect(covered(owners)).toBe(0);
  });
  // One case for each stack: 46 widths, each drawn twice, in one case for all three came close to the time limit of a test on CI (#4658).
  it.each([
    ['two short pieces', tiny([1, 1]), true],
    ['two short pieces and their total', tiny([1, 1], { ...totals }), true],
    // No panel has room for both: a status goes past no piece that holds its own, and a panel too narrow for that holds one status.
    ['a short and a long piece', tiny([1, 45]), false],
  ] as const)('moves a status only to a clear place, and leaves it out when there is none: %s', (_, option, both) => {
    let [leftOut, whole] = [0, 0];
    for (let width = 70; width <= 340; width += 6) {
      const [drawn, moved] = [ownersOf(unplaced(option(width)), [width, 170]), ownersOf(option(width), [width, 170])];
      const [from, to] = [drawn, moved].map(owners => owners.filter(({ role }) => role === 'K')) as [Owner[], Owner[]];
      if (to.length < from.length) leftOut += 1; else whole += 1;
      to.forEach(status => {
        expect(moved.filter(other => other !== status && overlaps(other.box, status.box)).map(({ role, text }) => `${role} ${text}`), `${width}px`).toEqual([]);
      });
    }
    expect(leftOut, 'a panel without room for each status').toBeGreaterThan(0);
    expect(whole > 0, 'a panel with room for each status').toBe(both);
  });
  it('shortens a label of a reference line to the free length of that line, and of a band to the width of the plot', () => {
    const drawnBy = (mark: ChartReferenceMark, role: Role) => ownersOf(frame([[5, 10, 15]], { ...plain, ...marks(mark) })(340), [340, 170]).find(each => each.role === role);
    // The plot is wider than either text, and the line is as long as the plot is high.
    const target = drawnBy(line(0, 'x', 'Threshold note'), 'R');
    expect(target?.text).toBe('Threshold…');
    expect(drawnBy(band(0, 15, 'x', 'Threshold note'), 'B')?.text).toBe('Threshold note');
    const long = 'A band whose label is longer than all of the plot';
    expect(drawnBy(band(0, 15, 'x', long), 'B')?.text).toMatch(/^A band whose .*…$/);
  });
  it('gives the room of a value to a label that is drawn already and gains its padding', () => {
    const [, , option] = itemAt(cases.filter(([name]) => name === 'a selected bar above the range'), 0);
    const at = (height: number) => {
      const owners = ownersOf(option(340), [340, height]);
      return [owners.find(({ role }) => role === 'Q')?.box.height, owners.some(({ role }) => role === 'V')];
    };
    expect([99, 100, 102, 103].map(at)).toEqual([[12, true], [14, false], [14, false], [14, true]]);
  });
  const wide = band(0, 100);
  const monthly = (...more: ChartReferenceMark[]) => marks(band(0, 2, 'x', 'Monthly rate'), ...more);
  const mark = (value: number) => ({ categoryValueMarks: { label: 'Median', byCategory: new Map([['R0', value]]) } });
  const flag = { flagged: [[0, 0]] } as const;
  const pick = { picked: [[0, 0]] } as const;
  const mixed = { ...plain, ...upright, kinds: ['bar', 'line'] } as const;
  const everywhere = band(0, 0, 'x', 'Average for all items here');
  /** Paint that a text once moved onto: marks, outlines, strokes, neighbours and other texts. */
  const witnesses: [name: string, size: readonly [number, number], option: (width: number) => EChartsCoreOption][] = [
    ['a status and the mark of a category', [340, 170], frame([[1]], { ...flag, ...marks(wide), ...mark(3) })],
    ['two statuses and the mark of a category', [340, 170], frame([[1], [1]], { flagged: [[0, 0], [1, 0]], ...marks(wide), ...mark(10) })],
    ['a status and the mark of a partial total', [340, 170], frame([[1], [null]], { ...totals, ...flag, ...marks(band(0, 40)) })],
    ['a status and a line', [340, 170], frame([[1]], { ...flag, ...marks(wide, line(4, 'x', 'R')) })],
    ['a selected bar and a line', [340, 170], frame([[1]], { ...plain, ...pick, ...marks(wide, line(10, 'x', 'R')) })],
    ['a chip and a line', [340, 170], frame([[1]], { ...pick, ...marks(wide, line(12, 'x', 'R')) })],
    ['Top N and a line', [340, 170], topN([1], ['A'], marks(wide, line(5, 'x', 'R')))],
    ['a status and a long piece', [340, 170], frame([[1], [100]], flag)],
    ['a status and the next lane', [340, 170], frame([[1], [100]], { ...flag, startAlign: true })],
    ['a status and a selected neighbour', [340, 105], frame([[1], [100]], { ...plain, ...flag, picked: [[1, 0]] })],
    ['a status and a highlighted row', [340, 170], frame([[1], [2]], { ...flag, highlightedValues: ['R0'], ...marks(wide) })],
    ['a selected column and a point', [340, 170], frame([[46], [60]], { ...mixed, ...pick })],
    ['a selected column and a point with a status', [340, 170], frame([[42], [60]], { ...mixed, ...pick, flagged: [[1, 0]] })],
    ['a status and a selected point', [85, 170], frame([[100], [50]], { ...mixed, ...flag, picked: [[1, 0]] })],
    ['a selected column and a line between points', [340, 170], frame([[47, 10], [60, 60]], { ...mixed, ...pick })],
    ['a selected column and a slope', [340, 170], frame([[50, 10], [20, 100]], { ...mixed, ...pick })],
    ['a chip and the range', [210, 140], frame([[1, 100]], { ...pick, ranged: true })],
    ['a chip and an empty row', [340, 122], frame([[1, null]], { ...pick, emptyCategoryLabel: 'No data\nMissing', ...marks(wide) })],
    ['a status in the range', [340, 170], frame([[1]], { ...flag, ranged: true, ...marks(wide) })],
    ['a caption and a status', [340, 120], frame([[30, 100]], { ...flag, ...monthly() })],
    ['a caption and a declared end', [340, 120], frame([[23, 100]], { ...ends('Tag', 'R0'), ...monthly() })],
    ['a caption and totals', [340, 120], frame([[23, 100]], { ...totals, ...monthly() })],
    ['a caption and the mark of a category', [340, 120], frame([[23, 100]], { ...mark(27), ...monthly() })],
    ['a caption and an empty row', [340, 120], frame([[null, 100]], { emptyCategoryLabel: 'No reading', ...monthly() })],
    ['a caption and a line', [340, 120], frame([[100]], monthly(line(24, 'x', 'Low')))],
    ['two captions', [340, 120], frame([[100]], monthly(band(24, 26, 'x', 'Low')))],
    ['a caption and a note', [340, 120], frame([[100]], { notes: 1, ...marks(band(0, 2, 'x', 'Average at release')) })],
    ['a caption and a long unit', [240, 106], frame([[100]], { unit: 'milliseconds', ...marks(band(0, 2, 'x', 'Average at release')) })],
    ['a caption and the label of the range', [340, 110], frame([[100]], { ranged: true, ...marks(band(98, 100, 'x', 'Monthly rate')) })],
    ['a caption and a selected point', [310, 150], frame([[100], [65]], { ...mixed, picked: [[1, 0]], ...marks(everywhere) })],
    ['a caption and a point with a status', [310, 150], frame([[100, 100], [60, 80]], { ...mixed, flagged: [[1, 0], [1, 1]], ...marks(everywhere) })],
    ['a caption and a cumulative line', [310, 150], pareto([9, 9, 2], [band(0, 0, 'x', 'Average for all items')])],
    ['a caption and cells', [240, 110], heatmap(['A', 'B'], ['Row'], [band(0, 0, 'x', 'Average for all items')])],
    ['a caption and a box', [250, 130], boxPlot(1, [band(0, 0, 'x', 'Average for all items')])],
    ['a caption and an unknown box', [250, 108], boxPlot(1, [band(1, 1, 'x', 'Average over 24h')])],
    ['a caption nearly as wide as the plot', [340, 170], frame([[5, 10, 15]], { ...plain, ...upright, ...marks(band(0, 15, 'y', 'Average band label for the current run')) })],
  ];
  /** The px² of a box that a leaf covers, counted at the points of one grid over the canvas. */
  const covers = (leaf: Leaf | undefined, { x, y, width, height }: Box) => {
    let count = 0;
    if (leaf) for (let px = Math.ceil(x * 2) / 2 + 0.25; px < x + width; px += 0.5) for (let py = Math.ceil(y * 2) / 2 + 0.25; py < y + height; py += 0.5) if (leaf.covers(px, py)) count += 1;
    return count / 4;
  };
  const MOVED = new Set<Role>(['K', 'R', 'B']);
  const PLACED = new Set<Role>(['P', 'V', 'S', 'I', 'C']);
  const LETTERS = 0.7 * 11;
  /** Every pair with a text that is moved or placed here, held against the drawing of the engine alone. */
  function worse(option: EChartsCoreOption, [width, height]: readonly [number, number]) {
    const [engine, chart] = [engineFor(width, height), engineFor(width, height)];
    try {
      engine.setOption(rooted(unplaced(option)));
      chart.setOption(rooted(option));
      const [before, after] = [paintedLeaves(engine), paintedLeaves(chart)];
      // The two drawings hold the same leaves in the same order, but for the values, which yield, and the statuses without room (#4778), so a status is known by its bar.
      const known = (leaves: Leaf[]) => { const counts = new Map<string, number>(); return new Map(leaves.filter(({ owner }) => !owner || !PLACED.has(owner.role)).map(leaf => {
        const bar = leaf.owner?.role === 'K' ? leaves.find(({ element }) => element === leaf.element.__hostTarget) : undefined;
        const kind = leaf.owner?.role === 'K' ? `K ${bar ? `${bar.name} ${leaves.filter(({ name }) => name === bar.name).indexOf(bar)}` : ''}`
          : leaf.owner?.role === 'R' ? `R ${leaf.element.style?.text ?? leaf.owner.text}` : leaf.owner?.role ?? leaf.name;
        const n = counts.get(kind) ?? 0;
        counts.set(kind, n + 1);
        return [`${kind} ${n}`, leaf] as const;
      })); };
      const [was, is] = [known(before), known(after)];
      const found: string[] = [];
      let moved = '';
      for (const [key, leaf] of is) {
        const from = was.get(key)?.owner;
        if (!leaf.owner || !MOVED.has(leaf.owner.role)) continue;
        if (!from) { found.push(`${leaf.name} has no place in the engine`); continue; }
        if ((['x', 'y', 'width', 'height'] as const).every(side => Math.abs(from.box[side] - (leaf.owner?.box[side] ?? NaN)) < 0.01)) continue;
        if (Math.abs(from.box.x - leaf.owner.box.x) > 0.01) moved += leaf.owner.role;
        for (const [other, each] of is) if (each !== leaf && !each.holds(leaf)) {
          const [then, now] = [covers(was.get(other), from.box), covers(each, leaf.owner.box)];
          if (now > then + 1) found.push(`${leaf.name} on ${each.name}: ${then} to ${now}`);
        }
      }
      const { plot } = read(chart);
      const hadRoom = ({ owner }: Leaf) => owner !== undefined && within(owner.box, plot) && before.every(other => other.owner === owner || other.owner?.role !== 'K' || !overlaps(other.owner.box, owner.box));
      const dedupedRef = ({ owner }: Leaf) => owner?.role === 'R' && (
        after.some(other => other.owner?.role === 'T' && other.owner.text.trim() === owner.text.trim())
        || after.some(other => other.owner?.role === 'R' && other.owner.text === owner.text)
      );
      expect([...was].filter(([key, leaf]) => !is.has(key) && leaf.owner?.role !== 'X' && !dedupedRef(leaf) && (leaf.owner?.role !== 'K' || hadRoom(leaf))).map(([key]) => key), 'what the engine draws and is no value or status without room').toEqual([]);
      const level = (option.yAxis as { type?: string }).type === 'category';
      for (const value of after) if (value.owner && PLACED.has(value.owner.role)) for (const other of after) if (other !== value && !other.holds(value)) {
        const { x, y, width: wide, height: high } = value.owner.box;
        // A line of text may lean over a thin bar or its outline with the part that holds no letters.
        const free = level && !other.owner && value.owner.role !== 'C' ? (12 - LETTERS) / 2 : 0;
        const now = covers(other, { x, y: y + free, width: wide, height: high - 2 * free });
        if (now > 0.5) found.push(`${value.name} on ${other.name}: ${now}`);
      }
      return { found, moved, before, after };
    } finally { chart.dispose(); engine.dispose(); }
  }
  it.each([...witnesses, ...cases.map(([name, size, option]) => [name, size, option] as const)])('covers no paint more than the engine did: %s', (_, own, option) => {
    for (const size of [own, [210, 140], [340, 120], [340, 170], [340, 320], [550, 170], [1400, 900]] as const) {
      expect(worse(themed(option(size[0])), size).found, size.join('x')).toEqual([]);
    }
  });
  it('keeps off a symbol that nobody named, and moves a text where there is room', () => {
    const free = worse(tiny([1])(340), [340, 170]);
    expect([free.found, free.moved]).toEqual([[], 'K']);
    const taken = itemAt(free.after.filter(({ owner }) => owner?.role === 'K'), 0).owner?.box ?? { x: NaN, y: NaN, width: 0, height: 0 };
    const option = tiny([1])(340);
    // The axis runs from 0 to 100 over the plot; the symbol stands where the status went.
    const chart = engineFor(340, 170);
    let value = NaN;
    try { chart.setOption(rooted(option)); value = chart.convertFromPixel({ xAxisIndex: 0 }, taken.x + taken.width / 2); } finally { chart.dispose(); }
    const point = { type: 'scatter', symbol: 'circle', symbolSize: 9, data: [[value, 'R0']], itemStyle: { color: 'black' } };
    const held = worse({ ...option, series: [...(option.series as object[]), point] }, [340, 170]);
    expect(held.after.filter(({ name }) => name.startsWith('series.scatter')), 'the symbol is painted').toHaveLength(1);
    expect([held.found, held.moved]).toEqual([[], 'K']);
  });
  it('moves the caption of a band into the plot where that covers nothing more', () => {
    expect(worse(themed(frame([[null, 100]], monthly())(340)), [340, 170]).moved).toBe('B');
  });
  it.each([['a piece with room for its own', {}], ['the start of the next lane', { startAlign: true }]] as const)('carries no status past %s, where it would be read as that of another bar', (_, more) => {
    const option = frame([[1], [100]], { ...flag, ...more })(340);
    const [now, engine] = [option, unplaced(option)].map(each => ownersOf(each, [340, 170]).filter(({ role }) => role === 'K').length);
    expect([engine, now], 'without a place of its own it is left out (#4778)').toEqual([1, 0]);
  });
  it('places captions and statuses the same while a Brush is dragged', () => {
    const chart = engineFor(340, 170);
    try {
      chart.setOption(rooted({ ...frame([[1, 100]], { ...flag, ...monthly(line(60, 'x', 'A limit that is longer than its line')) })(340), brush: { yAxisIndex: 0, brushMode: 'single' } }));
      const before = textOwners(chart);
      expect(before.map(({ role }) => role)).toEqual(expect.arrayContaining(['K', 'B', 'R']));
      chart.dispatchAction({ type: 'brush', areas: [{ brushType: 'lineY', yAxisIndex: 0, coordRange: [0, 1] }] });
      expect(textOwners(chart)).toEqual(before);
    } finally { chart.dispose(); }
  });
  it('gives the caption of a band the whole width of the plot at both alignments', () => {
    const text = 'Average band label for the current run';
    for (const [option, room] of [[frame([[5, 10, 15]], { ...plain, ...upright, ...marks(band(0, 15, 'y', text)) }), 266], [frame([[5, 10, 15]], { ...plain, ...marks(band(0, 100, 'x', text)) }), 0]] as const) {
      const chart = engineFor(340, 170);
      try {
        chart.setOption(rooted(option(340)));
        const plot = read(chart).plot;
        const caption = textOwners(chart).find(({ role }) => role === 'B');
        if (room) expect([plot.width, caption?.text, caption?.box.width]).toEqual([268, text, room]);
        expect(caption && within(caption.box, plot)).toBe(true);
      } finally { chart.dispose(); }
    }
  });
  it.each([[99, 'L'], [99, 'Limit'], [98, 'L'], [98, 'Limit']] as const)('writes a value in its bar beside a line at %d that only stands past it: %s', (value, label) => {
    const option = themed(frame([[100]], { ...plain, ...pick, ...marks(line(value, 'x', label)) })(340));
    const { found, after } = worse(option, [340, 170]);
    const boxes = after.flatMap(({ owner }) => owner?.role === 'V' ? [owner.box] : []);
    expect(boxes).toHaveLength(1);
    const chart = engineFor(340, 170);
    try {
      chart.setOption(rooted(option));
      const [{ x = NaN } = {}] = lineStarts(chart);
      expect(itemAt(boxes, 0).x + itemAt(boxes, 0).width).toBeLessThan(x);
    } finally { chart.dispose(); }
    expect(found).toEqual([]);
  });
  it.each(['L', 'Limit'])('never writes a value across a line: %s', label => {
    expect(worse(themed(frame([[100]], { ...plain, ...pick, ...marks(line(96, 'x', label)) })(340)), [340, 170]).found).toEqual([]);
  });
  it('shortens no caption to nothing: without room for a letter it stays as the engine drew it', () => {
    const captions = (option: EChartsCoreOption, size: readonly [number, number]) => ownersOf(option, size).filter(({ role }) => role === 'B' || role === 'R');
    const bands = frame([[100]], { ...plain, ...marks(band(98, 100, 'x', 'Z'), band(91, 93, 'x', 'Guard')) })(340);
    const atLine = frame([[100]], { ...plain, ...marks(line(50, 'x', 'Limit')) })(340);
    // Cut after a leading space a caption keeps a width, and cut after a zero-width space it keeps a character; neither shows anything.
    const spacedBands = frame([[100]], { ...plain, ...marks(band(98, 100, 'x', ' W'), band(88, 90, 'x', 'Guard')) })(340);
    const spacedLine = frame([[100]], { ...plain, ...marks(line(50, 'x', ' W')) })(340);
    const markedLine = frame([[100]], { ...plain, ...marks(line(50, 'x', '\u200bW')) })(340);
    for (const [option, size, texts] of [[bands, [340, 170], ['Z', 'Guard']], [atLine, [340, 90], ['Limit']], [spacedBands, [340, 170], [' W', 'Guard']], [spacedLine, [340, 98], [' W']], [markedLine, [340, 94], ['\u200bW']]] as const) {
      expect(captions(option, size)).toEqual(captions(unplaced(option), size));
      expect(captions(option, size).map(({ text }) => text)).toEqual(texts);
    }
  });
  it('lists each exception once, with its chart and reason', () => {
    expect(EXCEPTIONS.filter(([chart]) => !cases.some(([name]) => name === chart))).toEqual([]);
    expect(new Set(EXCEPTIONS.map(([chart, pair]) => `${chart} ${pair}`)).size).toBe(EXCEPTIONS.length);
    expect(EXCEPTIONS.every(([, , reason]) => reason.length > 0)).toBe(true);
    expect(FIXED).not.toBe('');
  });
});
