import { describe, expect, it } from 'vitest';
import { type ScatterPoint, type ScatterSpec } from '../AnalysisChart';
import { scatterData } from '../scatterOption';
import type { ChartBounds } from '../chartBounds';

type FormatterParams = { seriesIndex: number; dataIndex: number; data?: { tooltipText?: string } };
type Option = { series: { data: { tooltipText?: string }[] }[]; tooltip: { formatter: (p: FormatterParams) => string } };
const BOUND_LABELS = { lower: 'HTM 하한', upper: 'HTM 상한' };
const point = (id: string, y: number, status?: ScatterPoint['status']): ScatterPoint => ({ id, category: id, x: null, y, group: 'g', status });
const category = (points: ScatterPoint[], bounds: ConstructorParameters<typeof Map<string, { lower?: number; upper?: number }>>[0]): ScatterSpec => ({
  kind: 'scatter', xLabel: '모듈', xUnit: 's', yLabel: '소요 시간', groups: [{ id: 'g', label: 'G' }], points,
  xCategories: { order: ['a', 'b', 'c', 'd'], bounds: new Map(bounds), boundLabels: BOUND_LABELS },
});
/** The tooltip text of the datum the point `id` draws: through the option data a hover resolves, and through the hovered datum itself. */
const tooltipOf = (spec: ScatterSpec, id: string) => {
  const projection = scatterData(spec, 'ko', 's'); const chart = projection.option([]) as Option;
  const row = projection.rows.find(r => r.key.includes(`"${id}"`))!;
  const seriesIndex = projection.seriesKeys.findIndex(keys => keys.includes(row.key));
  const dataIndex = projection.seriesKeys[seriesIndex]!.indexOf(row.key);
  return {
    fromOption: chart.tooltip.formatter({ seriesIndex, dataIndex }),
    fromDatum: chart.tooltip.formatter({ seriesIndex, dataIndex, data: chart.series[seriesIndex]!.data[dataIndex] }),
  };
};
const POINTS = [point('a', 4), point('b', 2), point('c', 1), point('d', 3)];
const BOUNDS: ChartBounds = new Map([['a', { lower: 1, upper: 8 }], ['b', { upper: 3 }], ['c', {}], ['d', { lower: 0 }]]);
describe('scatter point tooltip hides items that have no value (#3500, Frame #2426 rule)', () => {
  // The full-values row is main's exact text: the tooltip carries the table cell, which has no unit.
  it.each([
    ['a', 'ID: a · 이름: a · 그룹: G · 모듈: a · 소요 시간 (s): 4 s · HTM 하한: 1 · HTM 상한: 8'],
    ['b', 'ID: b · 이름: b · 그룹: G · 모듈: b · 소요 시간 (s): 2 s · HTM 상한: 3'],
    ['c', 'ID: c · 이름: c · 그룹: G · 모듈: c · 소요 시간 (s): 1 s'],
    ['d', 'ID: d · 이름: d · 그룹: G · 모듈: d · 소요 시간 (s): 3 s · HTM 하한: 0'],
  ])('category %s: shows only the bound sides that have a value', (id, expected) => {
    const text = tooltipOf(category(POINTS, BOUNDS), id);
    expect(text.fromOption).toBe(expected);
    expect(text.fromDatum).toBe(expected);
  });

  it.each([false, true])('omits the status item of a point without one when other points have a status (category mode=%s)', categorical => {
    const status = { tone: 'danger' as const, label: '높음' };
    const spec: ScatterSpec = categorical
      ? category([point('a', 4, status), point('b', 2)], new Map())
      : { kind: 'scatter', xLabel: '모듈', xUnit: 's', yLabel: '소요 시간', groups: [{ id: 'g', label: 'G' }], points: [
        { id: 'a', x: 1, y: 4, group: 'g', status }, { id: 'b', x: 2, y: 2, group: 'g' },
      ] };
    expect(tooltipOf(spec, 'b').fromOption).not.toContain('상태:');
    expect(tooltipOf(spec, 'a').fromOption).toContain('상태: ■ 높음');
  });

  it('keeps the table and CSV cells of a missing bound empty', () => {
    const projection = scatterData(category(POINTS, BOUNDS), 'ko', 's');
    const columns = projection.headers.flatMap((header, i) => header === `${BOUND_LABELS.lower} (s)` || header === `${BOUND_LABELS.upper} (s)` ? [i] : []);
    expect(projection.tableValues.map(row => columns.map(i => row[i]))).toEqual([['1', '8'], ['', '3'], ['', ''], ['0', '']]);
    expect(projection.csvValues.map(row => columns.map(i => row[i]))).toEqual([[1, 8], ['', 3], ['', ''], [0, '']]);
  });

  // The point selector and selection summary read the row label: the same Frame #2426 rule applies there.
  it.each([
    ['a', 'a · a · HTM 하한: 1 s · HTM 상한: 8 s'],
    ['b', 'b · b · HTM 상한: 3 s'],
    ['c', 'c · c'],
    ['d', 'd · d · HTM 하한: 0 s'],
  ])('category %s: the row label shows only the bound sides that have a value', (id, expected) => {
    const projection = scatterData(category(POINTS, BOUNDS), 'ko', 's');
    expect(projection.rows.find(r => r.key.includes(`"${id}"`))!.label).toBe(expected);
  });
});
