// @vitest-environment node
import { expect, it } from 'vitest';
import type { ScatterSpec } from '../AnalysisChart';
import { scatterData } from '../scatterOption';

const Y = 2.3000000000000003;
const Y_TEXT = '2.3 s';
const X = 8.125;
const X_TEXT = '8.13 mm';
const STATUS = { tone: 'warning', label: 'Below bound', reason: 'Synthetic reason' } as const;
const BOUND = 2.3000000000000007;
const valueFormat: NonNullable<ScatterSpec['valueFormat']> = value => value.toFixed(2);
const base: ScatterSpec = {
  kind: 'scatter', xUnit: 'mm', xLabel: 'Distance', yLabel: 'Duration',
  points: [{ id: 'run', label: 'Run <A>', x: X, y: Y, category: 'a' }, { id: 'missing', x: 0, y: null, category: 'b' }],
};
const cases: { mode: string; spec: ScatterSpec; xText: string; xCsv: string | number; xCoordinate: number }[] = [
  { mode: 'numeric', spec: base, xText: X_TEXT, xCsv: X, xCoordinate: X },
  { mode: 'numeric with status', spec: { ...base, points: base.points.map(p => p.id === 'run' ? { ...p, status: STATUS } : p) },
    xText: X_TEXT, xCsv: X, xCoordinate: X },
  { mode: 'categorical', spec: { ...base, xCategories: { order: ['a', 'b'], jitter: 0, bounds: new Map([['a', { lower: BOUND }]]),
    groups: { header: 'Custom group', byCategory: new Map([['a', { group: 'Synthetic group', label: 'Cell A' }]]) } } },
    xText: 'Cell A', xCsv: 'Cell A', xCoordinate: 0 },
];

type Datum = { value: [number, number]; tooltipText?: string };
type Option = {
  series: { data: Datum[]; markLine?: unknown }[];
  tooltip: { formatter: (params: { seriesIndex: number; dataIndex: number; data?: Datum }) => string };
};

function formatPoint(option: Option) {
  const hover = { seriesIndex: 0, dataIndex: 0 };
  return [option.tooltip.formatter(hover), option.tooltip.formatter({ ...hover, data: option.series[0]!.data[0] })];
}

it.each(cases)('formats only the Y reading in the $mode table and item tooltip', ({ spec }) => {
  const styled = scatterData({ ...spec, valueFormat }, 'en', 's');
  const existing = scatterData(spec, 'en', 's');
  const y = existing.headers.indexOf('Duration (s)');
  expect(existing.tableValues[0]?.[y]).toBe(Y_TEXT);
  expect(styled.tableValues[0]).toEqual(existing.tableValues[0]!.map((text, i) => i === y ? '2.30 s' : text));
  const originalTooltip = formatPoint(existing.option([]) as Option);
  expect(originalTooltip[0]).toContain('Run &lt;A&gt;');
  expect(originalTooltip[0]).toContain(Y_TEXT);
  // All other tooltip fields (including category/group, labels, bounds and status) keep their existing text.
  expect(formatPoint(styled.option([]) as Option)).toEqual(originalTooltip.map(text => text.replace(Y_TEXT, '2.30 s')));
});

it.each(cases)('preserves raw coordinates, bound markers and numeric CSV and leaves missing readings alone in $mode scatter', ({ spec, xText, xCsv, xCoordinate }) => {
  const styled = scatterData({ ...spec, valueFormat }, 'en', 's');
  const existing = scatterData(spec, 'en', 's');
  const y = styled.headers.indexOf('Duration (s)');
  expect(styled.tableValues[0]?.[y - 1]).toBe(xText);
  expect(styled.tableValues[1]?.[y]).toBe('Unknown');
  expect(styled.rows.map(row => row.value)).toEqual([Y, null]);
  expect(styled.csvValues[0]?.slice(y - 1, y + 1)).toEqual([xCsv, Y]);
  expect(styled.csvValues).toEqual(existing.csvValues);
  if (spec.xCategories) expect(styled.csvValues[0]?.[y + 1]).toBe(BOUND);
  const plotted = (styled.option([]) as Option).series[0]!;
  expect(plotted.data.map(point => point.value)).toEqual([[xCoordinate, Y]]);
  expect(plotted.markLine).toEqual((existing.option([]) as Option).series[0]?.markLine);
});
