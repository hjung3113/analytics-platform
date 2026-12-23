import { frameOverrides } from '../__fixtures__/frameOverrides';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider, PlatformProvider } from '@ap/kernel';
import { testAdapter, testSession } from '@ap/kernel/testing';
import { AnalysisChartFrame, type AnalysisChartFrameProps, type ChartSeries } from '../AnalysisChartFrame';
import { DeclaredQueryPanelContext } from '../../workspace/panelContext';
import type { EChartProps } from '../EChart';
import { exportRegistry } from './test-support';
import { itemAt } from '../../itemAt';

vi.mock('../EChartImpl', () => ({ default: FakePlot }));

type Plotted = { id?: string; yAxisIndex?: number; tooltip?: { valueFormatter: (v: number | null) => string } };
let plotProps: EChartProps | null = null;
const option = () => plotProps!.option as unknown as { series: Plotted[]; yAxis: unknown };
function FakePlot(props: EChartProps) { plotProps = props; return <div role="img" aria-label={props.ariaLabel} />; }

const session = testSession(['platform:view']);
const adapter = testAdapter({ session: () => session });
const points = (a: number, b: number): [string, number][] => [['2026-09-01T00:00:00', a], ['2026-09-02T00:00:00', b]];
const SERIES: ChartSeries[] = [
  { id: 'time', name: 'Time', unit: 's', color: 'chart-blue', points: points(10, 20) },
  { id: 'rate', name: 'Rate', unit: '%', color: 'chart-teal', axis: 'right', points: points(0.5, 0.75) },
];
function mount(extra: Partial<AnalysisChartFrameProps> = {}, canExport = false) {
  window.history.replaceState(null, '', '/?v=1');
  return render(<I18nProvider><PlatformProvider adapter={adapter} registry={exportRegistry(canExport)}>
    <AnalysisChartFrame chartId="dual" title="Dual" series={SERIES} unit="s" {...frameOverrides(extra)} />
  </PlatformProvider></I18nProvider>);
}
const rightAxis = { unit: '%', valueFormat: (v: number) => `${Math.round(v * 100)}` };
const text = (blob: Blob) => new Promise<string>(resolve => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.readAsText(blob); });

beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => {}); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('AnalysisChartFrame right axis (#1657)', () => {
  it('names each point\'s own unit in the point selector while the right axis is active', async () => {
    mount({ vertical: { rightAxis }, pointActions: [{ id: 'a', label: 'Act', onSelect: () => {} }] });
    await screen.findByRole('img');
    const options = within(screen.getByRole('combobox', { name: '차트 지점 선택' })).getAllByRole('option').map(o => o.textContent);
    expect(options.some(t => t?.includes('Rate') && t.endsWith('50 %'))).toBe(true);
    expect(options.some(t => t?.includes('Time') && t.endsWith('10 s'))).toBe(true);
  });

  it('draws axis:right series on a second y axis with the right unit', async () => {
    mount({ vertical: { rightAxis } });
    await screen.findByRole('img');
    expect((option().yAxis as { name: string }[]).map(a => a.name)).toEqual(['s', '%']);
    expect(option().series.find(s => s.id === 'rate')!.yAxisIndex).toBe(1);
    expect(option().series.find(s => s.id === 'time')!.yAxisIndex).toBeUndefined();
    expect(console.warn).not.toHaveBeenCalled();
  });

  it('keeps one axis and no warning without the option', async () => {
    mount({ series: [itemAt(SERIES, 0)] });
    await screen.findByRole('img');
    expect(Array.isArray(option().yAxis)).toBe(false);
    expect(console.warn).not.toHaveBeenCalled();
  });

  it('draws on the left and warns when a series asks for the right axis but rightAxis is missing', async () => {
    mount();
    await screen.findByRole('img');
    expect(Array.isArray(option().yAxis)).toBe(false);
    expect(option().series.some(s => s.yAxisIndex === 1)).toBe(false);
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('rightAxis is not given'));
  });

  it.each([
    ['stacked', { stacked: true, vertical: { rightAxis } }],
    ['horizontal', { orientation: 'horizontal' }],
  ] satisfies [string, Partial<AnalysisChartFrameProps>][]
  )('ignores axis and warns for a %s chart', async (_name, extra) => {
    const bars = SERIES.map(s => ({ ...s, kind: 'bar' as const, points: s.points.map(([, y], n) => [`C${n}`, y] as [string, number]) }));
    mount({ series: bars, xType: 'category', ...extra });
    await screen.findByRole('img');
    expect(Array.isArray(option().yAxis)).toBe(false);
    expect(option().series.some(s => s.yAxisIndex === 1)).toBe(false);
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('only to a vertical, unstacked chart'));
  });

  it('formats each tooltip value with its own axis format and unit', async () => {
    mount({ vertical: { rightAxis }, valueFormat: v => `${v}` });
    await screen.findByRole('img');
    expect(option().series.find(s => s.id === 'rate')!.tooltip!.valueFormatter(0.5)).toBe('50 %');
    expect((plotProps!.option as unknown as { tooltip: { valueFormatter: (v: number) => string } }).tooltip.valueFormatter(10)).toBe('10 s');
  });

  it('keeps the option and reads both current value formats from installed callbacks', async () => {
    const tree = (suffix: string) => <I18nProvider>
      <AnalysisChartFrame chartId="live-formats" title="Dual" series={SERIES} unit="s"
        valueFormat={value => `${value}${suffix}`}
        vertical={{ rightAxis: { unit: '%', valueFormat: value => `${value * 100}${suffix}` } }}
      />
    </I18nProvider>;
    const view = render(tree(''));
    await screen.findByRole('img');
    const installed = plotProps!.option;
    const left = (installed.tooltip as { valueFormatter: (v: number) => string }).valueFormatter;
    const right = option().series.find(s => s.id === 'rate')!.tooltip!.valueFormatter;
    expect(left(10)).toBe('10 s');
    expect(right(0.5)).toBe('50 %');

    view.rerender(tree('!'));

    expect(plotProps!.option).toBe(installed);
    expect(left(10)).toBe('10! s');
    expect(right(0.5)).toBe('50! %');
  });

  it('formats item tooltips on vertical category lines with the right axis format and unit', async () => {
    const categorySeries = SERIES.map(s => ({ ...s, points: s.points.map(([, y], n): ChartSeries['points'][number] => [`C${n}`, y]) }));
    mount({ xType: 'category', series: categorySeries, vertical: { rightAxis }, tooltipMode: 'item' });
    await screen.findByRole('img');
    const tooltip = plotProps!.option.tooltip as { trigger: string; formatter: (point: { seriesId: string; dataIndex: number }) => string };
    expect(tooltip.trigger).toBe('item');
    expect(tooltip.formatter({ seriesId: 'rate', dataIndex: 0 })).toBe('C0 · Rate: 50 %');
    expect(option().series.find(s => s.id === 'rate')).toMatchObject({ showSymbol: true, showAllSymbol: true });
  });

  it('keeps the selected drawing for equivalent inline formats and redraws when label text changes', async () => {
    const tree = (suffix: string) => <I18nProvider>
      <AnalysisChartFrame chartId="selected-formats" title="Dual" series={SERIES} unit="s"
        valueFormat={value => `${value}${suffix}`}
        vertical={{ rightAxis: { unit: '%', valueFormat: value => `${value * 100}${suffix}` } }}
      />
    </I18nProvider>;
    const view = render(tree(''));
    await screen.findByRole('img');
    const click = plotProps?.onEvents?.click;
    if (!click) throw new TypeError('Missing click handler');
    act(() => {
      click({ seriesId: 'time', dataIndex: 0 }, {} as never);
      click({ seriesId: 'rate', dataIndex: 0, event: { event: { shiftKey: true } } }, {} as never);
    });
    const installed = plotProps!.option;
    const selectedLabels = () => SERIES.map(({ id }) => {
      const series = option().series.find(s => s.id === id) as Plotted & { data: { label?: { text: string } }[] };
      return series.data[0]?.label?.text;
    });
    expect(selectedLabels()).toEqual(['10', '50']);

    view.rerender(tree(''));
    expect(plotProps!.option).toBe(installed);

    view.rerender(tree('!'));
    expect(plotProps!.option).not.toBe(installed);
    expect(selectedLabels()).toEqual(['10!', '50!']);
  });

  it('keeps the option when only a value hidden behind a selected bar\'s status glyph changes its text', async () => {
    const bars: ChartSeries[] = [{ ...itemAt(SERIES, 0), kind: 'bar' }];
    const pointStatus = () => ({ tone: 'danger' as const, label: '초과' });
    const tree = (suffix: string) => <I18nProvider>
      <AnalysisChartFrame chartId="selected-status" title="Bars" series={bars} unit="s" valueFormat={value => `${value}${suffix}`}
        pointStatus={pointStatus} />
    </I18nProvider>;
    const view = render(tree(''));
    await screen.findByRole('img');
    const click = plotProps?.onEvents?.click;
    if (!click) throw new TypeError('Missing click handler');
    act(() => { click({ seriesId: 'time', dataIndex: 0 }, {} as never); });
    const installed = plotProps!.option;
    view.rerender(tree('!'));
    expect(plotProps!.option).toBe(installed);
  });

  it('keeps the declared panel option while its installed tooltips read the current series unit', async () => {
    const tree = (unit: string) => <I18nProvider>
      <DeclaredQueryPanelContext.Provider value={{ trust: null, lang: 'ko' }}>
        <AnalysisChartFrame chartId="live-unit" title="Dual" unit="s" vertical={{ rightAxis }}
          series={[itemAt(SERIES, 0), { ...itemAt(SERIES, 1), unit }]} />
      </DeclaredQueryPanelContext.Provider>
    </I18nProvider>;
    const view = render(tree('%'));
    await screen.findByRole('img');
    const installed = plotProps!.option;
    const seriesValue = option().series.find(s => s.id === 'rate')!.tooltip!.valueFormatter;
    const axisTooltip = (installed.tooltip as { formatter: (points: { seriesId: string; dataIndex: number }[]) => string }).formatter;
    const hovered = [{ seriesId: 'rate', dataIndex: 0 }];
    expect(seriesValue(0.5)).toBe('50 %');
    expect(axisTooltip(hovered)).toContain('50 %');

    view.rerender(tree('ppm'));

    expect(plotProps!.option).toBe(installed);
    expect(seriesValue(0.5)).toBe('50 ppm');
    expect(axisTooltip(hovered)).toContain('50 ppm');
  });

  it('keeps the time axis tooltip and diagnoses item mode', async () => {
    mount({ vertical: { rightAxis }, tooltipMode: 'item' });
    await screen.findByRole('img');
    expect(plotProps!.option.tooltip).toMatchObject({ trigger: 'axis' });
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('tooltipMode="item" requires a category x axis'));
  });

  it('puts the unit in table headers and formats cells per series only while the right axis is active', async () => {
    const view = mount({ vertical: { rightAxis } });
    fireEvent.click(await screen.findByRole('button', { name: '표로 보기' }));
    const table = screen.getByRole('table');
    expect(within(table).getAllByRole('columnheader').map(h => h.textContent)).toEqual(['시각', 'Time (s)', 'Rate (%)']);
    expect(within(table).getAllByRole('row')[1]?.textContent).toContain('10');
    expect(within(table).getAllByRole('row')[1]?.textContent).toContain('50');
    view.unmount();
    mount({ series: [itemAt(SERIES, 0)] });
    fireEvent.click(await screen.findByRole('button', { name: '표로 보기' }));
    expect(within(screen.getByRole('table')).getAllByRole('columnheader').map(h => h.textContent)).toEqual(['시각', 'Time (s)']);
  });

  it('exports CSV headers with units while active, and plain names when not', async () => {
    const blobs: Blob[] = [];
    const create = URL.createObjectURL; const revoke = URL.revokeObjectURL;
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    URL.createObjectURL = (blob: Blob) => { blobs.push(blob); return 'blob:csv'; }; URL.revokeObjectURL = () => {};
    try {
      mount({ vertical: { rightAxis } }, true);
      fireEvent.click(screen.getByRole('button', { name: '내보내기' }));
      fireEvent.click(screen.getByRole('button', { name: '내보내기 CSV' }));
      cleanup();
      mount({}, true);
      fireEvent.click(screen.getByRole('button', { name: '내보내기' }));
      fireEvent.click(screen.getByRole('button', { name: '내보내기 CSV' }));
      const [withUnits, plain] = await Promise.all(blobs.map(text));
      expect(withUnits).toContain('x,Time (s),Rate (%)');
      expect(plain).toContain('x,Time (s),Rate (%)');
    } finally { URL.createObjectURL = create; URL.revokeObjectURL = revoke; }
  });

  it('keeps per-series summaries on their own unit and never adds across axes', async () => {
    mount({ vertical: { rightAxis } });
    fireEvent.click(await screen.findByRole('button', { name: '구간 선택' }));
    const brushEnd = plotProps?.onEvents?.brushEnd;
    if (!brushEnd) throw new TypeError('Missing brushEnd handler');
    brushEnd({ areas: [{ coordRange: [Date.parse('2026-08-31T00:00:00Z'), Date.parse('2026-09-03T00:00:00Z')] }] }, { dispatchAction: () => {} } as never);
    const summary = await screen.findByRole('region', { name: '선택 요약' });
    expect(summary.textContent).toContain('Time: n=2 · avg 15 s · max 20 s');
    expect(summary.textContent).toContain('Rate: n=2 · avg 63 % · max 75 %');
    expect(summary.textContent).not.toMatch(/합계|total/i);
  });
});
