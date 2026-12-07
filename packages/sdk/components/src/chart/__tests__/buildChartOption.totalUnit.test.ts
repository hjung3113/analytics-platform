// @vitest-environment node
import { afterEach, expect, it } from 'vitest';
import { baselineInput, type BaselineOverrides } from '../__fixtures__/baselineInput';
import { buildChartOption } from '../buildChartOption';
import { setChartTextMeasurer } from '../chartTextMeasure';
import type { RowTotal } from '../chartValueLabels';

const totals = new Map<string, RowTotal>([
  ['R1', { value: 12.3, partial: false, missing: [] }],
  ['R3', { value: 8.5, partial: true, missing: ['A'] }],
]);
const totalText = new Map([['R1', '12.3'], ['R3', '8.5']]);
type Built = {
  grid: { right: number };
  series: { id?: string; data?: { label?: { formatter?: string } }[] }[];
  tooltip: { formatter: (point: { seriesId: string; dataIndex: number; marker: string }) => string };
};
const build = (overrides: BaselineOverrides) =>
  buildChartOption(baselineInput({ valueLabels: 'both', totals, totalText, extremes: undefined, ...overrides })) as unknown as Built;
const labels = (option: Built) => option.series.find(s => s.id === '__total')?.data?.map(d => d.label?.formatter);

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
  expect(option.grid.right).toBe(72);
});

it('ignores totalUnit with segment-only labels', () => {
  const segmentOnly = build({ valueLabels: 'segment' });
  const optedIn = build({ valueLabels: 'segment', totalUnit: true });
  expect(labels(optedIn)).toBeUndefined();
  expect(optedIn.grid.right).toBe(segmentOnly.grid.right);
});

it.each([['ko', '초'], ['en', 's']] as const)('keeps a single unit in the %s tooltip', (lang, unit) => {
  const point = { seriesId: 'a', dataIndex: 0, marker: '·' };
  const tooltip = build({ lang, unit, totalUnit: true }).tooltip.formatter(point);
  expect(tooltip).toBe(build({ lang, unit }).tooltip.formatter(point));
  expect(tooltip).toBe(`R1<br/>·A: <strong>800 ${unit}</strong>`);
});

it('reserves right gutter width from the full and partial label strings', () => {
  const widths = new Map([['12.3 초', 72], ['≥ 8.5 초', 88]]);
  const measured: string[] = [];
  setChartTextMeasurer(text => {
    measured.push(text);
    return widths.get(text) ?? 10;
  });
  const option = build({ unit: '초', totalUnit: true });
  expect(measured).toEqual(labels(option));
  expect(option.grid.right).toBe(20 + 88 + 4 + 8);
});
