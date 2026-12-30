import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { startAppHost } from '@ap/app-host';
import { preloadWorkspaceEngines } from '@ap/components';
import { I18nProvider, PlatformProvider } from '@ap/kernel';
import { useHostPlatform, useMainTab, type PaneScreen } from '@ap/kernel/host';
import { createFakeSavedViewStore, memoryStorage, settleQueries, testAdapter } from '@ap/kernel/testing';
import { AppShell, GlobalContextBar, RouteOutlet } from '@ap/shell';
import { createAssembly, type Assembly } from '#platform-assembly';
import { EQUIPMENT_AXES } from '../../equipmentAxes';
import { registry } from '../../menus';

// What the real menus ask before panels made in the screen beside the main one go away (#4638).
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

const HW_QUERY = '?view=overview&v=1&scopeId=MEM&from=2026-09-19T09:00:00&to=2026-09-26T09:00:00&roomNames=PHOTO&moduleType=PM&drillMotion=Pump&drillModule=PM1&pins=table';
const CONFIGURATION_QUERY = '?v=1&scopeId=MEM&roomNames=PHOTO&from=2026-11-16T00:00:00&to=2026-11-18T00:00:00&status=all&trendItem=cfg-000000';
const HW: PaneScreen = { menuId: 'hw-time', params: {}, query: HW_QUERY };
/** What «옆에 열기» writes for the same menu: its first step, without the drill of the screen there. */
const HW_AGAIN: PaneScreen = { ...HW, query: '?view=overview&v=1&scopeId=MEM&from=2026-09-19T09:00:00&to=2026-09-26T09:00:00&roomNames=PHOTO' };
const EQUIPMENT: PaneScreen = { menuId: 'equipment-master', params: {}, query: '?v=1&scopeId=MEM' };
const HW_ADDRESS = '/mars/hw-time' + HW_QUERY, CONFIGURATION_ADDRESS = '/mars/configuration' + CONFIGURATION_QUERY;

let unanswered = 0;
const settle = async () => {
  for (let quiet = 0; quiet < 3;) {
    await settleQueries();
    await act(async () => { await vi.dynamicImportSettled(); await new Promise(resolve => { setTimeout(resolve, 10); }); });
    quiet = unanswered ? 0 : quiet + 1;
  }
};

let tabs: ReturnType<typeof useMainTab>;
let host: ReturnType<typeof useHostPlatform>;
function Tabs() { tabs = useMainTab(); host = useHostPlatform(); return null; }

async function mount(side: PaneScreen, address = CONFIGURATION_ADDRESS) {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  const { adapter: assembled } = await createAssembly({ registry }) as Assembly;
  sessionStorage.setItem(`platform:tab:${assembled.session().user.id}`, 'a');
  unanswered = 0;
  const adapter = new Proxy(assembled, { get(target, key) {
    const port: unknown = Reflect.get(target, key);
    if (typeof port !== 'function') return port;
    return (...args: unknown[]) => {
      const answer: unknown = Reflect.apply(port, target, args);
      if (!(answer instanceof Promise)) return answer;
      unanswered++;
      return answer.finally(() => { unanswered--; });
    };
  } });
  window.history.replaceState(null, '', address);
  render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter} equipmentAxes={EQUIPMENT_AXES} savedViews={createFakeSavedViewStore([])} mainTabs slots={{ contextBar: <GlobalContextBar /> }}>
    <AppShell><RouteOutlet /><Tabs /></AppShell>
  </PlatformProvider></I18nProvider>);
  await settle();
  act(() => { tabs.setSide(side); });
  await settle();
}

type Place = 'main' | 'side';
const besideNode = () => document.querySelector<HTMLElement>('[data-side-screen]');
const inPlace = (place: Place) => (node: Element) => (besideNode()?.contains(node) ?? false) === (place === 'side');
const dockPanels = (place: Place) => [...document.querySelectorAll('[data-dock-panel]')].filter(inPlace(place)).map(node => node.getAttribute('data-dock-panel')!);
const charts = (place: Place) => dockPanels(place).filter(id => id.startsWith('saved-instance-chart-'));
/** Side by side, each screen keeps its workspace tools in the «더보기» of its one line. */
async function tool(name: string, place: Place) {
  const more = document.querySelector<HTMLElement>(`${place === 'side' ? '[data-side-screen]' : '#platform-main'} [data-platform-page] button[aria-label="더보기"]`)!;
  if (more.getAttribute('aria-expanded') !== 'true') fireEvent.click(more);
  return waitFor(() => within(document.getElementById(more.getAttribute('aria-controls')!)!).getByRole('button', { name }));
}
async function openPicker(place: Place) {
  fireEvent.click(await tool('패널 추가', place));
  return screen.findByRole('dialog', { name: '패널 추가' });
}
async function makeChart(place: Place, pinned = true) {
  const picker = within(await openPicker(place));
  if (!pinned) fireEvent.click(picker.getByRole('checkbox', { name: '추가하면 고정' }));
  fireEvent.click(picker.getByRole('button', { name: '종류로 만들기' }));
  fireEvent.click(picker.getByRole('radio', { name: '막대' }));
  fireEvent.click(picker.getByRole('radio', { name: 'Module 평균 동작시간' }));
  fireEvent.click(picker.getByRole('radio', { name: '설비' }));
  fireEvent.click(picker.getByRole('button', { name: '더하기' }));
  await waitFor(() => expect(charts(place)).toHaveLength(1));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await settle();
}
async function addListed(place: Place) {
  const picker = await openPicker(place);
  fireEvent.click(within(picker).getByRole('checkbox', { name: '추가하면 고정' }));
  fireEvent.click(within(picker).getByRole('option', { name: /^설비 × 날짜 히트맵/ }));
  await waitFor(() => expect(dockPanels(place)).toContain('equipmentDays'));
  fireEvent.keyDown(picker, { key: 'Escape' });
  await waitFor(() => expect(picker.isConnected).toBe(false));
  await settle();
}

const questions = () => screen.queryAllByRole('alertdialog', { name: '저장하지 않은 변경이 있습니다' });
async function answer(name: '머무르기' | '변경 버리고 이동') {
  fireEvent.click(within(questions()[0]!).getByRole('button', { name }));
  await waitFor(() => expect(questions()).toEqual([]));
  await settle();
}
const reloadAsks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
/** Every way that takes the side screen away in its own tab. */
const MOVES: Record<string, () => void> = {
  close: () => { tabs.setSide(null); },
  'replace by another menu': () => { tabs.setSide(EQUIPMENT); },
  'Back over its opening': () => { window.history.back(); },
};
const go = async (move: () => void) => { await act(async () => { move(); }); await settle(); };

beforeAll(async () => {
  const root = document.createElement('div');
  root.id = 'root';
  document.body.append(root);
  try { await import('../../main'); } finally { root.remove(); }
  await Promise.all(preloadWorkspaceEngines());
}, 30_000);
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  HTMLElement.prototype.scrollIntoView ??= vi.fn();
  HTMLElement.prototype.scrollTo ??= vi.fn() as never;
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

it('a chart made in HW Time beside the main screen: every way that takes it away asks once, and «머무르기» keeps it', async () => {
  await mount(HW);
  expect(reloadAsks()).toBe(false);
  await makeChart('side');
  expect([charts('side').length, charts('main').length, reloadAsks()]).toEqual([1, 0, true]);
  for (const [name, move] of Object.entries(MOVES)) {
    await go(move);
    expect([name, questions().length]).toEqual([name, 1]);
    await answer('머무르기');
    expect([name, tabs.side?.menuId, charts('side').length]).toEqual([name, 'hw-time', 1]);
  }
  await go(MOVES.close!);
  await answer('변경 버리고 이동');
  expect([tabs.side, reloadAsks()]).toEqual([null, false]);
});

it('HW Time opened again over its own drill asks for a chart without a pin, and opens at once with nothing made', async () => {
  await mount(HW);
  await go(() => { tabs.setSide(HW_AGAIN); });
  expect([questions(), tabs.side?.query.includes('moduleType')]).toEqual([[], false]);
  await go(() => { tabs.setSide(HW); });
  await makeChart('side', false);
  const { sideOpenings } = tabs;
  await go(() => { tabs.setSide(HW_AGAIN); });
  expect(questions()).toHaveLength(1);
  await answer('머무르기');
  expect([charts('side').length, tabs.side?.query.includes('moduleType'), tabs.sideOpenings]).toEqual([1, true, sideOpenings]);
  await go(() => { tabs.setSide(HW_AGAIN); });
  await answer('변경 버리고 이동');
  expect([charts('side').length, tabs.side?.query.includes('moduleType'), tabs.sideOpenings, reloadAsks()]).toEqual([0, false, sideOpenings + 1, false]);
});

it('charts on both screens: leaving both is one question, and each screen alone asks for its own', async () => {
  await mount(HW);
  await go(() => { host.navigate(HW_ADDRESS); });
  await makeChart('main');
  await makeChart('side');
  // Back to where the tab started: another menu, with nothing beside it.
  await go(() => { window.history.go(-2); });
  expect(questions()).toHaveLength(1);
  await answer('머무르기');
  expect([charts('main').length, charts('side').length]).toEqual([1, 1]);
  await go(MOVES.close!);
  expect(questions()).toHaveLength(1);
  await answer('변경 버리고 이동');
  expect([tabs.side, charts('main').length, reloadAsks()]).toEqual([null, 1, true]);
});

it('charts on both screens stay with their tab: another tab asks nothing, and coming back brings each to its own screen', async () => {
  await mount(HW, HW_ADDRESS);
  await go(() => { tabs.holdTabs(['a', 'b'], []); });
  await makeChart('main');
  await makeChart('side');
  const made = [charts('main'), charts('side')];
  // The tab list names each side by its place, as the Shell does: a side without its id is a new place.
  const { sides } = tabs;
  await go(() => { tabs.activate('b', CONFIGURATION_ADDRESS, []); });
  expect([questions(), tabs.tab, tabs.side, charts('main'), charts('side'), reloadAsks()]).toEqual([[], 'b', null, [], [], true]);
  await go(() => { tabs.activate('a', HW_ADDRESS, sides); });
  expect([questions(), charts('main'), charts('side'), reloadAsks()]).toEqual([[], ...made, true]);
  // Each is still what the person would lose by leaving it.
  await go(MOVES.close!);
  expect(questions()).toHaveLength(1);
});

it.each([['nothing made', async () => {}], ['a list panel without a pin', () => addListed('side')]] as const)('HW Time beside with %s asks nowhere', async (_name, change) => {
  await mount(HW);
  await change();
  // Every way asks through the one guard that reload reads too, so one of them stands for all.
  expect(reloadAsks()).toBe(false);
  await go(MOVES['replace by another menu']!);
  expect([questions(), tabs.side?.menuId]).toEqual([[], 'equipment-master']);
});

it('a chart made in HW Time beside Configuration whose Scope moved to FDRY stays across another tab and Back', async () => {
  await mount(HW);
  await go(() => { tabs.holdTabs(['a', 'b'], []); host.setGlobal({ scopeId: 'FDRY' }); });
  expect([host.global.scopeId, tabs.side?.query.includes('scopeId=MEM')]).toEqual(['FDRY', true]);
  await makeChart('side');
  expect([charts('side').length, reloadAsks()]).toEqual([1, true]);
  await go(() => { tabs.activate('b', CONFIGURATION_ADDRESS, []); });
  expect([questions(), tabs.tab, tabs.side, charts('side').length, reloadAsks()]).toEqual([[], 'b', null, 0, true]);
  await go(() => { window.history.back(); });
  expect([questions(), tabs.tab, host.global.scopeId, tabs.side?.menuId, charts('side').length, reloadAsks()]).toEqual([[], 'a', 'FDRY', 'hw-time', 1, true]);
});
