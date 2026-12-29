// @vitest-environment node
import * as echarts from 'echarts/core';
import { CustomChart, ScatterChart } from 'echarts/charts';
import { BrushComponent, GridComponent, MarkAreaComponent, MarkLineComponent, ToolboxComponent, TooltipComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import { expect, it, vi } from 'vitest';
import type { TimeScatterSpec } from '../AnalysisChart';
import { scatterData } from '../scatterOption';

echarts.use([CustomChart, ScatterChart, BrushComponent, GridComponent, MarkAreaComponent, MarkLineComponent, ToolboxComponent, TooltipComponent, SVGRenderer]);

const at = (text: string) => Date.parse(`${text}Z`);
const MINUTE = 60_000;
const spec = (times: readonly (number | null)[], more: Partial<TimeScatterSpec> = {}): TimeScatterSpec => ({
  kind: 'scatter', xType: 'time', xLabel: 'Start', yLabel: 'Duration', points: times.map((x, i) => ({ id: `p${i}`, x, y: i + 1 })), ...more,
});
type Axis = { min: number; max: number };
function draw(given: TimeScatterSpec, width = 700, plot = 560) {
  const projection = scatterData(given, 'en', 's'), option = projection.option([], undefined, undefined, plot);
  const chart = echarts.init(null, null, { renderer: 'svg', ssr: true, width, height: 320 });
  try {
    chart.setOption({ ...option, animation: false, useUTC: true });
    const texts = [...chart.renderToSVGString().matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map(match => match[1]);
    return { projection, option, axis: option.xAxis as Axis, texts };
  } finally { chart.dispose(); }
}

it('writes times on the axis, the day once and again where it changes', () => {
  const { texts } = draw(spec([at('2026-12-27T23:00:00'), at('2026-12-28T01:00:00')]));
  expect(texts.filter(text => /\d:\d/.test(text ?? ''))).toEqual(['12-27 23:00', '12-28 00:00', '01:00']);
  expect(texts).toContain('Start');
});

it('writes seconds and milliseconds where the points are that close', () => {
  const start = at('2026-12-28T10:00:00');
  const clocks = (length: number) => draw(spec([start, start + length])).texts.filter(text => text?.includes(':'));
  expect(clocks(2_000)).toEqual(['12-28 10:00:00', '10:00:01', '10:00:02']);
  expect(clocks(200)).toEqual(['12-28 10:00:00.000', '10:00:00.100', '10:00:00.200']);
});

it('gives each time in full in the table, the tooltip and the CSV, without a unit', () => {
  const { projection, option } = draw(spec([at('2026-12-28T10:00:00'), at('2026-12-28T10:00:01.250'), null]));
  const { formatter } = option.tooltip as { formatter: (params: { seriesIndex: number; dataIndex: number }) => string };
  expect(projection.headers[3]).toBe('Start');
  expect(projection.tableValues.map(row => row[3])).toEqual(['2026-12-28 10:00:00', '2026-12-28 10:00:01.250', 'Not measured']);
  expect(projection.csvValues.map(row => row[3])).toEqual(['2026-12-28 10:00:00', '2026-12-28 10:00:01.250', 'Not measured']);
  expect(formatter({ seriesIndex: 0, dataIndex: 1 })).toContain('Start 2026-12-28 10:00:01.250');
});

it('keeps a lone time, or the same time twice, in a minute and not in years', () => {
  const time = at('2026-12-28T10:00:00');
  for (const times of [[time], [time, time]]) {
    const { axis } = draw(spec(times));
    expect(axis.max - axis.min).toBe(MINUTE);
    expect((axis.min + axis.max) / 2).toBe(time);
  }
});

it('reaches the reference marks of the time axis', () => {
  const start = at('2026-12-28T10:00:00'), band = { type: 'band', axis: 'x', from: start + 20 * MINUTE, to: start + 60 * MINUTE, label: 'Picked' } as const;
  const { axis } = draw(spec([start, start + 10 * MINUTE], { referenceMarks: [band] }));
  expect(axis.min).toBeLessThan(start); expect(axis.max).toBeGreaterThan(band.to);
});

it('leaves out a point at no date instead of failing', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const { projection } = draw(spec([at('2026-12-28T10:00:00'), 9e15]));
  expect(projection.rows).toHaveLength(1);
  warn.mockRestore();
});

it('draws no axis text and does not fail without a point', () => {
  expect(draw(spec([])).projection.empty).toBe(true);
  expect(draw(spec([null])).projection.empty).toBe(true);
});

it('keeps the times of points with a status', () => {
  const start = at('2026-12-28T10:00:00');
  const { projection, texts } = draw(spec([], { points: [{ id: 'a', x: start, y: 1, status: { tone: 'warning', label: 'Late' } }, { id: 'b', x: start + 120 * MINUTE, y: 2 }] }));
  expect(projection.tableValues[0]?.[3]).toBe('2026-12-28 10:00:00');
  expect(texts).toContain('12-28 10:00');
});

it('keeps two times on a narrow axis, so that the distance between them can be read', () => {
  const { texts } = draw(spec([at('2026-12-27T20:00:00'), at('2026-12-28T05:00:00')]), 330, 214);
  expect(texts.filter(text => text?.includes(':')).length).toBeGreaterThan(1);
});

it('drops a time that is no number', () => {
  expect(draw(spec([at('2026-12-28T10:00:00'), '1798419600000' as unknown as number])).projection.rows).toHaveLength(1);
});

const MIXED_FIELDS = [
  { label: 'xUnit only', extra: { xUnit: 'ms' } },
  { label: 'xCategories only', extra: { xCategories: { order: ['A', 'B'], jitter: 0 } } },
  { label: 'xUnit and xCategories', extra: { xUnit: 'ms', xCategories: { order: ['A', 'B'], jitter: 0 } } },
] as const;

it.each(
  MIXED_FIELDS.flatMap(({ label, extra }) => [false, true].map(withStatus => ({ label, extra, withStatus }))),
)('ignores $label on a time scatter with one diagnostic (status=$withStatus)', ({ extra, withStatus }) => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const points = [
      { id: 'a', x: at('2026-12-28T12:00:00'), y: 1, category: 'A', ...(withStatus ? { status: { tone: 'warning' as const, label: 'Late' } } : {}) },
      { id: 'b', x: at('2026-12-28T12:00:01.250'), y: 2, category: 'B' },
    ];
    const clean = spec([], { points });
    const mixed = { ...clean, ...extra } as unknown as TimeScatterSpec;
    const expected = draw(clean), actual = draw(mixed);
    expect(error).toHaveBeenCalledTimes(1);
    expect({ min: actual.axis.min, max: actual.axis.max }).toEqual({ min: expected.axis.min, max: expected.axis.max });
    expect(actual.texts).toEqual(expected.texts);
    expect(actual.projection.headers).toEqual(expected.projection.headers);
    expect(actual.projection.tableValues).toEqual(expected.projection.tableValues);
    expect(actual.projection.csvHeaders).toEqual(expected.projection.csvHeaders);
    expect(actual.projection.csvValues).toEqual(expected.projection.csvValues);
  } finally { error.mockRestore(); }
});
