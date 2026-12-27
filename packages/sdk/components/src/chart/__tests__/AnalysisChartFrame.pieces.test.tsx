import { frameOverrides } from '../__fixtures__/frameOverrides';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as echarts from 'echarts/core';
import { BarChart, CustomChart, LineChart } from 'echarts/charts';
import { BrushComponent, DataZoomComponent, GridComponent, ToolboxComponent, TooltipComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import { House } from 'lucide-react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { AnalysisChartFrame, type AnalysisChartFrameProps, type ChartSeries } from '../AnalysisChartFrame';
import { focusChartPlot } from '../../index';
import type { EChartProps } from '../EChart';
import { downloadChartCsv } from '../analysisChartCsv';
import { groupId, spaceId } from '@ap/contracts';
import { PanelPreviewContext } from '../../workspace/panelPreview';
import { DeclaredQueryPanelContext } from '../../workspace/panelContext';
import { rowPitchChartHeight } from '../analysisChartGeometry';
import { itemAt } from '../../itemAt';
vi.mock('../analysisChartCsv', () => ({ downloadChartCsv: vi.fn() }));

let plot: EChartProps;
vi.mock('../EChartImpl', () => ({ default: (props: EChartProps) => { plot = props; return <div role="img" aria-label={props.ariaLabel} />; } }));
const series: ChartSeries[] = [
  { id: 'one', name: 'One', color: 'chart-blue', kind: 'bar', points: [['Row B | B1', 2], ['Row A | A1', 4]] },
  { id: 'two', name: 'Two', color: 'chart-series-3', kind: 'bar', points: [['Row B | B1', 3], ['Row A | A1', 5]] },
];
const registry = createRegistry({
  spaces: [testSpace()], groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{ id: 'home', group: groupId('overview'), primary: true, label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' }, path: '/', icon: House, permission: 'platform:view', requiresScope: false, context: noContext, pageType: 'analysis', query: { mode: 'live' as const }, features: { export: true, savedView: false, annotate: false, compare: true }, pageKeys: [] }],
});
const session = testSession(['platform:view']);
const adapter = testAdapter({ session: () => session });
function frame(props: Partial<AnalysisChartFrameProps> = {}) {
  return <I18nProvider><PlatformProvider adapter={adapter} registry={registry}><AnalysisChartFrame chartId="pieces" title="Pieces" series={series} xType="category" unit="s" {...frameOverrides(props)} /></PlatformProvider></I18nProvider>;
}
async function mount(props: Partial<AnalysisChartFrameProps> = {}) {
  window.history.replaceState(null, '', '/?v=1');
  const view = render(frame(props));
  await screen.findByRole('img');
  return view;
}
function pointEvent(name: string) {
  act(() => plot.onEvents?.[name]?.({ seriesId: 'one', name: 'Row B | B1', value: 2, dataIndex: 0 }, {} as never));
}
function installPointLayout(indexOfRawIndex = (index: number) => index) {
  const image = screen.getByRole('img');
  const bounds = vi.spyOn(image, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 30, 300, 200));
  act(() => plot.onReady?.({
    getWidth: () => 300, getDom: () => image, dispatchAction: vi.fn(),
    getModel: () => ({ getSeries: () => [{
      id: 'one', getData: () => ({
        indexOfRawIndex,
        getItemLayout: (index: number) => ({ x: 40, y: 80 + index * 40, width: 20, height: -30 }),
      }),
    }] }),
  } as unknown as Parameters<NonNullable<EChartProps['onReady']>>[0]));
  return bounds;
}
afterEach(() => { cleanup(); });

// #3499: the axis tooltip is one header line, then a marker dot and a bold value per series row.
const plain = (html: string) => html.replace(/<span[^>]*><\/span>/g, '').replace(/<\/?strong>/g, '');

describe('AnalysisChartFrame SDK pieces (#541)', () => {
  it('selects and activates a consumer series with the former overlay ID', async () => {
    const onSelect = vi.fn();
    const onActivate = vi.fn();
    const id = '__overlay';
    await mount({
      series: [{ ...itemAt(series, 0), id }],
      pointActions: [{ id: 'inspect', label: 'Inspect', onSelect }],
      pointActivation: { on: 'dblclick', onActivate },
    });
    const point = { x: 'Row B | B1', seriesId: id, value: 2 };
    const overlay = (plot.option.series as { id: string; markArea?: unknown }[]).find(s => s.markArea)!;
    act(() => plot.onEvents?.contextmenu?.({ seriesId: overlay.id, dataIndex: 0 }, {} as never));
    expect(screen.queryByRole('menuitem', { name: 'Inspect' })).toBeNull();
    act(() => plot.onEvents?.dblclick?.({ seriesId: overlay.id, dataIndex: 0 }, {} as never));
    expect(onActivate).not.toHaveBeenCalled();
    act(() => plot.onEvents?.contextmenu?.({ seriesId: id, dataIndex: 0 }, {} as never));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Inspect' }));
    act(() => plot.onEvents?.dblclick?.({ seriesId: id, dataIndex: 0 }, {} as never));
    expect(onSelect).toHaveBeenCalledWith(point);
    expect(onActivate).toHaveBeenCalledWith(point);
  });
  it('activates a double-clicked point with its category, series and value without navigation', async () => {
    const onActivate = vi.fn();
    await mount({ pointActivation: { on: 'click', onActivate } });
    pointEvent('click');
    expect(onActivate).not.toHaveBeenCalled();
    pointEvent('dblclick');
    expect(onActivate).toHaveBeenCalledWith({ x: 'Row B | B1', seriesId: 'one', value: 2 });
    expect(window.location.search).toBe('?v=1');
  });
  it('activates only on the native double-click in double-click mode', async () => {
    const onActivate = vi.fn(); const onPointClick = vi.fn();
    await mount({ pointActivation: { on: 'dblclick', onActivate }, onPointClick });
    pointEvent('click'); pointEvent('click'); pointEvent('dblclick');
    expect(onActivate).toHaveBeenCalledTimes(1);
    expect(onPointClick).not.toHaveBeenCalled();
  });
  it('never runs the click path before a slow native double-click activation', async () => {
    const onActivate = vi.fn(); const onPointClick = vi.fn();
    await mount({ pointActivation: { on: 'dblclick', onActivate }, onPointClick });
    pointEvent('click');
    await new Promise(resolve => setTimeout(resolve, 400));
    pointEvent('click'); pointEvent('dblclick');
    expect(onActivate).toHaveBeenCalledExactlyOnceWith({ x: 'Row B | B1', seriesId: 'one', value: 2 });
    expect(onPointClick).not.toHaveBeenCalled();
  });
  it('only selects on a single click when opting into double click', async () => {
    const onPointClick = vi.fn();
    await mount({ pointActivation: { on: 'dblclick', onActivate: vi.fn() }, onPointClick });
    pointEvent('click');
    expect(onPointClick).not.toHaveBeenCalled();
  });
  it('uses double-click for the legacy onPointClick callback', async () => {
    const onPointClick = vi.fn(); await mount({ onPointClick }); pointEvent('click');
    expect(onPointClick).not.toHaveBeenCalled();
    pointEvent('dblclick');
    expect(onPointClick).toHaveBeenCalledWith('Row B | B1', 'one');
  });
  it.each(['contextmenu', 'Shift+F10', 'ContextMenu', 'toolbar'])('runs an action through %s', async method => {
    const onSelect = vi.fn(); await mount({ pointActions: [{ id: 'inspect', label: 'Inspect', onSelect }] });
    if (method === 'contextmenu') pointEvent('contextmenu');
    else if (method === 'toolbar') act(() => { screen.getByRole('button', { name: '지점 동작' }).dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 })); });
    else fireEvent.keyDown(screen.getByRole('group', { name: '차트 지점' }), { key: method === 'Shift+F10' ? 'F10' : 'ContextMenu', shiftKey: method === 'Shift+F10' });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Inspect' }));
    expect(onSelect).toHaveBeenCalledWith({ x: 'Row B | B1', seriesId: 'one', value: 2 });
  });
  it('offers a keyboard point picker and explicit activation button', async () => {
    const onActivate = vi.fn(); await mount({ pointActivation: { on: 'dblclick', onActivate } });
    const picker = screen.getByRole('combobox', { name: '차트 지점 선택' });
    fireEvent.change(picker, { target: { value: JSON.stringify(['two', 'Row A | A1']) } });
    fireEvent.click(screen.getByRole('button', { name: '선택 지점 실행' }));
    expect(onActivate).toHaveBeenCalledWith({ x: 'Row A | A1', seriesId: 'two', value: 5 });
  });
  it.each(['pointer', 'ContextMenu', 'Shift+F10', 'line via ContextMenu'])('anchors the point menu for %s and returns focus to the chart', async method => {
    const line = method === 'line via ContextMenu';
    const seriesForMenu = line ? [{ ...itemAt(series, 0), kind: 'line' as const }] : series;
    await mount({ series: seriesForMenu, pointActions: [{ id: 'inspect', label: 'Inspect', onSelect: vi.fn() }] });
    const surface = screen.getByRole('group', { name: '차트 지점' });
    const image = screen.getByRole('img');
    const bounds = vi.spyOn(image, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 30, 300, 200));
    act(() => plot.onReady?.({
      getWidth: () => 300, getDom: () => image, dispatchAction: vi.fn(),
      getModel: () => ({ getSeries: () => [{
        id: 'one', getData: () => ({
          indexOfRawIndex: () => 0,
          getItemLayout: () => line ? undefined : { x: 40, y: 80, width: 20, height: -30 },
          getLayout: () => line ? new Float32Array([40, 50, 60, 70]) : undefined,
        }),
      }] }),
    } as unknown as Parameters<NonNullable<EChartProps['onReady']>>[0]));
    surface.focus();
    if (method === 'pointer') {
      const event = new MouseEvent('contextmenu', { clientX: 123, clientY: 234, cancelable: true });
      act(() => plot.onEvents?.contextmenu?.({ seriesId: 'one', dataIndex: 0, event: { event } }, {} as never));
      expect(event.defaultPrevented).toBe(true);
    } else {
      const shift = method === 'Shift+F10';
      fireEvent.keyDown(surface, { key: shift ? 'F10' : 'ContextMenu', shiftKey: shift });
    }
    const menu = await screen.findByRole('menu');
    const anchor = document.getElementById(menu.getAttribute('aria-labelledby')!)!;
    expect(anchor).toHaveClass('fixed');
    expect(getComputedStyle(anchor).getPropertyValue('--point-menu-left')).toBe(method === 'pointer' ? '123px' : '60px');
    expect(getComputedStyle(anchor).getPropertyValue('--point-menu-top')).toBe(method === 'pointer' ? '234px' : '80px');
    fireEvent.keyDown(menu, { key: 'Escape' });
    await waitFor(() => expect(surface).toHaveFocus());
    bounds.mockRestore();
  });
  it.each(['removed', 'hidden', 'actions withdrawn'] as const)('closes a point menu when its opening row is %s', async update => {
    const rows: ChartSeries = { ...itemAt(series, 0), points: [['A', 1], ['B', 2]] };
    const onSelect = vi.fn();
    const inspect = [{ id: 'inspect', label: 'Inspect', onSelect }];
    const props = {
      orientation: 'horizontal' as const, horizontal: { hideEmptyCategories: true },
      series: [rows], pointActions: inspect,
    };
    const view = await mount(props);
    const picker = screen.getByRole('combobox', { name: '차트 지점 선택' });
    const surface = screen.getByRole('group', { name: '차트 지점' });
    surface.focus();
    act(() => plot.onEvents?.contextmenu?.({
      seriesId: rows.id, dataIndex: 1, event: { event: new MouseEvent('contextmenu', { clientX: 45, clientY: 60 }) },
    }, {} as never));
    await screen.findByRole('menuitem', { name: 'Inspect' });

    if (update === 'actions withdrawn') {
      fireEvent.change(picker, { target: { value: JSON.stringify([rows.id, 'A']) } });
    }
    const nextRows: ChartSeries = { ...rows, points: update === 'removed' ? [['A', 1]] : [['A', 1], ['B', null]] };
    view.rerender(frame(update === 'actions withdrawn'
      ? { ...props, pointActions: point => point.x === 'A' ? inspect : [] }
      : { ...props, series: [nextRows] }));
    expect(screen.queryByRole('menuitem', { name: 'Inspect' })).toBeNull();
    expect(onSelect).not.toHaveBeenCalled();
    await waitFor(() => expect(surface).toHaveFocus());
  });

  it.each(['keyboard', 'toolbar'] as const)('keeps the %s menu bound to its opening point when the picker changes', async opener => {
    const onSelect = vi.fn();
    await mount({ pointActions: [{ id: 'inspect', label: 'Inspect', onSelect }] });
    const picker = screen.getByRole('combobox', { name: '차트 지점 선택' });
    fireEvent.change(picker, { target: { value: JSON.stringify(['one', 'Row A | A1']) } });
    if (opener === 'keyboard') {
      fireEvent.keyDown(screen.getByRole('group', { name: '차트 지점' }), { key: 'ContextMenu' });
    } else {
      fireEvent.keyDown(screen.getByRole('button', { name: '지점 동작' }), { key: 'Enter' });
    }
    const item = await screen.findByRole('menuitem', { name: 'Inspect' });
    fireEvent.change(picker, { target: { value: JSON.stringify(['one', 'Row B | B1']) } });
    fireEvent.click(item);
    expect(onSelect).toHaveBeenCalledExactlyOnceWith({ x: 'Row A | A1', seriesId: 'one', value: 4 });
  });

  it.each(['keyboard resize', 'keyboard data refresh', 'pointer resize'] as const)('updates the point menu for %s and returns focus when dismissed', async change => {
    const pointActions = [{ id: 'inspect', label: 'Inspect', onSelect: vi.fn() }];
    const view = await mount({ pointActions });
    const surface = screen.getByRole('group', { name: '차트 지점' });
    let markVisible = true;
    const bounds = installPointLayout(index => markVisible ? index : -1);
    const picker = screen.getByRole('combobox', { name: '차트 지점 선택' });
    fireEvent.change(picker, { target: { value: JSON.stringify(['one', 'Row B | B1']) } });
    surface.focus();
    if (change === 'pointer resize') {
      act(() => plot.onEvents?.contextmenu?.({
        seriesId: 'one', dataIndex: 0, event: { event: new MouseEvent('contextmenu', { clientX: 65, clientY: 90 }) },
      }, {} as never));
    } else {
      fireEvent.keyDown(surface, { key: 'ContextMenu' });
    }
    const menu = await screen.findByRole('menu');
    const anchor = document.getElementById(menu.getAttribute('aria-labelledby')!)!;
    if (change === 'keyboard data refresh') {
      const reordered = series.map(item => ({ ...item, points: [...item.points].reverse() }));
      view.rerender(frame({ series: reordered, pointActions }));
      await waitFor(() => expect(anchor.style.getPropertyValue('--point-menu-top')).toBe('120px'));
      markVisible = false;
    } else {
      bounds.mockReturnValue(new DOMRect(60, 50, 340, 200));
      act(() => plot.onResize?.(340));
      if (change === 'keyboard resize') {
        await waitFor(() => expect(anchor.style.getPropertyValue('--point-menu-left')).toBe('100px'));
        markVisible = false;
      }
    }
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    await waitFor(() => expect(surface).toHaveFocus());
  });

  it.each(['pointer', 'keyboard'] as const)('opens a compact %s menu without opening panel tools', async opener => {
    const user = userEvent.setup();
    await mount({ chrome: 'standard', pointActions: [{ id: 'inspect', label: 'Inspect', onSelect: vi.fn() }] });
    const more = screen.getByRole('button', { name: / 더보기$/ });
    const surface = screen.getByRole('group', { name: '차트 지점' });
    surface.focus();
    if (opener === 'keyboard') {
      installPointLayout();
      await user.keyboard('{ContextMenu}');
    } else {
      act(() => plot.onEvents?.contextmenu?.({
        seriesId: 'one', dataIndex: 0, event: { event: new MouseEvent('contextmenu', { clientX: 45, clientY: 60 }) },
      }, {} as never));
    }
    expect(await screen.findByRole('menuitem', { name: 'Inspect' })).toBeVisible();
    expect(more).toHaveAttribute('aria-expanded', 'false');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(surface).toHaveFocus());

    await user.click(more);
    const tools = screen.getByRole('dialog', { name: / 더보기 메뉴$/ });
    const trigger = within(tools).getByRole('button', { name: '지점 동작' });
    await user.click(trigger);
    expect(await screen.findByRole('menuitem', { name: 'Inspect' })).toBeVisible();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it('shows only the hovered segment with its group, colour key and formatted value', async () => {
    const grouped = new Map([['Row B | B1', { group: '<Row B>', label: 'B1' }]]);
    await mount({
      orientation: 'horizontal', stacked: true, horizontal: { rowGroups: { header: 'Group', byCategory: grouped } },
      tooltipMode: 'item', valueFormat: value => `[${value}]`,
      series: [itemAt(series, 0), { ...itemAt(series, 1), points: [['Row B | B1', 3], ['Row A | A1', null]] }],
    });
    const tooltip = plot.option.tooltip as {
      trigger: string; formatter: (point: { seriesId: string; dataIndex: number; marker: string }) => string;
    };
    expect(tooltip.trigger).toBe('item');
    const marker = '<span style="background-color:#123456"></span>';
    expect(tooltip.formatter({ seriesId: 'two', dataIndex: 0, marker })).toBe(`Group: &lt;Row B&gt; · B1 · ${marker}Two: [3] s`);
    expect(tooltip.formatter({ seriesId: 'two', dataIndex: 1, marker })).toBe('');
  });

  it('uses the item tooltip text for keyboard point navigation', async () => {
    await mount({
      orientation: 'horizontal', horizontal: { rowGroups: { header: 'Group', byCategory: new Map([['Row B | B1', { group: 'Row B', label: 'B1' }]]) } },
      tooltipMode: 'item', valueFormat: value => `[${value}]`, pointActions: [{ id: 'inspect', label: 'Inspect', onSelect: vi.fn() }],
    });
    const picker = screen.getByRole('combobox', { name: '차트 지점 선택' });
    fireEvent.change(picker, { target: { value: JSON.stringify(['two', 'Row B | B1']) } });
    expect((picker as HTMLSelectElement).selectedOptions[0]).toHaveTextContent('Group: Row B · B1 · Two: [3] s');
    fireEvent.click(screen.getByRole('button', { name: '이 지점만 선택' }));
    expect(screen.getByText('Group: Row B · B1 · Two: [3] s', { selector: '[aria-live="polite"]' })).toBeVisible();
  });
  it('reads live item tooltip headers from a declared panel, and hands the plot a renamed header for the group labels', async () => {
    const grouped = new Map([['Row B | B1', { group: 'Row B', label: 'B1' }]]);
    const pointActions = [{ id: 'inspect', label: 'Inspect', onSelect: vi.fn() }];
    const declared = (header: string) => <DeclaredQueryPanelContext.Provider value={{ trust: null, lang: 'ko' }}>
      {frame({ orientation: 'horizontal', horizontal: { rowGroups: { header, byCategory: grouped } }, tooltipMode: 'item', pointActions })}
    </DeclaredQueryPanelContext.Provider>;
    window.history.replaceState(null, '', '/?v=1');
    const view = render(declared('Group'));
    await screen.findByRole('img');
    const installed = plot.option;
    const { formatter } = installed.tooltip as { formatter: (point: { seriesId: string; dataIndex: number }) => string };
    const hovered = { seriesId: 'one', dataIndex: 0 };
    expect(formatter(hovered)).toBe('Group: Row B · B1 · One: 2 s');

    view.rerender(declared('Equipment'));
    // The tooltip reads the header live; the group label data carries it, so a rename is a new drawing (#3470).
    expect(plot.option).not.toBe(installed);
    const labels = (plot.option as { series: { id?: string; data: { header: string }[] }[] }).series.find(s => s.id === '__rowGroups')!.data;
    expect([...new Set(labels.map(label => label.header))]).toEqual(['Equipment']);
    const picker = screen.getByRole<HTMLSelectElement>('combobox', { name: '차트 지점 선택' });
    expect(picker.selectedOptions[0]).toHaveTextContent('Equipment: Row B · B1 · One: 2 s');
    expect(formatter(hovered)).toBe(picker.selectedOptions[0]?.textContent);
  });

  it.each(['axis', 'item'] as const)('announces the percent stack in %s tooltip mode and keeps measured zero', async tooltipMode => {
    await mount({
      tooltipMode, stackMode: 'percent', reaggregation: 'sum',
      pointActions: [{ id: 'inspect', label: 'Inspect', onSelect: vi.fn() }],
      series: [
        { ...itemAt(series, 0), points: [['Share', 2], ['Zero', 0]] },
        { ...itemAt(series, 1), points: [['Share', 3], ['Zero', 0]] },
      ],
    });
    const picker = screen.getByRole<HTMLSelectElement>('combobox', { name: '차트 지점 선택' });
    const choose = screen.getByRole('button', { name: '이 지점만 선택' });
    const shareText = tooltipMode === 'item' ? 'Share · One: 40 %' : 'Share · One · 2 s';
    expect(picker.selectedOptions[0]).toHaveTextContent(shareText);
    fireEvent.click(choose);
    expect(screen.getByText(shareText, { selector: '[aria-live="polite"]' })).toBeVisible();

    fireEvent.change(picker, { target: { value: JSON.stringify(['one', 'Zero']) } });
    expect(picker.selectedOptions[0]).toHaveTextContent('Zero · One · 0 s');
    fireEvent.click(choose);
    expect(screen.getByText('Zero · One · 0 s', { selector: '[aria-live="polite"]' })).toBeVisible();
  });

  it('disables activation and actions during brush with a visible reason', async () => {
    const onActivate = vi.fn(); const onSelect = vi.fn();
    await mount({ pointActivation: { on: 'click', onActivate }, pointActions: [{ id: 'inspect', label: 'Inspect', onSelect }] });
    fireEvent.click(screen.getByRole('button', { name: '구간 선택' }));
    pointEvent('click'); pointEvent('dblclick'); pointEvent('contextmenu');
    fireEvent.keyDown(screen.getByRole('group', { name: '차트 지점' }), { key: 'F10', shiftKey: true });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(onActivate).not.toHaveBeenCalled(); expect(onSelect).not.toHaveBeenCalled();
    expect(screen.getByText('구간 선택 중에는 지점 실행과 동작을 사용할 수 없습니다.')).toBeTruthy();
    expect((screen.getByRole('button', { name: '지점 동작' }) as HTMLButtonElement).disabled).toBe(true);
  });
  it('renders horizontal category rows in supplied order with stacked segments and table rows', async () => {
    await mount({ orientation: 'horizontal', stacked: true });
    const option = plot.option as any;
    expect(option.yAxis).toMatchObject({ type: 'category', inverse: true, data: ['Row B | B1', 'Row A | A1'] });
    expect(option.xAxis.type).toBe('value');
    expect(option.series.slice(0, 2)).toMatchObject([{ type: 'bar', stack: 'total', data: [2, 4] }, { type: 'bar', stack: 'total', data: [3, 5] }]);
    fireEvent.click(await screen.findByRole('button', { name: '표로 보기' }));
    expect(screen.getAllByRole('row').slice(1).map(row => row.textContent)).toEqual(['Row B | B123', 'Row A | A145']);
  });
  it('shares horizontal plotted categories and first values with the picker, callbacks, table and export', async () => {
    const onActivate = vi.fn(); const onSelect = vi.fn();
    await mount({ orientation: 'horizontal', visibleSeriesIds: ['two'], series: [
      { ...itemAt(series, 0), points: [['A', 1], ['A', 8]] },
      { ...itemAt(series, 1), points: [['A', 2], ['A', 99], ['B', 77]] },
    ], pointActivation: { on: 'click', onActivate }, pointActions: [{ id: 'inspect', label: 'Inspect', onSelect }] });
    const picker = screen.getByRole('combobox', { name: '차트 지점 선택' });
    expect(Array.from(picker.querySelectorAll('option')).map(option => option.textContent)).toEqual(['A · Two · 2 s']);
    expect((plot.option as any).yAxis.data).toEqual(['A']);
    expect((plot.option as any).series[0]).toMatchObject({ id: 'two', data: [2] });
    fireEvent.click(screen.getByRole('button', { name: '선택 지점 실행' }));
    act(() => plot.onEvents?.dblclick?.({ seriesId: 'two', dataIndex: 0 }, {} as never));
    expect(onActivate.mock.calls).toEqual([[{ x: 'A', seriesId: 'two', value: 2 }], [{ x: 'A', seriesId: 'two', value: 2 }]]);
    act(() => plot.onEvents?.contextmenu?.({ seriesId: 'two', name: 'B', value: 77 }, {} as never));
    expect(screen.queryByRole('menu')).toBeNull();
    act(() => plot.onEvents?.contextmenu?.({ seriesId: 'two', dataIndex: 0 }, {} as never));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Inspect' }));
    expect(onSelect).toHaveBeenCalledWith({ x: 'A', seriesId: 'two', value: 2 });
    fireEvent.click(screen.getByRole('button', { name: '내보내기' }));
    fireEvent.click(screen.getByRole('button', { name: '내보내기 CSV' }));
    expect(downloadChartCsv).toHaveBeenLastCalledWith(expect.objectContaining({ chartId: 'pieces' }), ['x', 'Two (s)'], [['A', 2]]);
    fireEvent.click(await screen.findByRole('button', { name: '표로 보기' }));
    expect(screen.getAllByRole('row').slice(1).map(row => row.textContent)).toEqual(['A2']);
  });
  it('brushes a category range on the vertical axis in horizontal mode', async () => {
    await mount({ orientation: 'horizontal' });
    expect((plot.option as any).brush).toMatchObject({ yAxisIndex: 0, brushType: 'lineY' });
    fireEvent.click(screen.getByRole('button', { name: '구간 선택' }));
    act(() => plot.onEvents?.brushEnd?.({ areas: [{ coordRange: [0, 1] }] }, { dispatchAction: vi.fn() } as never));
    expect(screen.getByText(/Row B \| B1 – Row A \| A1/)).toBeTruthy();
  });
  it('renders controlled visibility from props and only requests changes', async () => {
    const onVisibleSeriesChange = vi.fn(); const view = await mount({ visibleSeriesIds: ['one'], onVisibleSeriesChange });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Two' }));
    expect(onVisibleSeriesChange).toHaveBeenCalledWith(['one', 'two']);
    expect((screen.getByRole('checkbox', { name: 'Two' }) as HTMLInputElement).checked).toBe(false);
    view.rerender(frame({ visibleSeriesIds: ['two'], onVisibleSeriesChange }));
    await waitFor(() => expect((plot.option as any).series[0].id).toBe('two'));
  });
  it('keeps the reference-line host ID when a legend toggle hides the series holding its base ID (#2718)', async () => {
    const held: ChartSeries[] = [{ ...series[0]!, id: '__overlay', name: 'Held' }, series[1]!];
    await mount({ series: held, markLines: [{ y: 3, label: 'Target' }] });
    const host = () => (plot.option.series as { id?: string; markLine?: unknown }[]).find(s => s.markLine)?.id;
    expect(host()).toBe('__overlay~1');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Held' }));
    expect(host()).toBe('__overlay~1');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Held' }));
    expect(host()).toBe('__overlay~1');
  });
  it('keeps uncontrolled legend toggles and distinguishes all-off from empty data', async () => {
    await mount();
    fireEvent.click(screen.getByRole('checkbox', { name: 'One' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Two' }));
    expect(screen.getByText('표시할 시리즈를 모두 껐습니다')).toBeTruthy();
    fireEvent.click(screen.getByRole('checkbox', { name: 'One' }));
    expect(screen.queryByText('표시할 시리즈를 모두 껐습니다')).toBeNull();
  });
  it('does not activate points while brushing and leaves no delayed work after unmount', async () => {
    const onActivate = vi.fn(); const onPointClick = vi.fn();
    const settle = () => act(() => new Promise<void>(resolve => { setTimeout(resolve, 50); }));
    const view = await mount({ pointActivation: { on: 'click', onActivate }, onPointClick });
    pointEvent('dblclick');
    expect(onActivate).toHaveBeenCalledTimes(1); expect(onPointClick).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '구간 선택' }));
    pointEvent('click'); pointEvent('dblclick');
    await settle();
    expect(onActivate).toHaveBeenCalledTimes(1); expect(onPointClick).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '구간 선택' }));
    pointEvent('dblclick'); view.unmount();
    await settle();
    expect(onActivate).toHaveBeenCalledTimes(2); expect(onPointClick).not.toHaveBeenCalled();
  });
  it('keeps disabled consumer actions unavailable', async () => {
    const onSelect = vi.fn(); await mount({ pointActions: [{ id: 'inspect', label: 'Inspect', onSelect, disabled: true }] });
    pointEvent('contextmenu');
    const item = await screen.findByRole('menuitem', { name: 'Inspect' });
    expect(item.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(item); expect(onSelect).not.toHaveBeenCalled();
  });
  it('uses the controlled all-off state without treating empty data as hidden series', async () => {
    const view = await mount({ visibleSeriesIds: [] });
    expect(screen.getByText('표시할 시리즈를 모두 껐습니다')).toBeTruthy();
    view.rerender(frame({ series: [] }));
    expect(screen.queryByText('표시할 시리즈를 모두 껐습니다')).toBeNull();
  });
  it('puts 모두 보이기 on the status sentence line as a secondary button with an Eye icon', async () => {
    await mount({ visibleSeriesIds: [] });
    const button = screen.getByRole('button', { name: '모두 보이기' });
    const status = screen.getByText('표시할 시리즈를 모두 껐습니다');
    expect(button.parentElement).toBe(status.parentElement);
    expect(button.querySelector('.lucide-eye')).not.toBeNull();
    expect(button.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
  });
  it('shows every series again from the all-off state: controlled requests allSeries ids', async () => {
    const onVisibleSeriesChange = vi.fn();
    await mount({ visibleSeriesIds: [], onVisibleSeriesChange });
    fireEvent.click(screen.getByRole('button', { name: '모두 보이기' }));
    expect(onVisibleSeriesChange).toHaveBeenCalledWith(['one', 'two']);
    expect(screen.getByText('표시할 시리즈를 모두 껐습니다')).toBeTruthy();
  });
  it('shows every series again from the all-off state: uncontrolled clears hidden and notifies', async () => {
    const onVisibleSeriesChange = vi.fn();
    await mount({ onVisibleSeriesChange });
    fireEvent.click(screen.getByRole('checkbox', { name: 'One' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Two' }));
    onVisibleSeriesChange.mockClear();
    fireEvent.click(screen.getByRole('button', { name: '모두 보이기' }));
    expect(onVisibleSeriesChange).toHaveBeenCalledWith(['one', 'two']);
    expect(screen.queryByText('표시할 시리즈를 모두 껐습니다')).toBeNull();
    expect(screen.queryByRole('button', { name: '모두 보이기' })).toBeNull();
  });
  it.each(['{Enter}', ' '])('moves focus to the plot when keyboard activation of 모두 보이기 removes it (%j)', async key => {
    const user = userEvent.setup();
    await mount({ pointActivation: { on: 'click', onActivate: vi.fn() } });
    await user.click(screen.getByRole('checkbox', { name: 'One' }));
    await user.click(screen.getByRole('checkbox', { name: 'Two' }));
    screen.getByRole('button', { name: '모두 보이기' }).focus();
    await user.keyboard(key);
    expect(screen.queryByRole('button', { name: '모두 보이기' })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('group', { name: '차트 지점' }));
  });
  it.each([
    ['drawn', {}, '차트 지점'],
    ['empty', { series: [{ ...itemAt(series, 0), points: [['Row A | A1', null]] }], allEmptyLabel: '값 없음' }, '값 없음'],
  ] as const)('focusChartPlot focuses the %s plot of the chart inside an element', async (state, props, name) => {
    window.history.replaceState(null, '', '/?v=1');
    const { container } = render(frame({ pointActivation: { on: 'click', onActivate: vi.fn() }, ...props } as Partial<AnalysisChartFrameProps>));
    if (state === 'drawn') await screen.findByRole('img');
    expect(focusChartPlot(container)).toBe(true);
    expect(screen.getByRole('group', { name })).toHaveFocus();
  });
  it('focusChartPlot answers false and keeps the focus where no chart is', async () => {
    await mount();
    const outside = document.body.appendChild(document.createElement('button'));
    outside.focus();
    expect(focusChartPlot(outside)).toBe(false);
    expect(outside).toHaveFocus();
    outside.remove();
  });
  it('does not move focus when it left 모두 보이기 before the button was removed', async () => {
    const user = userEvent.setup();
    const view = await mount({ visibleSeriesIds: [], onVisibleSeriesChange: vi.fn() });
    const outside = document.createElement('button');
    document.body.appendChild(outside);
    screen.getByRole('button', { name: '모두 보이기' }).focus();
    await user.keyboard('{Enter}');
    act(() => outside.focus());
    view.rerender(frame({ visibleSeriesIds: ['one'], onVisibleSeriesChange: vi.fn() }));
    expect(outside).toHaveFocus();
    outside.remove();
  });
  it('includes the compare series in show-all only while compare is on', async () => {
    const onVisibleSeriesChange = vi.fn();
    await mount({ compareSeries: [{ ...itemAt(series, 1), id: 'previous', name: 'Previous' }], visibleSeriesIds: [], onVisibleSeriesChange });
    fireEvent.click(screen.getByRole('button', { name: '모두 보이기' }));
    expect(onVisibleSeriesChange).toHaveBeenLastCalledWith(['one', 'two']);
    fireEvent.click(screen.getByRole('button', { name: '비교' }));
    fireEvent.click(screen.getByRole('button', { name: '모두 보이기' }));
    expect(onVisibleSeriesChange).toHaveBeenLastCalledWith(['one', 'two', 'previous']);
  });
  it('preserves wall-clock point identity and value on time axes', async () => {
    const onActivate = vi.fn(); const onPointClick = vi.fn();
    await mount({ xType: 'time', series: [{ ...itemAt(series, 0), points: [['2026-10-21T10:20:00', 7]] }], pointActivation: { on: 'click', onActivate }, onPointClick });
    act(() => plot.onEvents?.dblclick?.({ seriesId: 'one', dataIndex: 0 }, {} as never));
    expect(onActivate).toHaveBeenCalledWith({ x: '2026-10-21T10:20:00', seriesId: 'one', value: 7 });
    expect(onPointClick).not.toHaveBeenCalled();
  });

  it('keeps horizontal export and trust aligned with the table projection', async () => {
    vi.mocked(downloadChartCsv).mockClear();
    await mount({ orientation: 'horizontal', visibleSeriesIds: ['two'], trust: { source: 'Test source', updated: 'Test updated', coverage: 'Test coverage' } });
    fireEvent.click(screen.getByRole('button', { name: '내보내기' }));
    fireEvent.click(screen.getByRole('button', { name: '내보내기 CSV' }));
    expect(downloadChartCsv).toHaveBeenCalledWith(expect.objectContaining({ chartId: 'pieces' }), ['x', 'Two (s)'], [['Row B | B1', 3], ['Row A | A1', 5]]);
    fireEvent.click(screen.getByRole('button', { name: /^데이터 신뢰/ }));
    expect(screen.getByText(/Test source/)).toBeTruthy();
    expect(screen.getByText(/Test coverage/)).toBeTruthy();
  });
  it('hides empty plot rows, compacts groups and row pitch, and skips them in the keyboard picker', async () => {
    const onActiveCategoryChange = vi.fn();
    const grouped = new Map([['first', { group: 'A' }], ['empty', { group: 'B' }], ['zero', { group: 'A' }]]);
    await mount({
      orientation: 'horizontal', visibleSeriesIds: ['one'],
      pointActions: [{ id: 'inspect', label: 'Inspect', onSelect: vi.fn() }],
      series: [
        { ...itemAt(series, 0), unit: 's', points: [['first', 2], ['empty', null], ['zero', 0]] },
        { ...itemAt(series, 1), unit: 's', points: [['empty', 9]] },
      ],
      horizontal: { hideEmptyCategories: true, activeCategory: 'empty', onActiveCategoryChange, rowGroups: { header: 'Group', byCategory: grouped }, rowPitch: 30 },
    });
    const option = plot.option as { yAxis: { data: string[]; axisLabel: { fitNames: { names: string[] } } }; series: { id: string; data: unknown[] }[] };
    expect(option.yAxis.data).toEqual(['first', 'zero']);
    expect(option.yAxis.axisLabel.fitNames.names[0]).toBe('first');
    expect((option.series.find(s => s.id === '__rowGroups')?.data as { value: number[] }[]).map(datum => datum.value)).toEqual([[0, 1]]);
    expect(plot.height).toBe(rowPitchChartHeight(2, 30));
    const options = within(screen.getByRole('combobox', { name: '차트 지점 선택' })).getAllByRole('option');
    expect(options.map(option => (option as HTMLOptionElement).value)).toEqual(['["one","first"]', '["one","zero"]']);
    expect(onActiveCategoryChange).not.toHaveBeenCalled();
    expect(screen.getByText('값 없는 줄 1개 숨김')).toHaveAttribute('role', 'status');
  });

  it('keeps hidden rows in the table and CSV and diagnoses the empty-label conflict', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      vi.mocked(downloadChartCsv).mockClear();
      await mount({
        orientation: 'horizontal',
        series: [{ ...itemAt(series, 0), unit: 's', points: [['first', 2], ['empty', null]] }],
        horizontal: { hideEmptyCategories: true, emptyCategoryLabel: 'No value', categoryValueMarks: { label: 'Target', byCategory: new Map([['empty', 7]]) } },
      });
      fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
      const row = within(screen.getByRole('table')).getByRole('row', { name: /empty/ });
      expect(within(row).getAllByRole('cell').map(cell => cell.textContent)).toEqual(['empty', '미측정', '7']);
      fireEvent.click(screen.getByRole('button', { name: '내보내기' }));
      fireEvent.click(screen.getByRole('button', { name: '내보내기 CSV' }));
      expect(downloadChartCsv).toHaveBeenCalledWith(expect.objectContaining({ chartId: 'pieces' }), ['x', 'One (s)', 'Target (s)'], [['first', 2, ''], ['empty', '', 7]]);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('hideEmptyCategories takes precedence over emptyCategoryLabel'));
    } finally {
      warn.mockRestore();
    }
  });

  function mountRowLabels() {
    const labels = new Map([['first', '2 · 50%'], ['empty', 'Unmeasured'], ['folded', 'Folded']]);
    return mount({
      orientation: 'horizontal', reaggregation: 'sum',
      series: [{ ...itemAt(series, 0), points: [['first', 2], ['empty', null], ['no label', 1], ['folded', 1]] }],
      categoryTopN: { count: 3, sortBy: 'original' },
      horizontal: { hideEmptyCategories: true, rowLabels: { name: 'Runs and share', text: x => labels.get(x) } },
    });
  }

  it('adds a named accessible-table column and keeps the chart-hidden row in it', async () => {
    await mountRowLabels();
    fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
    const table = within(screen.getByRole('table'));
    expect(table.getByRole('columnheader', { name: 'Runs and share' })).toBeVisible();
    expect(table.getByRole('cell', { name: '2 · 50%' })).toBeVisible();
    expect(table.getByRole('cell', { name: 'Unmeasured' })).toBeVisible();
    expect(table.queryByRole('cell', { name: 'Folded' })).toBeNull();
  });

  it('exports label text and an empty cell for rows without a label', async () => {
    await mountRowLabels();
    fireEvent.click(screen.getByRole('button', { name: '내보내기' }));
    fireEvent.click(screen.getByRole('button', { name: '내보내기 CSV' }));
    expect(downloadChartCsv).toHaveBeenLastCalledWith(expect.objectContaining({ chartId: 'pieces' }), ['x', 'One (s)', 'Runs and share'], [
      ['first', 2, '2 · 50%'], ['empty', '', 'Unmeasured'], ['no label', 1, ''], ['기타 (1개 범주 묶음)', 1, ''],
    ]);
  });

  it('draws labels only for retained plot rows after Top N and empty-row hiding', async () => {
    await mountRowLabels();
    const option = plot.option as { series: { data: { value?: unknown; label?: { formatter?: () => string } }[] }[] };
    const labels = option.series.flatMap(({ data }) => data.flatMap(point => point?.label?.formatter ? [[point.value, point.label.formatter()]] : []));
    expect(labels).toEqual([[[2, 'first'], '2 · 50%']]);
  });

  it.each(['axis', 'item'] as const)('appends an escaped row label to the %s tooltip', async tooltipMode => {
    await mount({
      orientation: 'horizontal', tooltipMode,
      horizontal: { rowLabels: { name: 'Runs <share>', text: () => '2 & 50%' } },
    });
    const { formatter } = plot.option.tooltip as { formatter: (point: { seriesId: string; dataIndex: number }) => string };
    expect(formatter({ seriesId: 'one', dataIndex: 0 })).toContain('<br/>Runs &lt;share&gt;: 2 &amp; 50%');
  });

  it.each(['total', 'both'] as const)('keeps stacked %s labels ahead of row labels and warns', async valueLabels => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const text = vi.fn(() => '2 · 50%');
      await mount({ orientation: 'horizontal', stackMode: 'stack', reaggregation: 'sum', horizontal: { valueLabels, rowLabels: { name: 'Runs and share', text } } });
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('takes precedence over horizontal.rowLabels'));
      expect(text).not.toHaveBeenCalled();
      const option = plot.option as { series: { data: { label?: { formatter?: unknown } }[] }[] };
      expect(option.series.flatMap(({ data }) => data.map(point => point?.label?.formatter))).toContain('5');
    } finally {
      warn.mockRestore();
    }
  });

  it('updates the localized hidden count when the last plotted row disappears or returns', async () => {
    const language = localStorage.getItem('platform:lang');
    localStorage.setItem('platform:lang', 'en');
    try {
      const horizontal = { hideEmptyCategories: true };
      const empty: ChartSeries = { ...itemAt(series, 0), unit: 's', points: [['first', null], ['second', null]] };
      const props = { orientation: 'horizontal' as const, horizontal };
      const view = await mount({ ...props, series: [empty] });
      expect(plot.option.yAxis).toMatchObject({ data: [] });
      expect(screen.getByText('2 rows with no values hidden')).toBeVisible();
      view.rerender(frame({ ...props, series: [{ ...empty, points: [['first', 0]] }] }));
      expect(plot.option.yAxis).toMatchObject({ data: ['first'] });
      expect(screen.queryByText(/rows? with no values hidden/)).toBeNull();
      view.rerender(frame({ ...props, series: [empty], visibleSeriesIds: [] }));
      expect(screen.getByText('All series are turned off')).toBeVisible();
      expect(screen.queryByText(/rows? with no values hidden/)).toBeNull();
    } finally {
      if (language === null) localStorage.removeItem('platform:lang');
      else localStorage.setItem('platform:lang', language);
    }
  });
  it('aligns horizontal segments by category label and keeps unknown values null', async () => {
    await mount({ orientation: 'horizontal', series: [itemAt(series, 0), { ...itemAt(series, 1), points: [['Row A | A1', null], ['Row B | B1', 8]] }] });
    expect((plot.option as any).series[1].data).toEqual([8, null]);
  });
  it('opens right-click actions for the actual clicked point', async () => {
    const onSelect = vi.fn(); await mount({ pointActions: [{ id: 'inspect', label: 'Inspect', onSelect }] });
    act(() => plot.onEvents?.contextmenu?.({ seriesId: 'two', name: 'Row A | A1', dataIndex: 1, value: 5 }, {} as never));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Inspect' }));
    expect(onSelect).toHaveBeenCalledWith({ x: 'Row A | A1', seriesId: 'two', value: 5 });
  });
  it('retains uncontrolled comparison visibility while toggling current series', async () => {
    await mount({ compareSeries: [{ ...itemAt(series, 1), id: 'previous', name: 'Previous' }] });
    fireEvent.click(screen.getByRole('button', { name: '비교' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Previous' }));
    fireEvent.click(screen.getByRole('button', { name: '비교' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'One' }));
    fireEvent.click(screen.getByRole('button', { name: '비교' }));
    expect((screen.getByRole('checkbox', { name: 'Previous' }) as HTMLInputElement).checked).toBe(false);
  });
  it('drives comparison visibility from the same controlled ID set', async () => {
    const onVisibleSeriesChange = vi.fn();
    await mount({ compareSeries: [{ ...itemAt(series, 1), id: 'previous', name: 'Previous' }], visibleSeriesIds: ['previous'], onVisibleSeriesChange });
    fireEvent.click(screen.getByRole('button', { name: '비교' }));
    expect((plot.option as any).series[0].id).toBe('previous');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Previous' }));
    expect(onVisibleSeriesChange).toHaveBeenCalledWith([]);
    expect((screen.getByRole('checkbox', { name: 'Previous' }) as HTMLInputElement).checked).toBe(true);
  });

});

describe('not-applicable series points', () => {
  const applicabilitySeries = [
    { ...itemAt(series, 0), unit: 's', points: [['Absent', null], ['Unmeasured', null], ['No values', null], ['Zero', 0]], notApplicable: new Set(['Absent', 'No values']) },
    { ...itemAt(series, 1), unit: 's', points: [['Absent', 3], ['Unmeasured', 4], ['No values', null], ['Zero', null]] },
  ] satisfies ChartSeries[];

  it('exports structural absence separately from unmeasured values in the table and CSV', async () => {
    await mount({ series: applicabilitySeries });
    fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
    const table = within(screen.getByRole('table'));
    expect(within(table.getByRole('row', { name: /Absent/ })).getAllByRole('cell').map(cell => cell.textContent)).toEqual(['Absent', '해당 없음', '3']);
    expect(within(table.getByRole('row', { name: /Unmeasured/ })).getAllByRole('cell').map(cell => cell.textContent)).toEqual(['Unmeasured', '미측정', '4']);
    fireEvent.click(screen.getByRole('button', { name: '내보내기' }));
    fireEvent.click(screen.getByRole('button', { name: '내보내기 CSV' }));
    expect(downloadChartCsv).toHaveBeenLastCalledWith(expect.anything(), ['x', 'One (s)', 'Two (s)'], [
      ['Absent', '해당 없음', 3], ['Unmeasured', '', 4], ['No values', '해당 없음', ''], ['Zero', 0, ''],
    ]);
  });

  it('names structural absence in the axis tooltip', async () => {
    await mount({ series: applicabilitySeries });
    const tooltip = plot.option.tooltip as { formatter: (points: { seriesId: string; dataIndex: number }[]) => string };
    expect(plain(tooltip.formatter([{ seriesId: 'one', dataIndex: 0 }, { seriesId: 'two', dataIndex: 0 }])))
      .toBe('Absent<br/>One: 해당 없음<br/>Two: 3 s');
    expect(plain(tooltip.formatter([{ seriesId: 'two', dataIndex: 0 }])))
      .toBe('Absent<br/>Two: 3 s<br/>One: 해당 없음');
    expect(plain(tooltip.formatter([{ seriesId: 'one', dataIndex: 1 }]))).toBe('Unmeasured<br/>One: 미측정');
  });

  it('refreshes returned and omitted axis tooltip entries without resetting the declared panel zoom', async () => {
    const one = itemAt(applicabilitySeries, 0); const two = itemAt(applicabilitySeries, 1);
    const declared = (absent: string) => <DeclaredQueryPanelContext.Provider value={{ trust: null, lang: 'ko' }}>
      {frame({ series: [{ ...one, notApplicable: new Set([absent]) }, two] })}
    </DeclaredQueryPanelContext.Provider>;
    window.history.replaceState(null, '', '/?v=1');
    const view = render(declared('Absent'));
    await screen.findByRole('img');
    fireEvent.click(screen.getByRole('button', { name: '확대' }));
    const installed = plot.option;
    expect(installed.dataZoom).toEqual([expect.objectContaining({ start: 25, end: 75 })]);
    const { formatter } = installed.tooltip as { formatter: (points: { seriesId: string; dataIndex: number }[]) => string };
    const returned = (dataIndex: number) => formatter([{ seriesId: 'one', dataIndex }, { seriesId: 'two', dataIndex }]);
    const omitted = (dataIndex: number) => formatter([{ seriesId: 'two', dataIndex }]);
    expect(plain(returned(0))).toContain('Absent<br/>One: 해당 없음');
    expect(plain(omitted(0))).toContain('Absent<br/>Two: 3 s<br/>One: 해당 없음');
    expect(plain(returned(1))).toContain('Unmeasured<br/>One: 미측정');
    const slotPositions = () => ((plot.option.series as { id?: string; data?: { value?: number[] }[] }[])
      .find(s => s.id === '__slotMarks')?.data ?? []).map(d => d.value?.[0]);
    expect(slotPositions()).toEqual([1, 2, 2, 3]);

    view.rerender(declared('Unmeasured'));

    // M1 (#4560 C11): switching notApplicable moves __slotMarks to the newly applicable null slot while preserving declared panel zoom.
    expect(slotPositions()).toEqual([0, 2, 2, 3]);
    expect(plot.option.dataZoom).toEqual([expect.objectContaining({ start: 25, end: 75 })]);
    expect(screen.getByRole('button', { name: '축소' })).toBeEnabled();
    expect(plain(returned(0))).toBe('Absent<br/>One: 미측정<br/>Two: 3 s');
    expect(plain(omitted(0))).toBe('Absent<br/>Two: 3 s');
    expect(plain(returned(1))).toBe('Unmeasured<br/>One: 해당 없음<br/>Two: 4 s');
    expect(plain(omitted(1))).toBe('Unmeasured<br/>Two: 4 s<br/>One: 해당 없음');
  });

  it('uses only applicable points in the item tooltip and picker and hides rows without values', async () => {
    const onActivate = vi.fn();
    const pointStatus = vi.fn<NonNullable<AnalysisChartFrameProps['pointStatus']>>();
    await mount({ series: applicabilitySeries, orientation: 'horizontal', tooltipMode: 'item',
      horizontal: { hideEmptyCategories: true, minMax: true, activeCategory: 'Absent' },
      pointStatus, pointActivation: { on: 'dblclick', onActivate } });
    const option = plot.option as { yAxis: { data: string[] }; tooltip: { formatter: (point: { seriesId: string; dataIndex: number }) => string }; series: { id: string; data: unknown[] }[] };
    expect(option.yAxis.data).toEqual(['Absent', 'Unmeasured', 'Zero']);
    expect(option.tooltip.formatter({ seriesId: 'one', dataIndex: 0 })).toBe('');
    expect(option.tooltip.formatter({ seriesId: 'two', dataIndex: 0 })).toContain('Two: 3 s');
    const picker = within(screen.getByRole('combobox', { name: '차트 지점 선택' }));
    expect(picker.queryByRole('option', { name: /Absent · One/ })).toBeNull();
    expect(picker.getByRole('option', { name: /Unmeasured · One/ })).toBeTruthy();
    expect(picker.getByRole('option', { name: /Zero · One/ })).toBeTruthy();
    act(() => plot.onEvents?.dblclick?.({ seriesId: 'one', dataIndex: 0 }, {} as never));
    expect(onActivate).not.toHaveBeenCalled();
    expect(option.series.find(series => series.id === 'one')?.data.slice(0, 2)).toEqual([null, null]);
    expect(pointStatus.mock.calls.map(([point]) => point.value)).toEqual(expect.arrayContaining([0, 3, 4]));
    expect(pointStatus).not.toHaveBeenCalledWith(expect.objectContaining({ value: null }));
  });

  it('preserves applicability and the empty row label after grouping the Top N remainder', async () => {
    const one = itemAt(applicabilitySeries, 0); const two = itemAt(applicabilitySeries, 1);
    await mount({
      orientation: 'horizontal',
      horizontal: { emptyCategoryLabel: 'No values in this row' },
      reaggregation: 'sum',
      categoryTopN: { count: 2, sortBy: 'original' },
      series: [
        { ...one, points: [['First', 2], ['Second', 0], ['A', null], ['B', null]], notApplicable: new Set(['A', 'B']) },
        { ...two, points: [['First', 1], ['Second', 0], ['A', null], ['B', null]], notApplicable: new Set(['A']) },
      ],
    });
    fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
    const table = within(screen.getByRole('table'));
    const remainder = table.getByRole('row', { name: /해당 없음/ });
    expect(within(remainder).getAllByRole('cell').slice(1).map(cell => cell.textContent)).toEqual(['해당 없음', 'No values in this row']);
  });

  it('classifies the Top N remainder from applicable members only (C6)', async () => {
    const one = itemAt(applicabilitySeries, 0); const two = itemAt(applicabilitySeries, 1);
    const three = { ...one, id: 'three', name: 'Three' };
    const four = { ...two, id: 'four', name: 'Four' };
    await mount({
      orientation: 'vertical',
      reaggregation: 'sum',
      categoryTopN: { count: 1, sortBy: 'original' },
      series: [
        { ...one, kind: 'bar', points: [['Keep', 2], ['X', 3], ['Y', 4]] },
        // X is inapplicable (with null), Y is omitted -> applicable remainder has no record (데이터 없음).
        { ...two, kind: 'bar', points: [['Keep', 1], ['X', null]], notApplicable: new Set(['X']) },
        // X is inapplicable, Y is an explicit null -> applicable remainder is unmeasured (미측정).
        { ...three, kind: 'bar', points: [['Keep', 1], ['X', null], ['Y', null]], notApplicable: new Set(['X']) },
        // All remainder members are inapplicable -> 해당 없음.
        { ...four, kind: 'bar', points: [['Keep', 1], ['X', null], ['Y', null]], notApplicable: new Set(['X', 'Y']) },
      ],
    });
    fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
    const rows = within(screen.getByRole('table')).getAllByRole('row').slice(1);
    const remainderCells = within(rows[1]!).getAllByRole('cell').slice(1).map(cell => cell.textContent);
    expect(remainderCells).toEqual(['7', '데이터 없음', '미측정', '해당 없음']);
    const option = plot.option as { tooltip: { formatter: (params: unknown) => string } };
    const tip = option.tooltip.formatter([
      { seriesId: 'one', dataIndex: 1 },
      { seriesId: 'two', dataIndex: 1 },
      { seriesId: 'three', dataIndex: 1 },
      { seriesId: 'four', dataIndex: 1 },
    ]);
    expect(tip).toContain('Two: <strong>데이터 없음</strong>');
    expect(tip).toContain('Three: <strong>미측정</strong>');
    expect(tip).toContain('Four: <strong>해당 없음</strong>');
  });
});

it('keeps the all-off notice without a Show all control in a preview', () => {
  window.history.replaceState(null, '', '/?v=1');
  render(<PanelPreviewContext.Provider value>{frame({ visibleSeriesIds: [] })}</PanelPreviewContext.Provider>);
  expect(screen.getByText('표시할 시리즈를 모두 껐습니다')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '모두 보이기' })).toBeNull();
});

it('C10/B3: real hover on a null dashed box shows tooltip text and real click through mounted Frame selects nothing', async () => {
  echarts.use([BarChart, CustomChart, LineChart, BrushComponent, DataZoomComponent, GridComponent, ToolboxComponent, TooltipComponent, SVGRenderer]);
  const canvasSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  const onSelectionChange = vi.fn();
  const onActivate = vi.fn();
  await mount({
    series: [{ id: 'a', name: 'Alpha', color: 'chart-series-1', kind: 'bar', points: [['C1', 10], ['C2', null]] }],
    tooltipMode: 'item',
    markSelection: { pointKeys: [], range: null, onChange: onSelectionChange },
    pointActivation: { on: 'click', onActivate },
  });
  const beforeBody = new Set(document.body.children);
  const host = document.createElement('div');
  document.body.appendChild(host);
  const engine = echarts.init(host, undefined, { renderer: 'svg', width: 500, height: 260 });
  try {
    engine.setOption({ ...plot.option, animation: false });
    const zr = (engine as unknown as {
      getZr: () => {
        storage: { getDisplayList: (u: boolean) => { type?: string; shape?: { x?: number; y?: number; width?: number; height?: number }; extra?: { slotKind?: string } }[] };
        handler: {
          findHover: (px: number, py: number) => { target?: unknown; topTarget?: unknown };
          dispatchToElement: (targetInfo: { target?: unknown; topTarget?: unknown }, eventName: string, event: object) => void;
          dispatch: (type: string, event: { offsetX: number; offsetY: number; zrX: number; zrY: number; button: number }) => void;
        };
      };
    }).getZr();
    const list = zr.storage.getDisplayList(true);
    const nullBox = list.find(el => el.extra?.slotKind === 'null');
    expect(nullBox?.shape).toBeDefined();
    const s = nullBox!.shape!;
    const cx = (s.x ?? 0) + (s.width ?? 0) / 2;
    const cy = (s.y ?? 0) + (s.height ?? 0) / 2;

    const hovered: { seriesId?: string; dataIndex?: number }[] = [];
    const clicked: Record<string, unknown>[] = [];
    engine.on('mouseover', params => { hovered.push({ seriesId: params.seriesId, dataIndex: params.dataIndex }); });
    engine.on('click', params => { clicked.push(params as unknown as Record<string, unknown>); });

    const pointerAt = (x: number, y: number) => ({ offsetX: x, offsetY: y, zrX: x, zrY: y, button: 0, event: {} });
    zr.handler.dispatch('mousemove', pointerAt(cx, cy));
    expect(hovered).toHaveLength(1);
    expect(hovered[0]?.seriesId).toMatch(/^__slotMarks/);
    const tooltipNodes = [
      ...host.querySelectorAll('div'),
      ...[...document.body.children].filter(el => !beforeBody.has(el) && el !== host),
    ].filter(el => !el.querySelector('svg'));
    const tooltipText = tooltipNodes.map(el => el.textContent ?? '').join('\n');
    expect(tooltipText).toContain('Alpha');
    expect(tooltipText).toContain('C2');
    expect(tooltipText).toContain('미측정');

    zr.handler.dispatchToElement(zr.handler.findHover(cx, cy), 'click', pointerAt(cx, cy));
    expect(clicked).toHaveLength(1);
    act(() => { plot.onEvents?.click?.(clicked[0] as never, engine as never); });
    expect(onSelectionChange).not.toHaveBeenCalled();
    expect(onActivate).not.toHaveBeenCalled();

    // Control check: clicking the real bar C1 through the same Frame handler DOES select.
    const model = (engine as unknown as { getModel: () => { getSeriesByIndex: (i: number) => { getData: () => { getItemLayout: (i: number) => { x: number; y: number; width: number; height: number } } } } }).getModel();
    const bar0 = model.getSeriesByIndex(0).getData().getItemLayout(0);
    const bx = bar0.x + bar0.width / 2;
    const by = bar0.y + bar0.height / 2;
    zr.handler.dispatchToElement(zr.handler.findHover(bx, by), 'click', pointerAt(bx, by));
    expect(clicked).toHaveLength(2);
    act(() => { plot.onEvents?.click?.(clicked[1] as never, engine as never); });
    expect(onSelectionChange).toHaveBeenCalledTimes(1);
  } finally {
    engine.dispose();
    host.remove();
    canvasSpy.mockRestore();
  }
});
