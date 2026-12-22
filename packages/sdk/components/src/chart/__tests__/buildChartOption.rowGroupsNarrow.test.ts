// @vitest-environment node
import * as echarts from 'echarts/core';
import { BarChart, CustomChart, LineChart, ScatterChart } from 'echarts/charts';
import { BrushComponent, DataZoomComponent, GridComponent, MarkAreaComponent, MarkLineComponent, ToolboxComponent, TooltipComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import { describe, expect, it } from 'vitest';
import { buildChartOption, resolveChartPalette } from '../buildChartOption';
import { baselineInput } from '../__fixtures__/baselineInput';
import { CHART_ECHARTS_THEME } from '../chartMarks';
import { MIN_PLOT_WIDTH } from '../chartRowGroups';
import { rowPitchChartHeight } from '../analysisChartGeometry';
import type { ChartSeries } from '../AnalysisChartFrame';
import { itemAt } from '../../itemAt';

echarts.use([LineChart, BarChart, CustomChart, ScatterChart, BrushComponent, DataZoomComponent, GridComponent, MarkAreaComponent, MarkLineComponent, ToolboxComponent, TooltipComponent, SVGRenderer]);

const PITCH = 28;
type Cell = [row: string, label: string];
const groupsOf = (cells: readonly Cell[], group: (row: string) => string) => ({
  header: '설비', byCategory: new Map(cells.map(cell => [cell[0], { group: group(cell[0]), label: cell[1] }])),
});
/** The repro of #3470: an equipment column of 14-character names over short module rows, as HW Time draws them. */
const cells: Cell[] = [['c1', 'PM1'], ['c2', 'PM2'], ['c3', 'PM1']];
const categories = cells.map(cell => cell[0]);
const groups = groupsOf(cells, row => (row === 'c3' ? 'MEM-PHOTO-0104' : 'MEM-PHOTO-0103'));
/** Ten four-row groups `MEM-PHOTO-0103` … `0112`: the column HW Time draws in the middle pane. */
const wideCells: Cell[] = [];
for (let n = 0; n < 10; n++) for (const module of ['PM1', 'PM2', 'PM3', 'PM4']) wideCells.push([`r${n}-${module}`, module]);
const wideCategories = wideCells.map(cell => cell[0]);
const wideGroups = groupsOf(wideCells, row => `MEM-PHOTO-01${String(Math.floor(wideCategories.indexOf(row) / 4) + 3).padStart(2, '0')}`);
const bar = (cats: readonly string[]): ChartSeries => ({ id: 'a', name: 'A', color: 'chart-blue', kind: 'bar', points: cats.map(x => [x, 86400] as [string, number]) });
/** The totals column («값 라벨: 합계») of a seconds chart of day-long PM steps. */
const totals = new Map([['c1', { value: 86400, partial: false, missing: [] }], ['c2', { value: 3600, partial: true, missing: ['A'] }], ['c3', { value: 3600, partial: false, missing: [] }]]);
const wideTotals = new Map(wideCategories.map((row, n) => [row, n % 4 === 1 ? { value: 3600, partial: true, missing: ['A'] } : { value: 86400, partial: false, missing: [] }]));
/** The gutter main gives these rows: the group column (14 glyphs + gap) plus the row column (`PM1` + gap + axis room) plus their gap. */
const MAIN_GUTTER = (14 * 7 + 12) + (3 * 7 + 12 + 8) + 12;
/** The right-hand room of the app's 1440px chart: 20px margin, the totals column (`≥ 24 h`) and the gap. */
const RIGHT_ROOM = 20 + ((`≥ ${86400 / 3600} h`.length * 6) + 4) + 12;
/** The smallest canvas that still draws both columns whole with a `MIN_PLOT_WIDTH` plot: below it the columns are cut. */
const WHOLE_FROM = MAIN_GUTTER + RIGHT_ROOM + MIN_PLOT_WIDTH;

type Datum = { value: number[]; name: string; header: string };
type TextStyle = Record<string, unknown>;
type Built = {
  grid: { left: number; right: number };
  yAxis: { axisLabel?: { width?: number } };
  series: { type?: string; clip?: boolean; silent?: boolean; data?: unknown[]; renderItem?: (params: unknown, api: unknown) => { children: { type?: string; shape?: { x1: number; x2: number; y1: number; y2: number }; style?: TextStyle }[] } | undefined; tooltip?: { show?: boolean; trigger?: string; formatter?: (p: { data?: Datum }) => string } }[];
};
type Model = { getComponent: (type: string, index: number) => { coordinateSystem?: { getRect: () => { x: number; y: number; width: number; height: number } } } };
type DrawnText = { text: string; anchor: string; x: number; y: number };
type Drawn = { plot: { x: number; y: number; width: number; height: number }; groupLabels: DrawnText[]; rowLabels: DrawnText[] };
type Input = Parameters<typeof buildChartOption>[0];
type Extra = Pick<Input, 'chartWidth' | 'startAlign' | 'valueLabels' | 'totals' | 'valueFormat'> & Partial<Pick<Input, 'zoom' | 'rowPitch'>>;
const build = (extra: Extra, rowGroups = groups, rows = [bar(categories)], cats = categories) => {
  const input = baselineInput({ displayed: rows, categories: cats, rowGroups, rowPitch: PITCH, activeCategory: null, markLines: [], ...extra });
  return buildChartOption({ ...input, palette: resolveChartPalette(input.displayed) }) as unknown as Built;
};
/** With the totals column and the right-hand room of the app's 1440px chart. */
const withTotals = (chartWidth: number): Extra => ({ chartWidth, startAlign: true, valueLabels: 'both', totals, valueFormat: (v: number) => `${v / 3600} h` });
const withWideTotals = (chartWidth: number): Extra => ({ ...withTotals(chartWidth), totals: wideTotals });
/** The group label helper series of a grouped option and the label data of its runs. */
function groupLabels(option: Built) {
  const series = option.series.find(s => s.type === 'custom' && s.clip === false);
  if (!series) throw new Error('no group label series');
  const data = (series.data ?? []) as Datum[];
  return { series, data, tip: (datum: Datum) => series.tooltip?.formatter?.({ data: datum }) ?? '' };
}
/** Renders an option as `EChart` draws it and hands back the plot rect and the texts it drew in the gutter, top to bottom. */
function draw(option: Built, width: number, height: number): Drawn {
  const chart = echarts.init(null, CHART_ECHARTS_THEME, { renderer: 'svg', ssr: true, width, height });
  try {
    chart.setOption({ ...(option as object), animation: false });
    const plot = (chart as unknown as { getModel: () => Model }).getModel().getComponent('grid', 0).coordinateSystem!.getRect();
    const texts = [...chart.renderToSVGString().matchAll(/<text([^>]*)>([^<]*)<\/text>/g)].map((match): DrawnText => ({
      text: match[2]!, anchor: /text-anchor="(\w+)"/.exec(itemAt(match, 1))?.[1] ?? '', x: Number(/(?:^| )x="([-\d.]+)"/.exec(itemAt(match, 1))?.[1] ?? /translate\(([-\d.]+)/.exec(itemAt(match, 1))?.[1]), y: Number(/ y="([-\d.]+)"/.exec(itemAt(match, 1))?.[1]),
    })).sort((a, b) => a.y - b.y);
    return { plot, groupLabels: texts.filter(text => text.anchor === 'start' && text.x < plot.x), rowLabels: texts.filter(text => text.anchor === 'end' && Number.isFinite(text.x) && text.x > 0 && text.x <= plot.x) };
  } finally { chart.dispose(); }
}
const pitched = (rows: number) => rowPitchChartHeight(rows, PITCH);

it.each([
  { hiddenAxis: 'horizontal', xType: 'category', horizontal: true, left: [5, null, null], right: undefined, visible: [] },
  { hiddenAxis: 'left', xType: 'category', horizontal: false, left: [5, null, null], right: [null, 0, 5], visible: ['건/작업'] },
  { hiddenAxis: 'right', xType: 'category', horizontal: false, left: [null, 0, 5], right: [5, null, null], visible: ['건/설비'] },
  { hiddenAxis: 'right on time', xType: 'time', horizontal: false, left: [null, 0, 5], right: [5, null, null], visible: ['건/설비'] },
] as const)('draws only in-bounds units for axes with an extent when zoom empties the $hiddenAxis axis', ({ xType, horizontal, left, right, visible }) => {
  const units = ['건/설비', '건/작업'];
  const width = 400;
  const height = 220;
  const rows = xType === 'time' ? ['2026-09-01T00:00:00', '2026-09-02T00:00:00', '2026-09-03T00:00:00'] : categories;
  const labels = (axis: 'left' | 'right', values: readonly (number | null)[]): ChartSeries => ({
    ...bar(rows), id: axis, axis, points: rows.map((row, index) => [row, itemAt(values, index)]),
  });
  const input = baselineInput({
    xType, horizontal, categories: xType === 'category' ? rows : [], chartWidth: width, rowPitch: undefined, stacked: false,
    displayed: right ? [labels('left', left), labels('right', right)] : [labels('left', left)],
    unit: itemAt(units, 0), rightAxis: right ? { unit: itemAt(units, 1), valueFormat: String } : undefined,
    markLines: [], activeCategory: null, extremes: undefined,
  });
  const chart = echarts.init(null, CHART_ECHARTS_THEME, { renderer: 'svg', ssr: true, width, height });
  const drawUnits = (zoom: [number, number]) => {
    chart.setOption({ ...buildChartOption({ ...input, zoom }), animation: false }, { notMerge: true });
    return chart.getZr().storage.getDisplayList(true).flatMap(label => {
      if (!('text' in label.style) || typeof label.style.text !== 'string' || !units.includes(label.style.text)) return [];
      const bounds = label.getBoundingRect().clone();
      bounds.applyTransform(label.getComputedTransform());
      expect.soft(bounds.x).toBeGreaterThanOrEqual(0);
      expect.soft(bounds.x + bounds.width).toBeLessThanOrEqual(width);
      expect.soft(bounds.y).toBeGreaterThanOrEqual(0);
      expect.soft(bounds.y + bounds.height).toBeLessThanOrEqual(height);
      return [label.style.text];
    }).sort();
  };
  try {
    expect.soft(drawUnits([0, 100])).toEqual(right ? [...units].sort() : units.slice(0, 1));
    expect.soft(drawUnits([49, 100])).toEqual(visible);
    expect(drawUnits([0, 100])).toEqual(right ? [...units].sort() : units.slice(0, 1));
  } finally { chart.dispose(); }
});

/** The style of the group text the helper series draws for run `index` in a 28px-row grid whose plot starts at `plotX`. */
const textStyle = (option: Built, index: number, plotX: number, rows = 1) => {
  const series = groupLabels(option).series;
  const height = rows * PITCH;
  return (series.renderItem! as unknown as (params: { dataIndex: number; coordSys: unknown }, api: unknown) => { children: { style?: TextStyle }[] })(
    { dataIndex: index, coordSys: { x: plotX, y: 0, width: 50, height: 84 } }, { size: () => [0, PITCH], coord: () => [0, height / 2] },
  ).children[0]!.style!;
};

describe('the gutter is always inside the canvas (#3470)', () => {
  it.each([121, 100, 72])('with the totals column at %ipx, the gutters together never exceed the canvas and a group text starts inside it', chartWidth => {
    const option = build(withTotals(chartWidth));
    const drawn = draw(option, chartWidth, pitched(categories.length));
    expect(option.grid.right).toBe(RIGHT_ROOM);
    expect(option.grid.left + option.grid.right).toBeLessThanOrEqual(chartWidth);
    // ECharts does not pull the plot left of its grid (what clipped the names on main).
    expect(drawn.plot.x).toBe(option.grid.left);
    expect(drawn.plot.width).toBeGreaterThanOrEqual(0);
    for (const label of drawn.groupLabels) expect(label.x).toBeGreaterThanOrEqual(0);
  });
  it('the right-hand room alone leaves no gutter: the plot is empty, nothing is drawn outside', () => {
    const option = build(withTotals(RIGHT_ROOM));
    const drawn = draw(option, RIGHT_ROOM, pitched(categories.length));
    expect(option.grid.left).toBe(0);
    expect(drawn.groupLabels).toEqual([]);
  });
  it.each([80, 72, 60, 0])('at %ipx (no room for a group column), the gutters stay within the canvas and no label or separator draws backwards or outside', chartWidth => {
    const option = build(withTotals(chartWidth));
    expect(option.grid.left + option.grid.right).toBeLessThanOrEqual(chartWidth);
    expect(option.yAxis.axisLabel?.width ?? 0).toBeGreaterThanOrEqual(0);
    const drawn = draw(option, chartWidth, pitched(categories.length));
    const { series, data } = groupLabels(option);
    for (let index = 0; index < data.length; index++) {
      const item = series.renderItem!({ dataIndex: index, coordSys: drawn.plot }, {
        size: () => [0, PITCH],
        coord: (pt: number[]) => [0, drawn.plot.y + (pt[1]! + 0.5) * PITCH],
      });
      for (const child of item?.children ?? []) {
        if (child.type === 'text') {
          const x = child.style!.x as number;
          const width = (child.style!.width as number | undefined) ?? 0;
          expect(x).toBeGreaterThanOrEqual(0);
          expect(x + width).toBeLessThanOrEqual(chartWidth);
        } else if (child.type === 'line') {
          const { x1, x2 } = child.shape!;
          expect(x1).toBeLessThanOrEqual(x2);
          expect(x1).toBeGreaterThanOrEqual(0);
          expect(x2).toBeLessThanOrEqual(chartWidth);
        }
      }
    }
  });
});

describe('a narrow grouped horizontal bar keeps its group names readable (#3470)', () => {
  it('at the 1100px repro (canvas 243px) ten four-row groups keep a plot of MIN_PLOT_WIDTH and wrap their names whole inside the canvas', () => {
    const option = build(withWideTotals(243), wideGroups, [bar(wideCategories)], wideCategories);
    const { series, data } = groupLabels(option);
    const { plot, groupLabels: drawn } = draw(option, 243, pitched(wideCategories.length));
    expect(plot.width).toBeGreaterThanOrEqual(MIN_PLOT_WIDTH);
    expect(option.grid.left + option.grid.right).toBeLessThanOrEqual(243);
    // One word per line (`MEM-` / `PHOTO-` / `01xx`): every name wraps, nothing is cut, and the tail that tells the groups apart has its own line.
    expect(drawn).toHaveLength(30);
    expect(drawn.every(label => label.x >= 0 && label.x + label.text.length * 7 <= 243)).toBe(true);
    expect(drawn.every(label => !label.text.endsWith('…'))).toBe(true);
    expect(drawn.slice(0, 3).map(label => label.text)).toEqual(['MEM-', 'PHOTO-', '0103']);
    expect(new Set(data.map(datum => datum.name)).size).toBe(10);
    // The column is narrower than its longest name: every name is hoverable, whole or not.
    expect(series).toMatchObject({ silent: false, tooltip: { trigger: 'item' } });
  });
  it('at the 1200px repro (canvas 205px) the names are drawn fully inside the canvas and are pairwise distinguishable', () => {
    const option = build(withWideTotals(205), wideGroups, [bar(wideCategories)], wideCategories);
    const { groupLabels: drawn } = draw(option, 205, pitched(wideCategories.length));
    expect(option.grid.left + option.grid.right).toBeLessThanOrEqual(205);
    expect(drawn).toHaveLength(30);
    for (const label of drawn) {
      expect(label.x).toBeGreaterThanOrEqual(0);
      expect(label.x + label.text.length * 7, `${label.text} ends inside the canvas`).toBeLessThanOrEqual(option.grid.left);
    }
    // Four rows hold the three words: the last line names the group.
    expect(new Set(drawn.filter((_, n) => n % 3 === 2).map(label => label.text)).size).toBe(10);
  });
  it(`at 1440px (canvas 271px) the layout is main's: both columns whole, one line per group, nothing hoverable`, () => {
    const option = build(withTotals(271));
    const { series, data, tip } = groupLabels(option);
    const { plot, groupLabels: drawn, rowLabels } = draw(option, 271, pitched(categories.length));
    expect(option.grid).toMatchObject({ left: MAIN_GUTTER, right: RIGHT_ROOM });
    expect(plot.width).toBe(271 - MAIN_GUTTER - RIGHT_ROOM);
    expect(drawn.map(label => label.text)).toEqual(['MEM-PHOTO-0103', 'MEM-PHOTO-0104']);
    expect(rowLabels.map(label => label.text)).toEqual(['PM1', 'PM2', 'PM1']);
    expect(data.map(datum => [datum.value, datum.name, datum.header])).toEqual([[[0, 1], 'MEM-PHOTO-0103', '설비'], [[2, 2], 'MEM-PHOTO-0104', '설비']]);
    // The text is drawn as on main: not bound to a box.
    expect(textStyle(option, 0, MAIN_GUTTER, 2)).toMatchObject({ text: 'MEM-PHOTO-0103' });
    expect(textStyle(option, 0, MAIN_GUTTER, 2)).not.toHaveProperty('width');
    expect(series).toMatchObject({ silent: true, tooltip: { show: false } });
    expect(tip(data[0]!)).toBe('');
  });
  it('the columns are cut only once a whole line per name would leave the plot less than MIN_PLOT_WIDTH', () => {
    expect(build(withTotals(WHOLE_FROM)).grid.left).toBe(MAIN_GUTTER);
    const cut = build(withTotals(WHOLE_FROM - 1));
    expect(cut.grid.left).toBeLessThan(MAIN_GUTTER);
    expect(cut.grid.left + cut.grid.right).toBe(WHOLE_FROM - 1 - MIN_PLOT_WIDTH);
  });
});

describe('a cut group column (#3470)', () => {
  it('a one-row group shows exactly one line, ending in an ellipsis, and its whole name is the tooltip', () => {
    const option = build(withTotals(234));
    const { series, data, tip } = groupLabels(option);
    const { groupLabels: drawn } = draw(option, 234, pitched(categories.length));
    const oneRow = drawn.filter(label => label.text.endsWith('…'));
    expect(oneRow).toHaveLength(1);
    expect(drawn.map(label => label.text)).toEqual(['MEM-', 'PHOTO-', '0103', 'MEM-PH…']);
    expect(textStyle(option, 1, option.grid.left)).toMatchObject({ text: 'MEM-PHOTO-0104', overflow: 'truncate', width: option.grid.left - 44 - 21 });
    expect(series).toMatchObject({ silent: false, tooltip: { trigger: 'item' } });
    expect(tip(data[1]!)).toBe('설비: MEM-PHOTO-0104');
  });
  it('every name of the column is hoverable and tips its whole name, also one that wraps whole', () => {
    const option = build(withTotals(234));
    const { series, data, tip } = groupLabels(option);
    expect(series).toMatchObject({ silent: false, tooltip: { trigger: 'item' } });
    expect(tip(data[0]!)).toBe('설비: MEM-PHOTO-0103');
    expect(textStyle(option, 0, option.grid.left, 2)).toMatchObject({ text: 'MEM-\nPHOTO-\n0103', overflow: 'truncate', lineOverflow: 'truncate', ellipsis: '…', width: option.grid.left - 44 - 21 });
  });
  it('a name without a separator wraps by character instead of being cut to its first word', () => {
    const plain = groupsOf(cells, () => 'CHUCKPM1STEP');
    const option = build(withTotals(234), plain);
    const { groupLabels: drawn } = draw(option, 234, pitched(categories.length));
    expect(textStyle(option, 0, option.grid.left, 3)).toMatchObject({ text: 'CHUCKPM1STEP', overflow: 'break', lineOverflow: 'truncate' });
    // 65px holds seven of its twelve glyphs: the name breaks by character, where zrender's line is full.
    expect(drawn.map(label => label.text)).toEqual(['CHUCKPM', '1STEP']);
  });
  it.each([
    { name: 'FAB1 - PHOTO', expected: ['FAB1 - ', 'PHOTO'] },
    { name: 'MEM--PHOTO-0103', expected: ['MEM--', 'PHOTO-', '0103'] },
  ])('consecutive separators stay together ($name): no blank or separator-only line is drawn', ({ name, expected }) => {
    const fourCells: Cell[] = [['c1', 'PM1'], ['c2', 'PM2'], ['c3', 'PM3'], ['c4', 'PM4']];
    const fourCats = fourCells.map(c => c[0]);
    const fourTotals = new Map(fourCats.map(c => [c, { value: 86400, partial: false, missing: [] }]));
    const option = build({ ...withTotals(234), totals: fourTotals }, groupsOf(fourCells, () => name), [bar(fourCats)], fourCats);
    const { groupLabels: drawn } = draw(option, 234, pitched(fourCats.length));
    const lines = drawn.map(label => label.text);
    expect(lines).toEqual(expected);
    for (const line of lines) {
      expect(line.trim().length).toBeGreaterThan(0);
      expect(line).not.toMatch(/^[-_ ]+$/);
    }
  });
  it('the tooltip escapes the header and the name: the tooltip is HTML', () => {
    const sharp = { header: '<b>설비</b>', byCategory: new Map([['c1', { group: '<b>EQ&Co</b>-0103', label: 'PM1' }]]) };
    const { data, tip } = groupLabels(build(withTotals(180), sharp));
    expect(tip(data[0]!)).toBe('&lt;b&gt;설비&lt;/b&gt;: &lt;b&gt;EQ&amp;Co&lt;/b&gt;-0103');
  });
});

describe('the lines follow the visible run, so Zoom keeps them inside it (#3470)', () => {
  // No row pitch: the rows share the chart's height, so a Zoom window changes their pitch. A 160px chart holds 12 rows (three four-row groups) in a 100px plot.
  // The totals are of these rows: a total outside the window takes no room.
  const zoomed = (zoom: readonly [number, number]) => {
    const option = build({ ...withWideTotals(243), zoom, rowPitch: undefined }, wideGroups, [bar(wideCategories.slice(0, 12))], wideCategories.slice(0, 12));
    return { option, drawn: draw(option, 243, 160) };
  };
  it('a run that Zoom enlarges shows its whole name', () => {
    const { drawn } = zoomed([0, 50]);
    // Six of the twelve rows fill the plot: the first run is whole in the window, the second keeps enough of its span for its three lines, the third is outside.
    // At the unzoomed pitch each run holds two lines.
    expect(zoomed([0, 100]).drawn.groupLabels.map(label => label.text)).toEqual(['MEM-', 'PHOTO-', 'MEM-', 'PHOTO-', 'MEM-', 'PHOTO-']);
    expect(drawn.groupLabels.map(label => label.text)).toEqual(['MEM-', 'PHOTO-', '0103', 'MEM-', 'PHOTO-', '0104']);
    for (const label of drawn.groupLabels) {
      expect(label.y).toBeGreaterThanOrEqual(drawn.plot.y);
      expect(label.y).toBeLessThanOrEqual(drawn.plot.y + drawn.plot.height);
    }
  });
  it('a run clipped by Zoom draws only the lines that fit its visible span', () => {
    const { drawn } = zoomed([22, 100]);
    // The window starts inside the first run: its 16px remnant holds one line; the other two runs are whole.
    expect(drawn.groupLabels.map(label => label.text)).toEqual(['MEM-', 'MEM-', 'PHOTO-', '0104', 'MEM-', 'PHOTO-', '0105']);
    for (const label of drawn.groupLabels) {
      expect(label.y).toBeGreaterThanOrEqual(drawn.plot.y);
      expect(label.y).toBeLessThanOrEqual(drawn.plot.y + drawn.plot.height);
    }
  });
});
