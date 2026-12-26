import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invalidChartConfig, type ChartConfig } from '@ap/contracts';
import { I18nProvider, PlatformProvider } from '@ap/kernel';
import { testAdapter, testSession } from '@ap/kernel/testing';
import { AnalysisChartFrame, type AnalysisChartFrameProps } from '../AnalysisChartFrame';
import type { EChartProps } from '../EChart';
import { resolveChartConfig, type ChartFieldMeta } from '../resolveChartConfig';
import { exportRegistry } from './test-support';

vi.mock('../EChartImpl', () => ({ default: FakePlot }));
let plotProps: EChartProps | null = null;
function FakePlot(props: EChartProps) { plotProps = props; return <div role="img" aria-label={props.ariaLabel} />; }
type Plotted = { id?: string; type?: string; stack?: string; data?: unknown[]; areaStyle?: unknown };
const plotted = () => (plotProps!.option as unknown as { series: Plotted[] }).series.filter(s => s.id && !s.id.startsWith('__'));
const ys = (s: Plotted | undefined) => (s?.data ?? []).map(d => { const v = (Array.isArray(d) ? d : (d as { value?: unknown }).value) as unknown[] | undefined; return v?.[1] ?? null; });

const session = testSession(['platform:view']);
const adapter = testAdapter({ session: () => session });
const meta: Record<string, ChartFieldMeta> = {
  time: { label: '시각' },
  eqp: { label: '설비' },
  count: { label: '건수', unit: '건', reaggregation: 'sum' },
  yield: { label: '수율', unit: 'ratio', reaggregation: 'ratioOfSums' },
};
const splitRows = [
  { time: '2026-11-01T00:00:00', eqp: 'E1', count: 3 },
  { time: '2026-11-01T00:00:00', eqp: 'E2', count: 4 },
  { time: '2026-11-01T01:00:00', eqp: 'E1', count: 2 },
];
const lineRows = [
  { time: '2026-11-01T00:00:00', count: 3 },
  { time: '2026-11-01T01:00:00', count: 2 },
];

/** The stored JSON is the only input besides the rows and field meta: no data, function, hex or px in it. */
function draw(json: string, rows: Record<string, string | number | null>[], extra: Partial<Pick<AnalysisChartFrameProps, 'chrome' | 'onPointClick'>> = {}) {
  window.history.replaceState(null, '', '/?v=1');
  const config: unknown = JSON.parse(json);
  expect(invalidChartConfig(config)).toBeNull();
  const resolved = resolveChartConfig(config as ChartConfig, rows, meta);
  if (resolved.status !== 'ok') throw new Error(resolved.problem.code);
  render(<I18nProvider><PlatformProvider adapter={adapter} registry={exportRegistry(false)}>
    <AnalysisChartFrame chartId="configured" title="설정 차트" {...resolved.frame} {...extra} />
  </PlatformProvider></I18nProvider>);
}

beforeEach(() => { plotProps = null; vi.spyOn(console, 'warn').mockImplementation(() => {}); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('a stored ChartConfig draws through the Chart Frame (#2745)', () => {
  it('draws a line from one JSON config without frame warnings', async () => {
    draw('{"version":1,"kind":"line","x":{"field":"time","type":"time"},"measures":[{"field":"count","color":"chart-series-2"}],"areaFill":false}', lineRows);
    await screen.findByRole('img');
    expect(plotted().map(s => [s.id, s.type])).toEqual([['count', 'line']]);
    expect(ys(plotted()[0])).toEqual([3, 2]);
    expect(plotted()[0]?.areaStyle).toBeUndefined();
    expect(console.warn).not.toHaveBeenCalled();
  });

  it('draws stacked bars split by a dimension without frame warnings', async () => {
    draw('{"version":1,"kind":"bar","x":{"field":"time","type":"time"},"measures":[{"field":"count"}],"split":{"field":"eqp"},"stack":"stack"}', splitRows);
    await screen.findByRole('img');
    const series = plotted();
    expect(series.map(s => [s.id, s.type])).toEqual([['E1', 'bar'], ['E2', 'bar']]);
    expect(series.map(ys)).toEqual([[3, 2], [4, null]]);
    expect(new Set(series.map(s => s.stack)).size).toBe(1);
    expect(series[0]?.stack).toBeTruthy();
    expect(console.warn).not.toHaveBeenCalled();
  });

  it('draws a percent format on the percent scale the axis and tooltip label', async () => {
    draw('{"version":1,"kind":"line","x":{"field":"time","type":"time"},"measures":[{"field":"yield"}],"valueFormat":{"kind":"percent","decimals":1}}',
      [{ time: '2026-11-01T00:00:00', yield: 0.5 }, { time: '2026-11-01T01:00:00', yield: 0.25 }]);
    await screen.findByRole('img');
    expect(ys(plotted()[0])).toEqual([50, 25]);
    const axis = (plotProps!.option as unknown as { yAxis: { name?: string } | { name?: string }[] }).yAxis;
    expect(JSON.stringify(axis)).toContain('%');
    expect(console.warn).not.toHaveBeenCalled();
  });

  it('distinguishes a missing split row from an explicit null in table, tooltip, line key and picker (C1)', async () => {
    const t0 = '2026-11-01T00:00:00';
    const t1 = '2026-11-01T01:00:00';
    const t2 = '2026-11-01T02:00:00';
    draw('{"version":1,"kind":"line","x":{"field":"time","type":"time"},"measures":[{"field":"count"}],"split":{"field":"eqp"}}', [
      { time: t0, eqp: 'A', count: 1 }, { time: t1, eqp: 'A', count: 2 }, { time: t2, eqp: 'A', count: 3 },
      { time: t0, eqp: 'B', count: 4 }, /* B missing at t1 */ { time: t2, eqp: 'B', count: 5 },
      { time: t0, eqp: 'C', count: 6 }, { time: t1, eqp: 'C', count: null }, { time: t2, eqp: 'C', count: 7 },
    ], { chrome: 'full', onPointClick: vi.fn() });
    await screen.findByRole('img');
    // Geometry keeps the null placeholder for the missing split row.
    const series = plotted();
    expect(ys(series.find(s => s.id === 'B'))).toEqual([4, null, 5]);
    expect(ys(series.find(s => s.id === 'C'))).toEqual([6, null, 7]);
    // Line key reports both states present in the drawn lines.
    expect(screen.getByRole('group', { name: '범례' }).textContent).toContain('미측정 · 데이터 없음');
    // Tooltip at t1 distinguishes missing row (데이터 없음) from explicit null (미측정).
    const tipFormatter = (plotProps!.option as unknown as { tooltip: { formatter: (params: unknown) => string } }).tooltip.formatter;
    const tip = tipFormatter([
      { seriesId: 'A', dataIndex: 1 },
      { seriesId: 'B', dataIndex: 1 },
      { seriesId: 'C', dataIndex: 1 },
    ]);
    expect(tip).toContain('B: <strong>데이터 없음</strong>');
    expect(tip).toContain('C: <strong>미측정</strong>');
    // Table shows 데이터 없음 for B and 미측정 for C at t1.
    fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
    const rows = within(screen.getByRole('table')).getAllByRole('row').slice(1);
    const middleCells = within(rows[1]!).getAllByRole('cell').map(cell => cell.textContent);
    expect(middleCells.slice(1)).toEqual(['2', '데이터 없음', '미측정']);
    // Picker offers C at t1 (explicit null) and omits B at t1 (no record).
    const picker = within(screen.getByRole('combobox', { name: '차트 지점 선택' }));
    const options = picker.getAllByRole('option').map(o => o.textContent ?? '');
    expect(options.some(text => text.includes('01:00') && text.includes('C') && text.includes('미측정'))).toBe(true);
    expect(options.some(text => text.includes('01:00') && text.includes('B'))).toBe(false);
  });
});
