import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { startAppHost } from '@ap/app-host';
import { preloadWorkspaceEngines } from '@ap/components';
import { I18nProvider, PlatformProvider } from '@ap/kernel';
import { useHostPlatform, useSavedViews } from '@ap/kernel/host';
import type { SavedViewListItem } from '@ap/contracts';
import { createFakeSavedViewStore, memoryStorage, settleQueries, testAdapter, testSavedView } from '@ap/kernel/testing';
import { AppShell, GlobalContextBar, RouteOutlet } from '@ap/shell';
import { createAssembly, type Assembly } from '#platform-assembly';
import { EQUIPMENT_AXES } from '../../equipmentAxes';
import { registry } from '../../menus';

// Two tabs of HW Time and one saved view with a chart (#4725): the real menu, tab strip, view selector and save menu.
// `settle` waits until every call is answered, so the mock's delay is only waiting. A test of a waiting state holds the reply itself.
vi.stubEnv('VITE_MOCK_LATENCY', '0');
await vi.hoisted(async () => (await import('@ap/components/testing/engines')).mockEchartsCanvas());
// `main` registers the panels one menu lends another; the host it would start is replaced by the mount below.
vi.mock('@ap/app-host', async original => {
  const appHost = await original<typeof import('@ap/app-host')>();
  return { ...appHost, startAppHost: async ({ declarations, onAssembly }: Parameters<typeof startAppHost>[0]) => {
    onAssembly?.({ adapter: testAdapter(), topBarTools: null }, appHost.buildRegistry(declarations));
  } };
});
vi.setConfig({ testTimeout: 60_000 });
configure({ asyncUtilTimeout: 10_000 });

const HW = '/mars/hw-time?view=overview&v=1&scopeId=MEM&from=2026-09-19T09:00:00&to=2026-09-26T09:00:00&roomNames=PHOTO&moduleType=PM&drillMotion=Pump&drillModule=PM1';
const chartView = (id = 'Chart') => testSavedView<'menu-view'>({
  id, name: id, kind: 'menu-view', menuId: 'hw-time', menuSchemaVersion: 1, savedScopeId: 'MEM', chartOptions: {}, layout: null,
  context: { from: '2026-09-19T09:00:00', to: '2026-09-26T09:00:00', roomNames: ['PHOTO'] }, page: [['moduleType', 'PM'], ['drillMotion', 'Pump'], ['drillModule', 'PM1']],
  panels: { version: 1, instances: [{ id: 'chart-1', inputs: [], outputs: [], source: { kind: 'chart', config: { version: 1, kind: 'bar', x: { field: 'equipment', type: 'category' }, measures: [{ field: 'moduleSeconds' }] } } }] },
});

let unanswered = 0;
const settle = async () => {
  for (let quiet = 0; quiet < 3;) {
    await settleQueries();
    await act(async () => { await vi.dynamicImportSettled(); await new Promise(resolve => { setTimeout(resolve, 10); }); });
    quiet = unanswered ? 0 : quiet + 1;
  }
};
let store: ReturnType<typeof createFakeSavedViewStore>;
let host: ReturnType<typeof useHostPlatform>;
let views: ReturnType<typeof useSavedViews>;
function Host() { host = useHostPlatform(); views = useSavedViews(); return null; }
/** The list of tabs lives as long as the document, one per person, so each test is another person. */
let person = 0;
/** Told when the session is renewed. */
const listeners = new Set<() => void>();
/** The window with what it has stored: the first call opens it, a later one after `cleanup` reloads it. */
async function draw() {
  const { adapter: assembled } = await createAssembly({ registry }) as Assembly;
  unanswered = 0;
  const session = assembled.session();
  const mine = { ...session, user: { ...session.user, id: `${session.user.id}-${person}` } };
  const adapter = new Proxy(assembled, { get(target, key) {
    if (key === 'session') return () => mine;
    if (key === 'subscribe') return (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
    const port: unknown = Reflect.get(target, key);
    if (typeof port !== 'function') return port;
    return (...args: unknown[]) => {
      const answer: unknown = Reflect.apply(port, target, args);
      if (!(answer instanceof Promise)) return answer;
      unanswered++;
      return answer.finally(() => { unanswered--; });
    };
  } });
  render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter} equipmentAxes={EQUIPMENT_AXES} savedViews={store} mainTabs slots={{ contextBar: <GlobalContextBar /> }}>
    <AppShell><RouteOutlet /><Host /></AppShell>
  </PlatformProvider></I18nProvider>);
  await settle();
}

/** Role queries over a whole screen take most of a test's time, so controls are looked up by their label. */
const labelled = (selector: string, name: string | RegExp) => [...document.querySelectorAll<HTMLElement>(selector)].find(node => {
  const label = node.getAttribute('aria-label') ?? node.textContent!;
  return (typeof name === 'string' ? label === name : name.test(label)) && !node.closest('[aria-hidden="true"], [inert]');
});
const control = (selector: string, name: string | RegExp) => { const found = labelled(selector, name); expect(found, String(name)).toBeDefined(); return found!; };
/** The query bar folds itself when the page is used, so its controls are opened first and used in the same step. */
const inBar = (name: string | RegExp, use: (control: HTMLElement) => void) => waitFor(() => {
  const folded = labelled('button', '조회 조건 펼치기');
  if (folded) fireEvent.click(folded);
  use(control('button', name));
});
const click = async (node: HTMLElement) => { fireEvent.click(node); await settle(); };
const cards = () => within(screen.getByRole('tablist', { name: '열린 탭' })).getAllByRole('tab');
const chartsOnScreen = () => [...document.querySelectorAll('[data-dock-panel^="saved-instance-chart-"]')].length;
/** The view the bar names, what is on the screen, and the charts the store holds. */
async function seen() {
  let named = '';
  await inBar(/^저장된 뷰: /, button => { named = button.getAttribute('aria-label')!.replace('저장된 뷰: ', ''); });
  const view = store.rows.get('Chart')!;
  return { open: named === 'Chart', changed: labelled('button', /^저장된 뷰: /)!.textContent!.includes('수정됨'), charts: chartsOnScreen(), stored: view.kind === 'menu-view' ? view.panels?.instances.length : null };
}
const OPEN = { open: true, changed: false, charts: 1, stored: 1 }, NONE = { open: false, changed: false, charts: 0, stored: 1 };
/** Presses «현재 뷰에 저장» where the save menu offers it. */
async function saveOver(offered: boolean) {
  await inBar('저장', button => { fireEvent.keyDown(button, { key: 'ArrowDown' }); });
  await waitFor(() => control('[role=menuitem]', /새 뷰로 저장/));
  const item = labelled('[role=menuitem]', /현재 뷰에 저장/);
  expect(item !== undefined && item.getAttribute('aria-disabled') !== 'true').toBe(offered);
  if (offered) await click(item!); else fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
  await waitFor(() => { expect(screen.queryByRole('menu')).toBeNull(); });
  await settle();
}
const newTab = async () => {
  const before = screen.queryByRole('tablist', { name: '열린 탭' }) ? cards().length : 1;
  fireEvent.keyDown(control('button', 'HW Time 메뉴 동작'), { key: 'Enter' });
  await click(await waitFor(() => control('[role=menuitem]', '새 탭으로 열기')));
  await waitFor(() => { expect(cards()).toHaveLength(before + 1); });
  await settle();
};

beforeAll(async () => {
  const root = document.createElement('div');
  root.id = 'root';
  document.body.append(root);
  try { await import('../../main'); } finally { root.remove(); }
  await Promise.all(preloadWorkspaceEngines());
}, 30_000);
beforeEach(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  // The screen has a width, as in a browser: a workspace brings a panel to the front only once it knows its own (#4754).
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1440, 900));
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  HTMLElement.prototype.scrollIntoView ??= vi.fn();
  HTMLElement.prototype.scrollTo ??= vi.fn() as never;
  // Wide enough for the sidebar with its row menus.
  vi.stubGlobal('innerWidth', 1440);
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  person += 1;
  store = createFakeSavedViewStore([chartView()]);
  window.history.replaceState(null, '', HW);
  await draw();
  await inBar(/^저장된 뷰: /, button => { fireEvent.click(button); });
  await click(await waitFor(() => { const row = document.querySelector<HTMLElement>('[data-view-row]'); expect(row).not.toBeNull(); return row!; }));
  expect(await seen()).toEqual(OPEN);
});
afterEach(() => {
  cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/');
});

it('«새 탭으로 열기» opens HW Time without the view, and a save there or back in the first tab keeps the chart', async () => {
  await newTab();
  expect(await seen()).toEqual(NONE);
  await saveOver(false);
  expect(await seen()).toEqual(NONE);
  await click(cards()[0]!);
  expect(await seen()).toEqual(OPEN);
  await saveOver(false);
  expect(await seen()).toEqual(OPEN);
});

it('«복제» copies the address and not the view, also after a reload of each tab', async () => {
  await newTab();
  fireEvent.contextMenu(cards()[0]!);
  await click(await waitFor(() => control('[role=menuitem]', '복제')));
  await waitFor(() => { expect(cards()).toHaveLength(3); });
  const copy = cards().findIndex(card => card.getAttribute('aria-selected') === 'true');
  expect(await seen()).toEqual(NONE);
  await saveOver(false);
  cleanup();
  await draw();
  expect(await seen()).toEqual(NONE);
  await click(cards()[0]!);
  expect(await seen()).toEqual(OPEN);
  cleanup();
  await draw();
  expect(await seen()).toEqual(OPEN);
  await click(cards()[copy]!);
  expect(await seen()).toEqual(NONE);
});

it('a closed tab that «실행 취소» brings back has its view and its chart', async () => {
  await newTab();
  await click(cards()[0]!);
  fireEvent.keyDown(cards()[0]!, { key: 'Delete' });
  await settle();
  expect(await seen()).toEqual(NONE);
  await click(control('button', '실행 취소'));
  await waitFor(() => { expect(cards()).toHaveLength(2); });
  expect(await seen()).toEqual(OPEN);
});

it('a view changed in its tab is there with its chart and the changed mark when the tab comes back, and a save keeps the chart', async () => {
  await click(control('button', 'PM2 단계로 이동'));
  expect(await seen()).toEqual({ ...OPEN, changed: true });
  await newTab();
  await click(cards()[0]!);
  expect(await seen()).toEqual({ ...OPEN, changed: true });
  await saveOver(true);
  expect(await seen()).toEqual(OPEN);
  expect(store.rows.get('Chart')).toMatchObject({ page: expect.arrayContaining([['drillModule', 'PM2']]) });
});

/** Makes a chart with the panel picker, as a person does. */
async function makeChart(pinned = true) {
  const before = chartsOnScreen();
  fireEvent.click(control('button', '패널 추가'));
  const picker = within(await screen.findByRole('dialog', { name: '패널 추가' }));
  if (!pinned) fireEvent.click(picker.getByRole('checkbox', { name: '추가하면 고정' }));
  fireEvent.click(picker.getByRole('button', { name: '종류로 만들기' }));
  for (const name of ['막대', 'Module 평균 동작시간', '설비']) fireEvent.click(picker.getByRole('radio', { name }));
  fireEvent.click(picker.getByRole('button', { name: '더하기' }));
  await waitFor(() => { expect(chartsOnScreen()).toBe(before + 1); });
  await waitFor(() => { expect(screen.queryByRole('dialog', { name: '패널 추가' })).toBeNull(); });
  await settle();
}

it('a chart saved slowly while its tab is left, shown and left again: nothing is asked, both charts return each time, and the next save goes through', async () => {
  const stored = () => { const view = store.rows.get('Chart')!; return view.kind === 'menu-view' ? { version: view.version, module: new Map(view.page as [string, string][]).get('drillModule'), charts: view.panels?.instances.map(({ id }) => id) } : null; };
  /** The step the path on the screen marks as the current one. */
  const shownStep = () => [...document.querySelectorAll('[aria-current=step]')].map(node => node.textContent);
  await newTab();
  await click(cards()[0]!);
  await makeChart();
  const { update } = store;
  let answer = () => {};
  const waits = new Promise<void>(resolve => { answer = resolve; });
  store.update = async (...args) => { store.update = update; await waits; return update(...args); };
  await saveOver(true);
  // Leaving the tab asks nothing, and returning brings both charts back.
  await click(cards()[1]!);
  expect([screen.queryByRole('alertdialog'), cards()[1]!.getAttribute('aria-selected')]).toEqual([null, 'true']);
  await click(cards()[0]!);
  expect(await seen()).toEqual({ open: true, changed: true, charts: 2, stored: 1 });
  await click(cards()[1]!);
  expect([screen.queryByRole('alertdialog'), cards()[1]!.getAttribute('aria-selected')]).toEqual([null, 'true']);
  expect(stored()).toEqual({ version: 1, module: 'PM1', charts: ['chart-1'] });
  answer();
  await settle();
  expect(stored()).toEqual({ version: 2, module: 'PM1', charts: ['chart-1', 'chart-2'] });

  await click(cards()[0]!);
  expect(await seen()).toEqual({ open: true, changed: false, charts: 2, stored: 2 });
  await click(control('button', 'PM2 단계로 이동'));
  expect([await seen(), shownStep()]).toEqual([{ open: true, changed: true, charts: 2, stored: 2 }, ['Module: PM2']]);
  expect(screen.queryByRole('alertdialog', { name: '저장본이 바뀌었습니다' })).toBeNull();
  await saveOver(true);
  expect(screen.queryByRole('alertdialog', { name: '저장본이 바뀌었습니다' })).toBeNull();
  expect(screen.getByText('현재 뷰에 저장했습니다.')).toBeVisible();
  expect(stored()).toEqual({ version: 3, module: 'PM2', charts: ['chart-1', 'chart-2'] });
  expect([await seen(), shownStep()]).toEqual([{ open: true, changed: false, charts: 2, stored: 2 }, ['Module: PM2']]);
});

it('while a save has no answer, «현재 뷰에 저장» from the menu and from the save dialog says so and sends nothing, and pressed after the answer it stores what was made meanwhile', async () => {
  const SAVING = '저장하는 중입니다. 끝난 뒤 다시 저장하세요.';
  const { update } = store;
  let answer = () => {}, sent = 0;
  const waits = new Promise<void>(resolve => { answer = resolve; });
  store.update = async (...args) => { sent += 1; await waits; return update(...args); };
  await click(control('button', 'PM2 단계로 이동'));
  await saveOver(true);
  await makeChart();
  await saveOver(true);
  expect(screen.getByText(SAVING)).toBeVisible();
  const kept = { open: true, changed: true, charts: 2, stored: 1 };
  expect([sent, await seen()]).toEqual([1, kept]);

  await inBar('저장', button => { fireEvent.keyDown(button, { key: 'ArrowDown' }); });
  await click(await waitFor(() => control('[role=menuitem]', /새 뷰로 저장/)));
  const dialog = within(await screen.findByRole('dialog', { name: '뷰 저장' }));
  fireEvent.click(dialog.getByRole('radio', { name: /현재 뷰 갱신/ }));
  await click(dialog.getByRole('button', { name: '저장' }));
  expect(dialog.getByText(new RegExp(SAVING))).toBeVisible();
  answer();
  await settle();
  expect([sent, store.rows.get('Chart')!.version]).toEqual([1, 2]);
  // Under #4745 C1, the dialog opened at v1 before the in-flight save landed at v2 asks before overwriting v2.
  await click(dialog.getByRole('button', { name: '저장' }));
  await click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '덮어쓰기' }));
  await waitFor(() => { expect(screen.queryByRole('dialog', { name: '뷰 저장' })).toBeNull(); });
  expect([sent, store.rows.get('Chart')!.version, await seen()]).toEqual([2, 3, { ...kept, changed: false, stored: 2 }]);
});

const questions = () => screen.queryAllByRole('alertdialog', { name: '저장하지 않은 변경이 있습니다' });
async function answer(name: '머무르기' | '변경 버리고 이동') {
  fireEvent.click(within(questions()[0]!).getByRole('button', { name }));
  await waitFor(() => expect(questions()).toEqual([]));
  await settle();
}

it('older history with another period asks before dropping an unpinned chart; refusing keeps it and agreeing closes it', async () => {
  act(() => { host.setGlobal({ from: '2026-09-20T09:00:00', to: '2026-09-27T09:00:00' }); });
  await settle();
  await makeChart(false);
  expect(chartsOnScreen()).toBe(2);
  await newTab();
  expect(questions()).toEqual([]);
  // Jump past the new-tab push and the period change to the earlier HW Time entry in tab 1.
  act(() => { window.history.go(-2); });
  await settle();
  expect(questions()).toHaveLength(1);
  await answer('머무르기');
  expect(cards()[1]!.getAttribute('aria-selected')).toBe('true');
  // Switching via the tab strip returns to tab 1's last entry with the unpinned chart intact.
  await click(cards()[0]!);
  expect([questions(), chartsOnScreen()]).toEqual([[], 2]);
  await click(cards()[1]!);
  act(() => { window.history.go(-4); });
  await settle();
  expect(questions()).toHaveLength(1);
  await answer('변경 버리고 이동');
  expect([host.global.from, chartsOnScreen()]).toEqual(['2026-09-19T09:00:00', 1]);
});

it('older history with another drill step asks before dropping an unpinned chart; refusing keeps it and agreeing closes it', async () => {
  // Move up one drill depth (from Module PM1 to Motion Pump) and make an unpinned chart there.
  act(() => { host.setPage({ drillModule: null }); });
  await settle();
  await makeChart(false);
  expect(chartsOnScreen()).toBe(2);
  await newTab();
  expect(questions()).toEqual([]);
  act(() => { window.history.go(-2); });
  await settle();
  expect(questions()).toHaveLength(1);
  await answer('머무르기');
  await click(cards()[0]!);
  expect([questions(), chartsOnScreen()]).toEqual([[], 2]);
  await click(cards()[1]!);
  act(() => { window.history.go(-4); });
  await settle();
  expect(questions()).toHaveLength(1);
  await answer('변경 버리고 이동');
  expect([new URLSearchParams(window.location.search).get('drillModule'), chartsOnScreen()]).toEqual(['PM1', 1]);
});

it('older history with another period asks nothing for a pinned chart and keeps it', async () => {
  act(() => { host.setGlobal({ from: '2026-09-20T09:00:00', to: '2026-09-27T09:00:00' }); });
  await settle();
  await makeChart(true);
  expect(chartsOnScreen()).toBe(2);
  await newTab();
  act(() => { window.history.go(-2); });
  await settle();
  expect([questions(), host.global.from, chartsOnScreen()]).toEqual([[], '2026-09-19T09:00:00', 2]);
});

it('tab strip switch never asks after a drill, a period change, or a relative period', async () => {
  await newTab();
  await click(cards()[0]!);
  // 1. After a drill
  await click(control('button', 'PM2 단계로 이동'));
  await makeChart(false);
  const afterDrill = chartsOnScreen();
  await click(cards()[1]!);
  await click(cards()[0]!);
  expect([questions(), chartsOnScreen()]).toEqual([[], afterDrill]);
  // 2. After an absolute period change
  act(() => { host.setGlobal({ from: '2026-09-20T09:00:00', to: '2026-09-27T09:00:00' }); });
  await settle();
  await makeChart(false);
  const afterPeriod = chartsOnScreen();
  await click(cards()[1]!);
  await click(cards()[0]!);
  expect([questions(), chartsOnScreen()]).toEqual([[], afterPeriod]);
  // 3. After a relative period (saved view with relativePeriod applied)
  store.rows.set('Rel', testSavedView<'menu-view'>({
    id: 'Rel', name: 'Rel', kind: 'menu-view', menuId: 'hw-time', menuSchemaVersion: 1, savedScopeId: 'MEM', chartOptions: {}, layout: null,
    context: { relativePeriod: { hours: 24 }, roomNames: ['PHOTO'] }, page: [['moduleType', 'PM'], ['drillMotion', 'Pump'], ['drillModule', 'PM1']], panels: null,
  }));
  await act(async () => { expect(await views.select('Rel')).toMatchObject({ ok: true }); });
  await settle();
  await makeChart(false);
  const afterRelative = chartsOnScreen();
  await click(cards()[1]!);
  await click(cards()[0]!);
  expect([questions(), chartsOnScreen()]).toEqual([[], afterRelative]);
});

it.each(['hw-time', 'configuration'] as const)('MERGE1 4 (%s): first save after a pick, a reload and a tab return asks nothing where the store holds nothing newer', async workspace => {
  const cfAddress = '/mars/configuration?v=1&scopeId=MEM&from=2026-11-16T00:00:00&to=2026-11-18T00:00:00&status=all&selectedEquipmentIds=PHOTO0103&selectedEquipmentIds=PHOTO0108&trendItem=cfg-000000';
  const cfView = () => testSavedView<'menu-view'>({
    id: 'Cfg', name: 'Cfg', kind: 'menu-view', menuId: 'configuration', menuSchemaVersion: 2, savedScopeId: 'MEM', chartOptions: {}, layout: null,
    context: { from: '2026-11-16T00:00:00', to: '2026-11-18T00:00:00', selection: ['PHOTO0103', 'PHOTO0108'] },
    page: [['status', 'all'], ['trendItem', 'cfg-000000']],
    panels: { version: 1, instances: [
      { id: 'matrix', source: { kind: 'declared', panel: 'matrix' }, inputs: [], outputs: [{ key: 'time', dimension: 'wall-clock', shape: 'range' }] },
      { id: 'hw-time-trend', source: { kind: 'declared', panel: 'hw-time/trend' }, inputs: [], outputs: [] },
    ] },
  });
  const viewId = workspace === 'hw-time' ? 'Chart' : 'Cfg';
  if (workspace === 'configuration') {
    cleanup();
    store = createFakeSavedViewStore([cfView()]);
    window.history.replaceState(null, '', cfAddress);
    await draw();
    await inBar(/^저장된 뷰: /, button => { fireEvent.click(button); });
    await click(await waitFor(() => { const row = document.querySelector<HTMLElement>('[data-view-row]'); expect(row).not.toBeNull(); return row!; }));
  }
  const editCondition = async (step: number) => {
    if (workspace === 'hw-time') act(() => { host.setPage({ drillModule: `PM${step}` }); });
    else act(() => { host.setPage({ status: step % 2 === 0 ? 'diff' : 'review' }); });
    await settle();
  };
  const expectSavedWithoutAsking = async (expectedVersion: number) => {
    expect(views.startSave().overwrite().loss).toBeNull();
    await saveOver(true);
    expect(screen.queryByRole('alertdialog', { name: '저장본이 바뀌었습니다' })).toBeNull();
    expect(store.rows.get(viewId)!.version).toBe(expectedVersion);
  };
  // 1. After a pick
  await editCondition(2);
  await expectSavedWithoutAsking(2);
  // 2. After a reload
  const afterPick = window.location.pathname + window.location.search;
  cleanup();
  window.history.replaceState(null, '', afterPick);
  await draw();
  await editCondition(3);
  await expectSavedWithoutAsking(3);
  // 3. After a tab return
  const menuAction = workspace === 'hw-time' ? 'HW Time 메뉴 동작' : 'Configuration 메뉴 동작';
  const beforeTabs = screen.queryByRole('tablist', { name: '열린 탭' }) ? cards().length : 1;
  fireEvent.keyDown(control('button', menuAction), { key: 'Enter' });
  await click(await waitFor(() => control('[role=menuitem]', '새 탭으로 열기')));
  await waitFor(() => { expect(cards()).toHaveLength(beforeTabs + 1); });
  await settle();
  await click(cards()[0]!);
  await editCondition(4);
  await expectSavedWithoutAsking(4);
});

it('FIX3 1: same-depth Back (PM1 -> PM2 -> other tab -> Back to PM1) asks nothing and keeps both charts', async () => {
  await click(control('button', 'PM2 단계로 이동'));
  await makeChart(false);
  expect(chartsOnScreen()).toBe(2);
  await newTab();
  expect(questions()).toEqual([]);
  act(() => { window.history.go(-2); });
  await settle();
  expect([questions(), new URLSearchParams(window.location.search).get('drillModule'), chartsOnScreen()]).toEqual([[], 'PM1', 2]);
});

it('FIX3 2: closed background tab reopened from history at a cross-depth entry asks once; Stay leaves it closed and reopenable, Discard lands there', async () => {
  act(() => { host.setPage({ drillModule: null }); });
  await settle();
  await makeChart(false);
  expect(chartsOnScreen()).toBe(2);
  await newTab();
  // Close background tab A via its × button.
  const closeTab = (index: number) => click(cards()[index]!.parentElement!.querySelector<HTMLElement>('[data-tab-close="true"]')!);
  await closeTab(0);
  expect(screen.queryByRole('tablist', { name: '열린 탭' })).toBeNull();
  // History Back 2 entries to PM1 (cross-depth for tab A).
  act(() => { window.history.go(-2); });
  await settle();
  expect(questions()).toHaveLength(1);
  await answer('머무르기');
  expect(screen.queryByRole('tablist', { name: '열린 탭' })).toBeNull();
  // Undo close restores tab A with both charts.
  await click(control('button', '실행 취소'));
  await waitFor(() => { expect(cards()).toHaveLength(2); });
  await settle();
  if (cards()[0]!.getAttribute('aria-selected') !== 'true') await click(cards()[0]!);
  expect([questions(), chartsOnScreen()]).toEqual([[], 2]);
  // Switch back to tab B, close tab A again, Back to PM1, and Discard.
  await click(cards()[1]!);
  await closeTab(0);
  act(() => { window.history.go(-4); });
  await settle();
  expect(questions()).toHaveLength(1);
  await answer('변경 버리고 이동');
  expect([new URLSearchParams(window.location.search).get('drillModule'), chartsOnScreen()]).toEqual(['PM1', 1]);
});

it('FIX3 2b: closed background tab reopened from history at another menu asks once; Stay keeps it closed and reopenable, Discard lands on the other menu', async () => {
  // Start at Configuration in tab A, then navigate to HW Time and make an unpinned chart there.
  act(() => { host.navigate('/mars/configuration?v=1&scopeId=MEM&from=2026-11-16T00:00:00&to=2026-11-18T00:00:00&status=all'); });
  await settle();
  act(() => { host.navigate('/mars/hw-time?v=1&scopeId=MEM&from=2026-09-19T09:00:00&to=2026-09-27T09:00:00&roomNames=PHOTO&moduleType=PM&drillMotion=Pump&drillModule=PM1'); });
  await settle();
  await makeChart(false);
  expect(chartsOnScreen()).toBe(1);
  await newTab();
  const closeTab = (index: number) => click(cards()[index]!.parentElement!.querySelector<HTMLElement>('[data-tab-close="true"]')!);
  await closeTab(0);
  // Back 2 entries to Configuration (another menu in closed tab A).
  act(() => { window.history.go(-2); });
  await settle();
  expect(questions()).toHaveLength(1);
  await answer('머무르기');
  expect(screen.queryByRole('tablist', { name: '열린 탭' })).toBeNull();
  // Undo close brings tab A back with its chart.
  await click(control('button', '실행 취소'));
  await waitFor(() => { expect(cards()).toHaveLength(2); });
  await settle();
  if (cards()[0]!.getAttribute('aria-selected') !== 'true') await click(cards()[0]!);
  expect([questions(), chartsOnScreen()]).toEqual([[], 1]);
  // Close again, Back to Configuration, and Discard.
  await click(cards()[1]!);
  await closeTab(0);
  act(() => { window.history.go(-4); });
  await settle();
  expect(questions()).toHaveLength(1);
  await answer('변경 버리고 이동');
  expect(window.location.pathname).toBe('/mars/configuration');
});

it('FIX3 1b: reordered or defaulted query values ask nothing when returning to a hidden tab', async () => {
  await makeChart(false);
  expect(chartsOnScreen()).toBe(2);
  // Push an equivalent URL with reordered query params and omitted v=1, then switch tabs and Back.
  act(() => {
    host.navigate('/mars/hw-time?drillModule=PM1&drillMotion=Pump&moduleType=PM&roomNames=PHOTO&to=2026-09-26T09:00:00&from=2026-09-19T09:00:00&scopeId=MEM');
  });
  await settle();
  await newTab();
  act(() => { window.history.go(-2); });
  await settle();
  expect([questions(), chartsOnScreen()]).toEqual([[], 2]);
});

it('FIX3 3: Save As replies arriving while hidden change no saved mark, order or guard and keep both stored copies', async () => {
  const pending: { run: () => Promise<unknown> }[] = [];
  const origSave = store.save.bind(store);
  vi.spyOn(store, 'save').mockImplementation(draft => new Promise(resolve => {
    pending.push({ run: async () => resolve(await origSave(draft)) });
  }));
  await makeChart(false);
  expect(chartsOnScreen()).toBe(2);
  let p1!: Promise<unknown>;
  act(() => { p1 = views.saveAs({ name: 'Copy 1', kind: 'menu-view' }); });
  await makeChart(false);
  expect(chartsOnScreen()).toBe(3);
  let p2!: Promise<unknown>;
  act(() => { p2 = views.saveAs({ name: 'Copy 2', kind: 'menu-view' }); });
  await newTab();
  // Deliver newer (#2) first while A is hidden: Save As changes nothing on kept panels, so reload guard stays.
  await act(async () => { await pending[1]!.run(); await p2; });
  await settle();
  const unload = () => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; };
  expect(unload()).toBe(true);
  // Deliver older (#1) second while A is still hidden: guard still stays.
  await act(async () => { await pending[0]!.run(); await p1; });
  await settle();
  expect(unload()).toBe(true);
  // Return to tab A: all 3 charts present and still unsaved; both copies remain in store.
  await click(cards()[0]!);
  expect([questions(), chartsOnScreen(), views.unsavedPanels]).toEqual([[], 3, 'costly']);
  expect([...store.rows.values()].map(r => r.name)).toEqual(expect.arrayContaining(['Copy 1', 'Copy 2']));
});

it('IMPL5-1: cancelled Save As answering after leaving tab leaves post-overwrite chart unsaved and guarded, and binds the earlier overwrite', async () => {
  const origUpdate = store.update.bind(store);
  let releaseUpdate!: () => Promise<void>;
  vi.spyOn(store, 'update').mockImplementation((...args) => new Promise(resolve => {
    releaseUpdate = async () => { resolve(await origUpdate(...args)); };
  }));
  const origSave = store.save.bind(store);
  let releaseSave!: () => Promise<void>;
  vi.spyOn(store, 'save').mockImplementation((...args) => new Promise(resolve => {
    releaseSave = async () => { resolve(await origSave(...args)); };
  }));

  // 1. Make a chart and send an overwrite (held).
  await makeChart(false);
  expect(chartsOnScreen()).toBe(2);
  await saveOver(true);

  // 2. Make another chart and send Save As from the real Shell dialog (held).
  await makeChart(false);
  expect(chartsOnScreen()).toBe(3);
  await inBar('저장', button => { fireEvent.keyDown(button, { key: 'ArrowDown' }); });
  await click(await waitFor(() => control('[role=menuitem]', /새 뷰로 저장/)));
  const dialog = within(await screen.findByRole('dialog', { name: '뷰 저장' }));
  fireEvent.change(dialog.getByLabelText('뷰 이름'), { target: { value: 'Cancelled Copy' } });
  fireEvent.click(dialog.getByRole('button', { name: '저장' }));
  await waitFor(() => { expect(releaseSave).toBeDefined(); });

  // 3. Cancel the Save As dialog and confirm discarding it.
  fireEvent.click(dialog.getByRole('button', { name: '취소' }));
  const discardDialog = await screen.findByRole('alertdialog');
  const confirmBtn = within(discardDialog).getAllByRole('button').find(b => !/취소|닫기|계속/.test(b.textContent ?? ''));
  expect(confirmBtn).toBeDefined();
  await click(confirmBtn!);
  await waitFor(() => { expect(screen.queryByRole('dialog', { name: '뷰 저장' })).toBeNull(); });

  // 4. Leave the tab.
  await newTab();
  expect(cards()[1]!.getAttribute('aria-selected')).toBe('true');

  // 5. Deliver Save As first, then the earlier overwrite second.
  const unload = () => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; };
  await act(async () => { await releaseSave(); });
  await settle();
  expect(unload()).toBe(true);

  await act(async () => { await releaseUpdate(); });
  await settle();
  expect(unload()).toBe(true);

  // 6. Return to source tab: 3rd chart stays unsaved and guarded; earlier overwrite (v2, 2 charts) is bound.
  await click(cards()[0]!);
  expect(chartsOnScreen()).toBe(3);
  expect(views.unsavedPanels).toBe('costly');
  const row = store.rows.get('Chart')!;
  expect(row.version).toBe(2);
  expect(row.kind === 'menu-view' ? row.panels?.instances.length : null).toBe(2);
  // Overwrite loss is null because the open record bound v2.
  expect(views.startSave().overwrite().loss).toBeNull();
});

/** Holds the list of views until the returned step. */
function holdList() {
  const { list } = store;
  let release = () => {};
  const waits = new Promise<void>(resolve => { release = resolve; });
  store.list = async (...args) => { const rows = await list(...args); await waits; return rows; };
  return async () => { store.list = list; release(); await settle(); };
}
const chartIds = () => { const view = store.rows.get('Chart')!; return view.kind === 'menu-view' ? view.panels?.instances.map(({ id, source }) => [id, source.kind === 'chart' ? source.config?.kind : null]) : null; };
/** Another Scope and back before its list is read, then the conditions of the view again. */
async function roundTrip() {
  const read = holdList();
  await act(async () => { host.setGlobal({ scopeId: 'FDRY' }); });
  await settle();
  expect([host.global.scopeId, chartsOnScreen(), questions()]).toEqual(['FDRY', 0, []]);
  await act(async () => { host.setGlobal({ scopeId: 'MEM', roomNames: ['PHOTO'] }); });
  await settle();
  await act(async () => { host.setPage({ moduleType: 'PM', drillMotion: 'Pump', drillModule: 'PM1' }); });
  await settle();
  expect([host.global.scopeId, chartsOnScreen()]).toEqual(['MEM', 0]);
  return read;
}
const renew = async () => { await act(async () => { listeners.forEach(listener => { listener(); }); }); await settle(); };
const overwriteQuestion = () => screen.queryByRole('alertdialog', { name: /저장본이 바뀌었습니다|이 뷰를 덮어쓸까요/ });

it('another Scope and back before the list is read: the chart of the view opens again, and a save keeps it', async () => {
  const read = await roundTrip();
  await read();
  expect(await seen()).toEqual(OPEN);
  await click(control('button', 'PM2 단계로 이동'));
  await saveOver(true);
  expect([overwriteQuestion(), await seen(), chartIds()]).toEqual([null, OPEN, [['chart-1', 'bar']]]);
});

it('another Scope and back before the list is read: a chart made there stays, and saving over the view asks before its own chart goes', async () => {
  const stored = store.rows.get('Chart')!;
  if (stored.kind !== 'menu-view') throw new Error('«Chart» is a menu view');
  store.rows.set('Chart', { ...stored, panels: { version: 1, instances: stored.panels!.instances.map(instance => ({ ...instance, id: 'chart-9' })) } });
  const read = await roundTrip();
  await makeChart();
  await read();
  expect([chartsOnScreen(), views.selected?.view.id, views.unsavedPanels]).toEqual([1, 'Chart', 'costly']);
  await saveOver(true);
  // Nobody changed the stored copy, so the question says what the save does: it stores the panels it started with, and the new chart, which has the ID of the stored one, would replace it.
  expect(overwriteQuestion()).toHaveTextContent('저장을 시작할 때의 패널 구성을 «Chart»에 저장합니다.');
  expect(overwriteQuestion()).toHaveTextContent('지금 화면의 내용으로 바뀝니다: 패널 1개.');
  expect(overwriteQuestion()).not.toHaveTextContent('저장본이 바뀌었습니다');
  await click(within(overwriteQuestion()!).getByRole('button', { name: '취소' }));
  expect([chartIds(), store.rows.get('Chart')!.version, chartsOnScreen()]).toEqual([[['chart-9', 'bar']], 1, 1]);
});

it('another Scope and back before the list is read: saving a new chart over a view without panels does not speak of stored ones', async () => {
  const blank = chartView('Blank');
  if (blank.kind !== 'menu-view') throw new Error('«Blank» is a menu view');
  store.rows.set('Blank', { ...blank, panels: null });
  await act(async () => { expect(await views.select('Blank')).toMatchObject({ ok: true }); });
  await settle();
  const read = await roundTrip();
  await makeChart();
  await read();
  expect([chartsOnScreen(), views.selected?.view.id, views.selected?.view.version]).toEqual([1, 'Blank', 1]);
  await saveOver(true);
  expect(overwriteQuestion()).toHaveTextContent('저장을 시작할 때의 패널 구성을 «Blank»에 저장합니다.');
  expect(overwriteQuestion()).not.toHaveTextContent(/저장된 패널|저장본|없어지는/);
  await click(within(overwriteQuestion()!).getByRole('button', { name: '덮어쓰기' }));
  const saved = store.rows.get('Blank')!;
  expect([saved.version, saved.kind === 'menu-view' && saved.panels?.instances.length, chartsOnScreen(), views.unsavedPanels]).toEqual([2, 1, 1, null]);
});

it('another Scope and back, then a renewed session before the list is read: the chart made after it stays, and the selected row opens the view again', async () => {
  const read = await roundTrip();
  await renew();
  await makeChart();
  await read();
  expect([chartsOnScreen(), views.unsavedPanels, views.awaitsReopening()]).toEqual([1, 'costly', true]);
  await act(async () => { expect(await views.saveToSelected()).toMatchObject({ ok: false, code: 'not-reopened' }); });
  expect(store.rows.get('Chart')!.version).toBe(1);
  await inBar(/^저장된 뷰: /, button => { fireEvent.click(button); });
  await click(await waitFor(() => { const row = document.querySelector<HTMLElement>('[data-view-row]'); expect(row).not.toBeNull(); return row!; }));
  await click(within(await screen.findByRole('dialog', { name: '변경한 내용을 어떻게 할까요?' })).getByRole('button', { name: '버리고 이동' }));
  expect(await seen()).toEqual(OPEN);
});

it('C8: after a Scope round trip and renewal, closing the made chart clears the loading reason and allows a new empty view while overwrite stays not-reopened', async () => {
  const read = await roundTrip();
  // While the return list is still held, saving a new view is refused with the loading reason.
  expect(views.readSaveBlocks()).not.toEqual([]);
  await act(async () => { expect(await views.saveAs({ name: 'Early', kind: 'menu-view' })).toMatchObject({ ok: false, reason: 'invalid', code: 'blocked' }); });
  expect(store.rows.has('Early')).toBe(false);

  await renew();
  await makeChart(false);
  await read();
  expect([chartsOnScreen(), views.unsavedPanels, views.awaitsReopening()]).toEqual([1, 'costly', true]);

  // Close the chart made since renewal via its panel menu («삭제»).
  const panel = document.querySelector<HTMLElement>('[data-dock-panel^="saved-instance-chart-"]');
  expect(panel).not.toBeNull();
  const tabId = panel!.getAttribute('aria-labelledby');
  const tab = tabId ? document.getElementById(tabId) : null;
  const chartTitle = tab?.textContent?.trim() ?? '';
  expect(chartTitle).not.toBe('');
  fireEvent.keyDown(control('button', `${chartTitle} 동작`), { key: 'Enter' });
  await click(await waitFor(() => control('[role=menuitem]', '삭제')));
  await waitFor(() => { expect(chartsOnScreen()).toBe(0); });

  // No loading reason remains, overwrite is still refused as not-reopened, and a new empty view is accepted.
  expect(views.saveBlocked).toEqual([]);
  expect(views.readSaveBlocks()).toEqual([]);
  await act(async () => { expect(await views.saveToSelected()).toMatchObject({ ok: false, code: 'not-reopened' }); });
  expect(store.rows.get('Chart')!.version).toBe(1);

  await inBar('저장', button => { fireEvent.keyDown(button, { key: 'ArrowDown' }); });
  const newViewItem = await waitFor(() => control('[role=menuitem]', /새 뷰로 저장/));
  expect(newViewItem.getAttribute('aria-disabled')).not.toBe('true');
  await click(newViewItem);
  const dialog = within(await screen.findByRole('dialog', { name: '뷰 저장' }));
  fireEvent.change(dialog.getByLabelText('뷰 이름'), { target: { value: 'EmptyCopy' } });
  await click(dialog.getByRole('button', { name: '저장' }));
  await waitFor(() => { expect(screen.queryByRole('dialog', { name: '뷰 저장' })).toBeNull(); });
  const created = [...store.rows.values()].find(v => v.name === 'EmptyCopy');
  expect(created).toBeDefined();
  expect(created?.kind === 'menu-view' ? created.panels : 'wrong').toBeNull();
  expect(store.rows.get('Chart')!.version).toBe(1);
});

it('a renewed session in the same Scope opens the chart of the view again, and a save asks nothing', async () => {
  const read = holdList();
  await renew();
  // The renewal started the panels again, and the view waits for its list.
  expect([chartsOnScreen(), views.selected]).toEqual([0, null]);
  await read();
  expect(await seen()).toEqual(OPEN);
  await click(control('button', 'PM2 단계로 이동'));
  await saveOver(true);
  expect([overwriteQuestion(), await seen()]).toEqual([null, OPEN]);
});

it('a chart sent as a new view while the first list is read belongs to that view, though the open one arrives in between', async () => {
  cleanup();
  const read = holdList();
  await draw();
  await makeChart();
  const { save } = store;
  let release = () => {};
  const waits = new Promise<void>(resolve => { release = resolve; });
  store.save = async (...args) => { const result = await save(...args); await waits; return result; };
  await inBar('저장', button => { fireEvent.keyDown(button, { key: 'ArrowDown' }); });
  await click(await waitFor(() => control('[role=menuitem]', /새 뷰로 저장/)));
  const dialog = within(await screen.findByRole('dialog', { name: '뷰 저장' }));
  fireEvent.change(dialog.getByLabelText('뷰 이름'), { target: { value: 'Mine' } });
  await click(dialog.getByRole('button', { name: '저장' }));
  await read();
  expect([chartsOnScreen(), views.selected?.view.id]).toEqual([1, 'Chart']);
  release();
  await settle();
  await waitFor(() => { expect(screen.queryByRole('dialog', { name: '뷰 저장' })).toBeNull(); });
  expect([chartsOnScreen(), views.selected?.view.name, views.unsavedPanels, chartIds()]).toEqual([1, 'Mine', null, [['chart-1', 'bar']]]);
});

const reloadAsks = () => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; };
const removeChart = async () => { await act(async () => { expect(await views.remove('Chart')).toMatchObject({ ok: true }); }); await settle(); };

it('a deleted view leaves its saved chart unsaved on the screen, and a reload asks', async () => {
  await makeChart();
  await saveOver(true);
  expect([chartsOnScreen(), views.unsavedPanels, reloadAsks()]).toEqual([2, null, false]);
  await removeChart();
  expect([chartsOnScreen(), views.selected, views.unsavedPanels, reloadAsks()]).toEqual([2, null, 'costly', true]);
});

it('a view deleted in another tab leaves the saved chart of the hidden tab unsaved, and a reload asks before and after the tab comes back', async () => {
  await makeChart();
  await saveOver(true);
  await newTab();
  expect(reloadAsks()).toBe(false);
  await removeChart();
  const hidden = reloadAsks();
  await click(cards()[0]!);
  expect([hidden, chartsOnScreen(), views.selected, views.unsavedPanels, reloadAsks()]).toEqual([true, 2, null, 'costly', true]);
});

it('the saved chart of a hidden tab stays saved when another view is deleted or the delete fails', async () => {
  store.rows.set('Other', { ...chartView(), id: 'Other', name: 'Other' });
  await makeChart();
  await saveOver(true);
  await newTab();
  await act(async () => { expect(await views.remove('Other')).toMatchObject({ ok: true }); });
  await settle();
  const { remove } = store;
  store.remove = async () => ({ ok: false, reason: 'unavailable' });
  await act(async () => { expect(await views.remove('Chart')).toMatchObject({ ok: false }); });
  store.remove = remove;
  await settle();
  const hidden = reloadAsks();
  await click(cards()[0]!);
  expect([hidden, chartsOnScreen(), views.selected?.view.id, views.unsavedPanels, reloadAsks()]).toEqual([false, 2, 'Chart', null, false]);
});

it('a delete answered after its tab was left makes the chart in that tab unsaved', async () => {
  await makeChart();
  await saveOver(true);
  const { remove } = store;
  let answer = () => {};
  const waits = new Promise<void>(resolve => { answer = resolve; });
  store.remove = async (...args) => { await waits; return remove(...args); };
  let removed!: Promise<unknown>;
  act(() => { removed = views.remove('Chart'); });
  await newTab();
  expect(reloadAsks()).toBe(false);
  await act(async () => { answer(); expect(await removed).toMatchObject({ ok: true }); });
  expect(reloadAsks()).toBe(true);
});

it('an undone delete leaves the chart of the hidden tab saved, and a second delete makes it unsaved again', async () => {
  await makeChart();
  await saveOver(true);
  await newTab();
  const row = store.rows.get('Chart')!;
  let version = row.version;
  const { remove } = store;
  store.remove = async (...args) => { await remove(...args); return { ok: true, value: { id: 'Chart', version: ++version } }; };
  store.restore = async () => { const back = { ...row, version: ++version }; store.rows.set('Chart', back); return { ok: true, value: { id: 'Chart', version, notRestored: 0 } }; };
  await removeChart();
  expect(reloadAsks()).toBe(true);
  await act(async () => { expect(await views.restore('Chart', { expectedVersion: version, idempotencyKey: 'undo' })).toMatchObject({ ok: true }); });
  await settle();
  expect(reloadAsks()).toBe(false);
  await removeChart();
  expect(reloadAsks()).toBe(true);
});

// The list also leaves out a view whose sharing ended, and can be older than the view. The tab finds out when it comes back.
it.each(['is left out of', 'is denied in'])('the chart of a hidden tab stays saved when its view %s the list', async how => {
  await makeChart();
  await saveOver(true);
  await newTab();
  const { list } = store;
  store.list = async key => (await list(key)).flatMap((item): SavedViewListItem[] => (item.denied || item.view.id !== 'Chart' ? [item]
    : how === 'is denied in' ? [{ id: 'Chart', denied: true, reason: 'no-access' }] : []));
  await act(async () => { views.refresh(); });
  await settle();
  expect(reloadAsks()).toBe(false);
});

/** Deletes and brings back «Chart» with the versions a server gives: each write one above the last. */
const undoable = () => {
  const row = store.rows.get('Chart')!;
  let version = row.version;
  const { remove } = store;
  store.remove = async (...args) => { await remove(...args); return { ok: true, value: { id: 'Chart', version: ++version } }; };
  store.restore = async () => { store.rows.set('Chart', { ...row, version: ++version }); return { ok: true, value: { id: 'Chart', version, notRestored: 0 } }; };
  return () => views.restore('Chart', { expectedVersion: version, idempotencyKey: 'undo' });
};

it('an undone delete leaves the question about the unsaved chart of another tab open', async () => {
  await makeChart();
  await saveOver(true);
  await newTab();
  act(() => { host.navigate('/mars/configuration?v=1&scopeId=MEM&from=2026-11-16T00:00:00&to=2026-11-18T00:00:00&status=all'); });
  await settle();
  act(() => { host.navigate(HW.replace('view=overview&', '')); });
  await settle();
  await makeChart(false);
  await newTab();
  const undo = undoable();
  await removeChart();
  act(() => { window.history.go(-2); });
  await settle();
  expect(questions()).toHaveLength(1);
  await act(async () => { expect(await undo()).toMatchObject({ ok: true }); });
  await settle();
  expect([questions().length, reloadAsks()]).toEqual([1, true]);
  await answer('머무르기');
  expect([questions(), reloadAsks()]).toEqual([[], true]);
});

it('a reload asks for the chart of a deleted view as soon as its tab is back, before the list answers', async () => {
  await makeChart();
  await saveOver(true);
  await newTab();
  await removeChart();
  const { list } = store;
  let answerList = () => {};
  const waits = new Promise<void>(resolve => { answerList = resolve; });
  store.list = async key => { await waits; return list(key); };
  await click(cards()[0]!);
  expect([chartsOnScreen(), views.unsavedPanels, reloadAsks()]).toEqual([2, 'costly', true]);
  await act(async () => { answerList(); });
  await settle();
  expect([chartsOnScreen(), views.selected, views.unsavedPanels, reloadAsks()]).toEqual([2, null, 'costly', true]);
});

it('the charts of a deleted view can be saved as a new view as soon as their tab is back, before the list answers (#4854, #4868)', async () => {
  await makeChart();
  await saveOver(true);
  const beforeDelete = store.rows.get('Chart');
  const chartPanels = beforeDelete?.kind === 'menu-view' ? structuredClone(beforeDelete.panels) : null;
  expect(chartPanels?.instances.length).toBe(2);
  await newTab();
  await removeChart();
  const { list } = store;
  let answerList = () => {};
  const waits = new Promise<void>(resolve => { answerList = resolve; });
  store.list = async key => { await waits; return list(key); };
  await click(cards()[0]!);
  // Their view is gone and the list is still read, but the panels are here: nothing is on its way that a new view would miss.
  expect([chartsOnScreen(), views.unsavedPanels, views.readSaveBlocks()]).toEqual([2, 'costly', []]);
  await act(async () => { expect(await views.saveAs({ name: 'Kept', kind: 'menu-view' })).toMatchObject({ ok: true }); });
  const kept = [...store.rows.values()].find(({ name }) => name === 'Kept');
  expect(kept?.kind === 'menu-view' ? kept.panels : null).toEqual(chartPanels);
  await act(async () => { answerList(); });
  await settle();
  expect([chartsOnScreen(), views.selected?.view.name, views.unsavedPanels, reloadAsks()]).toEqual([2, 'Kept', null, false]);
});

it('a question about the chart of a deleted view stays when that view is deleted again, and goes when it is brought back', async () => {
  act(() => { host.navigate('/mars/configuration?v=1&scopeId=MEM&from=2026-11-16T00:00:00&to=2026-11-18T00:00:00&status=all'); });
  await settle();
  act(() => { host.navigate(HW.replace('view=overview&', '')); });
  await settle();
  await inBar(/^저장된 뷰: /, button => { fireEvent.click(button); });
  await click(await waitFor(() => { const row = document.querySelector<HTMLElement>('[data-view-row]'); expect(row).not.toBeNull(); return row!; }));
  await makeChart();
  await saveOver(true);
  await newTab();
  const undo = undoable();
  await removeChart();
  act(() => { window.history.go(-2); });
  await settle();
  expect(questions()).toHaveLength(1);
  await removeChart();
  expect(questions()).toHaveLength(1);
  await act(async () => { expect(await undo()).toMatchObject({ ok: true }); });
  await settle();
  expect([questions(), reloadAsks(), cards()[1]!.getAttribute('aria-selected')]).toEqual([[], false, 'true']);
});

it('a delete undone while its tab is back and the list is read leaves the charts in their view, and a new period keeps them', async () => {
  store.rows.set('Set', testSavedView<'condition-set'>({ id: 'Set', name: 'Set', kind: 'condition-set', savedScopeId: 'MEM', context: chartView().context }));
  await makeChart(false);
  await saveOver(true);
  await act(async () => { expect(await views.select('Set')).toMatchObject({ ok: true }); });
  await settle();
  expect([chartsOnScreen(), views.selected?.view.id, views.unsavedPanels]).toEqual([2, 'Set', null]);
  await newTab();
  const undo = undoable();
  await removeChart();
  const { list } = store;
  let answerList = () => {};
  const waits = new Promise<void>(resolve => { answerList = resolve; });
  store.list = async key => { await waits; return list(key); };
  await click(cards()[0]!);
  expect([views.unsavedPanels, reloadAsks()]).toEqual(['costly', true]);
  await act(async () => { expect(await undo()).toMatchObject({ ok: true }); });
  await act(async () => { answerList(); });
  await settle();
  expect([chartsOnScreen(), views.selected?.view.id, views.unsavedPanels, reloadAsks()]).toEqual([2, 'Set', null, false]);
  act(() => { host.setGlobal({ from: '2026-09-18T09:00:00' }); });
  await settle();
  expect([chartsOnScreen(), reloadAsks()]).toEqual([2, false]);
});

it('My Menu pick from another menu while HW Time has a view selected: «새 뷰로 저장» is disabled with loading reason while read is held, then saves the picked view panels (#4880)', async () => {
  const otherPanels = {
    version: 1 as const,
    instances: [
      { id: 'chart-other-1', inputs: [], outputs: [], source: { kind: 'chart' as const, config: { version: 1 as const, kind: 'bar' as const, x: { field: 'equipment', type: 'category' as const }, measures: [{ field: 'moduleSeconds' }] } } },
      { id: 'chart-other-2', inputs: [], outputs: [], source: { kind: 'chart' as const, config: { version: 1 as const, kind: 'line' as const, x: { field: 'equipment', type: 'category' as const }, measures: [{ field: 'moduleSeconds' }] } } },
    ],
  };
  const other = testSavedView<'menu-view'>({
    ...chartView('Other'),
    id: 'Other',
    name: 'Other',
    kind: 'menu-view',
    ownerId: host.user.id,
    myMenu: true,
    panels: otherPanels,
  });
  store.rows.set('Other', other);
  await act(async () => { await views.update('Other', { name: 'Other' }, { expectedVersion: 1 }); });
  await settle();

  // Navigate to another menu while Chart stays selected in HW Time.
  act(() => { host.navigate('/mars/configuration?v=1&scopeId=MEM&from=2026-09-19T09:00:00&to=2026-09-26T09:00:00&status=all'); });
  await settle();

  // Hold the by-ID read of Other, then click its row in «내 메뉴».
  let releaseOther!: () => void;
  store.getHold.set('Other', new Promise(resolve => { releaseOther = resolve; }));
  const saveSpy = vi.spyOn(store, 'save');
  expect(document.querySelector('[data-my-menus]')).not.toBeNull();
  const otherRow = await waitFor(() => {
    const link = document.querySelector<HTMLElement>('[data-my-menus] a[aria-label^="Other"]');
    expect(link).not.toBeNull();
    return link!;
  });
  fireEvent.click(otherRow);
  await settle();

  // Back on HW Time with Other's read still held: Chart is still selected, «새 뷰로 저장» is disabled with the loading reason, and no store.save is sent.
  expect(views.selected?.view.id).toBe('Chart');
  await inBar('저장', button => { fireEvent.keyDown(button, { key: 'ArrowDown' }); });
  const newViewItem = await waitFor(() => control('[role=menuitem]', /새 뷰로 저장/));
  expect(newViewItem.getAttribute('aria-disabled')).toBe('true');
  expect(screen.getByRole('menu').textContent).toContain('뷰의 패널을 다시 불러오는 중입니다. 끝난 뒤 저장하세요.');
  fireEvent.click(newViewItem);
  await settle();
  expect(saveSpy).not.toHaveBeenCalled();
  fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
  await waitFor(() => { expect(screen.queryByRole('menu')).toBeNull(); });

  // Release Other's read: Other opens, then «새 뷰로 저장» creates a copy with Other's panels.
  await act(async () => { releaseOther(); });
  await settle();
  await waitFor(() => { expect(views.selected?.view.id).toBe('Other'); });

  await inBar('저장', button => { fireEvent.keyDown(button, { key: 'ArrowDown' }); });
  const enabledNewView = await waitFor(() => control('[role=menuitem]', /새 뷰로 저장/));
  expect(enabledNewView.getAttribute('aria-disabled')).not.toBe('true');
  await click(enabledNewView);
  const dialog = within(await screen.findByRole('dialog', { name: '뷰 저장' }));
  fireEvent.change(dialog.getByLabelText('뷰 이름'), { target: { value: 'OtherCopy' } });
  await click(dialog.getByRole('button', { name: '저장' }));
  await waitFor(() => { expect(screen.queryByRole('dialog', { name: '뷰 저장' })).toBeNull(); });
  const copy = [...store.rows.values()].find(v => v.name === 'OtherCopy');
  expect(copy?.kind === 'menu-view' ? copy.panels : null).toEqual(otherPanels);
});

it('My Menu pick into another sidebar tab (no X): «새 뷰로 저장» is disabled with loading reason while read is held, then saves the picked view panels (#4880)', async () => {
  const otherPanels = {
    version: 1 as const,
    instances: [
      { id: 'chart-other-1', inputs: [], outputs: [], source: { kind: 'chart' as const, config: { version: 1 as const, kind: 'bar' as const, x: { field: 'equipment', type: 'category' as const }, measures: [{ field: 'moduleSeconds' }] } } },
      { id: 'chart-other-2', inputs: [], outputs: [], source: { kind: 'chart' as const, config: { version: 1 as const, kind: 'line' as const, x: { field: 'equipment', type: 'category' as const }, measures: [{ field: 'moduleSeconds' }] } } },
    ],
  };
  const other = testSavedView<'menu-view'>({
    ...chartView('Other'),
    id: 'Other',
    name: 'Other',
    kind: 'menu-view',
    ownerId: host.user.id,
    myMenu: true,
    panels: otherPanels,
  });
  store.rows.set('Other', other);
  await act(async () => { await views.update('Other', { name: 'Other' }, { expectedVersion: 1 }); });
  await settle();

  // Open Configuration by its name in the sidebar: with mainTabs on, it opens a tab of its own with no HW Time selection.
  await click(control('a, button', 'Configuration'));
  await waitFor(() => { expect(cards()).toHaveLength(2); });

  // Hold the by-ID read of Other, then click its row in «내 메뉴».
  let releaseOther!: () => void;
  store.getHold.set('Other', new Promise(resolve => { releaseOther = resolve; }));
  const saveSpy = vi.spyOn(store, 'save');
  const otherRow = await waitFor(() => {
    const link = document.querySelector<HTMLElement>('[data-my-menus] a[aria-label^="Other"]');
    expect(link).not.toBeNull();
    return link!;
  });
  fireEvent.click(otherRow);
  await settle();

  // Arrived on HW Time in the second tab (no X selected) while Other's read is held: «새 뷰로 저장» is disabled with the loading reason, no store.save.
  expect(views.selected).toBeNull();
  await inBar('저장', button => { fireEvent.keyDown(button, { key: 'ArrowDown' }); });
  const newViewItem = await waitFor(() => control('[role=menuitem]', /새 뷰로 저장/));
  expect(newViewItem.getAttribute('aria-disabled')).toBe('true');
  expect(screen.getByRole('menu').textContent).toContain('뷰의 패널을 다시 불러오는 중입니다. 끝난 뒤 저장하세요.');
  fireEvent.click(newViewItem);
  await settle();
  expect(saveSpy).not.toHaveBeenCalled();
  fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
  await waitFor(() => { expect(screen.queryByRole('menu')).toBeNull(); });

  // Release Other's read: enabled, and the copy holds Other's panels.
  await act(async () => { releaseOther(); });
  await settle();
  await waitFor(() => { expect(views.selected?.view.id).toBe('Other'); });

  await inBar('저장', button => { fireEvent.keyDown(button, { key: 'ArrowDown' }); });
  const enabledNewView = await waitFor(() => control('[role=menuitem]', /새 뷰로 저장/));
  expect(enabledNewView.getAttribute('aria-disabled')).not.toBe('true');
  await click(enabledNewView);
  const dialog = within(await screen.findByRole('dialog', { name: '뷰 저장' }));
  fireEvent.change(dialog.getByLabelText('뷰 이름'), { target: { value: 'OtherTabCopy' } });
  await click(dialog.getByRole('button', { name: '저장' }));
  await waitFor(() => { expect(screen.queryByRole('dialog', { name: '뷰 저장' })).toBeNull(); });
  const copy = [...store.rows.values()].find(v => v.name === 'OtherTabCopy');
  expect(copy?.kind === 'menu-view' ? copy.panels : null).toEqual(otherPanels);
});
