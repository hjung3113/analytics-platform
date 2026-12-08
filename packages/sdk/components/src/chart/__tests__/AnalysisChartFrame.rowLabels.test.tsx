import { act, cleanup, render, screen } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { groupId, spaceId } from '@ap/contracts';
import { AnalysisChartFrame, type AnalysisChartHorizontalOptions, type ChartSeries } from '../AnalysisChartFrame';
import { DeclaredQueryPanelContext } from '../../workspace/panelContext';
import type { EChartProps } from '../EChart';

vi.mock('../EChartImpl', () => ({ default: FakePlot }));

type RowLabelDatum = { value: [number, string]; text: string; label: { formatter: () => string } };
type Option = { series: { id?: string; data?: RowLabelDatum[] }[]; tooltip: { formatter: (points: { seriesId: string; dataIndex: number }[]) => string } };
let plotProps: EChartProps | null = null;
const option = () => plotProps!.option as unknown as Option;
const drawnLabels = () => option().series.find(s => s.id?.startsWith('__rowLabel'))?.data?.map(datum => datum.label.formatter());
function FakePlot(props: EChartProps) { plotProps = props; return <div role="img" aria-label={props.ariaLabel} />; }

const registry = createRegistry({
  spaces: [testSpace()], groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{ id: 'home', group: groupId('overview'), primary: true, label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' }, path: '/', icon: House, permission: 'platform:view', requiresScope: false, context: noContext, pageType: 'analysis', query: { mode: 'live' as const }, features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [] }],
});
const session = testSession(['platform:view']);
const adapter = testAdapter({ session: () => session });
const series: ChartSeries[] = [{ id: 'runs', name: 'Runs', unit: 'runs', color: 'chart-blue', kind: 'bar', points: [['PM1', 30], ['PM2', 70]] }];
const labelsOf = (name: string, pm1: string): AnalysisChartHorizontalOptions['rowLabels'] =>
  ({ name, text: category => (category === 'PM1' ? pm1 : '70 · 70%') });
const frame = (rowLabels: AnalysisChartHorizontalOptions['rowLabels']) => (
  <I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
    <DeclaredQueryPanelContext.Provider value={{ trust: null, lang: 'ko' }}>
      <AnalysisChartFrame chartId="rl" title="Row labels" series={series} xType="category" orientation="horizontal" unit="runs" horizontal={{ rowLabels }} />
    </DeclaredQueryPanelContext.Provider>
  </PlatformProvider></I18nProvider>
);

/** Mounts a declared panel (its chart keeps the last equal option) and hands back a rerender with other row labels. */
async function mountDeclared(rowLabels: AnalysisChartHorizontalOptions['rowLabels']) {
  window.history.replaceState(null, '', '/?v=1');
  const view = render(frame(rowLabels));
  await screen.findByRole('img');
  return { async rerenderWith(next: AnalysisChartHorizontalOptions['rowLabels']) { await act(async () => { view.rerender(frame(next)); }); } };
}

afterEach(() => { cleanup(); plotProps = null; });

describe('a declared panel keeps up with what its bar-end row labels say (#3771)', () => {
  it('a new text with the same values and width is a new drawing, and the installed tooltip reads it', async () => {
    const panel = await mountDeclared(labelsOf('Runs · Share', '30 · 25%'));
    const before = option();
    const installedTooltip = before.tooltip.formatter;
    const hovered = [{ seriesId: 'runs', dataIndex: 0 }];
    expect(drawnLabels()).toEqual(['30 · 25%', '70 · 70%']);
    expect(installedTooltip(hovered)).toContain('Runs · Share: 30 · 25%');

    await panel.rerenderWith(labelsOf('Runs · Share', '30 · 30%'));

    expect(option(), 'a new bar-end text is a new drawing').not.toBe(before);
    expect(drawnLabels()).toEqual(['30 · 30%', '70 · 70%']);
    expect(installedTooltip(hovered)).toContain('Runs · Share: 30 · 30%');
  });

  it('a name-only change reaches the tooltip of the held drawing', async () => {
    const panel = await mountDeclared(labelsOf('Runs · Share', '30 · 25%'));
    const installedTooltip = option().tooltip.formatter;
    await panel.rerenderWith(labelsOf('Count · Share', '30 · 25%'));
    expect(installedTooltip([{ seriesId: 'runs', dataIndex: 0 }])).toContain('Count · Share: 30 · 25%');
    expect(option().tooltip.formatter([{ seriesId: 'runs', dataIndex: 0 }])).toContain('Count · Share: 30 · 25%');
  });

  it('labels declared later are drawn as bar-end text when the chart has room', async () => {
    const panel = await mountDeclared(undefined);
    expect(drawnLabels()).toBeUndefined();
    await panel.rerenderWith(labelsOf('Runs · Share', '30 · 25%'));
    expect(drawnLabels()).toEqual(['30 · 25%', '70 · 70%']);
  });

  it('labels declared later reach the first installed tooltip even when the chart has no room to draw them', async () => {
    const panel = await mountDeclared(undefined);
    act(() => plotProps?.onResize?.(90));
    const installedTooltip = option().tooltip.formatter;
    const hovered = [{ seriesId: 'runs', dataIndex: 0 }];
    expect(installedTooltip(hovered)).not.toContain('Runs · Share');
    await panel.rerenderWith(labelsOf('Runs · Share', '30 · 25%'));
    expect(drawnLabels(), 'no room for bar-end text at 90px').toBeUndefined();
    expect(installedTooltip(hovered)).toContain('Runs · Share: 30 · 25%');
    await panel.rerenderWith(undefined);
    expect(installedTooltip(hovered)).not.toContain('Runs · Share');
  });

  it('an equal drawing is still held: a rerender with the same labels keeps the option', async () => {
    const panel = await mountDeclared(labelsOf('Runs · Share', '30 · 25%'));
    const before = option();
    await panel.rerenderWith(labelsOf('Runs · Share', '30 · 25%'));
    expect(option()).toBe(before);
  });
});

describe('a fixed-pitch chart with declared row labels lays out at its measured width (#3771)', () => {
  it('fits both gutters into a narrow chart even when every declared text is undefined', async () => {
    window.history.replaceState(null, '', '/?v=1');
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
      <AnalysisChartFrame chartId="rl-pitch" title="Row labels" series={series} xType="category" orientation="horizontal" unit="runs"
        horizontal={{ rowPitch: 26, rowLabelWidth: 140, rowLabels: { name: 'Runs · Share', text: () => undefined } }} />
    </PlatformProvider></I18nProvider>);
    await screen.findByRole('img');
    act(() => plotProps?.onResize?.(150));
    const grid = (plotProps!.option as unknown as { grid: { left: number; right: number } }).grid;
    expect(grid.left + grid.right).toBeLessThanOrEqual(150);
  });
});
