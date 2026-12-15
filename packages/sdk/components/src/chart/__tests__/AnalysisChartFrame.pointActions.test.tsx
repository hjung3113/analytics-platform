import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { House } from 'lucide-react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { groupId, spaceId } from '@ap/contracts';
import { AnalysisChartFrame, type AnalysisChartFrameProps, type ChartPoint, type ChartSeries } from '../AnalysisChartFrame';
import type { EChartProps } from '../EChart';
import { installResizeObserver } from '../../dock/__tests__/harness';

type FrameOverrides = Partial<Extract<AnalysisChartFrameProps, { orientation: 'horizontal' }>>;

vi.mock('../EChartImpl', () => ({ default: FakePlot }));

let plotProps: EChartProps | null = null;
/** Stand-in plot: one button per category plays a click on that row. */
function FakePlot(props: EChartProps) {
  plotProps = props;
  const categories = (props.option as unknown as { yAxis: { data?: string[] } }).yAxis.data ?? [];
  return <div role="img" aria-label={props.ariaLabel}>
    {categories.map((c, dataIndex) => <button key={c} type="button" onClick={() => props.onEvents?.click?.({ seriesId: 'a', dataIndex, name: c }, {} as never)} onDoubleClick={() => props.onEvents?.dblclick?.({ seriesId: 'a', dataIndex, name: c }, {} as never)}>bar-{c}</button>)}
  </div>;
}

const registry = createRegistry({
  spaces: [testSpace()], groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{ id: 'home', group: groupId('overview'), primary: true, label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' }, path: '/', icon: House, permission: 'platform:view', requiresScope: false, context: noContext, pageType: 'analysis', query: { mode: 'live' as const }, features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [] }],
});
const session = testSession(['platform:view']);
const adapter = testAdapter({ session: () => session });
const rows: ChartSeries[] = [
  { id: 'a', name: 'A', unit: 's', color: 'chart-blue', points: [['R1', 3], ['R2', 5], ['AUX', null]] },
  { id: 'b', name: 'B', unit: 's', color: 'chart-teal', points: [['R1', 1], ['R2', 2], ['AUX', null]] },
];
function mount(props: FrameOverrides = {}) {
  window.history.replaceState(null, '', '/?v=1');
  return render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
    <AnalysisChartFrame chartId="pa" title="Rows" series={rows} xType="category" orientation="horizontal" stacked unit="s" {...props} />
  </PlatformProvider></I18nProvider>);
}
const picker = () => screen.getByRole('combobox', { name: '차트 지점 선택' });
const openMenu = () => act(() => { screen.getByRole('button', { name: '지점 동작' }).dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 })); });
const choose = (x: string) => fireEvent.change(picker(), { target: { value: JSON.stringify(['a', x]) } });

let warnSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => { plotProps = null; warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {}); vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('point-dependent pointActions (#690n)', () => {
  const actions = (point: ChartPoint) => point.x === 'R1' ? [{ id: 'add', label: 'Add', onSelect: vi.fn() }] : point.x === 'R2' ? [{ id: 'remove', label: 'Remove', onSelect: vi.fn() }] : [];

  it('offers the list of the selected point and none of the other point\'s actions', async () => {
    mount({ pointActions: actions });
    await screen.findByRole('img');
    choose('R1'); openMenu();
    expect(await screen.findByRole('menuitem', { name: 'Add' })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: 'Remove' })).toBeNull();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    choose('R2'); openMenu();
    expect(await screen.findByRole('menuitem', { name: 'Remove' })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: 'Add' })).toBeNull();
  });

  it('passes the selected point to the function and the action', async () => {
    const onSelect = vi.fn();
    const pointActions = vi.fn((point: ChartPoint) => [{ id: 'go', label: `Go ${point.x}`, onSelect }]);
    mount({ pointActions });
    await screen.findByRole('img');
    choose('R2'); openMenu();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Go R2' }));
    expect(pointActions).toHaveBeenCalledWith(expect.objectContaining({ x: 'R2', seriesId: 'a' }));
    expect(onSelect).toHaveBeenCalledWith({ x: 'R2', seriesId: 'a', value: 5 });
  });

  it('disables the trigger while the list for the selected point is empty', async () => {
    mount({ pointActions: actions });
    await screen.findByRole('img');
    choose('R1');
    expect((screen.getByRole('button', { name: '지점 동작' }) as HTMLButtonElement).disabled).toBe(false);
    choose('AUX');
    expect((screen.getByRole('button', { name: '지점 동작' }) as HTMLButtonElement).disabled).toBe(true);
    openMenu();
    expect(screen.queryByRole('menu')).toBeNull();
  });
});

describe('point menu availability (#4061)', () => {
  const point = { x: 'R2', seriesId: 'b', value: 2 };
  const reason = 'This series has no comparison data';
  const openOnMark = () => act(() => plotProps?.onEvents?.contextmenu?.({
    seriesId: point.seriesId, name: point.x, dataIndex: 1, value: point.value,
    event: { event: new MouseEvent('contextmenu', { button: 2, buttons: 2, clientX: 50, clientY: 60 }) },
  }, {} as never));

  it('Point menu exposes a disabled reason on the clicked mark', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    const pointActions = vi.fn((target: ChartPoint) => [{
      id: 'compare', label: 'Compare', onSelect, disabled: true,
      disabledReason: target.seriesId === point.seriesId && target.x === point.x ? reason : 'Other point',
    }]);
    mount({ pointActions });
    await screen.findByRole('img');
    choose('R1');
    openOnMark();
    const item = await screen.findByRole('menuitem', { name: 'Compare' });
    expect(pointActions).toHaveBeenLastCalledWith(point);
    expect.soft(within(item).queryByText(reason)).toBeVisible();
    expect.soft(item).toHaveAccessibleDescription(reason);
    expect(item).toHaveAttribute('aria-disabled', 'true');
    await user.click(item);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it.each([undefined, false])('Point menu exposes a disabled reason from the keyboard (disabled=%s)', async disabled => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    const pointActions = vi.fn((target: ChartPoint) => [{
      id: 'compare', label: 'Compare', onSelect, disabled,
      disabledReason: target.seriesId === point.seriesId && target.x === point.x ? reason : 'Other point',
    }]);
    mount({ pointActions });
    const image = await screen.findByRole('img');
    vi.spyOn(image, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 30, 300, 200));
    act(() => plotProps?.onReady?.({
      getWidth: () => 300,
      getDom: () => image,
      dispatchAction: vi.fn(),
      getModel: () => ({ getSeries: () => [{
        id: point.seriesId,
        getData: () => ({ indexOfRawIndex: (index: number) => index,
          getItemLayout: () => ({ x: 40, y: 80, width: 20, height: 30 }) }),
      }] }),
    } as unknown as Parameters<NonNullable<EChartProps['onReady']>>[0]));
    await user.selectOptions(picker(), JSON.stringify([point.seriesId, point.x]));
    screen.getByRole('group', { name: '차트 지점' }).focus();
    await user.keyboard('{Shift>}{F10}{/Shift}');
    const item = await screen.findByRole('menuitem', { name: 'Compare' });
    const anchorId = screen.getByRole('menu').getAttribute('aria-labelledby');
    expect(document.getElementById(anchorId!)?.style.getPropertyValue('--point-menu-height')).toBe('30px');
    expect(pointActions).toHaveBeenLastCalledWith(point);
    expect.soft(within(item).queryByText(reason)).toBeVisible();
    expect.soft(item).toHaveAccessibleDescription(reason);
    expect.soft(item).toHaveAttribute('aria-disabled', 'true');
    await user.keyboard('{ArrowDown}');
    expect(item).toHaveFocus();
    await user.keyboard('{Enter}[Space]');
    expect(onSelect).not.toHaveBeenCalled();
  });

  it.each([undefined, ''])('Point menu keeps legacy disabled actions unavailable (reason=%j)', async disabledReason => {
    const onSelect = vi.fn();
    mount({ pointActions: [{ id: 'compare', label: 'Compare', disabled: true, disabledReason, onSelect }] });
    await screen.findByRole('img');
    openMenu();
    const item = await screen.findByRole('menuitem', { name: 'Compare' });
    expect(item).toHaveAttribute('aria-disabled', 'true');
    expect(item).not.toHaveAccessibleDescription();
    fireEvent.click(item);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it.each([undefined, ''])('Point menu runs the enabled action for the menu point (reason=%j)', async disabledReason => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    mount({ pointActions: [{ id: 'inspect', label: 'Inspect', disabledReason, onSelect }] });
    await screen.findByRole('img');
    choose('R1');
    openOnMark();
    const item = await screen.findByRole('menuitem', { name: 'Inspect' });
    expect(item).not.toHaveAttribute('aria-disabled');
    expect(item).not.toHaveAccessibleDescription();
    await user.click(item);
    expect(onSelect).toHaveBeenCalledExactlyOnceWith(point);
  });
});

describe('restored point picker', () => {
  it.each(['plot Enter', 'toolbar'])('activates a surviving restored point through %s after hiding the picked series', async via => {
    const onActivate = vi.fn();
    const restored = JSON.stringify(['b', 'R2']);
    mount({ markSelection: { pointKeys: [restored], onChange: vi.fn() },
      pointActivation: { on: 'dblclick', onActivate }, horizontal: { activeCategory: 'R2' } });
    await screen.findByRole('img');
    expect((picker() as HTMLSelectElement).value).toBe(restored);
    choose('R2');
    expect((picker() as HTMLSelectElement).value).toBe(JSON.stringify(['a', 'R2']));
    fireEvent.click(screen.getByRole('checkbox', { name: 'A (s)' }));
    expect.soft((picker() as HTMLSelectElement).value).toBe(restored);
    if (via === 'toolbar') fireEvent.click(screen.getByRole('button', { name: '선택 지점 실행' }));
    else {
      const plot = screen.getByRole('group', { name: '차트 지점' });
      plot.focus();
      fireEvent.keyDown(plot, { key: 'Enter' });
    }
    expect(onActivate).toHaveBeenCalledWith({ x: 'R2', seriesId: 'b', value: 2 });
  });
});

describe('legend={false} (#690n)', () => {
  it('draws the legend and its checkboxes by default', async () => {
    mount();
    expect(await screen.findByRole('group', { name: '범례' })).toBeTruthy();
    expect(screen.getAllByRole('checkbox')).toHaveLength(2);
  });

  it('omits the legend and warns when nothing else owns visibility', async () => {
    mount({ legend: false });
    await screen.findByRole('img');
    expect(screen.queryByRole('group', { name: '범례' })).toBeNull();
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('legend={false} without visibleSeriesIds'));
  });

  it('stays silent with visibleSeriesIds and keeps the table and plot', async () => {
    mount({ legend: false, visibleSeriesIds: ['a'] });
    await screen.findByRole('img');
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    expect(warnSpy).not.toHaveBeenCalled();
    expect(plotProps!.ariaLabel).toContain('A');
    expect(plotProps!.ariaLabel).not.toContain('B');
  });
});

describe('fillMin (#690n)', () => {
  const plotBox = (container: HTMLElement) => container.querySelector<HTMLElement>('.grow')!;

  it('keeps the 320 px floor and its class by default', async () => {
    const { container } = mount({ size: 'fill' });
    await screen.findByRole('img');
    expect(plotProps!.height).toBe(320);
    expect(plotBox(container).className).toContain('min-h-80');
    expect(plotBox(container).style.minHeight).toBe('');
  });

  it('honours a lower floor for the plot height and the box', async () => {
    const { container } = mount({ size: 'fill', fillMin: 200 });
    await screen.findByRole('img');
    expect(plotProps!.height).toBe(200);
    expect(plotBox(container).className).not.toContain('min-h-80');
    expect(plotBox(container).style.minHeight).toBe('200px');
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('clamps to 160 px and warns', async () => {
    const { container } = mount({ size: 'fill', fillMin: 100 });
    await screen.findByRole('img');
    expect(plotProps!.height).toBe(160);
    expect(plotBox(container).style.minHeight).toBe('160px');
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('fillMin 100 is below 160px'));
  });

  // The measured box is the plot's own (it grows into what the legend, toolbar and selection summary leave), so the plot height is
  // container − chrome by construction; a taller legend only shows up as a smaller measurement, and the floor clamps it.
  describe('measured plot box', () => {
    let observer: ReturnType<typeof installResizeObserver>;
    beforeAll(() => { observer = installResizeObserver(); });
    afterAll(() => { observer.restore(); });
    it.each<[string, number, number, number]>([
      ['one-line legend leaves 240 px', 240, 200, 240],
      ['two-line legend leaves 190 px', 190, 200, 200],
      ['a short card leaves 110 px', 110, 160, 160],
      ['room above the floor is used', 412, 200, 412],
    ])('%s', async (_name, measured, fillMin, expected) => {
      observer.resize(900, measured);
      const { container } = mount({ size: 'fill', fillMin });
      await screen.findByRole('img');
      await waitFor(() => { expect(plotProps!.height).toBe(expected); });
      expect(plotBox(container).style.minHeight).toBe(`${fillMin}px`);
    });
  });

  it('works with rowPitch', async () => {
    const { container } = mount({ size: 'fill', fillMin: 180, horizontal: { rowPitch: 26 } });
    await screen.findByRole('img');
    expect(plotBox(container).style.minHeight).toBe('180px');
    expect(plotBox(container).className).toContain('overflow-y-auto');
  });
});

// standard chrome fits the panel, but a selection summary or range form must not squeeze the plot below a readable floor:
// the declared fillMin, else 160. The card grows instead and the panel body scrolls (#2869, #2855).
describe('fillMin floor in standard chrome (#2869)', () => {
  let observer: ReturnType<typeof installResizeObserver>;
  beforeAll(() => { observer = installResizeObserver(); });
  afterAll(() => { observer.restore(); });
  const plotBox = (container: HTMLElement) => container.querySelector<HTMLElement>('.grow')!;
  it.each<[string, number, number | undefined, number]>([
    ['a range form leaves 83 px of a 200 px declaration', 83, 200, 200],
    ['without a declaration the floor is 160 px', 90, undefined, 160],
    ['room above the floor is used', 300, 200, 300],
  ])('%s', async (_name, measured, fillMin, expected) => {
    observer.resize(900, measured);
    const { container } = mount({ size: 'fill', chrome: 'standard', ...(fillMin === undefined ? {} : { fillMin }) });
    await screen.findByRole('img');
    await waitFor(() => { expect(plotProps!.height).toBe(expected); });
    expect(plotBox(container).style.minHeight).toBe(`${fillMin ?? 160}px`);
    // The drawn canvas and a long side legend never feed the card's min-content, so the floor stays the only lower bound.
    expect(plotBox(container).className).toContain('contain-size');
    expect(container.querySelector('section')!.className).toContain('min-h-min');
  });

  it('keeps a long side legend out of the height the card asks for', async () => {
    const { container } = mount({ size: 'fill', chrome: 'standard', legendPlacement: 'side' });
    await screen.findByRole('img');
    // The side column has no height of its own (h-0, then min-h-full of the row) and the list fills it and scrolls; width still follows
    // the names (#2889), so the column is not size-contained.
    expect(screen.getByTestId('chart-side-legend')).toHaveClass('h-0', 'min-h-full');
    expect(screen.getByTestId('chart-side-legend').className).not.toContain('contain-size');
    expect(screen.getByRole('group', { name: '범례' })).toHaveClass('min-h-0', 'flex-1', 'overflow-y-auto');
    expect(container.querySelector('[data-testid="chart-legend-layout"]')!.className).toContain('min-h-min');
  });
});

describe('isPointSelectable (#690n)', () => {
  const selectable = (point: ChartPoint) => point.x !== 'AUX';

  it('leaves skipped points out of the selector', async () => {
    mount({ pointActivation: { on: 'click', onActivate: vi.fn() }, isPointSelectable: selectable });
    await screen.findByRole('img');
    const labels = within(picker()).getAllByRole('option').map(option => option.textContent);
    expect(labels.some(label => label?.startsWith('AUX'))).toBe(false);
    expect(labels).toHaveLength(4);
  });

  it('ignores a skipped row and activates a selectable row only on double-click', async () => {
    const onActivate = vi.fn(); const onActiveCategoryChange = vi.fn();
    mount({ pointActivation: { on: 'click', onActivate }, isPointSelectable: selectable, horizontal: { onActiveCategoryChange } });
    fireEvent.click(await screen.findByRole('button', { name: 'bar-AUX' }));
    expect(onActivate).not.toHaveBeenCalled();
    expect(onActiveCategoryChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'bar-R2' }));
    expect(onActivate).not.toHaveBeenCalled();
    fireEvent.doubleClick(screen.getByRole('button', { name: 'bar-R2' }));
    expect(onActivate).toHaveBeenCalledWith({ x: 'R2', seriesId: 'a', value: 5 });
  });

  it('never offers the Activate button a skipped point', async () => {
    const onActivate = vi.fn();
    mount({ pointActivation: { on: 'click', onActivate }, isPointSelectable: point => point.x === 'R2' });
    await screen.findByRole('img');
    fireEvent.click(screen.getByRole('button', { name: '선택 지점 실행' }));
    expect(onActivate).toHaveBeenCalledWith(expect.objectContaining({ x: 'R2' }));
  });
});

describe('without the new props (#690n)', () => {
  it('a static list still opens on any point, legend and floor are unchanged', async () => {
    const { container } = mount({ size: 'fill', pointActions: [{ id: 'inspect', label: 'Inspect', onSelect: vi.fn() }] });
    await screen.findByRole('img');
    expect(screen.getByRole('group', { name: '범례' })).toBeTruthy();
    expect(within(picker()).getAllByRole('option')).toHaveLength(6);
    choose('AUX'); openMenu();
    expect(await screen.findByRole('menuitem', { name: 'Inspect' })).toBeTruthy();
    expect(container.querySelector('.grow')!.className).toContain('min-h-80');
    expect(warnSpy).not.toHaveBeenCalled();
  });
});
