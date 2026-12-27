import { BrushComponent } from 'echarts/components';
import * as echarts from 'echarts/core';
import type { EChartsCoreOption } from 'echarts/core';
import { describe, expect, it } from 'vitest';
import { itemAt } from '../../itemAt';
import type { ChartSeries } from '../AnalysisChartFrame';
import { baselineInput, type BaselineOverrides } from '../__fixtures__/baselineInput';
import { buildChartOption } from '../buildChartOption';
import { chartPointKey, statusColor } from '../chartStatus';
import { resolveRowTotals } from '../chartValueLabels';
import { engineFor, installTestMeasure, overlaps, read, rooted, within, type Box } from './drawnText';
import { paintedLeaves, textOwners, type Leaf, type Owner } from './textOwners';

installTestMeasure();
echarts.use([BrushComponent]);

/** The letter of a series, as wide as the glyphs of the product. */
const wide = (id: string) => String.fromCharCode(id.charCodeAt(0) + 0xfee0);
type Piece = { id: string; values: readonly number[]; kind?: ChartSeries['kind'] };
/** Bars whose status is written with the letter of their series, so that each glyph tells whose it is. */
function bars(pieces: readonly Piece[], flagged: string, more: BaselineOverrides = {}): EChartsCoreOption {
  const categories = itemAt(pieces, 0).values.map((_, i) => `LK${i + 1}`);
  const displayed = pieces.map(({ id, values, kind = 'bar' }): ChartSeries => ({ id, name: id, color: 'chart-blue', kind, points: categories.map((x, i) => [x, itemAt(values, i)]) }));
  const { palette } = baselineInput();
  return buildChartOption(baselineInput({
    palette: { ...palette, series: pieces.map(() => itemAt(palette.series, 0)), segmentText: pieces.map(() => ({ color: 'x', chip: false })) },
    displayed, categories, extremes: undefined, activeCategory: undefined, markLines: undefined, rowPitch: undefined, lang: 'en', unit: '',
    pointStatus: ({ seriesId }) => flagged.includes(seriesId) ? { tone: 'warning', label: 'Attention', marker: wide(seriesId) } : undefined,
    ...more,
  }));
}
/** A plot of this size, with `low` to `high` along its value axis. */
const NAMES = 148;
const inPlot = (option: EChartsCoreOption, [width, height]: readonly [number, number], [low, high]: readonly [number, number], value: 'xAxis' | 'yAxis' = 'xAxis'): EChartsCoreOption => ({
  ...option, grid: { left: NAMES, top: 20, width, height, containLabel: false }, [value]: { ...option[value] as object, min: low, max: high },
});
type Drawn = { glyphs: Owner[]; names: Owner[]; texts: Owner[]; plot: Box; bars: Box[] };
const seen = (chart: echarts.ECharts): Drawn => {
  const texts = textOwners(chart);
  const { plot, bars } = read(chart);
  return { texts, plot, bars, glyphs: texts.filter(({ role }) => role === 'K'), names: texts.filter(({ role }) => role === 'N' || role === 'G') };
};
function drawn(option: EChartsCoreOption, size: readonly [number, number] = [500, 260]) {
  const chart = engineFor(...size);
  try { chart.setOption(rooted(option)); return seen(chart); } finally { chart.dispose(); }
}
/** The same bars where the engine alone puts their glyphs. */
const byEngine = (option: EChartsCoreOption): EChartsCoreOption => ({ ...option, series: (option.series as { data?: unknown[] }[]).map(series => ({
  ...series, fitText: undefined, data: series.data?.map(item => item && typeof item === 'object' && 'label' in item ? { ...item, label: { ...item.label as object, fitText: undefined } } : item),
})) });
const letters = (glyphs: readonly Owner[]) => glyphs.map(({ text }) => text.normalize('NFKC')).sort().join('');
const faults = ({ glyphs, names, plot }: Drawn) => glyphs.flatMap((glyph, i) => [
  ...(within(glyph.box, plot) ? [] : [`${glyph.text} leaves the plot`]),
  ...names.filter(name => overlaps(name.box, glyph.box)).map(name => `${glyph.text} covers ${name.text}`),
  ...glyphs.slice(i + 1).filter(other => overlaps(other.box, glyph.box)).map(other => `${glyph.text} covers ${other.text}`),
]);

/** The outlines of the bar pieces, as the engine paints them above the glyphs. */
const outlinesOf = (option: EChartsCoreOption, size: readonly [number, number] = [500, 260]) => {
  const chart = engineFor(...size);
  try {
    chart.setOption(rooted(option));
    return paintedLeaves(chart).filter(({ name }) => /^series\S* __statusBarBacking\S* rect$/.test(name));
  } finally { chart.dispose(); }
};
/** How many outlines of other pieces paint over the letter of a glyph: its chip without the room beside the letter. The series tells whose an outline is. */
const cuts = (outlines: readonly Leaf[], { text, box }: Owner) => {
  const slot = 'abcd'.indexOf(text.normalize('NFKC'));
  const own = ` __statusBarBacking${slot ? `-${slot}` : ''} `;
  const hitsLetter = (covers: Leaf['covers']) => {
    for (let x = box.x + 2.02; x < box.x + box.width - 2; x += 0.4) for (const y of [-4.1, -2, 0, 2, 4.1]) if (covers(x, box.y + box.height / 2 + y)) return true;
    return false;
  };
  const sameSeriesPieces = new Set<unknown>();
  let otherSeries = 0;
  for (const { name, element, covers } of outlines) {
    if (!hitsLetter(covers)) continue;
    // Concentric rings of one piece share `element.parent`; a second parent in the same series is a neighbour bar.
    if (name.includes(own)) sameSeriesPieces.add(element.parent ?? element); else otherSeries += 1;
  }
  return otherSeries + Math.max(0, sameSeriesPieces.size - 1);
};

/** Two rows of four pieces that all have a status, and a longer row, as in the bars of HW Time. */
const four: Piece[] = [{ id: 'a', values: [2.4, 2.4, 3.1] }, { id: 'b', values: [2.7, 2.7, 3.7] }, { id: 'c', values: [2.75, 2.75, 3.7] }, { id: 'd', values: [2.7, 2.7, 4] }];
/** Px of the plot in a panel of this width. */
const PLOTS = { 440: 205, 400: 165, 360: 126, 320: 85 } as const;
const rowsOf = (more: BaselineOverrides = {}) => {
  const displayed = four.map(({ id, values }): ChartSeries => ({ id, name: id, color: 'chart-blue', kind: 'bar', points: values.map((value, i) => [`LK${i + 1}`, value]) }));
  const categories = ['LK1', 'LK2', 'LK3'];
  return bars(four, 'abcd', {
    valueLabels: 'both', totals: resolveRowTotals({ displayed, categories, mayClientSum: true, allShown: true }),
    rowGroups: { header: 'Equipment', byCategory: new Map(categories.map(row => [row, { group: 'UNIT-A' }])) }, ...more,
  });
};
const panel = (width: keyof typeof PLOTS) => inPlot(rowsOf(), [PLOTS[width], 84], [0, 20]);

describe('a status glyph is drawn whole in the plot or left out', () => {
  it.each([400, 360, 320] as const)('covers no name, edge or other glyph in a panel of %ipx', width => {
    expect(faults(drawn(byEngine(panel(width)))), 'what the engine draws').not.toEqual([]);
    const now = drawn(panel(width));
    expect(now.names.map(({ text }) => text)).toEqual(expect.arrayContaining(['LK1', 'LK2', 'LK3']));
    expect(faults(now)).toEqual([]);
    expect(now.glyphs.filter(glyph => cuts(outlinesOf(panel(width)), glyph) > 0), 'cut by the outline of another piece').toEqual([]);
    // At 320px each piece is narrower than its letter needs, between pieces with an outline.
    expect(now.glyphs.length, 'the glyphs with room stay').toBeGreaterThanOrEqual(width === 320 ? 0 : 3);
  });
  it('draws each glyph where it was in a panel of 440px, where all have room', () => {
    const [engine, now] = [drawn(byEngine(panel(440))), drawn(panel(440))];
    expect(faults(engine)).toEqual([]);
    expect(now.glyphs).toHaveLength(12);
    expect(now.glyphs).toEqual(engine.glyphs);
  });
  it('keeps the outline of each piece whose glyph is left out', () => {
    const rings = (width: keyof typeof PLOTS) => {
      const chart = engineFor(500, 260);
      try {
        chart.setOption(rooted(panel(width)));
        const list = chart.getZr().storage.getDisplayList(true) as unknown as { type: string; ignore?: boolean; z: number; style: { stroke?: string; lineWidth: number } }[];
        return list.filter(({ type, ignore, z, style }) => type === 'rect' && !ignore && z === 3 && style.stroke === statusColor({ tone: 'warning', label: '' }) && style.lineWidth > 0).length;
      } finally { chart.dispose(); }
    };
    expect([rings(440), rings(320)]).toEqual([12, 12]);
  });

  /** One row in a plot that ends with its bars, so that no glyph can move past them. */
  const tight = (pieces: readonly Piece[], flagged: string, [low, high]: readonly [number, number], more: BaselineOverrides = {}) => inPlot(bars(pieces, flagged, more), [high - low, 60], [low, high]);
  it('keeps the glyph of the longer of two bars whose glyphs meet inside the plot, whichever comes first', () => {
    // Side by side the bars are lower than a chip, and no outline reaches the letter of the other.
    const [long, short] = [{ id: 'l', values: [60] }, { id: 's', values: [55] }];
    for (const pieces of [[long, short], [short, long]]) {
      const option = inPlot(bars(pieces, 'ls', { stacked: false }), [60, 30], [0, 60]);
      expect(faults(drawn(byEngine(option)))).toHaveLength(1);
      expect(letters(drawn(option).glyphs)).toBe('l');
      expect(faults(drawn(option))).toEqual([]);
    }
  });
  it('chooses between pieces of equal length by their place, not by the order they are drawn in', () => {
    const [below, above] = [{ id: 'n', values: [-10] }, { id: 'p', values: [10] }];
    const kept = [[below, above], [above, below]].map(pieces => {
      const option = tight(pieces, 'np', [-30, 20]);
      expect(faults(drawn(byEngine(option)))).toHaveLength(1);
      return letters(drawn(option).glyphs);
    });
    expect(kept[0]).toHaveLength(1);
    expect(kept[1]).toBe(kept[0]);
  });
  it('gives a glyph that meets another one the free place past the bars', () => {
    const option = tight([{ id: 'z', values: [40] }, { id: 'l', values: [6] }, { id: 's', values: [5] }], 'ls', [0, 120]);
    expect(faults(drawn(byEngine(option)))).toHaveLength(1);
    const { glyphs, bars: pieces, ...rest } = drawn(option);
    expect(faults({ glyphs, bars: pieces, ...rest })).toEqual([]);
    expect(letters(glyphs)).toBe('ls');
    expect(glyphs.find(({ text }) => text === wide('s'))?.box.x).toBeGreaterThanOrEqual(Math.max(...pieces.map(({ x, width }) => x + width)));
  });
  it('writes a value in the place of a glyph that is left out', () => {
    const pieces = [{ id: 'l', values: [15] }, { id: 'z', values: [6] }, { id: 's', values: [2.5] }];
    const values = (flagged: string) => drawn(inPlot(bars(pieces, flagged, { valueLabels: 'segment' }), [47, 60], [0, 23.5])).texts.filter(({ role }) => role === 'S').map(({ text }) => text);
    expect(values('s'), 'the glyph alone has room and covers the value').not.toContain('6');
    expect(values('sl')).toContain('6');
  });

  it('brings a glyph back when the panel grows, and draws at each width what a new chart draws', () => {
    const option = { ...inPlot(rowsOf(), [0, 0], [0, 20]), grid: { left: NAMES, right: 500 - NAMES - 205, top: 20, height: 84, containLabel: false } };
    const chart = engineFor(500, 260);
    const counts: number[] = [];
    try {
      chart.setOption(rooted(option));
      // The canvas shrinks and grows by what the plot does.
      for (const plot of [205, 126, 85, 126, 165, 205]) {
        chart.resize({ width: 500 - 205 + plot, height: 260 });
        const now = seen(chart);
        expect(now.plot.width).toBe(plot);
        expect(now.texts, `${plot}px`).toEqual(drawn(option, [500 - 205 + plot, 260]).texts);
        counts.push(now.glyphs.length);
      }
    } finally { chart.dispose(); }
    expect(counts[0]).toBe(12);
    expect(itemAt(counts, 2)).toBeLessThan(12);
    expect(counts.at(-1)).toBe(12);
  });
  it('keeps a glyph left out after a hover and while a Brush is dragged', () => {
    const chart = engineFor(500, 260);
    try {
      chart.setOption(rooted({ ...panel(320), brush: { yAxisIndex: 0, brushMode: 'single' } }));
      const before = textOwners(chart);
      expect(before.filter(({ role }) => role === 'K').length).toBeLessThan(12);
      for (const type of ['highlight', 'downplay']) for (const seriesIndex of [0, 1, 2, 3]) chart.dispatchAction({ type, seriesIndex, dataIndex: 0 });
      expect(textOwners(chart)).toEqual(before);
      chart.dispatchAction({ type: 'brush', areas: [{ brushType: 'lineY', yAxisIndex: 0, coordRange: [0, 1] }] });
      expect(textOwners(chart)).toEqual(before);
      // An element that held a left-out glyph is used again for one with room.
      chart.setOption(rooted(panel(440)), { replaceMerge: ['series', 'xAxis', 'yAxis'] });
      expect(seen(chart).glyphs).toHaveLength(12);
    } finally { chart.dispose(); }
  });

  it.each([['stacked', true], ['side by side', false]] as const)('covers no name under short columns, and moves their glyph up its own column: %s', (_, stacked) => {
    const option = inPlot(bars([{ id: 'a', values: [2, 60] }, { id: 'b', values: [3, 50] }], 'a', { horizontal: false, stacked }), [200, 120], [0, 120], 'yAxis');
    const engine = drawn(byEngine(option));
    expect(faults(engine)).not.toEqual([]);
    const now = drawn(option);
    expect(faults(now)).toEqual([]);
    expect(now.glyphs).toHaveLength(2);
    now.glyphs.forEach(({ box }, i) => expect(box.x).toBeCloseTo(itemAt(engine.glyphs, i).box.x, 6));
  });
  it('covers no name under a short single bar', () => {
    for (const horizontal of [true, false]) {
      const option = inPlot(bars([{ id: 'a', values: [1, 40] }], 'a', { horizontal, stacked: false }), [100, 100], [0, 100], horizontal ? 'xAxis' : 'yAxis');
      expect(faults(drawn(byEngine(option)))).not.toEqual([]);
      const now = drawn(option);
      expect(faults(now)).toEqual([]);
      expect(now.glyphs).toHaveLength(2);
    }
  });
  /** Which glyphs of a row or column stand where the engine draws them, by the end of their piece, and which are drawn at all. */
  const crowded = (values: readonly number[], flagged: string, horizontal: boolean, along: number, more: BaselineOverrides = {}) => inPlot(
    bars(values.map((value, i) => ({ id: itemAt(['a', 'b', 'c', 'd'], i), values: [value] })), flagged, { horizontal, ...more }), horizontal ? [along, 40] : [40, along], [0, along], horizontal ? 'xAxis' : 'yAxis');
  it.each([[[9.6, 10.8, 11, 10.8]], [[9.6, 10.8, 10.8, 11]], [[13, 12, 10, 13]]])('leaves out a glyph that the outlines of two pieces cut: a row of %j px', values => {
    // The plot ends with the bars, as where the total of the row takes the room past them.
    const total = values.reduce((sum, value) => sum + value, 0);
    const option = crowded(values, 'abcd', true, total);
    expect(drawn(byEngine(option)).glyphs.some(glyph => cuts(outlinesOf(option), glyph) > 0), 'what the engine draws').toBe(true);
    expect(letters(drawn(option).glyphs)).toBe('');
    expect(outlinesOf(option).length, 'the outlines stay').toBeGreaterThanOrEqual(4);
  });
  it('leaves out a glyph that the outlines of two pieces cut: a column', () => {
    const values = [6, 6, 6, 6];
    const option = crowded(values, 'abcd', false, 24);
    expect(drawn(byEngine(option)).glyphs.some(glyph => cuts(outlinesOf(option), glyph) > 0), 'what the engine draws').toBe(true);
    expect(letters(drawn(option).glyphs)).toBe('');
  });
  it.each([
    ['a row whose pieces hold the letter but not its chip', [30, 20, 20, 20], 'abcd', true],
    ['a row beside pieces without an outline', [30, 11, 11, 11], 'd', true],
    ['a column whose pieces hold the letter but not its chip', [30, 10, 30], 'abc', false],
    ['a column beside pieces without an outline', [30, 6, 6, 6], 'c', false],
  ] as const)('leaves a glyph where it was: %s', (_, values, flagged, horizontal) => {
    const option = crowded(values, flagged, horizontal, values.reduce((sum, value) => sum + value, 0));
    const now = drawn(option).glyphs;
    expect(letters(now)).toBe(flagged);
    expect(now).toEqual(drawn(byEngine(option)).glyphs);
  });
  it('gives a glyph that a neighbour cuts a free place past the bars', () => {
    const option = crowded([10, 11], 'ab', true, 120);
    expect(cuts(outlinesOf(option), itemAt(drawn(byEngine(option)).glyphs, 1))).toBeGreaterThan(0);
    const now = drawn(option);
    expect(letters(now.glyphs)).toBe('ab');
    for (const { box } of now.glyphs) expect(box.x).toBeGreaterThanOrEqual(now.plot.x + 21);
  });
  it('leaves the glyph of a bar beside one that is selected or highlighted', () => {
    // The ring of the selection goes round its bar and reaches the letter of the next one.
    const [plain, picked] = [{}, { selectedPointKeys: [chartPointKey({ seriesId: 'a', x: 'LK1' })] }].map(more =>
      drawn(inPlot(bars([{ id: 'a', values: [100] }, { id: 'b', values: [100] }], 'b', { stacked: false, ...more }), [100, 26], [0, 100])).glyphs);
    expect(plain).toHaveLength(1);
    expect(picked).toEqual(plain);
    const [cut, highlighted] = [{}, { highlightedValues: ['LK1'] }].map(more => drawn(crowded([20, 11], 'b', true, 31, more)).glyphs);
    expect(cut).toHaveLength(1);
    expect(highlighted).toEqual(cut);
  });
  it('covers no glyph of a point on a line', () => {
    const option = inPlot(bars([{ id: 'a', values: [100] }, { id: 'm', values: [41], kind: 'line' }], 'am', { horizontal: false, stacked: false }), [60, 120], [0, 120], 'yAxis');
    const meet = (state: Drawn) => state.glyphs.flatMap(glyph => state.texts.filter(({ role, box }) => role === 'M' && overlaps(box, glyph.box)));
    expect(meet(drawn(byEngine(option)))).toHaveLength(1);
    expect(meet(drawn(option))).toEqual([]);
  });
  it.each([['grows', [80, 100], [11, 18.5]], ['shrinks', [120, 70], [10, 11]]] as const)('keeps off the outlines of highlighted pieces on an engine that %s as on a new one', (_, sizes, values) => {
    // At one of the two sizes the outline has a backing, at the other it has none.
    const option = (plot: number) => inPlot(bars([{ id: 'a', values: [values[0]] }, { id: 'b', values: [values[1]] }], 'ab', { highlightedValues: ['LK1'] }), [plot, 60], [0, 100]);
    const outlines = (chart: echarts.ECharts) => (chart.getZr().storage.getDisplayList(true) as unknown as { type: string; name?: string; ignore?: boolean; z: number; style: { stroke?: string; lineWidth: number; lineDash?: unknown } }[])
      .filter(({ type, ignore, z }) => type === 'rect' && !ignore && z === 3).map(({ name, style: { stroke, lineWidth, lineDash } }) => ({ name, stroke, lineWidth, dashed: !!lineDash }));
    const state = (chart: echarts.ECharts) => ({ outlines: outlines(chart), texts: textOwners(chart) });
    const [used, fresh] = [engineFor(500, 260), engineFor(500, 260)];
    try {
      for (const plot of sizes) used.setOption(rooted(option(plot)));
      fresh.setOption(rooted(option(sizes[1])));
      expect(state(used)).toEqual(state(fresh));
      expect(state(fresh).outlines.filter(({ dashed }) => dashed)).toHaveLength(2);
    } finally { used.dispose(); fresh.dispose(); }
  });
  it('leaves out a glyph whose chip is higher than the plot', () => {
    const chart = engineFor(320, 90);
    try {
      chart.setOption(rooted({ ...bars([{ id: 'a', values: [1] }], 'a'), xAxis: { ...bars([{ id: 'a', values: [1] }], 'a').xAxis as object, min: 0, max: 20 } }));
      const now = seen(chart);
      expect(now.plot.height, 'the plot is lower than a chip').toBeLessThan(14);
      expect(now.glyphs).toEqual([]);
    } finally { chart.dispose(); }
    for (const horizontal of [true, false]) {
      const size = horizontal ? [100, 8] as const : [8, 100] as const;
      expect(drawn(inPlot(bars([{ id: 'a', values: [1] }], 'a', { horizontal }), size, [0, 20], horizontal ? 'xAxis' : 'yAxis')).glyphs).toEqual([]);
    }
  });
  it.each([['columns', false], ['rows', true]] as const)('moves no glyph onto the track of the bar beside its own: %s', (_, horizontal) => {
    const option = inPlot(bars([1, 40, 75, 60].map((value, i) => ({ id: itemAt(['a', 'b', 'c', 'd'], i), values: [value] })), 'a', { horizontal, stacked: false }), horizontal ? [165, 24] : [24, 165], [0, 100], horizontal ? 'xAxis' : 'yAxis');
    const { glyphs, bars: [own] } = drawn(option);
    const middles = glyphs.map(({ box }) => horizontal ? box.y + box.height / 2 : box.x + box.width / 2);
    const [low, size] = horizontal ? [own!.y, own!.height] : [own!.x, own!.width];
    expect(middles.filter(middle => middle < low || middle > low + size)).toEqual([]);
  });
  it('centres a moved glyph on a column narrower than its chip', () => {
    const option = inPlot(bars([40, 1, 75, 60].map((value, i) => ({ id: itemAt(['a', 'b', 'c', 'd'], i), values: [value] })), 'b', { horizontal: false, stacked: false }), [60, 165], [0, 100], 'yAxis');
    const { glyphs, bars: pieces } = drawn(option);
    const own = itemAt(pieces, 1);
    expect(own.width).toBeLessThan(18);
    expect(glyphs.map(({ box }) => box.x + box.width / 2 - own.x - own.width / 2)).toEqual([expect.closeTo(0, 6)]);
  });
  it('writes a glyph right beside the one before it where the row has no px between them', () => {
    // Behind the bars 21px long there is room for two chips of 16px, but not for the px between them.
    const place = (room: number) => drawn(inPlot(bars([{ id: 'a', values: [10] }, { id: 'b', values: [11] }], 'ab'), [21 + room, 60], [0, 21 + room]));
    expect([place(43), place(38), place(31)].map(({ glyphs }) => letters(glyphs))).toEqual(['ab', 'ab', 'a']);
    expect(faults(place(38))).toEqual([]);
    const roomy = place(43);
    const [first = NaN, second = NaN] = roomy.glyphs.map(({ box }) => box.x - roomy.plot.x).sort((x, y) => x - y);
    expect(first).toBeGreaterThan(22);
    expect(second - first - 16).toBeCloseTo(5, 6);
  });
  it('moves no glyph past a piece that has room for a glyph of its own', () => {
    const place = (next: number) => letters(drawn(inPlot(bars([{ id: 'a', values: [3] }, { id: 'b', values: [next] }], 'a'), [120, 60], [0, 120])).glyphs);
    expect([place(10), place(60)]).toEqual(['a', '']);
  });
  it('gives a glyph the room of one that has no place yet', () => {
    const option = inPlot(bars([{ id: 'a', values: [-1] }, { id: 'b', values: [-1] }], 'ab', { horizontal: false }), [40, 125], [-11, 20], 'yAxis');
    const now = drawn(option);
    expect(letters(now.glyphs)).toBe('ab');
    expect(faults(now)).toEqual([]);
    // The room the second still asked for would push the first further down.
    expect(now.glyphs.map(({ box }) => box.y).sort((x, y) => x - y)).toEqual([expect.closeTo(109.68, 1), expect.closeTo(126.68, 1)]);
    for (const { box } of now.glyphs) expect(now.bars.filter(bar => overlaps(bar, box))).toEqual([]);
  });
  it.each([true, false].flatMap(horizontal => [true, false].flatMap(stacked => [24, 50, 90].map(across => ({
    direction: horizontal ? 'rows' : 'columns', stack: stacked ? 'stacked' : 'plain', across, horizontal, stacked,
  })))))('holds at every size of a small plot: $stack $direction, $across px across', ({ horizontal, stacked, across }) => {
    for (let along = 20; along <= 200; along += 30) {
      const size = horizontal ? [along, across] as const : [across, along] as const;
      const option = inPlot(bars(four, 'abcd', { horizontal, stacked }), size, [-2, 20], horizontal ? 'xAxis' : 'yAxis');
      const [engine, now] = [drawn(byEngine(option)), drawn(option)];
      const label = size.join('x');
      const outlines = outlinesOf(option);
      expect(faults(now), label).toEqual([]);
      expect(now.glyphs.filter(glyph => cuts(outlines, glyph) > 0), label).toEqual([]);
      // A glyph that met nothing and that no other piece cuts stands where it stood.
      for (const glyph of engine.glyphs) if (!faults({ ...engine, glyphs: [glyph] }).length && !cuts(outlines, glyph) && !engine.glyphs.some(other => other !== glyph && overlaps(other.box, glyph.box))) {
        expect(now.glyphs, label).toContainEqual(glyph);
      }
    }
  });
});
