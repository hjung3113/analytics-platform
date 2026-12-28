import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { House } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { contextCapabilities, groupId, spaceId } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { PaneScreenProvider, useMainTab } from '@ap/kernel/host';
import { testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { AnalysisSelectionChipZone } from '../../filters/AnalysisSelectionChipZone';
import { frameOverrides } from '../__fixtures__/frameOverrides';
import { AnalysisChartFrame, type AnalysisChartFrameProps } from '../AnalysisChartFrame';
import { toMs } from '../analysisChartShared';
import type { EChartProps } from '../EChart';

let plot: EChartProps;
vi.mock('../EChartImpl', () => ({ default: (props: EChartProps) => { plot = props; return <div role="img" aria-label={props.ariaLabel} />; } }));

const output = { panelId: 'trend', key: 'days' };
const menu = (id: string, time: 'apply' | 'reference') => ({
  id, group: groupId('g'), label: { ko: `${id} 화면`, en: id }, description: { ko: '', en: '' }, path: `/${id}`, icon: House, permission: 'platform:view' as const,
  requiresScope: false, context: contextCapabilities({ time }), pageType: 'analysis' as const, query: { mode: 'live' as const },
  features: { export: false, savedView: false, annotate: false, compare: false, board: true }, pageKeys: [output.key], contextResetKeys: [output.key],
});
const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'home' })], groups: [{ id: groupId('g'), label: { ko: '분석', en: 'Analysis' }, icon: House, space: spaceId('mars') }],
  menus: [{ ...menu('home', 'apply'), primary: true, panels: [{
    id: output.panelId, title: { ko: '추세', en: 'Trend' }, queryInputs: {}, displayInputs: {}, grain: 'day', endpoints: [],
    outputs: [{ key: output.key, action: 'select' as const, selection: { shape: 'range' as const, dimension: 'date' } }],
  }] }, menu('list', 'reference')],
});
const session = testSession(['platform:view']);
const adapter = testAdapter({ session: () => session });
const address = '/home?v=1&from=2026-09-20T00%3A00%3A00&to=2026-09-30T00%3A00%3A00';
let tabs: ReturnType<typeof useMainTab>;
let takesFocus = false;
/** A host whose opened screen takes the focus once it has its place, here between the end of the menu and the focus that the menu gives back. */
function Tabs() {
  tabs = useMainTab();
  const { sideOpenings } = tabs;
  const opened = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!takesFocus || sideOpenings === 0) return;
    const gone = new MutationObserver(() => {
      if (document.querySelector('[role="menu"]')) return;
      gone.disconnect();
      opened.current?.focus();
    });
    gone.observe(document.body, { childList: true, subtree: true });
    return () => { gone.disconnect(); };
  }, [sideOpenings]);
  return <input ref={opened} aria-label="opened screen" />;
}
const time: Partial<AnalysisChartFrameProps> = { xType: 'time', series: [{ id: 'a', name: 'A', color: 'chart-blue', points: [['2026-09-24T07:00:00', 1], ['2026-09-24T22:00:00', 2]] }] };
const days: Partial<AnalysisChartFrameProps> = { xType: 'category', analysisSelectionOutput: output, series: [{ id: 'a', name: 'A', color: 'chart-blue', kind: 'bar', points: [['09-24', 1], ['09-25', 2]] }] };
const load = (props: Partial<AnalysisChartFrameProps>, { url = address, inPane = false } = {}) => {
  window.history.replaceState(null, '', url);
  const chart = <AnalysisChartFrame chartId="c" title="C" series={[]} unit="s" {...frameOverrides(props)} />;
  return render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry} mainTabs><Tabs />{inPane
    ? <PaneScreenProvider paneId="p" screen={{ menuId: 'home', params: {}, query: url.slice(url.indexOf('?')) }} onChange={vi.fn()} onLeave={vi.fn()}>{chart}</PaneScreenProvider>
    : <><AnalysisSelectionChipZone />{chart}</>}</PlatformProvider></I18nProvider>);
};
const drawn = () => screen.findAllByRole('img');
const brush = async () => {
  await drawn();
  act(() => { plot.onEvents?.brushEnd?.({ areas: [{ coordRange: [toMs('2026-09-24T07:00:00'), toMs('2026-09-24T22:00:00')] }] }, { dispatchAction: () => {} } as never); });
};
const selectByForm = async () => {
  await drawn();
  fireEvent.click(screen.getByRole('button', { name: '구간 선택' }));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '선택' }));
};
const beside = () => screen.getAllByRole('button', { name: '옆에 열기' });
const side = () => { const query = new URLSearchParams(tabs.side?.query); return [tabs.side?.menuId, query.get('from'), query.get('to'), query.get(output.key)]; };

beforeAll(() => { HTMLElement.prototype.scrollIntoView = vi.fn(); });
beforeEach(() => { takesFocus = false; localStorage.clear(); sessionStorage.clear(); });
afterEach(() => { cleanup(); window.history.replaceState(null, '', '/'); });

it('opens a menu beside with a time-axis range, naming the menus that do not use it, and leaves this screen as it was', async () => {
  load(time);
  await brush();
  const user = userEvent.setup();
  const before = window.location.href;
  await user.click(beside()[0]!);
  expect(screen.getByRole('menuitem', { name: 'home 화면' })).toHaveAccessibleDescription('2026-09-24 07:00~22:00 적용');
  expect(screen.getByRole('menuitem', { name: 'list 화면' })).toHaveAccessibleDescription('구간을 쓰지 않는 화면');
  await user.click(screen.getByRole('menuitem', { name: 'home 화면' }));
  expect(side()).toEqual(['home', '2026-09-24T07:00:00', '2026-09-24T22:00:00', null]);
  expect(window.location.href).toBe(before);
});

it.each([['the row of the chart', false], ['the next-analysis row', true]])('turns selected days into whole days from %s', async (_name, nextAnalysis) => {
  load({ ...days, nextAnalysis }, { url: `${address}&days=09-24%2F09-25` });
  await drawn();
  const user = userEvent.setup();
  expect(beside()).toHaveLength(1);
  await user.click(beside()[0]!);
  expect(screen.getByRole('menuitem', { name: 'home 화면' })).toHaveAccessibleDescription('2026-09-24 → 2026-09-25 (2일) 적용');
  await user.click(screen.getByRole('menuitem', { name: 'home 화면' }));
  expect(side()).toEqual(['home', '2026-09-24T00:00:00', '2026-09-26T00:00:00', null]);
});

it('offers it on the chip of the selection too', async () => {
  load({ ...days, nextAnalysis: true }, { url: `${address}&days=09-24%2F09-25` });
  await drawn();
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'date 09-24 – 09-25 동작' }));
  expect(screen.getByRole('menuitem', { name: '옆에 열기' })).toBeInTheDocument();
});

it('is absent for a time range that starts before the applied period, which a bucket rounded down to the hour can give', async () => {
  load(time, { url: address.replace(/from=[^&]*/, 'from=2026-09-24T07%3A30%3A00') });
  await brush();
  expect(screen.getByRole('button', { name: /분석 구간/ })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '옆에 열기' })).toBeNull();
});

it('is absent without a selection, for a range that is no period, and inside a pane', async () => {
  load(time);
  await drawn();
  expect(screen.queryByRole('button', { name: '옆에 열기' })).toBeNull();
  cleanup();
  load({ ...time, canApplyRange: false });
  await brush();
  expect(screen.queryByRole('button', { name: '옆에 열기' })).toBeNull();
  cleanup();
  load({ ...days, analysisSelectionOutput: undefined });
  await selectByForm();
  expect(screen.queryByRole('button', { name: '옆에 열기' })).toBeNull();
  cleanup();
  load(time, { inPane: true });
  await brush();
  expect(screen.getByRole('button', { name: /분석 구간/ })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '옆에 열기' })).toBeNull();
});

const settled = () => act(async () => { await new Promise(done => { setTimeout(done, 20); }); });
/** Each opens its menu with the keyboard, and gives the button the menu belongs to. */
const besideMenus = {
  'the button of the chart': async () => {
    load(time);
    await brush();
    const button = beside()[0]!;
    act(() => { button.focus(); });
    await userEvent.keyboard('{Enter}');
    return button;
  },
  'the chip of the selection': async () => {
    load({ ...days, nextAnalysis: true }, { url: `${address}&days=09-24%2F09-25` });
    await drawn();
    const button = screen.getByRole('button', { name: 'date 09-24 – 09-25 동작' });
    act(() => { button.focus(); });
    await userEvent.keyboard('{Enter}');
    act(() => { screen.getByRole('menuitem', { name: '옆에 열기' }).focus(); });
    await userEvent.keyboard('{ArrowRight}');
    return button;
  },
};
it.each(Object.entries(besideMenus))('%s: the menu that closes leaves the focus to the screen it opened, and else gives it back', async (_, openMenu) => {
  takesFocus = true;
  const button = await openMenu();
  act(() => { screen.getByRole('menuitem', { name: 'home 화면' }).focus(); });
  await userEvent.keyboard('{Enter}');
  await settled();
  expect([tabs.sideOpenings, document.activeElement?.getAttribute('aria-label')]).toEqual([1, 'opened screen']);
  act(() => { button.focus(); });
  await userEvent.keyboard('{Enter}');
  await userEvent.keyboard('{Escape}');
  await settled();
  expect([screen.queryByRole('menu'), document.activeElement === button]).toEqual([null, true]);
});
