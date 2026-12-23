import { act, cleanup, render, screen } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { groupId, spaceId } from '@ap/contracts';
import { AnalysisChartFrame, type ChartSeries } from '../AnalysisChartFrame';
import { DeclaredQueryPanelContext } from '../../workspace/panelContext';
import type { EChartProps } from '../EChart';
import { setChartTextMeasurer } from '../chartTextMeasure';

vi.mock('../EChartImpl', () => ({ default: FakePlot }));

type Datum = { value: number[]; name: string; header: string };
type GroupSeries = { type?: string; clip?: boolean; silent?: boolean; data?: Datum[]; tooltip?: { trigger?: string; formatter?: (p: { data?: Datum }) => string } };
type Option = { grid: { left: number; right: number }; series: GroupSeries[] };
let plotProps: EChartProps | null = null;
const option = () => plotProps!.option as unknown as Option;
const grid = () => option().grid;
/** The group label helper series of the plot's option. */
const groupSeries = () => option().series.find(s => s.type === 'custom' && s.clip === false)!;
function FakePlot(props: EChartProps) { plotProps = props; return <div role="img" aria-label={props.ariaLabel} />; }

const registry = createRegistry({
  spaces: [testSpace()], groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{ id: 'home', group: groupId('overview'), primary: true, label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' }, path: '/', icon: House, permission: 'platform:view', requiresScope: false, context: noContext, pageType: 'analysis', query: { mode: 'live' as const }, features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [] }],
});
const session = testSession(['platform:view']);
const adapter = testAdapter({ session: () => session });
const ROWS = ['R1', 'R2', 'R3'];
const series: ChartSeries[] = [{ id: 'a', name: 'A', unit: 's', color: 'chart-blue', kind: 'bar', points: ROWS.map(x => [x, 86400] as [string, number]) }];
/** The group column of the repro of #3470 over short module rows: 180px is too narrow for both label columns. */
const EQUIPMENT = 'MEM-PHOTO-0103';
const rowGroupsOf = (header: string, group = EQUIPMENT) => ({ header, byCategory: new Map(ROWS.map(row => [row, { group, label: 'PM1' }])) });
const frame = (rowGroups: ReturnType<typeof rowGroupsOf>) => (
  <I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
    <DeclaredQueryPanelContext.Provider value={{ trust: null, lang: 'ko' }}>
      <AnalysisChartFrame chartId="gw" title="Grouped" series={series} xType="category" orientation="horizontal" stacked unit="s" horizontal={{ rowPitch: 26, rowGroups }} />
    </DeclaredQueryPanelContext.Provider>
  </PlatformProvider></I18nProvider>
);

/** Mounts a declared panel (its chart keeps the last equal option) and hands back a rerender with other row groups. */
async function mountDeclared(rowGroups: ReturnType<typeof rowGroupsOf>) {
  window.history.replaceState(null, '', '/?v=1');
  const view = render(frame(rowGroups));
  await screen.findByRole('img');
  return {
    async rerenderWith(next: ReturnType<typeof rowGroupsOf>) {
      await act(async () => { view.rerender(frame(next)); });
    },
  };
}

afterEach(() => { cleanup(); plotProps = null; });

describe('a grouped horizontal bar is laid out from its measured width (#3470)', () => {
  it('a resize to 180px rebuilds the option with label columns cut to the chart and the group column hoverable', async () => {
    await mountDeclared(rowGroupsOf('설비'));
    // Before the plot reports its width the layout is the 640px fallback: both columns whole, silent.
    const wide = grid().left;
    expect(wide).toBe((EQUIPMENT.length * 7 + 12) + (3 * 7 + 12 + 8) + 12);
    expect(groupSeries()).toMatchObject({ silent: true });
    act(() => plotProps?.onResize?.(180));
    expect(grid().left).toBeLessThan(wide);
    expect(grid().left + grid().right).toBeLessThanOrEqual(180);
    expect(groupSeries()).toMatchObject({ silent: false, tooltip: { trigger: 'item' } });
  });
});

/** The name the axis is given for a row. */
function rowName(key: string) {
  const { data, axisLabel } = plotProps!.option.yAxis as { data: string[]; axisLabel: { fitNames: { names: string[] } } };
  return axisLabel.fitNames.names[data.indexOf(key)];
}

describe('a declared panel keeps up with what the group labels say (#3470)', () => {
  it('redraws the category tick when a row is renamed to an equally wide label', async () => {
    const withRowLabel = (label: string) => {
      const groups = rowGroupsOf('Equipment');
      groups.byCategory.set('R1', { group: EQUIPMENT, label });
      return groups;
    };
    const tick = () => rowName('R1');
    const panel = await mountDeclared(withRowLabel('AA'));
    const before = option();
    const installedTooltip = (plotProps!.option.tooltip as { formatter: (points: { seriesId: string; dataIndex: number }[]) => string }).formatter;
    const hovered = [{ seriesId: 'a', dataIndex: 0 }];
    expect(tick()).toBe('AA');
    expect(installedTooltip(hovered)).toContain(`${EQUIPMENT} · AA`);

    await panel.rerenderWith(withRowLabel('BB'));

    expect(option()).not.toBe(before);
    expect(tick()).toBe('BB');
    expect(installedTooltip(hovered)).toContain(`${EQUIPMENT} · BB`);
  });

  it('a header-only rename reaches the plot and the tooltip: the held option is dropped for one whose label data carries the new header', async () => {
    const panel = await mountDeclared(rowGroupsOf('Equipment'));
    const tip = () => { const formatter = groupSeries().tooltip?.formatter; return formatter ? formatter({ data: groupSeries().data![0]! }) : ''; };
    act(() => plotProps?.onResize?.(180));
    const before = option();
    expect(tip()).toBe('Equipment: MEM-PHOTO-0103');
    await panel.rerenderWith(rowGroupsOf('Tool'));
    expect(option(), 'a new header is a new drawing').not.toBe(before);
    expect(groupSeries().data!.map(datum => [datum.value, datum.name, datum.header])).toEqual([[[0, 2], 'MEM-PHOTO-0103', 'Tool']]);
    expect(tip()).toBe('Tool: MEM-PHOTO-0103');
  });
  it('a rename of a group to an equally wide name reaches the plot and the tooltip', async () => {
    const panel = await mountDeclared(rowGroupsOf('설비'));
    const tip = () => groupSeries().tooltip!.formatter!({ data: groupSeries().data![0]! });
    act(() => plotProps?.onResize?.(180));
    const before = option();
    expect(tip()).toBe('설비: MEM-PHOTO-0103');
    await panel.rerenderWith(rowGroupsOf('설비', 'MEM-PHOTO-0104'));
    expect(option(), 'a new group name is a new drawing').not.toBe(before);
    expect(tip()).toBe('설비: MEM-PHOTO-0104');
  });
  it('an equal drawing is still held: a rerender with the same labels keeps the option', async () => {
    const panel = await mountDeclared(rowGroupsOf('설비'));
    const before = option();
    await panel.rerenderWith(rowGroupsOf('설비'));
    expect(option()).toBe(before);
  });
});

it('rebuilds cached label widths when web fonts finish with the same data and chart size', async () => {
  const original = Object.getOwnPropertyDescriptor(document, 'fonts');
  const fonts = Object.assign(new EventTarget(), { status: 'loaded', ready: Promise.resolve() });
  Object.defineProperty(document, 'fonts', { configurable: true, value: fonts });
  let width = 30;
  setChartTextMeasurer(() => width);
  try {
    await mountDeclared(rowGroupsOf('설비'));
    const before = grid().left;
    width = 55;
    act(() => fonts.dispatchEvent(new Event('loadingdone')));
    expect(grid().left - before).toBe(50);
  } finally {
    cleanup();
    if (original) Object.defineProperty(document, 'fonts', original);
    else Reflect.deleteProperty(document, 'fonts');
    setChartTextMeasurer(undefined);
  }
});

it('measures rows at the caption size of the actual chart element', async () => {
  const element = document.createElement('div');
  element.style.setProperty('--text-caption', '16px');
  const measure = vi.fn((text: string, font?: string) => text === 'PM1' && font?.includes('16px') ? 64 : 30);
  setChartTextMeasurer(measure);
  try {
    await mountDeclared(rowGroupsOf('설비'));
    act(() => plotProps?.onReady?.({ getDom: () => element, getWidth: () => 640 } as unknown as Parameters<NonNullable<EChartProps['onReady']>>[0]));
    expect(plotProps!.option.yAxis).toMatchObject({ axisLabel: { fontSize: 16, width: 72 } });
  } finally {
    setChartTextMeasurer(undefined);
  }
});

it('remeasures rows when a new drawing uses a changed caption size on the same element', async () => {
  const element = document.createElement('div');
  element.style.setProperty('--text-caption', '12px');
  setChartTextMeasurer((text, font) => text === 'PM1' && font.includes('16px') ? 64 : 30);
  try {
    const panel = await mountDeclared(rowGroupsOf('설비'));
    act(() => plotProps?.onReady?.({ getDom: () => element, getWidth: () => 640 } as unknown as Parameters<NonNullable<EChartProps['onReady']>>[0]));
    expect(plotProps!.option.yAxis).toMatchObject({ axisLabel: { fontSize: 12 } });

    element.style.setProperty('--text-caption', '16px');
    const renamed = rowGroupsOf('설비');
    renamed.byCategory.set('R1', { group: EQUIPMENT, label: 'PM2' });
    await panel.rerenderWith(renamed);

    expect(plotProps!.option.yAxis).toMatchObject({ axisLabel: { fontSize: 16, width: 72 } });
    expect(rowName('R1')).toBe('PM2');
  } finally {
    setChartTextMeasurer(undefined);
  }
});
