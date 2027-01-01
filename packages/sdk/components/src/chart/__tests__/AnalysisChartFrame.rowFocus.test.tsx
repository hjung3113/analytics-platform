import { PageDensityProvider } from '../../pageDensity';
import { InWorkspacePanelProvider } from '../../workspace/panelContext';
import { EmbeddedPane } from '../../workspace/panelContext';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { groupId, spaceId } from '@ap/contracts';
import { AnalysisChartFrame, type AnalysisChartFrameProps, type ChartSeries } from '../AnalysisChartFrame';
import { GRID_BOTTOM, GRID_TOP, ROW_LABEL_GUTTER } from '../analysisChartGeometry';
import type { EChartProps } from '../EChart';

type FrameOverrides = Partial<Extract<AnalysisChartFrameProps, { orientation: 'horizontal' }>>;

vi.mock('../EChartImpl', () => ({ default: FakePlot }));

type PlottedSeries = { id?: string; type?: string; markArea?: unknown; data?: unknown[] };
let plotProps: EChartProps | null = null;
const plotOption = () => plotProps!.option as unknown as { dataZoom?: unknown[]; grid: { containLabel?: boolean; top: number; bottom: number; left: number }; series: PlottedSeries[]; yAxis: { data: string[]; axisLabel: { rich?: { active?: { fontWeight?: string | number } }; fitNames: { names?: string[]; bold?: { row: string | null } } } } };

/** Stand-in plot: one button per bar plays a click on that row; one plays a Brush over the first two rows. */
function FakePlot(props: EChartProps) {
  plotProps = props;
  const categories = (props.option as unknown as { yAxis: { data?: string[] } }).yAxis.data ?? [];
  return <div role="img" aria-label={props.ariaLabel}>
    {categories.map((c, dataIndex) => <button key={c} type="button" onClick={() => props.onEvents?.click?.({ seriesId: 'a', dataIndex, name: c }, {} as never)} onDoubleClick={() => props.onEvents?.dblclick?.({ seriesId: 'a', dataIndex, name: c }, {} as never)}>bar-{c}</button>)}
    <button type="button" onClick={() => props.onEvents?.brushEnd?.({ areas: [{ coordRange: [0, 1] }] }, { dispatchAction: () => {} } as never)}>fake-brush</button>
  </div>;
}

const registry = createRegistry({
  spaces: [testSpace()], groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{ id: 'home', group: groupId('overview'), primary: true, label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' }, path: '/', icon: House, permission: 'platform:view', requiresScope: false, context: noContext, pageType: 'analysis', query: { mode: 'live' as const }, features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [] }],
});
const session = testSession(['platform:view']);
const adapter = testAdapter({ session: () => session });
const rows: ChartSeries[] = [
  { id: 'a', name: 'A', color: 'chart-blue', points: [['R1', 3], ['R2', 5], ['R3', 7]] },
  { id: 'b', name: 'B', color: 'chart-teal', points: [['R1', 1], ['R2', 2], ['R3', 3]] },
];
function mount(props: FrameOverrides = {}) {
  window.history.replaceState(null, '', '/?v=1');
  const frame = (extra: FrameOverrides) => <I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
    <AnalysisChartFrame chartId="rf" title="Rows" series={rows} xType="category" orientation="horizontal" stacked unit="s" {...extra} />
  </PlatformProvider></I18nProvider>;
  const view = render(frame(props));
  return { ...view, update: (extra: FrameOverrides) => view.rerender(frame({ ...props, ...extra, horizontal: { ...props.horizontal, ...extra.horizontal } })) };
}
const bars = (category: string) => plotOption().series.filter(s => s.type === 'bar' && (s.id === 'a' || s.id === 'b'))
  .map(s => s.data![['R1', 'R2', 'R3'].indexOf(category)] as { itemStyle?: { borderColor?: string; borderWidth?: number } } | null);
const highlighted = () => ['R1', 'R2', 'R3'].filter(c => {
  const native = bars(c);
  return native.length === 2 && native.every(d => d?.itemStyle?.borderWidth === 2 && !!d.itemStyle.borderColor);
});

let warnSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => { plotProps = null; warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {}); vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('controlled activeCategory (#690b)', () => {
  it('reports a bar click and keeps the highlight at the prop value until the parent updates it', async () => {
    const onChange = vi.fn();
    const view = mount({ horizontal: { activeCategory: 'R1', onActiveCategoryChange: onChange } });
    fireEvent.click(await screen.findByRole('button', { name: 'bar-R3' }));
    expect(onChange).toHaveBeenCalledWith('R3', 'pointer');
    expect(highlighted()).toEqual(['R1']);
    view.update({ horizontal: { activeCategory: 'R3' } });
    expect(highlighted()).toEqual(['R3']);
  });

  it('shows no highlight when the prop is absent and a click changes nothing', async () => {
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'bar-R2' }));
    expect(highlighted()).toEqual([]);
    expect(plotOption().yAxis.axisLabel.fitNames.bold?.row ?? null).toBeNull();
    expect(plotOption().yAxis.axisLabel.rich).toBeUndefined();
  });

  it('marks the active row by border and bold label, not colour alone, and names it in the selection summary', async () => {
    mount({ horizontal: { activeCategory: 'R2' } });
    await screen.findByRole('img');
    expect(bars('R2')).toEqual([expect.objectContaining({ itemStyle: expect.objectContaining({ borderWidth: 2 }) }), expect.objectContaining({ itemStyle: expect.objectContaining({ borderWidth: 2 }) })]);
    expect(plotOption().yAxis).toMatchObject({ data: expect.arrayContaining(['R1', 'R2']), axisLabel: { rich: { active: { fontWeight: 'bold' } }, fitNames: { bold: { row: 'R2' } } } });
    expect(plotOption().yAxis.axisLabel.fitNames.names).toBeUndefined();
    expect(screen.getByRole('region', { name: '선택 요약' }).textContent).toContain('활성 행: R2');
  });

  it('does not name an active row the plot does not draw, and keeps the prop for when it arrives', async () => {
    const view = mount({ horizontal: { activeCategory: 'R9' } });
    await screen.findByRole('img');
    expect(highlighted()).toEqual([]);
    expect(screen.queryByText(/활성 행/)).toBeNull();
    view.update({ horizontal: { activeCategory: 'R2' } });
    expect(screen.getByRole('region', { name: '선택 요약' }).textContent).toContain('활성 행: R2');
  });

  it('calls the callback with keyboard from the point picker', async () => {
    const onChange = vi.fn();
    mount({ horizontal: { activeCategory: null, onActiveCategoryChange: onChange }, pointActivation: { on: 'click', onActivate: () => {} } });
    const picker = await screen.findByRole('combobox', { name: '차트 지점 선택' });
    fireEvent.change(picker, { target: { value: JSON.stringify(['a', 'R3']) } });
    expect(onChange).toHaveBeenCalledWith('R3', 'keyboard');
  });

  it('keeps pointActivation as a separate path: a click focuses the row, then a double-click activates', async () => {
    const order: string[] = [];
    mount({ horizontal: { activeCategory: 'R1', onActiveCategoryChange: c => order.push(`focus:${c}`) }, pointActivation: { on: 'click', onActivate: p => order.push(`activate:${p.x}`) } });
    fireEvent.click(await screen.findByRole('button', { name: 'bar-R2' }));
    expect(order).toEqual(['focus:R2']);
    fireEvent.doubleClick(screen.getByRole('button', { name: 'bar-R2' }));
    expect(order).toEqual(['focus:R2', 'activate:R2']);
    fireEvent.click(screen.getByRole('button', { name: '선택 지점 실행' }));
    expect(order).toHaveLength(3);
    expect(order[2]?.startsWith('activate:')).toBe(true);
  });
});

describe('rowPitch viewport (#690b)', () => {
  it('clamps a pitch below 24 to 24 and warns in development', async () => {
    mount({ horizontal: { rowPitch: 10 } });
    await screen.findByRole('img');
    expect(plotProps!.height).toBe(3 * 24 + GRID_TOP + GRID_BOTTOM);
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('rowPitch 10'));
  });

  it('sizes the chart by rows × pitch and scrolls it inside the plot box', async () => {
    mount({ horizontal: { rowPitch: 30 }, height: 100 });
    const plot = (await screen.findByRole('img')).parentElement!;
    expect(plotProps!.height).toBe(3 * 30 + GRID_TOP + GRID_BOTTOM);
    expect(plot.className).toContain('overflow-y-auto');
    expect(plot.style.maxHeight).toBe('100px');
  });

  it('draws a fixed grid so row i starts at gridTop + i × pitch and the band is rows × pitch', async () => {
    mount({ horizontal: { rowPitch: 30 } });
    await screen.findByRole('img');
    const grid = plotOption().grid;
    expect(grid.containLabel).toBe(false);
    expect(grid.top).toBe(GRID_TOP);
    expect(grid.left).toBe(ROW_LABEL_GUTTER);
    expect(plotProps!.height! - grid.top - grid.bottom).toBe(3 * 30);
  });

  it('turns category zoom off, hides the zoom button and keeps Brush', async () => {
    mount({ horizontal: { rowPitch: 26 } });
    await screen.findByRole('img');
    expect(plotOption().dataZoom).toEqual([]);
    expect(screen.queryByRole('button', { name: '확대' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'fake-brush' }));
    expect(screen.getByRole('region', { name: '선택 요약' }).textContent).toContain('R1 – R2');
  });

  it('leaves existing horizontal consumers their zoom', async () => {
    mount();
    await screen.findByRole('img');
    expect(plotOption().dataZoom).toHaveLength(1);
    expect(screen.getByRole('button', { name: '확대' })).toBeTruthy();
  });

  it('scrolls a hidden active row to gridTop + index × pitch on an outside change, but not for its own click', async () => {
    // The owner accepts the request inside the click event, as a controlled parent does.
    const owner: { accept?: (c: string | null) => void } = {};
    const view = mount({ horizontal: { rowPitch: 30, revealActive: true, activeCategory: 'R1', onActiveCategoryChange: c => owner.accept?.(c) } });
    owner.accept = c => view.update({ horizontal: { activeCategory: c } });
    const plot = (await screen.findByRole('img')).parentElement!;
    Object.defineProperty(plot, 'clientHeight', { configurable: true, value: 40 });
    act(() => view.update({ horizontal: { activeCategory: 'R3' } }));
    expect(plot.scrollTop).toBe(GRID_TOP + 2 * 30);
    plot.scrollTop = 0;
    fireEvent.click(screen.getByRole('button', { name: 'bar-R2' }));
    expect(plot.scrollTop).toBe(0);
  });

  it('reveals the same row again for a new drill step on the same plot', async () => {
    const view = mount({ horizontal: { rowPitch: 30, revealActive: true, activeCategory: 'R3', revealActiveRevision: 2 } });
    const plot = (await screen.findByRole('img')).parentElement!;
    Object.defineProperty(plot, 'clientHeight', { configurable: true, value: 40 });
    plot.scrollTop = 0;
    view.update({ horizontal: { revealActiveRevision: 2 } });
    expect(plot.scrollTop).toBe(0);
    view.update({ horizontal: { revealActiveRevision: 3 } });
    expect((screen.getByRole('img')).parentElement === plot).toBe(true);
    expect(plot.scrollTop).toBe(GRID_TOP + 2 * 30);
  });
});

describe('reveal after an ignored pointer request (#690b FIX1)', () => {
  it('keeps the plot in place when its own click switches Context in the same commit', async () => {
    const tree = (to: string, activeCategory: string) => <I18nProvider>
      <AnalysisChartFrame chartId="rf" title="Rows" series={rows} xType="category" orientation="horizontal"
        stacked unit="s" period={{ to }} horizontal={{ rowPitch: 30, revealActive: true, activeCategory, onActiveCategoryChange }} />
    </I18nProvider>;
    const onActiveCategoryChange = (category: string | null) => {
      if (category !== null) view.rerender(tree('2026-10-03T00:00:00', category));
    };
    const view = render(tree('2026-10-02T00:00:00', 'R1'));
    const plot = (await screen.findByRole('img')).parentElement!;
    Object.defineProperty(plot, 'clientHeight', { configurable: true, value: 40 });
    fireEvent.click(screen.getByRole('button', { name: 'bar-R3' }));
    expect(plot.scrollTop).toBe(GRID_TOP);
  });

  it('still reveals when the parent later sets the category the ignored click asked for', async () => {
    const view = mount({ horizontal: { rowPitch: 30, revealActive: true, activeCategory: 'R1', onActiveCategoryChange: () => {} } });
    const plot = (await screen.findByRole('img')).parentElement!;
    Object.defineProperty(plot, 'clientHeight', { configurable: true, value: 40 });
    fireEvent.click(screen.getByRole('button', { name: 'bar-R3' }));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    act(() => view.update({ horizontal: { activeCategory: 'R3' } }));
    expect(plot.scrollTop).toBe(GRID_TOP + 2 * 30);
  });

  it('reveals without any timer advancing', async () => {
    const view = mount({ horizontal: { rowPitch: 30, revealActive: true, activeCategory: 'R1', onActiveCategoryChange: () => {} } });
    const plot = (await screen.findByRole('img')).parentElement!;
    Object.defineProperty(plot, 'clientHeight', { configurable: true, value: 40 });
    vi.useFakeTimers();
    try {
      fireEvent.click(screen.getByRole('button', { name: 'bar-R3' }));
      act(() => view.update({ horizontal: { activeCategory: 'R3' } }));
      expect(plot.scrollTop).toBe(GRID_TOP + 2 * 30);
    } finally { vi.useRealTimers(); }
  });
});

describe('outside active row moves the selected point (#690i UX-2)', () => {
  const picked = () => (screen.getByRole('combobox', { name: '차트 지점 선택' }) as HTMLSelectElement).selectedOptions[0]!.textContent ?? '';
  const activation = { on: 'click' as const, onActivate: () => {} };

  it.each([['kept', rows, 'b'], ['removed', rows.slice(0, 1), 'a']] as const)(
    'reapplies the active row after Context changes with the preferred series %s (#3609)',
    async (_scenario, nextSeries, expectedSeries) => {
      const pointActions = [{ id: 'open', label: '열기', onSelect: vi.fn() }];
      const tree = (to: string, series: ChartSeries[]) => <I18nProvider>
        <AnalysisChartFrame chartId="rf" title="Rows" series={series} xType="category" orientation="horizontal"
          stacked unit="s" period={{ to }} pointActions={pointActions} horizontal={{ activeCategory: 'R3' }} />
      </I18nProvider>;
      const view = render(tree('2026-10-02T00:00:00', rows));
      await screen.findByRole('img');
      const picker = screen.getByRole('combobox', { name: '차트 지점 선택' });
      const preferred = JSON.stringify(['b', 'R3']);
      fireEvent.change(picker, { target: { value: preferred } });
      expect(picker).toHaveValue(preferred);
      view.rerender(tree('2026-10-03T00:00:00', nextSeries));
      expect(picker).toHaveValue(JSON.stringify([expectedSeries, 'R3']));
      act(() => {
        screen.getByRole('button', { name: '지점 동작' }).dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }));
      });
      fireEvent.click(await screen.findByRole('menuitem', { name: '열기' }));
      expect(pointActions[0]?.onSelect).toHaveBeenCalledWith(expect.objectContaining({ seriesId: expectedSeries, x: 'R3' }));
    },
  );

  it('reapplies the same controlled row to the fresh picker after a Context change', async () => {
    const tree = (to: string) => <I18nProvider>
      <AnalysisChartFrame chartId="rf" title="Rows" series={rows} xType="category" orientation="horizontal"
        stacked unit="s" pointActivation={activation} period={{ to }} horizontal={{ activeCategory: 'R3' }} />
    </I18nProvider>;
    const view = render(tree('2026-10-02T00:00:00'));
    await screen.findByRole('img');
    expect(picked()).toContain('R3');
    view.rerender(tree('2026-10-03T00:00:00'));
    expect(picked()).toContain('R3');
  });

  it('moves the selection to the row, keeping the selected series, and leaves `null` alone', async () => {
    const view = mount({ pointActivation: activation, horizontal: { activeCategory: null } });
    await screen.findByRole('img');
    const select = screen.getByRole('combobox', { name: '차트 지점 선택' }) as HTMLSelectElement;
    fireEvent.change(select, { target: { value: [...select.options].find(o => o.textContent!.includes('R2') && o.textContent!.includes('B'))!.value } });
    expect(picked()).toContain('B');
    act(() => view.update({ horizontal: { activeCategory: 'R3' } }));
    expect(picked()).toContain('R3');
    expect(picked()).toContain('B');
    const moved = picked();
    act(() => view.update({ horizontal: { activeCategory: null } }));
    expect(picked()).toBe(moved);
  });

  it('does not move focus', async () => {
    const view = mount({ pointActivation: activation });
    await screen.findByRole('img');
    const outside = document.createElement('button'); document.body.append(outside); outside.focus();
    act(() => view.update({ horizontal: { activeCategory: 'R2' } }));
    expect(document.activeElement).toBe(outside);
    outside.remove();
  });

  it('does not loop on its own change: a click selects the row, the echoed activeCategory keeps it', async () => {
    const owner: { accept?: (c: string | null) => void } = {};
    const view = mount({ pointActivation: activation, horizontal: { activeCategory: null, onActiveCategoryChange: c => owner.accept?.(c) } });
    owner.accept = c => view.update({ horizontal: { activeCategory: c } });
    fireEvent.click(await screen.findByRole('button', { name: 'bar-R2' }));
    expect(picked()).toContain('R2');
    const settled = picked();
    act(() => view.update({ horizontal: { activeCategory: 'R2' } }));
    expect(picked()).toBe(settled);
  });

  it('respects isPointSelectable: the row\'s first selectable point is used when the selected series is not selectable there', async () => {
    const view = mount({ pointActivation: activation, isPointSelectable: point => !(point.seriesId === 'a' && point.x === 'R3') });
    await screen.findByRole('img');
    expect(picked()).toContain('A');
    act(() => view.update({ horizontal: { activeCategory: 'R3' } }));
    expect(picked()).toContain('R3');
    expect(picked()).toContain('B');
  });
});

describe('active row that is already set moves the selected point (#690i UX-5)', () => {
  const picked = () => (screen.getByRole('combobox', { name: '차트 지점 선택' }) as HTMLSelectElement).selectedOptions[0]!.textContent ?? '';
  const activation = { on: 'click' as const, onActivate: () => {} };

  it('selects the active row when it is set at mount', async () => {
    mount({ pointActivation: activation, horizontal: { activeCategory: 'R3' } });
    await screen.findByRole('img');
    expect(picked()).toContain('R3');
  });

  it('selects the active row when the points arrive after the first render', async () => {
    const view = mount({ pointActivation: activation, horizontal: { activeCategory: 'R3' }, series: [] });
    view.update({ series: rows });
    await screen.findByRole('img');
    expect(picked()).toContain('R3');
  });
});

describe('category labels without rowPitch (#690i UX-4)', () => {
  const axisLabel = () => (plotOption().yAxis as unknown as { axisLabel: { fitNames: { all?: boolean } } }).axisLabel;
  it('thins labels out automatically; a row pitch keeps every label', async () => {
    const view = mount();
    await screen.findByRole('img');
    expect(axisLabel().fitNames.all).toBeUndefined();
    view.update({ horizontal: { rowPitch: 30 } });
    expect(axisLabel().fitNames.all).toBe(true);
  });

  it('reveals the active row again when rowPitch appears while a row is active', async () => {
    const view = mount({ horizontal: { revealActive: true, activeCategory: 'R3', onActiveCategoryChange: () => {} } });
    const plot = (await screen.findByRole('img')).parentElement!;
    Object.defineProperty(plot, 'clientHeight', { configurable: true, value: 40 });
    act(() => view.update({ horizontal: { rowPitch: 30 } }));
    expect(plot.scrollTop).toBe(GRID_TOP + 2 * 30);
  });
});

describe('horizontal options on a time axis (#690b)', () => {
  it('ignores them and warns once in development', async () => {
    window.history.replaceState(null, '', '/?v=1');
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
      <AnalysisChartFrame chartId="v" title="V" series={[{ id: 's', name: 'S', color: 'chart-blue', points: [['2026-09-01T00:00:00', 1]] }]} unit="s" orientation="horizontal" horizontal={{ rowPitch: 30, activeCategory: '2026-09-01T00:00:00' }} />
    </PlatformProvider></I18nProvider>);
    await screen.findByRole('img');
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('require a category x axis'));
    expect((plotProps!.option as unknown as { dataZoom: unknown[] }).dataZoom).toHaveLength(1);
  });
});

describe('gentle bar emphasis (#1141)', () => {
  it('forwards none for an arbitrary chart ID without changing active-row outlines or other series', async () => {
    const view = mount({ series: rows.map(s => ({ ...s, kind: 'bar' })), emphasisFocus: 'none', horizontal: { activeCategory: 'R2' } });
    await screen.findByRole('img');
    const gentle = plotOption().series.filter(s => !s.markArea) as (PlottedSeries & { emphasis: { focus: string } })[];
    expect(gentle.map(s => s.emphasis.focus)).toEqual(['none', 'none']);
    expect(bars('R2')).toEqual([expect.objectContaining({ itemStyle: expect.objectContaining({ borderWidth: 2 }) }), expect.objectContaining({ itemStyle: expect.objectContaining({ borderWidth: 2 }) })]);
    view.update({ emphasisFocus: 'series' });
    const normal = plotOption().series.filter(s => !s.markArea) as (PlottedSeries & { emphasis: { focus: string } })[];
    expect(normal.map(s => s.emphasis.focus)).toEqual(['series', 'series']);
    expect(gentle.map(({ emphasis: _emphasis, ...s }) => s)).toEqual(normal.map(({ emphasis: _emphasis, ...s }) => s));
  });

  it('dims no other series by default (#2342)', async () => {
    mount({ series: rows.map(s => ({ ...s, kind: 'bar' })) });
    await screen.findByRole('img');
    const real = plotOption().series.filter(s => !s.markArea) as (PlottedSeries & { emphasis: { focus: string } })[];
    expect(real.map(s => s.emphasis.focus)).toEqual(['none', 'none']);
  });
});


describe('compact chart chrome (#1141)', () => {
  it.each([
    ['comfortable', false, true], ['comfortable', true, false], ['compact', false, true], ['compact', true, false],
  ] as const)('%s workspace=%s preserves card=%s and accessible title', async (density, embedded, card) => {
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><PageDensityProvider value={density}><InWorkspacePanelProvider value={embedded}>
      <AnalysisChartFrame chartId="independent" title="Density chart" series={rows} xType="category" unit="s" />
    </InWorkspacePanelProvider></PageDensityProvider></PlatformProvider></I18nProvider>);
    const region = screen.getByRole('region', { name: 'Density chart' });
    await screen.findByRole('img');
    expect(region).toHaveClass(card ? 'border' : 'border-0');
    expect(region.querySelector('header')).toHaveClass(card ? 'px-4' : 'px-2', card ? 'pt-3' : 'pt-1');
    expect(screen.getByRole('heading', { name: 'Density chart' }).classList.contains('sr-only')).toBe(embedded);
  });
});

describe('board pane chrome (#1166)', () => {
  it.each(['comfortable', 'compact'] as const)('a %s pane draws the chart without its own border but keeps the visible title', async density => {
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><PageDensityProvider value={density}><EmbeddedPane>
      <AnalysisChartFrame chartId="in-pane" title="Pane chart" series={rows} xType="category" unit="s" />
    </EmbeddedPane></PageDensityProvider></PlatformProvider></I18nProvider>);
    const region = screen.getByRole('region', { name: 'Pane chart' });
    await screen.findByRole('img');
    expect(region).toHaveClass('border-0');
    expect(screen.getByRole('heading', { name: 'Pane chart' }).classList.contains('sr-only')).toBe(false);
  });
});
