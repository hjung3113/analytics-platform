import { useState } from 'react';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { groupId, spaceId, type MenuViewPanels, type SavedViewSupport } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry, useSavedViewPanels, useSavedViewSupport, useUnsavedGuard, type UnsavedPanels } from '../../index';
import { SideScreenProvider, useHostPlatform, useLeaveRequest, useMainTab, useSavedViews, type LeaveRequest, type PaneScreen, type SavedViews } from '../../host';
import { createFakeSavedViewStore, memoryStorage, noContext, testAdapter, testSession, testSpace } from '../../testing';

// Who asks when panels nobody saved on the main screen (#4638) and a screen beside it (#4523) meet.
const menu = (id: string) => ({
  id, path: `/mars/${id}`, pageKeys: ['q'], group: groupId('g'), label: { ko: id, en: id }, description: { ko: '', en: '' }, icon: House,
  permission: 'platform:view' as const, requiresScope: false, context: { ...noContext, time: 'apply' as const }, savedViews: 'screen' as const, query: { mode: 'apply' as const }, pageType: 'analysis' as const,
  features: { export: false, savedView: true, annotate: false, compare: false, board: true },
});
const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'first' })],
  groups: [{ id: groupId('g'), label: { ko: 'G', en: 'G' }, icon: House, space: spaceId('mars') }],
  menus: [{ ...menu('first'), primary: true }, menu('second'), menu('third')],
});
const SUPPORTS = Object.fromEntries(['first', 'second', 'third'].map((menuId): [string, SavedViewSupport] => [menuId, { menuId, menuSchemaVersion: 1, contextKeys: [], pageKeys: [] }]));
const session = testSession(['platform:view']);
const beside = (menuId: string): PaneScreen => ({ menuId, params: {}, query: '' });
const chart: MenuViewPanels = { version: 1, instances: [{ id: 'chart-1', source: { kind: 'declared', panel: 'trend' }, inputs: [], outputs: [] }] };

type Side = 'main' | 'side';
type Screen = { platform: ReturnType<typeof useHostPlatform>; views: SavedViews; made: UnsavedPanels | null; make: (level: UnsavedPanels | null) => void; type: (dirty: boolean) => void };
const shown: Partial<Record<Side, Screen>> = {};
let tabs: ReturnType<typeof useMainTab>;
let leave: LeaveRequest | null = null;
const discarded = vi.fn();

/** A screen whose panels say what they would lose, as `useWorkspacePanels` does, and which has an ordinary form. */
function Page({ at }: { at: Side }) {
  const platform = useHostPlatform();
  const [made, make] = useState<UnsavedPanels | null>(null);
  const [dirty, type] = useState(false);
  const [lifetime] = useState(() => ({}));
  useSavedViewSupport(SUPPORTS[platform.route!.menu.id]!);
  useSavedViewPanels({ value: made ? chart : null, unsaved: made, lifetime, onOpen: () => {} });
  useUnsavedGuard(dirty, { onDiscard: () => discarded(at) });
  shown[at] = { platform, views: useSavedViews(), made, make, type };
  return null;
}
/** Another menu is another screen, as in an outlet. */
function Outlet({ at }: { at: Side }) {
  const { route } = useHostPlatform();
  return route ? <Page key={route.menu.id} at={at} /> : null;
}
function Frame() {
  tabs = useMainTab();
  leave = useLeaveRequest();
  if (!tabs.side) delete shown.side;
  return <><Outlet at="main" /><SideScreenProvider onLeave={() => {}}><Outlet at="side" /></SideScreenProvider></>;
}
const main = () => shown.main!, side = () => shown.side!;
const HOPS = 8;
/** jsdom runs a traversal as chained zero-delay timers, and a guarded Back adds a correction. */
const settle = (move: () => void) => act(async () => { move(); for (let i = 0; i < HOPS; i++) await new Promise(done => setTimeout(done, 0)); });
const here = () => window.location.pathname;
const reloadAsks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));

async function mount({ made = null, dirty = false, open = true }: { made?: UnsavedPanels | null; dirty?: boolean; open?: boolean }) {
  const store = createFakeSavedViewStore();
  window.history.replaceState(null, '', '/mars/first?v=1');
  render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry} savedViews={store} mainTabs><Frame /></PlatformProvider></I18nProvider>);
  await waitFor(() => expect(main().views.status).toBe('ready'));
  if (open) act(() => { tabs.setSide(beside('third')); });
  act(() => { main().make(made); if (dirty) side().type(true); });
  expect(main().views.unsavedPanels).toBe(made);
  return store;
}

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  sessionStorage.setItem(`platform:tab:${session.user.id}`, 'a');
});
afterEach(() => {
  cleanup();
  leave = null;
  delete shown.main; delete shown.side;
  discarded.mockClear();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

const SIDE_MOVES: Record<string, () => void> = {
  close: () => { tabs.setSide(null); },
  swap: () => { tabs.setSide(beside('second')); },
  'its own menu move': () => { side().platform.navigate('/mars/second'); },
  'Back over its opening': () => window.history.go(-1),
};

it('opening a side screen, and Back and Forward over it, ask nothing about a chart made on the main screen and keep it (#4638)', async () => {
  await mount({ made: 'costly', open: false });
  act(() => { tabs.setSide(beside('third')); });
  expect([leave, side().platform.route?.menu.id]).toEqual([null, 'third']);
  await settle(() => window.history.go(-1));
  expect([leave, tabs.side]).toEqual([null, null]);
  await settle(() => window.history.go(1));
  expect([leave, side().platform.route?.menu.id, main().made, main().views.unsavedPanels]).toEqual([null, 'third', 'costly', 'costly']);
});

it.each(Object.entries(SIDE_MOVES))('%s of the side screen asks only for what is typed there; the chart of the main screen stays (#4638)', async (_name, move) => {
  await mount({ made: 'costly' });
  await settle(move);
  expect([leave, tabs.side?.menuId === 'third', main().made]).toEqual([null, false, 'costly']);
  cleanup();
  await mount({ made: 'costly', dirty: true });
  await settle(move);
  expect(leave).not.toBeNull();
  await settle(() => leave!.confirm());
  expect([leave, discarded.mock.calls, main().views.unsavedPanels, here()]).toEqual([null, [['side']], 'costly', '/mars/first']);
});

it('leaving the main menu asks for its chart alone, and the side screen keeps what is typed in it (#4638)', async () => {
  await mount({ dirty: true });
  await settle(() => { main().platform.navigate('/mars/second'); });
  expect([leave, here()]).toEqual([null, '/mars/second']);
  cleanup();
  await mount({ made: 'costly', dirty: true });
  await settle(() => { main().platform.navigate('/mars/second'); });
  expect([leave !== null, here()]).toEqual([true, '/mars/first']);
  await settle(() => leave!.confirm());
  expect([leave, here(), discarded.mock.calls, tabs.side?.menuId]).toEqual([null, '/mars/second', [], 'third']);
});

it.each<[string, () => void]>([
  ['the board', () => { main().platform.navigate('/board'); }],
  ['another tab', () => { tabs.activate('b', '/mars/first?v=1', []); }],
])('%s takes both screens away: one question for both, and «stay» keeps both (#4638)', async (_name, move) => {
  await mount({ made: 'costly', dirty: true });
  await settle(move);
  expect(leave).not.toBeNull();
  act(() => leave!.cancel());
  expect([leave, main().made, tabs.side?.menuId, discarded.mock.calls]).toEqual([null, 'costly', 'third', []]);
  await settle(move);
  await settle(() => leave!.confirm());
  expect([leave, tabs.side, discarded.mock.calls]).toEqual([null, null, [['side']]]);
});

it.each<[UnsavedPanels | null, boolean, boolean]>([[null, false, false], ['easy', false, false], ['costly', false, true], [null, true, true], ['costly', true, true]])(
  'with %s panels on the main screen and typed input beside it %s, a reload asks: %s (#4638)', async (made, dirty, asks) => {
    await mount({ made, dirty });
    expect(reloadAsks()).toBe(asks);
  });

it.each([null, 'easy'] as const)('with %s panels no move of either screen asks (#4638)', async made => {
  for (const move of [...Object.values(SIDE_MOVES), () => { main().platform.navigate('/mars/second'); }, () => { main().platform.navigate('/board'); }]) {
    await mount({ made });
    await settle(move);
    expect(leave).toBeNull();
    cleanup();
  }
});

it('a menu that leaves the main screen for the side one asks as it leaves; beside, its chart asks for itself and is no part of what the main screen reports or saves (#4638)', async () => {
  await mount({ made: 'costly', open: false });
  await settle(() => { main().platform.navigate('/mars/second'); });
  expect(leave).not.toBeNull();
  await settle(() => leave!.confirm());
  const store = await (async () => { cleanup(); return mount({ made: 'easy' }); })();
  act(() => { tabs.setSide(beside('first')); });
  act(() => side().make('costly'));
  expect([side().views.unsavedPanels, main().views.unsavedPanels, reloadAsks()]).toEqual([null, 'easy', true]);
  act(() => main().make(null));
  await act(async () => { expect(await main().views.saveAs({ name: 'now', kind: 'menu-view' })).toMatchObject({ ok: true }); });
  expect([...store.rows.values()].map(view => view.kind === 'menu-view' && view.panels)).toEqual([null]);
  // A save of the main screen holds nothing of the side one.
  expect(reloadAsks()).toBe(true);
  await settle(() => { tabs.setSide(null); });
  expect([leave !== null, tabs.side?.menuId]).toEqual([true, 'first']);
});

const BOTH_MOVES: Record<string, () => void> = {
  'the board': () => { main().platform.navigate('/board'); },
  'another tab': () => { tabs.activate('b', '/mars/first?v=1', []); },
};
it.each(Object.entries({ ...SIDE_MOVES, ...BOTH_MOVES }).flatMap(([name, move]) => [null, 'costly' as const].map(made => [name, made, move] as const)))(
  '%s asks once for a chart made in the side screen, with %s panels on the main one, and «stay» keeps it (#4638)', async (_name, made, move) => {
    await mount({ made });
    act(() => side().make('costly'));
    await settle(move);
    expect(leave).not.toBeNull();
    await settle(() => leave!.cancel());
    expect([leave, tabs.side?.menuId, side().made, main().made]).toEqual([null, 'third', 'costly', made]);
    await settle(move);
    await settle(() => leave!.confirm());
    expect([leave, tabs.side?.menuId === 'third']).toEqual([null, false]);
  });

it('a move of the main menu leaves the chart of the side screen where it is and does not ask about it (#4638)', async () => {
  await mount({});
  act(() => side().make('costly'));
  await settle(() => { main().platform.navigate('/mars/second'); });
  expect([leave, here(), side().made]).toEqual([null, '/mars/second', 'costly']);
});

it.each([null, 'easy'] as const)('%s panels in the side screen ask nowhere (#4638)', async made => {
  for (const move of [...Object.values(SIDE_MOVES), ...Object.values(BOTH_MOVES)]) {
    await mount({});
    act(() => side().make('costly'));
    act(() => side().make(made));
    expect(reloadAsks()).toBe(false);
    await settle(move);
    expect([leave, tabs.side?.menuId === 'third']).toEqual([null, false]);
    cleanup();
  }
});

it('the same menu opened again at another address asks for the chart in it, and its own conditions do not (#4638)', async () => {
  await mount({});
  act(() => side().make('costly'));
  act(() => { side().platform.setPage({ q: 'drill' }); });
  expect([leave, side().platform.pageParam('q')]).toEqual([null, 'drill']);
  act(() => { tabs.setSide(beside('third')); });
  expect(leave).not.toBeNull();
  act(() => leave!.cancel());
  expect([leave, side().platform.pageParam('q'), side().made]).toEqual([null, 'drill', 'costly']);
});

it('guards costly panels per side screen id via SideScreenContext', async () => {
  const store = createFakeSavedViewStore();
  const owner = JSON.stringify([window.location.origin + '/', session.user.id]);
  window.history.replaceState({
    apIdx: 0, apSeg: 's',
    apTab: { v: 1, owner, tab: 'a', side: [beside('second'), { ...beside('third'), id: 'b' }] },
  }, '', '/mars/first?v=1');
  const perId: Partial<Record<string, Screen>> = {};
  function PanelPage({ id }: { id: string }) {
    const platform = useHostPlatform();
    const [made, make] = useState<UnsavedPanels | null>(null);
    const [lifetime] = useState(() => ({}));
    useSavedViewSupport(SUPPORTS[platform.route!.menu.id]!);
    useSavedViewPanels({ value: made ? chart : null, unsaved: made, lifetime, onOpen: () => {} });
    perId[id] = { platform, views: useSavedViews(), made, make, type: () => {} };
    return null;
  }
  function MultiFrame() {
    tabs = useMainTab();
    leave = useLeaveRequest();
    return <>
      <Outlet at="main" />
      <SideScreenProvider side="side" onLeave={() => {}}><PanelPage id="side" /></SideScreenProvider>
      <SideScreenProvider side="b" onLeave={() => {}}><PanelPage id="b" /></SideScreenProvider>
    </>;
  }
  render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry} savedViews={store} mainTabs><MultiFrame /></PlatformProvider></I18nProvider>);
  await waitFor(() => expect(main().views.status).toBe('ready'));
  act(() => { perId.b!.make('costly'); });
  // Closing the 1st does not ask about costly panels in the 2nd.
  act(() => { tabs.setSide(null); });
  expect([leave, tabs.sides.map(s => s.id)]).toEqual([null, ['b']]);
  // Closing the 2nd (now first in list) asks once.
  act(() => { tabs.setSide(null); });
  expect(leave).not.toBeNull();
  act(() => { leave!.confirm(); });
  expect([leave, tabs.sides]).toEqual([null, []]);
});
