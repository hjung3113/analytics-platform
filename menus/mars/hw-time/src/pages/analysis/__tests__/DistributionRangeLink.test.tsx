// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { MenuQuery } from '@ap/contracts';
import { usePlatform, useUnsavedGuard } from '@ap/kernel';
import { createFakeSavedViewStore, memoryStorage, testSavedView, useLeaveRequest, useSavedViews, type SavedViews } from '@ap/kernel/testing';
import { isFocusUnclaimed } from '@ap/ui';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import type { HwTimeMotionDays, HwTimeRuns } from '../../../endpoints';
import { answer, renderOverview, requests, settle } from '../test-support';

await vi.hoisted(async () => { (await import('@ap/components/testing/engines')).mockEchartsCanvas(); });

const drill = '&moduleType=PM&drillMotion=Chuck&drillModule=PM1';
const address = drill + '&pins=distribution&pins=table&motionEquipment=PHOTO0105';
const chartId = 'hw-overview-runs-trend';
const days = ['19', '20', '21', '22', '23', '24', '25'];
const binCounts = [[30, 0], [20, 10], [10, 20], [0, 30], [30, 0], [30, 0], [0, 60]];
const aggregates: HwTimeMotionDays = {
  bounds: { lower: null, upper: null },
  bins: [{ start: 2, end: 3, count: 120 }, { start: 3, end: 4, count: 120 }],
  days: days.map((day, index) => ({
    date: `2026-09-${day}`,
    binCounts: binCounts[index]!,
    equipment: [{ equipmentId: 'PHOTO0105', count: index === 6 ? 60 : 30, sumSeconds: index === 6 ? 180 : 90 }],
  })),
};

function respond(request: MenuQuery) {
  const response = answer(request);
  if (request.endpoint === 'hwTime.motionDays') return { ...response, outcome: 'ok' as const, data: aggregates };
  if (request.endpoint !== 'hwTime.runs') return response;
  const runs = response.data as HwTimeRuns;
  return { ...response, data: {
    ...runs, daily: days.flatMap(day => runs.daily.map(row => ({ ...row, at: `2026-09-${day}T12:00:00` }))),
  } };
}

beforeEach(() => {
  HTMLElement.prototype.scrollIntoView ??= vi.fn();
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  requests.length = 0;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

const panel = (id: string) => screen.getByRole('region', { name: `panel ${id}` });
const trend = () => within(screen.getByTestId('hw-overview-trend'));
const linked = '구간 분포 연결됨';
const detached = '구간 분포 연결 해제됨';
/** One key press on a range handle, released: the range is settled. */
const press = (handle: HTMLElement, key: string) => { fireEvent.keyDown(handle, { key }); fireEvent.keyUp(handle, { key }); };
const linkButton = (name: string) => trend().getByRole('button', { name });

function expectDistribution(bins: number[]) {
  const distribution = within(panel('motion-distribution'));
  expect(distribution.queryByText(/조회 기간 전체|선택 구간/)).toBeNull();
  expect(JSON.parse(distribution.getByTestId('hw-motion-distribution').textContent!).bins.map(
    (bin: { count: number }) => bin.count,
  )).toEqual(bins);
}

it.each([
  { lang: 'ko', title: '구간 분포', linkedState: '연결됨', detachedState: '연결 해제됨' },
  { lang: 'en', title: 'Range distribution', linkedState: 'linked', detachedState: 'unlinked' },
])('names the rendered receiver and both states in the $lang toolbar without moving focus', async ({ lang, title, linkedState, detachedState }) => {
  const storage = memoryStorage();
  storage.setItem('platform:lang', lang);
  vi.stubGlobal('localStorage', storage);
  await renderOverview(address, respond);
  const receiver = within(panel('motion-distribution')).getByRole('region', { name: title });
  const renderedTitle = receiver.getAttribute('aria-label');
  const on = `${renderedTitle} ${linkedState}`;
  const off = `${renderedTitle} ${detachedState}`;
  const button = linkButton(on);
  expect(button.textContent).toBe(on);
  expect(button.getAttribute('aria-pressed')).toBe('true');
  button.focus();
  fireEvent.click(button);
  expect(linkButton(off)).toBe(button);
  expect(button.textContent).toBe(off);
  expect(button.getAttribute('aria-pressed')).toBe('false');
  expect(document.activeElement).toBe(button);
});

it('reuses the scoped distribution while applying, detaching, clearing and relinking the live trend range', async () => {
  const components = await import('@ap/components');
  const chart = vi.spyOn(components, 'AnalysisChart');
  const workspace = vi.spyOn(components, 'PanelWorkspace');
  const distributionRenders = () => chart.mock.calls.filter(([props]) => props.chartId === 'hw-motion-distribution').length;
  await renderOverview(address, respond, { realChart: chartId });
  const source = screen.getByTestId('hw-overview-trend');
  const start = await trend().findByRole('slider', { name: '구간 시작' });
  const end = trend().getByRole('slider', { name: '구간 끝' });
  const clear = trend().getByRole('button', { name: '구간 지우기' });
  const range = source.querySelector('[data-motion-range]');
  const tabs = screen.getAllByRole('tab');
  const panels = ['motion-breakdown', 'motion-distribution', 'motion-equipment', 'default-trend', 'table'].map(panel);
  const originalQuery = new URLSearchParams(window.location.search);
  originalQuery.sort();
  const baseline = requests.length;
  expect(requests.filter(request => request.endpoint === 'hwTime.motionDays')).toEqual([
    expect.objectContaining({ params: { moduleType: 'PM', drillModule: 'PM1', drillMotion: 'Chuck', motionEquipment: ['PHOTO0105'] },
      context: expect.objectContaining({ from: '2026-09-19T09:00:00', to: '2026-09-26T09:00:00' }) }),
  ]);
  expectDistribution([120, 120]);

  press(start, 'ArrowRight');
  for (let day = 0; day < 3; day++) press(end, 'ArrowLeft');
  expect(range?.textContent).toBe('09-20 → 09-22');
  expectDistribution([30, 60]);

  fireEvent.click(linkButton(linked));
  expect(range?.textContent).toBe('09-20 → 09-22');
  await waitFor(() => expectDistribution([120, 120]));
  await settle();
  const detachedRenders = distributionRenders();
  const workspaceRenders = workspace.mock.calls.length;
  expect(detachedRenders).toBeGreaterThan(0);
  expect(workspaceRenders).toBeGreaterThan(0);

  fireEvent.keyDown(start, { key: 'ArrowRight' });
  expect(range?.textContent).toBe('09-21 → 09-22');
  expectDistribution([120, 120]);
  expect(within(screen.getByRole('region', { name: '분석 선택 요약' })).getByText(/60회차/)).toBeTruthy();
  expect(within(panel('motion-equipment')).getByRole('cell', { name: '60' })).toBeTruthy();
  await settle();
  expect(workspace.mock.calls).toHaveLength(workspaceRenders);
  expect.soft(distributionRenders(), 'detached renders after a held range move').toBe(detachedRenders);
  fireEvent.keyUp(start, { key: 'ArrowRight' });
  expect(new URLSearchParams(location.search).get('trendRange')).toBe('09-21/09-22');

  fireEvent.click(clear);
  expect(range?.textContent).toBe('전체 기간');
  expectDistribution([120, 120]);
  expect(new URLSearchParams(location.search).has('trendRange')).toBe(false);
  for (let day = 0; day < 2; day++) press(start, 'ArrowRight');
  for (let day = 0; day < 3; day++) press(end, 'ArrowLeft');
  expect(range?.textContent).toBe('09-21 → 09-22');
  expectDistribution([120, 120]);

  fireEvent.click(trend().getByRole('radio', { name: '나눠 보기' }));
  expect(trend().getByRole('grid')).toBeTruthy();
  fireEvent.click(linkButton(detached));
  await waitFor(() => expectDistribution([10, 50]));
  const relinkedQuery = new URLSearchParams(window.location.search);
  expect(relinkedQuery.get('trendRange')).toBe('09-21/09-22');
  relinkedQuery.delete('trendRange');
  relinkedQuery.sort();
  expect(relinkedQuery.toString()).toBe(originalQuery.toString());
  expect(new URLSearchParams(location.search).get('motionEquipment')).toBe('PHOTO0105');
  screen.getAllByRole('tab').forEach((tab, index) => expect(tab).toBe(tabs[index]));
  ['motion-breakdown', 'motion-distribution', 'motion-equipment', 'default-trend', 'table']
    .forEach((id, index) => expect(panel(id)).toBe(panels[index]));
  await settle();
  expect(requests.slice(baseline)).toEqual([expect.objectContaining({
    endpoint: 'hwTime.motionDays', params: { moduleType: 'PM', drillModule: 'PM1', drillMotion: 'Chuck' },
  })]);
});

it('isolates the receiver from a shared Brush while detached and relinks to the cleared source', async () => {
  await renderOverview(address + '&trendRange=09-20/09-22', respond);
  expectDistribution([30, 60]);
  fireEvent.click(linkButton(linked));
  expect(new URLSearchParams(location.search).get('distributionLink')).toBe('detached');
  expect(new URLSearchParams(location.search).get('trendRange')).toBe('09-20/09-22');
  await waitFor(() => expectDistribution([120, 120]));
  fireEvent.click(trend().getByRole('button', { name: '구간 지우기' }));
  expect(new URLSearchParams(location.search).has('trendRange')).toBe(false);
  fireEvent.click(linkButton(detached));
  expect(new URLSearchParams(location.search).has('distributionLink')).toBe(false);
  await waitFor(() => expectDistribution([120, 120]));
});

it('restores a detached receiver independently of an address-carried Brush', async () => {
  await renderOverview(address + '&trendRange=09-20/09-22&distributionLink=detached', respond);
  expect(linkButton(detached).getAttribute('aria-pressed')).toBe('false');
  expectDistribution([120, 120]);
  expect(within(screen.getByRole('region', { name: '분석 선택 요약' })).getByText(/90회차/)).toBeTruthy();
  fireEvent.click(linkButton(detached));
  await waitFor(() => expectDistribution([30, 60]));
  expect(new URLSearchParams(location.search).get('trendRange')).toBe('09-20/09-22');
});

it('clearing an applied date relinks the distribution to the existing Brush', async () => {
  await renderOverview(address + '&pins=equipmentDays&date=2026-09-20&trendRange=09-20/09-22&distributionLink=detached', respond);
  expect(linkButton(detached)).toBeTruthy();
  fireEvent.click(await screen.findByRole('button', { name: '날짜 09-20 필터 해제' }));
  expect(linkButton(linked)).toBeTruthy();
  await waitFor(() => expectDistribution([30, 60]));
  expect(new URLSearchParams(location.search).get('trendRange')).toBe('09-20/09-22');
});

it('captures the menu view and replaces its workbench keys when switching between saved views', async () => {
  const source = 'PHOTO0103/PM/PM1/Chuck';
  const peer = 'PHOTO0105/PM/PM1/Chuck';
  const page = new URLSearchParams([['compareSource', source], ['compareSource', peer], ['compareActive', peer], ['distributionLink', 'detached']]);
  const savedViews = createFakeSavedViewStore([testSavedView({
    id: 'legacy', kind: 'menu-view', menuId: 'hw-time', menuSchemaVersion: 1, savedScopeId: 'MEM',
    context: { roomNames: ['PHOTO'], from: '2026-09-19T09:00:00', to: '2026-09-26T09:00:00' },
    page: [...new URLSearchParams(drill.slice(1))],
  }), testSavedView({
    id: 'other-period', kind: 'condition-set', savedScopeId: 'MEM',
    context: { roomNames: ['PHOTO'], from: '2026-09-20T09:00:00', to: '2026-09-26T09:00:00' },
  })]);
  let views: SavedViews | undefined;
  function ViewProbe() {
    views = useSavedViews();
    return null;
  }
  await renderOverview(`${drill}&${page}`, respond, { savedViews, children: <ViewProbe /> });
  await waitFor(() => expect(views?.status).toBe('ready'));
  await act(async () => {
    expect(await views?.saveAs({ name: 'Workbench', kind: 'menu-view' })).toMatchObject({
      ok: true, value: { view: { page: expect.arrayContaining([...page]) } },
    });
  });
  const savedId = views?.selected?.view.id;
  expect(savedId).toBeDefined();
  await act(async () => { expect(await views?.select('legacy')).toMatchObject({ ok: true }); });
  expect(linkButton(linked)).toBeTruthy();
  expect(screen.queryByRole('tablist', { name: '다른 설비와 비교' })).toBeNull();
  await act(async () => { expect(await views?.select(savedId!)).toMatchObject({ ok: true }); });
  expect(linkButton(detached)).toBeTruthy();
  expect(screen.getByRole('tab', { name: 'PHOTO0105 · PM1 · Chuck', selected: true })).toBeTruthy();
  expect(new URLSearchParams(location.search).getAll('compareSource')).toEqual([source, peer]);

  await act(async () => { expect(await views?.select('other-period')).toMatchObject({ ok: true }); });
  const applied = new URLSearchParams(location.search);
  expect(applied.get('from')).toBe('2026-09-20T09:00:00');
  for (const key of ['compareSource', 'compareActive', 'distributionLink']) expect(applied.has(key)).toBe(false);
});

describe('the focus after a range is cleared', () => {
  const range = '&trendRange=09-20/09-22';
  const real = { realWorkspace: true, realChart: chartId };
  const failed = (request: MenuQuery) => (request.endpoint === 'hwTime.runs' ? { ...answer(request), outcome: 'forbidden' as const, data: null } : respond(request));
  const trendPanel = () => screen.getByTestId('hw-overview-trend').closest<HTMLElement>('[data-dock-panel]')!;
  const plot = () => within(trendPanel()).getAllByRole('group', { name: '차트 지점' })[0]!;
  const pageContent = () => document.querySelector('[data-platform-page-content]');
  // The dock draws the head of the overlay chart in its tab bar, outside the panel body.
  const head = () => screen.getByRole('button', { name: '구간 지우기' });
  const view = (name: string) => screen.getByRole('radio', { name });
  const line = () => within(screen.getByRole('region', { name: '분석 선택 요약' })).getByRole('button', { name: '구간 지우기' });
  const cleared = () => waitFor(() => { expect(new URLSearchParams(location.search).has('trendRange')).toBe(false); });
  const press = async (button: HTMLElement) => { button.focus(); expect(document.activeElement).toBe(button); fireEvent.click(button); await cleared(); };

  it('goes to the trend plot from the panel head', async () => {
    await renderOverview(drill + range, respond, real);
    await trend().findByRole('slider', { name: '구간 시작' });
    await press(head());
    expect(head().hasAttribute('disabled')).toBe(true);
    expect(document.activeElement).toBe(plot());
  });

  it('goes to the trend panel in the split view, which has no plot of its own', async () => {
    await renderOverview(drill + range, respond, real);
    fireEvent.click(view('나눠 보기'));
    await press(head());
    expect(document.activeElement).toBe(trendPanel());
  });

  it('goes to the trend panel when the cleared range turns the overlay back into the split view', async () => {
    await renderOverview(drill + '&trend=PM2/Chuck' + range, respond, real);
    expect((await screen.findByRole('radio', { name: '겹쳐 보기' })).getAttribute('aria-checked')).toBe('true');
    await press(head());
    expect(view('나눠 보기').getAttribute('aria-checked')).toBe('true');
    expect(document.activeElement).toBe(trendPanel());
  });

  it('goes to the trend panel from the summary line, whose button leaves with the range', async () => {
    await renderOverview(drill + range, failed, real);
    const button = line();
    await press(button);
    expect(button.isConnected).toBe(false);
    const dock = document.activeElement as HTMLElement;
    expect([dock.dataset.dockPanel, dock.dataset.dockVisible]).toEqual(['default-trend', 'true']);
  });

  it('goes to the page when the trend panel is hidden', async () => {
    await renderOverview(drill + range, failed, real);
    fireEvent.contextMenu(document.querySelector('[role="tab"][data-tab-panel-id="default-trend"]')!);
    fireEvent.click(await screen.findByRole('menuitem', { name: '숨기기' }));
    await waitFor(() => { expect(document.querySelector('[data-dock-panel="default-trend"][data-dock-visible="true"]')).toBeNull(); });
    await settle();
    await press(line());
    expect(document.activeElement).toBe(pageContent());
  });

  /** The page's own writer, and edits that hold every push until the person answers. */
  let setPage: ReturnType<typeof usePlatform>['setPage'];
  let edit: (dirty: boolean) => void;
  let question: ReturnType<typeof useLeaveRequest>;
  function Editor() {
    const [dirty, setDirty] = useState(false);
    useUnsavedGuard(dirty, { leaves: 'address' });
    ({ setPage } = usePlatform());
    question = useLeaveRequest();
    edit = next => { act(() => { setDirty(next); }); };
    return null;
  }
  const inAddress = () => new URLSearchParams(location.search).get('trendRange');
  const apply = () => { act(() => { setPage({ trendRange: '09-20/09-22' }); }); };

  it.each(['cancelled', 'refused'] as const)('leaves nothing behind for a later Back when the clear was %s', async how => {
    await renderOverview(drill, respond, { ...real, children: <Editor /> });
    apply();
    edit(true);
    // A write asked for while another waits for its answer is refused.
    if (how === 'refused') act(() => { setPage({ trendRange: '09-20/09-23' }); });
    head().focus();
    fireEvent.click(head());
    expect(question).not.toBeNull();
    act(() => { question!.cancel(); });
    expect(inAddress()).toBe('09-20/09-22');
    edit(false);
    head().blur();
    act(() => { history.back(); });
    await cleared();
    expect(document.activeElement).toBe(document.body);
  });

  it('moves the focus once a held clear is confirmed', async () => {
    await renderOverview(drill, respond, { ...real, children: <Editor /> });
    apply();
    edit(true);
    head().focus();
    fireEvent.click(head());
    expect(inAddress()).toBe('09-20/09-22');
    act(() => { question!.confirm(); });
    await cleared();
    expect(document.activeElement).toBe(plot());
  });

  it('leaves nothing behind for a later Back when the address had no range to clear', async () => {
    await renderOverview(drill, respond, { ...real, children: <Editor /> });
    // A held key previews a range that is not in the address yet.
    fireEvent.keyDown(await trend().findByRole('slider', { name: '구간 시작' }), { key: 'ArrowRight' });
    head().focus();
    expect(document.activeElement).toBe(head());
    fireEvent.click(head());
    expect(inAddress()).toBeNull();
    head().blur();
    apply();
    expect(document.activeElement).toBe(document.body);
    act(() => { history.back(); });
    await cleared();
    expect(document.activeElement).toBe(document.body);
  });

  it('drops the request when the step changes before the clear is drawn', async () => {
    await renderOverview(drill + range, respond, { ...real, children: <Editor /> });
    await trend().findByRole('slider', { name: '구간 시작' });
    const button = head();
    button.focus();
    act(() => { fireEvent.click(button); setPage({ drillModule: 'PM2' }); });
    await cleared();
    expect(new URLSearchParams(location.search).get('drillModule')).toBe('PM2');
    expect(document.activeElement === button || isFocusUnclaimed()).toBe(true);
  });

  it('stays where it is when the button did not have it, or something else cleared the range', async () => {
    let setPage: ReturnType<typeof usePlatform>['setPage'] | undefined;
    function Other() { ({ setPage } = usePlatform()); return <button>Elsewhere</button>; }
    await renderOverview(drill, respond, { ...real, children: <Other /> });
    const elsewhere = screen.getByRole('button', { name: 'Elsewhere' });
    const apply = () => { act(() => { setPage!({ trendRange: '09-20/09-22' }); }); };
    apply();
    elsewhere.focus();
    fireEvent.click(head());
    await cleared();
    expect(document.activeElement).toBe(elsewhere);
    apply();
    act(() => { setPage!({ trendRange: null }); });
    await cleared();
    expect(document.activeElement).toBe(elsewhere);
    apply();
    act(() => { history.back(); });
    await cleared();
    expect(document.activeElement).toBe(elsewhere);
    // A clear that was asked for from the head leaves nothing behind for a later one.
    apply();
    await press(head());
    apply();
    elsewhere.focus();
    elsewhere.blur();
    act(() => { setPage!({ trendRange: null }); });
    await cleared();
    expect(document.activeElement).toBe(document.body);
  });
});
