import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider, PlatformProvider } from '@ap/kernel';
import { testAdapter, testSession } from '@ap/kernel/testing';
import { frameOverrides } from '../__fixtures__/frameOverrides';
import { AnalysisChartFrame, type ChartSeries } from '../AnalysisChartFrame';
import type { EChartProps } from '../EChart';
import { exportRegistry } from './test-support';

vi.mock('../EChartImpl', () => ({ default: FakePlot }));

type Axis = { axisLabel?: { hideOverlap?: boolean }; splitNumber?: number; min?: unknown; max?: unknown };
let plotProps: EChartProps | null = null;
function FakePlot(props: EChartProps) { plotProps = props; return <div role="img" aria-label={props.ariaLabel} />; }
const yAxes = () => { const axis = (plotProps!.option as unknown as { yAxis: Axis | Axis[] }).yAxis; return Array.isArray(axis) ? axis : [axis]; };

const session = testSession(['platform:view']);
const adapter = testAdapter({ session: () => session });
const series: ChartSeries[] = [{ id: 'one', name: 'One', color: 'chart-blue', points: [['Q1', 12], ['Q2', 31], ['Q3', 9], ['Q4', 27]] }];
const chart = (height: number) => <AnalysisChartFrame chartId="ticks" title="Line" series={series} xType="category" unit="s" height={height} />;
const providers = (children: React.ReactNode) => <I18nProvider><PlatformProvider adapter={adapter} registry={exportRegistry(false)}>{children}</PlatformProvider></I18nProvider>;
function mount(element: React.ReactElement) {
  window.history.replaceState(null, '', '/?v=1');
  return render(providers(element));
}
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('a vertical Frame chart hides its overlapping value labels (#3462)', () => {
  it('builds the hiding into the option at any height', async () => {
    const view = mount(chart(130));
    await screen.findByRole('img');
    const short = yAxes();
    expect(short).toHaveLength(1);
    expect(short[0]!.axisLabel?.hideOverlap).toBe(true);
    // No split count is added: the ticks and the extent stay ECharts'.
    expect(short[0]!.splitNumber).toBeUndefined();
    view.rerender(providers(chart(400)));
    expect(yAxes()[0]!.axisLabel?.hideOverlap).toBe(true);
  });

  it('keeps hiding them while the plot is zoomed on x', async () => {
    mount(chart(130));
    await screen.findByRole('img');
    fireEvent.click(screen.getByRole('button', { name: '확대' }));
    const zoom = (plotProps!.option as unknown as { dataZoom: { start: number; end: number }[] }).dataZoom[0]!;
    expect(zoom.start).toBeGreaterThan(0);
    expect(yAxes()[0]!.axisLabel?.hideOverlap).toBe(true);
  });

  it('gives the right value axis the same hiding', async () => {
    const right: ChartSeries = { ...series[0]!, id: 'two', name: 'Two', axis: 'right' };
    mount(<AnalysisChartFrame chartId="ticks" title="Line" series={[...series, right]} xType="category" unit="s" height={130} {...frameOverrides({ vertical: { rightAxis: { unit: '%', valueFormat: (v: number) => `${v}%` } } })} />);
    await screen.findByRole('img');
    expect(yAxes().map(axis => axis.axisLabel?.hideOverlap)).toEqual([true, true]);
  });
});
