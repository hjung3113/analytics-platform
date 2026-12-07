// @vitest-environment node
import { describe, expect, it, afterEach } from 'vitest';
import { baselineInput } from '../__fixtures__/baselineInput';
import { buildChartOption, resolveChartPalette } from '../buildChartOption';
import { MIN_PLOT_WIDTH, rowGroupLayout } from '../chartRowGroups';
import { chartFontFamily } from '../chartMarks';
import { setChartTextMeasurer } from '../chartTextMeasure';
import type { ChartSeries } from '../AnalysisChartFrame';

/**
 * Widths of a wide Latin face at the 12px axis size, the shape of a macOS render where «PM1» is wider than the 7px-per-glyph estimate
 * leaves for it (estimate 21px, allotment 29px): H, M, O and a digit 10px, P 9.4px, T 8.6px.
 */
const GLYPHS: Record<string, number> = { H: 10, M: 10, O: 10, P: 9.4, T: 8.6 };
const wideFace = (text: string) => [...text].reduce((width, ch) => width + (GLYPHS[ch] ?? (ch >= '0' && ch <= '9' ? 10 : 7)), 0);

/** The repro of #3638: two equipment over four modules, the middle pane of HW Time. */
const equipment = ['PHOTO0103', 'PHOTO0105'];
const modules = ['PM1', 'PM2', 'PM3', 'PM4'];
const cells = equipment.flatMap(group => modules.map(label => [group, label] as const));
const categories = cells.map(([, label], n) => `r${n}-${label}`);
const groups = { header: '설비', byCategory: new Map(cells.map(([group, label], n) => [categories[n]!, { group, label }])) };
const bar: ChartSeries = { id: 'a', name: 'A', color: 'chart-blue', kind: 'bar', points: categories.map(x => [x, 86400] as [string, number]) };
/** The right-hand room buildChartOption pays for the totals column («값 라벨: 합계») of a seconds chart. */
const totals = new Map(categories.map((row, n) => [row, n % 4 === 1 ? { value: 3600, partial: true, missing: ['A'] } : { value: 86400, partial: false, missing: [] }]));
const RIGHT_ROOM = { startAlign: true, valueLabels: 'both' as const, totals, valueFormat: (v: number) => `${v / 3600} h` };

type Built = {
  grid: { left: number; right: number };
  yAxis: { axisLabel?: { width?: number } };
  series: { id?: string; type?: string; silent?: boolean; data?: { value: number[]; name: string }[]; tooltip?: { show?: boolean; formatter?: (p: { data?: { name: string } }) => string } }[];
};
const build = (rowGroups: typeof groups, rows: ChartSeries[], cats: string[], chartWidth: number): Built => {
  const input = baselineInput({ displayed: rows, categories: cats, rowGroups, rowPitch: 28, activeCategory: null, markLines: [], chartWidth, ...RIGHT_ROOM });
  return buildChartOption({ ...input, palette: resolveChartPalette(input.displayed) }) as unknown as Built;
};
/** The helper series that answers for cut row labels, if the option has one. */
const rowLabelSeries = (option: Built) => option.series.find(s => s.id?.startsWith('__rowLabels'));
const rowLabels = (option: Built) => (option.yAxis.axisLabel?.width ?? -1);

afterEach(() => { setChartTextMeasurer(undefined); });

describe('grouped row labels take the width the browser measures (#3638)', () => {
  it.each([430, 330, 260])('at a %ipx panel, every module name keeps at least its measured width', chartWidth => {
    setChartTextMeasurer(wideFace);
    const option = build(groups, [bar], categories, chartWidth);
    const measured = Math.max(...modules.map(wideFace));
    expect(measured).toBeGreaterThan(wideFace('PM')); // «PM…» is what fits the estimate's 29px; the whole name is wider.
    for (const label of modules) expect(rowLabels(option), label).toBeGreaterThanOrEqual(wideFace(label));
    expect(rowLabels(option)).toBeGreaterThanOrEqual(measured);
    expect(option.grid.left + option.grid.right).toBeLessThanOrEqual(chartWidth);
  });

  it('the layout itself gives the row column its measured text beside the room buildChartOption pays on the right', () => {
    setChartTextMeasurer(wideFace);
    const layout = rowGroupLayout(groups, categories, { chartWidth: 430, gridRight: 56 });
    expect(layout.rowWidth - 12).toBeGreaterThanOrEqual(wideFace('PM1'));
    expect(layout.rowCut).toBe(false);
    expect(layout.gutter).toBeLessThanOrEqual(430 - 56);
  });

  it('with nothing to measure (SSR, no canvas 2D) the glyph estimate stays, so existing widths do not move', () => {
    const layout = rowGroupLayout(groups, categories, { chartWidth: 430, gridRight: 56 });
    expect(layout.rowWidth - 12).toBe(3 * 7 + 8);
  });
});

describe('when the chart is too narrow for both label columns, rows come before the group (#3638)', () => {
  /** Module names with their step, wider than the 28px floor; a short equipment column over them. */
  const steps = ['PM1-Chuck', 'PM2-Chuck', 'PM3-Chuck', 'PM4-Chuck'];
  const stepCells = ['PHOTO0103', 'PHOTO0105'].flatMap(group => steps.map(label => [group, label] as const));
  const stepCategories = stepCells.map(([, label], n) => `s${n}-${label}`);
  const stepGroups = { header: '설비', byCategory: new Map(stepCells.map(([group, label], n) => [stepCategories[n]!, { group, label }])) };
  const stepBar: ChartSeries = { ...bar, points: stepCategories.map(x => [x, 86400] as [string, number]) };
  const ROW_TEXT = wideFace('PM1-Chuck');
  const GROUP_TEXT = wideFace('PHOTO0103');

  it('the row column keeps its whole text before the group column takes spare width beyond its floor', () => {
    setChartTextMeasurer(wideFace);
    const layout = rowGroupLayout(stepGroups, stepCategories, { chartWidth: 270, gridRight: 82 });
    expect(ROW_TEXT).toBeGreaterThan(28);
    // 270 - 82 leaves 188px for both columns: enough for the row's whole text, the group's 28px floor and the 32px plot.
    expect(layout.rowWidth - 12).toBeGreaterThanOrEqual(ROW_TEXT);
    expect(layout.groupTextWidth).toBeGreaterThanOrEqual(28);
    expect(188 - layout.gutter).toBeGreaterThanOrEqual(MIN_PLOT_WIDTH);
    expect(layout.gutter).toBeLessThanOrEqual(188);
  });

  it('a row label that still cannot fit is cut, and its whole name is on hover through a helper series', () => {
    setChartTextMeasurer(wideFace);
    const option = build(stepGroups, [{ ...stepBar }], stepCategories, 200);
    const layout = rowGroupLayout(stepGroups, stepCategories, { chartWidth: 200, gridRight: option.grid.right });
    expect(layout.rowCut).toBe(true);
    expect(layout.rowWidth - 12).toBeLessThan(ROW_TEXT);
    expect(layout.groupTextWidth).toBeLessThan(GROUP_TEXT);
    const helper = rowLabelSeries(option);
    expect(helper, 'a helper series answers for the cut row labels').toBeDefined();
    expect(helper!.silent).toBe(false);
    expect(helper!.data!.map(d => d.name)).toEqual(stepCells.map(([, label]) => label));
    expect(helper!.tooltip!.formatter!({ data: helper!.data![0] })).toBe('PM1-Chuck');
  });

  it('when every row label fits there is no hover helper for rows', () => {
    setChartTextMeasurer(wideFace);
    const layout = rowGroupLayout(stepGroups, stepCategories, { chartWidth: 270, gridRight: 82 });
    expect(layout.rowCut).toBe(false);
    const option = build(stepGroups, [{ ...stepBar }], stepCategories, 270);
    expect(rowLabelSeries(option)).toBeUndefined();
  });
});

describe('each row-label column uses the font it draws with', () => {
  const name = 'Module';
  const group = 'Equipment';
  const rowGroups = { header: '설비', byCategory: new Map([['R1', { label: name, group }]]) };
  const input = { rowGroups, categories: ['R1'], activeCategory: 'R1', markLines: [] };
  const groupingSeries = (option: Built) => option.series.find(s => s.id?.startsWith('__rowGroups'));
  const measure = (text: string, font?: string) => {
    if (text === group) return font === `400 12px ${chartFontFamily()}` ? 100 : 60;
    if (text === name) return font?.startsWith('bold ') ? 86 : 72;
    return 0;
  };
  const optionAt = (chartWidth: number, overrides: Parameters<typeof baselineInput>[0] = {}) =>
    buildChartOption(baselineInput({ ...input, chartWidth, ...overrides })) as unknown as Built;

  it('reserves the bold width even before activation', () => {
    setChartTextMeasurer(measure);
    expect(rowLabels(optionAt(600, { activeCategory: null }))).toBe(94);
  });

  it('shows hover when only the active bold text is cut', () => {
    setChartTextMeasurer(measure);
    expect(rowLabels(optionAt(192))).toBe(76);
    expect(rowLabelSeries(optionAt(192))?.data?.[0]?.name).toBe(name);
    expect(rowLabelSeries(optionAt(192, { activeCategory: null }))).toBeUndefined();
  });

  it('counts the axis label’s extra 8px of room and the renderer’s one-pixel plain-text tolerance', () => {
    setChartTextMeasurer((text, font?: string) => text === name ? 76 : measure(text, font));
    expect(rowLabels(optionAt(192, { activeCategory: null }))).toBe(76);
    expect(rowLabelSeries(optionAt(192, { activeCategory: null }))).toBeDefined();
    expect(rowLabelSeries(optionAt(193, { activeCategory: null }))).toBeUndefined();
  });

  it('measures the group in the family, size and weight used by its custom text', () => {
    const fonts = new Set<string | undefined>();
    setChartTextMeasurer((text, font?: string) => {
      if (text === group) fonts.add(font);
      return measure(text, font);
    });
    const option = optionAt(600);
    const render = (groupingSeries(option) as unknown as { renderItem: (p: unknown, api: unknown) => { children: { style: Record<string, unknown> }[] } }).renderItem;
    const { style } = render({ dataIndex: 0, coordSys: { x: option.grid.left, y: 0, width: 100, height: 28 } }, {
      size: () => [0, 28], coord: () => [0, 14],
    }).children[0]!;
    expect(fonts.has(`${style.fontWeight} ${style.fontSize}px ${style.fontFamily}`)).toBe(true);
    expect(option.grid.left - rowLabels(option)).toBe(100 + 36);
  });

  it('measures and hovers the Top N remainder by its displayed name while keeping the category key', () => {
    const measured: string[] = [];
    setChartTextMeasurer((text, font?: string) => {
      measured.push(text);
      return text === '기타' ? 30 : measure(text, font);
    });
    const other = { key: '__categoryOther', label: '기타', groupLabel: '기타' };
    const overrides = { categories: ['R1', other.key], categoryOther: other };
    const narrow = optionAt(150, overrides);
    expect(rowLabelSeries(narrow)?.data?.[1]).toMatchObject({ name: '기타', value: [1, 1] });
    expect(measured).toContain('기타');
    expect(measured).not.toContain(other.key);
    const otherOnly = { categories: [other.key], categoryOther: other };
    expect(rowLabels(optionAt(600, otherOnly))).toBe(38);
    expect(optionAt(600, { ...otherOnly, rowGroups: undefined, rowLabelWidth: 'auto' }).grid.left).toBe(50);
  });

  it('reserves the bold text width for ungrouped auto row gutters too', () => {
    setChartTextMeasurer((_, font?: string) => font?.startsWith('bold ') ? 86 : 72);
    expect(optionAt(600, { rowGroups: undefined, rowLabelWidth: 'auto' }).grid.left).toBe(106);
  });
});
