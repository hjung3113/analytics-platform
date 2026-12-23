// @vitest-environment node
import { afterEach, expect, it } from 'vitest';
import { baselineInput, type BaselineOverrides } from '../__fixtures__/baselineInput';
import { buildChartOption } from '../buildChartOption';
import { chartFontFamily, chartMarkFontSize } from '../chartMarks';
import { setChartTextMeasurer } from '../chartTextMeasure';
import type { RowTotal } from '../chartValueLabels';

const totals = new Map<string, RowTotal>([
  ['R1', { value: 12.3, partial: false, missing: [] }],
  ['R3', { value: 8.5, partial: true, missing: ['A'] }],
]);
const totalText = new Map([['R1', '12.3'], ['R3', '8.5']]);
const build = (overrides: BaselineOverrides) =>
  buildChartOption(baselineInput({ valueLabels: 'both', totals, totalText, extremes: undefined, ...overrides }));

function labels({ series }: ReturnType<typeof build>) {
  if (!Array.isArray(series)) throw new Error('Expected an array of chart series');
  const total: unknown = series.find((entry: unknown) =>
    typeof entry === 'object' && entry !== null && 'id' in entry && entry.id === '__total');
  if (total === undefined) return undefined;
  if (typeof total !== 'object' || total === null || !('data' in total) || !Array.isArray(total.data)) {
    throw new Error('Expected total label data');
  }
  return total.data.map((point: unknown) => {
    if (typeof point !== 'object' || point === null || !('label' in point)) throw new Error('Expected a total label');
    const { label } = point;
    if (typeof label !== 'object' || label === null || !('formatter' in label)) throw new Error('Expected a total label formatter');
    return label.formatter;
  });
}

function gridRight({ grid }: ReturnType<typeof build>) {
  const value: unknown = grid;
  if (typeof value !== 'object' || value === null || !('right' in value)) throw new Error('Expected a chart grid with a right gutter');
  return value.right;
}

function tooltipText({ tooltip }: ReturnType<typeof build>, point: { seriesId: string; dataIndex: number; marker: string }) {
  const value: unknown = tooltip;
  if (typeof value !== 'object' || value === null || !('formatter' in value) || typeof value.formatter !== 'function') {
    throw new Error('Expected a tooltip formatter');
  }
  return value.formatter(point);
}

afterEach(() => setChartTextMeasurer(undefined));

it.each([
  ['ko', '초', ['12.3 초', '≥ 8.5 초']],
  ['en', 's', ['12.3 s', '≥ 8.5 s']],
] as const)('adds the resolved %s unit to full and partial total labels', (lang, unit, expected) => {
  expect(labels(build({ lang, unit, totalUnit: true }))).toEqual(expected);
});

it.each([
  { unit: 's' },
  { unit: '초', totalUnit: false },
  { unit: '', totalUnit: true },
])('keeps exact numeric total labels with %j', overrides => {
  const option = build(overrides);
  expect(labels(option)).toEqual(['12.3', '≥ 8.5']);
  expect(gridRight(option)).toBe(72);
});

it('ignores totalUnit with segment-only labels', () => {
  const segmentOnly = build({ valueLabels: 'segment' });
  const optedIn = build({ valueLabels: 'segment', totalUnit: true });
  expect(labels(optedIn)).toBeUndefined();
  expect(gridRight(optedIn)).toBe(gridRight(segmentOnly));
});

it.each([['ko', '초'], ['en', 's']] as const)('keeps a single unit in the %s tooltip', (lang, unit) => {
  const point = { seriesId: 'a', dataIndex: 0, marker: '·' };
  const tooltip = tooltipText(build({ lang, unit, totalUnit: true }), point);
  expect(tooltip).toBe(tooltipText(build({ lang, unit }), point));
  expect(tooltip).toBe(`R1<br/>·A: <strong>800 ${unit}</strong>`);
});

it('reserves right gutter width from the full and partial label strings', () => {
  const widths = new Map([['12.3 초', 72], ['≥ 8.5 초', 88]]);
  const measured: { text: string; font: string }[] = [];
  setChartTextMeasurer((text, font) => {
    measured.push({ text, font });
    return widths.get(text) ?? 10;
  });
  const option = build({ unit: '초', totalUnit: true });
  // The last two texts are the first number of the axis and the axis name, measured for their room (#4605).
  expect(measured.splice(-2).map(({ text }) => text)).toEqual(['0', '초']);
  expect(measured.map(({ text }) => text)).toEqual(labels(option));
  const sizeAndFamily = `${chartMarkFontSize()}px ${chartFontFamily()}`;
  expect(measured.map(({ font }) => font)).toEqual([`bold ${sizeAndFamily}`, `italic 400 ${sizeAndFamily}`]);
  expect(gridRight(option)).toBe(20 + 88 + 4 + 8);
});

it('measures drawn row labels with the display font and reserves room for the widest', () => {
  const byCategory = new Map([['R1', '800 · 8%'], ['R3', '200 · 20%'], ['outside', 'outside the plot']]);
  const measured: { text: string; font: string }[] = [];
  setChartTextMeasurer((text, font) => {
    measured.push({ text, font });
    return text === '800 · 8%' ? 105 : 78;
  });
  const option = build({ stacked: false, valueLabels: undefined, rowLabels: { name: 'Runs and share', byCategory } });
  const font = `bold ${chartMarkFontSize()}px ${chartFontFamily()}`;
  // The first number of the axis is this wide here, so no room is left to measure the axis name for (#4605).
  expect(measured.splice(0, 1).map(({ text }) => text)).toEqual(['0']);
  expect(measured).toEqual([{ text: '800 · 8%', font }, { text: '200 · 20%', font }]);
  expect(gridRight(option)).toBeGreaterThanOrEqual(20 + 105 + 4);
});

it('bounds an oversized bar-end label to a narrow chart', () => {
  setChartTextMeasurer(() => 1000);
  const option = build({ stacked: false, valueLabels: undefined, chartWidth: 320,
    rowLabels: { name: 'Runs and share', byCategory: new Map([['R1', 'Long text']]) },
  });
  expect(gridRight(option)).toBeLessThan(320);
  expect(option.series).toContainEqual(expect.objectContaining({ label: expect.objectContaining({ overflow: 'truncate' }) }));
});

function grid({ grid: value }: ReturnType<typeof build>) {
  if (typeof value !== 'object' || value === null || !('left' in value) || !('right' in value)) throw new Error('Expected a chart grid with both gutters');
  return { left: Number(value.left), right: Number(value.right) };
}
const longEndLabel = { name: 'Runs and share', byCategory: new Map([['R1', 'Long text']]) };

it('gives the grouped row columns and the minimum plot their room before a long bar-end label (#3771)', () => {
  setChartTextMeasurer(text => (text === 'Long text' ? 1000 : 40));
  const rowGroups = { header: 'Tool', byCategory: new Map(['R1', 'R2', 'R3', 'R4'].map(row => [row, { group: 'GROUP-A' }])) };
  const option = build({ stacked: false, valueLabels: undefined, chartWidth: 320, rowGroups, rowLabels: longEndLabel });
  const { left, right } = grid(option);
  expect(left + right).toBeLessThanOrEqual(320);
  expect(320 - left - right, 'the plot keeps its minimum width').toBeGreaterThanOrEqual(32);
});

it('fits both gutters of a fixed-pitch chart with a bar-end label into a narrow chart (#3771)', () => {
  setChartTextMeasurer(() => 1000);
  const option = build({ stacked: false, valueLabels: undefined, chartWidth: 150, rowLabelWidth: 140, rowLabels: longEndLabel });
  const { left, right } = grid(option);
  expect(left + right).toBeLessThanOrEqual(150);
});

it.each([
  { width: 150, text: () => undefined, why: 'every declared text is undefined' },
  { width: 150, text: () => 'Long text', why: 'a long text' },
  { width: 16, text: () => 'Long text', why: 'a chart narrower than the default right gutter' },
])('keeps both fixed-pitch gutters within $width px and the plot at its minimum when it can ($why) (#3771)', ({ width, text }) => {
  setChartTextMeasurer(() => 1000);
  const byCategory = new Map(['R1', 'R2', 'R3', 'R4'].flatMap(row => { const value = text(); return value === undefined ? [] : [[row, value] as [string, string]]; }));
  const option = build({ stacked: false, valueLabels: undefined, chartWidth: width, rowLabelWidth: 140, rowLabels: { name: 'Runs and share', byCategory } });
  const { left, right } = grid(option);
  expect(left + right).toBeLessThanOrEqual(width);
  if (width - 20 >= 32 + 28) expect(width - left - right, 'the plot keeps its minimum width').toBeGreaterThanOrEqual(32);
});
