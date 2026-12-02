import { describe, expect, it } from 'vitest';
import { buildChartOption, resolveChartPalette, type ChartOptionInput } from '../buildChartOption';
import { baselineInput } from '../__fixtures__/baselineInput';
import { cutTooltipLines } from '../chartTooltipRows';
import { chartPointKey, type ChartStatus } from '../chartStatus';
import type { ChartSeries } from '../AnalysisChartFrame';

// Ten series at one x: S0 has no value, S1..S9 count down, so the value order is the reverse of the legend order.
const X = '2026-09-24T00:00:00';
const tenSeries = (name = (k: number) => `S${k}`): ChartSeries[] => Array.from({ length: 10 }, (_, k) => ({
  id: `s${k}`, name: name(k), color: 'chart-blue', kind: 'line', points: [[X, k === 0 ? null : 10 - k] as [string, number | null]],
}));
const ROW_TOOLTIP = { statuses: new Map<string, ChartStatus>([[chartPointKey({ seriesId: 's0', x: X }), { tone: 'danger', label: '경고' }]]) };
const withLayout = (maxLines: number, pin: () => number | undefined = () => undefined): Partial<ChartOptionInput> => ({
  axisTooltip: () => ({
    fit: (rows, { header, fixed, summary }) => cutTooltipLines(rows, { fits: lines => lines.length <= maxLines, pin, summary, header, fixed }),
    position: point => point,
  }),
});
const lines = (displayed: ChartSeries[], extra: Partial<ChartOptionInput> = {}): ChartOptionInput => {
  const input = baselineInput({
    displayed, xType: 'time', horizontal: false, stacked: false, rowPitch: undefined, categories: [X], timeExtent: 1,
    markLines: undefined, extremes: undefined, activeCategory: undefined, ...extra,
  });
  return { ...input, palette: resolveChartPalette(input.displayed) };
};
type TooltipPoint = { seriesId: string; dataIndex: number; name: string; marker: string; value: unknown };
const params = (series: ChartSeries[]): TooltipPoint[] => series.map(s => ({ seriesId: s.id, dataIndex: 0, name: s.name, marker: `<i>${s.id}</i>`, value: [X, s.points[0]![1]] }));
type Built = { tooltip: { formatter: (p: TooltipPoint[] | TooltipPoint) => string } };
const build = (input: ChartOptionInput) => buildChartOption(input) as unknown as Built;
const linesOf = (input: ChartOptionInput, series: ChartSeries[]) => build(input).tooltip.formatter(params(series)).split('<br/>');
const text = (line: string) => line.replace(/<i>.*?<\/i>|<\/?strong>/g, '');

describe('the Frame SDK row form (#3499)', () => {
  it.each([['plain', {}], ['status', ROW_TOOLTIP]])('%s chart uses the same form and cut order', (_name, extra) => {
    const series = tenSeries();
    const shown = linesOf(lines(series, { ...withLayout(9), ...extra }), series);
    expect(shown).toHaveLength(9);
    expect(shown.slice(1, 8).map(text)).toEqual(['S1: 9 s', 'S2: 8 s', 'S3: 7 s', 'S4: 6 s', 'S5: 5 s', 'S6: 4 s', 'S7: 3 s']);
    expect(shown[8]).toContain('외 3개');
    expect(shown.join(' ')).not.toMatch(/S8|S9|S0/);
  });

  it('is one row shorter when the measured ninth line no longer fits', () => {
    const series = tenSeries();
    expect(linesOf(lines(series, withLayout(9)), series)[8]).toContain('외 3개');
    expect(linesOf(lines(series, withLayout(8)), series)).toHaveLength(8);
  });

  it('keeps the series name and category label as text', () => {
    const category = '<b>category</b>';
    const series = tenSeries(() => '<b>x</b>').map(s => ({ ...s, points: [[category, s.points[0]![1]]] as ChartSeries['points'] }));
    const shown = linesOf(lines(series, { xType: 'category', categories: [category], ...withLayout(9) }), series);
    expect(shown[0]).toBe('&lt;b&gt;category&lt;/b&gt;');
    expect(shown[1]).toBe('<i>s1</i>&lt;b&gt;x&lt;/b&gt;: <strong>9 s</strong>');
    expect(shown.join('')).not.toContain('<b>');
  });

  it('names the rest in English with `lang: "en"`', () => {
    const series = tenSeries();
    expect(linesOf(lines(series, { ...withLayout(9), lang: 'en' }), series)[8]).toContain('3 more');
  });
});

describe('an axis tooltip whose series lines all fit (#3499)', () => {
  it('a three-series chart shows the same rows with and without a fit constraint', () => {
    const series = tenSeries().slice(0, 3);
    const plain = linesOf(lines(series), series);
    expect(linesOf(lines(series, withLayout(9)), series)).toEqual(plain);
    expect(plain.slice(1).map(text)).toEqual(['S0: 미확인', 'S1: 9 s', 'S2: 8 s']);
  });

  it('a ten-series chart in a chart tall enough for every line shows every SDK row', () => {
    const series = tenSeries();
    expect(linesOf(lines(series, withLayout(11)), series)).toEqual(linesOf(lines(series), series));
  });

  it('without a mounted layout the formatter shows every row', () => {
    const series = tenSeries();
    expect(linesOf(lines(series), series)).toHaveLength(11);
    const rowTooltip = build(lines(series, ROW_TOOLTIP)).tooltip.formatter(params(series));
    expect(rowTooltip.split('<br/>')).toHaveLength(11);
    expect(rowTooltip).not.toContain('외');
  });
});

describe('the series the pointer is nearest to stays in a cut axis tooltip (#3499)', () => {
  const KEPT_VALUES = ['S1: 9 s', 'S2: 8 s', 'S3: 7 s', 'S4: 6 s', 'S5: 5 s', 'S6: 4 s', 'S9: 1 s'];
  const paths = [['plain', {}], ['status', ROW_TOOLTIP]] as const;

  it.each(paths)('%s chart shows the lowest-ranked pin in place of the seventh-ranked row', (_name, extra) => {
    const series = tenSeries();
    const shown = linesOf(lines(series, { ...withLayout(9, () => 9), ...extra }), series);
    expect(shown.slice(1, -1).map(text)).toEqual(KEPT_VALUES);
    expect(shown.at(-1)).toContain('외 3개');
    expect(shown.join(' ')).not.toMatch(/S7|S8|S0/);
  });

  it.each(paths)('%s chart shows rows in value order without a pin', (_name, extra) => {
    const series = tenSeries();
    expect(linesOf(lines(series, { ...withLayout(9), ...extra }), series).slice(1, -1).map(text))
      .toEqual(['S1: 9 s', 'S2: 8 s', 'S3: 7 s', 'S4: 6 s', 'S5: 5 s', 'S6: 4 s', 'S7: 3 s']);
  });

  it('a pointer changes nothing when the series lines all fit', () => {
    const series = tenSeries();
    const without = linesOf(lines(series, { ...withLayout(11), ...ROW_TOOLTIP }), series);
    expect(linesOf(lines(series, { ...withLayout(11, () => 9), ...ROW_TOOLTIP }), series)).toEqual(without);
    expect(without).toHaveLength(11);
    expect(without[1]).toContain('S0:');
    expect(without[2]).toContain('S1:');
  });
});

it('adds a series-color dot and bold value when ECharts omits an inapplicable row', () => {
  const series = tenSeries();
  const present = series[1]!;
  const absent = { ...series[2]!, color: 'chart-green' as const, points: [], notApplicable: new Set([X]) };
  const input = lines([present, absent]);
  const result = build(input).tooltip.formatter(params([present]));
  const content = document.createElement('div');
  content.innerHTML = result;
  expect(content.querySelector('span')?.style.backgroundColor.replaceAll(' ', '')).toBe(input.palette.series[1]?.fill);
  expect(content.querySelectorAll('strong')[1]?.textContent).toBe('해당 없음');
});
