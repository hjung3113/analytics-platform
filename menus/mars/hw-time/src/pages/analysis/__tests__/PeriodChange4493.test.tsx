// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { usePlatform } from '@ap/kernel';
import { createFakeSavedViewStore, memoryStorage, testSavedView, useSavedViews, type SavedViews } from '@ap/kernel/testing';
import { answer, openPanelPicker, renderOverview, settle } from '../test-support';

const PERIODS = ['2026-09-19T09:00:00', '2026-09-20T09:00:00'];
const compared = 'PHOTO0103/PM/PM1/Pump';
/** What another period starts afresh, and what stays around it (#4493 Q6). */
function Period() {
  const { setGlobal, setPage } = usePlatform();
  return [<button key="compare" onClick={() => setPage({ moduleType: 'PM', compareSource: [compared] })}>compare</button>, <button key="trend" onClick={() => setPage({ trend: 'PM2/Pump' })}>trend</button>, ...PERIODS.map((from, index) => <button key={from} onClick={() => setGlobal({ from })}>{`period ${index + 1}`}</button>)];
}
await vi.hoisted(async () => { (await import('@ap/components/testing/engines')).mockEchartsCanvas(); });
beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); vi.stubGlobal('sessionStorage', memoryStorage()); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

const click = async (name: string) => { fireEvent.click(await screen.findByRole('button', { name })); await settle(); };
const workspaceNode = () => document.querySelector('[data-panel-workspace]');

it('folds the hierarchy again on a period already read, while the workspace keeps its place and layout', async () => {
  await renderOverview('', undefined, { realWorkspace: true, children: <Period /> });
  // Both periods are read once, so the last change waits for no data.
  await click('period 2');
  await waitFor(() => expect(workspaceNode()).not.toBeNull());
  await click('계층 최대화');
  const folded = () => within(screen.getByRole('tree', { name: '계층' })).queryByRole('button', { name: 'PM 펼치기' }) !== null;
  fireEvent.click(screen.getByRole('button', { name: 'PM 펼치기' }));
  const before = workspaceNode();
  expect(folded()).toBe(false);
  await click('period 1');
  expect(folded()).toBe(true);
  expect(workspaceNode()).toBe(before);
  expect(screen.getByRole('button', { name: '원래 크기로' })).toBeTruthy();
});

it('keeps a hidden panel hidden through a period not read yet, which mounts the workspace again', async () => {
  await renderOverview('&moduleType=PM', undefined, { realWorkspace: true, showDetail: true, children: <Period /> });
  fireEvent.click(within(await openPanelPicker()).getByRole('option', { name: '원본 표' }));
  await settle();
  const tab = () => document.querySelector('[role="tab"][data-tab-panel-id="table"]');
  const before = workspaceNode();
  const command = async (name: string) => {
    fireEvent.keyDown(tab()!, { key: 'F10', shiftKey: true });
    fireEvent.click(await screen.findByRole('menuitem', { name }));
  };
  // An edited connection keeps the table through the period change.
  await command('패널 설정');
  fireEvent.click(within(await screen.findByRole('dialog', { name: '원본 표' })).getByRole('radio', { name: '무시' }));
  await command('숨기기');
  await settle();
  expect(tab()).toBeNull();
  await click('period 2');
  await waitFor(() => expect(workspaceNode()).not.toBeNull());
  await settle();
  expect(workspaceNode()).not.toBe(before);
  expect(screen.getByRole('button', { name: '숨긴 패널 1' })).toBeTruthy();
  expect(tab()).toBeNull();
});

it('draws the equipment comparison afresh on a period already read', async () => {
  await renderOverview(`&moduleType=PM&compareSource=${compared}`, request => {
    const response = answer(request);
    if (request.endpoint !== 'hwTime.runs') return response;
    const at = '2026-09-22T12:00:00';
    return { ...response, data: { points: [{ id: 'source', equipmentId: 'PHOTO0103', moduleId: 'PM1', motion: 'Pump', seconds: 5, at }], daily: [], shown: 1, total: 1, bounds: [] } };
  }, { realChart: 'hw-equipment-comparison', children: <Period /> });
  const panel = () => within(screen.getByRole('region', { name: '다른 설비와 비교' }));
  const table = () => panel().getByRole('button', { name: '표로 보기' }).getAttribute('aria-pressed');
  await click('period 2');
  await click('compare');
  await waitFor(() => expect(table()).toBe('false'));
  fireEvent.click(panel().getByRole('button', { name: '표로 보기' }));
  expect(table()).toBe('true');
  // Back past the comparison and the period to the first address, whose answers are all there.
  act(() => { window.history.go(-2); });
  await waitFor(() => expect(new URLSearchParams(location.search).get('from')).toBe('2026-09-19T09:00:00'));
  expect(table()).toBe('false');
});

const tab = (id: string) => document.querySelector(`[role="tab"][data-tab-panel-id="${id}"]`);
/** The tab in front of the group that the current chart and the trend share. */
const front = () => ['current', 'trend'].filter(id => tab(id)?.getAttribute('aria-selected') === 'true');
const toFront = async (id: string) => {
  fireEvent.keyDown(tab(id)!, { key: 'Enter' });
  await settle();
  expect(front()).toEqual([id]);
};

it.each([
  ['brings the trend forward for a view of another period already read', 1, [], ['trend']],
  ['brings the trend forward for a view one drill step further', 0, [['moduleType', 'PM']], ['trend']],
  ['keeps the front tab of a view with the same conditions', 0, [], ['current']],
] satisfies [string, number, [string, string][], string[]][])('%s', async (_, periodOfA, furtherInB, expected) => {
  const view = (id: string, from = PERIODS[0]!, further: [string, string][] = []) => testSavedView({
    id, kind: 'menu-view', menuId: 'hw-time', menuSchemaVersion: 1, savedScopeId: 'MEM',
    context: { roomNames: ['PHOTO'], from, to: '2026-09-26T09:00:00' },
    page: [...further, ['trend', 'PM2/Pump']], chartOptions: {}, layout: null, panels: { version: 1, instances: [] },
  });
  let views!: SavedViews;
  function Views() { views = useSavedViews(); return null; }
  await renderOverview('', undefined, { realWorkspace: true, savedViews: createFakeSavedViewStore([view('a', PERIODS[periodOfA]), view('b', PERIODS[0], furtherInB)]), children: <Views /> });
  await waitFor(() => expect(views.status).toBe('ready'));
  const open = async (id: string) => {
    await act(async () => { expect(await views.select(id)).toMatchObject({ ok: true }); });
    await waitFor(() => expect(tab('trend')).not.toBeNull());
    await settle();
  };
  await open('a');
  await open('b');
  await toFront('current');
  const before = workspaceNode();
  await open('a');
  await toFront('trend');
  await open('b');
  expect(workspaceNode()).toBe(before);
  expect(front()).toEqual(expected);
});

/** Every way back to the workspace: which of the two is in front after each gesture, with the current chart brought forward before each one. */
type Gesture = (at: { open: (id: string) => Promise<void>; page: (patch: Parameters<ReturnType<typeof usePlatform>['setPage']>[0]) => void }) => Promise<void>;
type Arrival = readonly [name: string, gestures: readonly (readonly [gesture: Gesture, front: string])[]];
/** Waits for the entry itself: the visible address leaves out the trend and the row, so it can be the same before and after. */
const goBack = () => act(async () => {
  const arrived = new Promise(resolve => { window.addEventListener('popstate', resolve, { once: true }); });
  window.history.back();
  await arrived;
});
it.each<Arrival>([
  ['a view with another trend at the same place', [[({ open }) => open('other'), 'trend']]],
  ['a view without a trend, then the first view again', [[({ open }) => open('none'), 'current'], [({ open }) => open('same'), 'trend']]],
  ['the same view again', [[({ open }) => open('same'), 'current']]],
  ['a step down that keeps the trend, and Back', [[async ({ page }) => { page({ moduleType: 'PM', trend: 'PM2/Pump' }); }, 'trend'], [goBack, 'trend']]],
  // The Module step draws the trend in a row of its own, so no tab of it is left to bring forward.
  ['the Module step, and Back', [[async ({ page }) => { page({ moduleType: 'PM', drillMotion: 'Chuck', drillModule: 'PM1', trend: 'PM2/Pump' }); }, 'current'], [goBack, 'trend']]],
  ['the workspace drawn again after a warning, at the same place with the same trend', [[async ({ page }) => {
    page({ row: 'not a row' });
    await waitFor(() => expect(workspaceNode()).toBeNull());
    await goBack();
    await waitFor(() => expect(workspaceNode()).not.toBeNull());
  }, 'trend']]],
])('arrives with the right tab in front: %s', async (_, gestures) => {
  const view = (id: string, page: [string, string][]) => testSavedView({
    id, kind: 'menu-view', menuId: 'hw-time', menuSchemaVersion: 1, savedScopeId: 'MEM',
    context: { roomNames: ['PHOTO'], from: PERIODS[0]!, to: '2026-09-26T09:00:00' },
    page, chartOptions: {}, layout: null, panels: { version: 1, instances: [] },
  });
  let views!: SavedViews, page!: ReturnType<typeof usePlatform>['setPage'];
  function Probe() { views = useSavedViews(); page = usePlatform().setPage; return null; }
  await renderOverview('', undefined, { realWorkspace: true, children: <Probe />,
    savedViews: createFakeSavedViewStore([view('same', [['trend', 'PM2/Pump']]), view('other', [['trend', 'PM1/Chuck']]), view('none', [])]) });
  await waitFor(() => expect(views.status).toBe('ready'));
  const open = async (id: string) => { await act(async () => { expect(await views.select(id)).toMatchObject({ ok: true }); }); };
  await open('same');
  await waitFor(() => expect(tab('trend')).not.toBeNull());
  await settle();
  for (const [gesture, expected] of gestures) {
    await toFront('current');
    await gesture({ open, page: patch => { act(() => { page(patch); }); } });
    await settle();
    expect(front()).toEqual([expected]);
  }
});

/** The same trend is open in both periods, both are read, and the address of the second one is shown. */
async function trendInBothPeriods() {
  await renderOverview('&trend=PM2/Pump', undefined, { realWorkspace: true, children: <Period /> });
  await click('period 2');
  await waitFor(() => expect(workspaceNode()).not.toBeNull());
  // Another period drops the trend, so it is opened again there.
  await click('trend');
}
/** Back past the trend and the period, in the workspace that stays. */
async function backToFirstPeriod() {
  const before = workspaceNode();
  act(() => { window.history.go(-2); });
  await waitFor(() => expect(new URLSearchParams(location.search).get('from')).toBe(PERIODS[0]));
  await settle();
  expect(workspaceNode()).toBe(before);
}

it('brings a trend carried over by Back forward on a period already read, and leaves the focus in place', async () => {
  await trendInBothPeriods();
  await toFront('current');
  const button = screen.getByRole('button', { name: 'period 1' });
  button.focus();
  await backToFirstPeriod();
  expect(front()).toEqual(['trend']);
  expect(document.activeElement).toBe(button);
});

it('leaves a hidden trend hidden on a period already read', async () => {
  await trendInBothPeriods();
  fireEvent.keyDown(tab('trend')!, { key: 'F10', shiftKey: true });
  fireEvent.click(await screen.findByRole('menuitem', { name: '숨기기' }));
  await settle();
  await backToFirstPeriod();
  expect(screen.getByRole('button', { name: '숨긴 패널 1' })).toBeTruthy();
  expect(tab('trend')).toBeNull();
});

it('leaves another panel maximized on a period already read', async () => {
  await trendInBothPeriods();
  await toFront('current');
  await click('계층 최대화');
  await backToFirstPeriod();
  expect(screen.getByRole('button', { name: '원래 크기로' })).toBeTruthy();
});

/** The layout, and with it a maximized panel, belongs to the Scope and the bound view: another view id ends it, whatever the conditions. */
it.each<[name: string, from: string, gesture: (views: SavedViews) => Promise<unknown>, stays: boolean]>([
  ['stays for the same view again', 'a', views => views.select('a'), true],
  ['ends with another view of the same conditions', 'a', views => views.select('b'), false],
  ['ends with a Save As of a readable view', 'a', views => views.saveAs({ name: 'Copy', kind: 'menu-view' }), false],
  ['ends with a Save As that replaces an unreadable view', 'unreadable', views => views.saveAs({ name: 'Copy', kind: 'menu-view' }), false],
  ['ends when the view is let go', 'a', async views => { views.clearSelection(); }, false],
])('a maximized hierarchy %s', async (_, from, gesture, stays) => {
  const view = (id: string, panelsUnreadable?: true) => testSavedView({
    id, kind: 'menu-view', menuId: 'hw-time', menuSchemaVersion: 1, savedScopeId: 'MEM',
    context: { roomNames: ['PHOTO'], from: PERIODS[0]!, to: '2026-09-26T09:00:00' },
    page: [['moduleType', 'PM']], chartOptions: {}, layout: null, panels: panelsUnreadable ? null : { version: 1, instances: [] }, panelsUnreadable,
  });
  let views!: SavedViews;
  function Views() { views = useSavedViews(); return null; }
  await renderOverview('', undefined, { realWorkspace: true, savedViews: createFakeSavedViewStore([view('a'), view('b'), view('unreadable', true)]), children: <Views /> });
  await waitFor(() => expect(views.status).toBe('ready'));
  await act(async () => { expect(await views.select(from)).toMatchObject({ ok: true }); });
  await settle();
  const notice = () => screen.queryByText('저장된 패널 구성을 읽을 수 없어 기본 패널로 열었습니다.') !== null;
  expect(notice()).toBe(from === 'unreadable');
  // Only changed panels can replace what could not be read.
  fireEvent.click(within(await openPanelPicker()).getByRole('option', { name: '원본 표' }));
  await settle();
  await click('계층 최대화');
  expect(screen.getByRole('button', { name: '원래 크기로' })).toBeTruthy();
  const before = views.selected?.view.id;
  await act(async () => { await gesture(views); });
  await settle();
  expect(views.selected?.view.id === before).toBe(stays);
  expect(screen.queryByRole('button', { name: '원래 크기로' }) !== null).toBe(stays);
  expect(notice()).toBe(false);
});

it('ends a maximized hierarchy when Back opens a trend that was closed', async () => {
  await renderOverview('&trend=PM2/Pump', undefined, { realWorkspace: true });
  fireEvent.keyDown(tab('trend')!, { key: 'F10', shiftKey: true });
  fireEvent.click(await screen.findByRole('menuitem', { name: '삭제' }));
  await settle();
  expect(tab('trend')).toBeNull();
  await click('계층 최대화');
  expect(screen.getByRole('button', { name: '원래 크기로' })).toBeTruthy();
  await goBack();
  await settle();
  expect(front()).toEqual(['trend']);
  expect(screen.queryByRole('button', { name: '원래 크기로' })).toBeNull();
});
