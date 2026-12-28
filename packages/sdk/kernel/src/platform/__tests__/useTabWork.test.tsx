import { StrictMode, useContext, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import { act, cleanup, render } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addressStateId, groupId, spaceId, type AddressStateStore, type MenuViewPanels, type QueryHistoryStore, type SavedViewSupport, type Session, type ShareSnapshotStore } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry, useSavedViewPanels, useSavedViewSupport, useTabWork, useUnsavedGuard } from '../../index';
import { PaneScreenProvider, SideScreenProvider, useHostPlatform, useLeaveRequest, useMainTabOptional, useSavedViews, useShareArrival, type LeaveRequest, type PaneScreen } from '../../host';
import { createFakeSavedViewStore, memoryStorage, noContext, testAdapter, testSavedView, testSession, testSpace } from '../../testing';

import { AppContext, MainTabContext, type MainTabs } from '../contexts';
import type { OpenRecords } from '../../saved-view/open-view';

// What a live tab keeps of a screen while another tab is shown, and who is asked about it (#4523).
const menu = (id: string, aliases?: readonly string[]) => ({
  id, path: `/mars/${id}`, ...(aliases && { aliases }), pageKeys: ['q'], group: groupId('g'), label: { ko: id, en: id }, description: { ko: '', en: '' }, icon: House,
  permission: 'platform:view' as const, requiresScope: false, context: { ...noContext, time: 'apply' as const }, savedViews: 'screen' as const, query: { mode: 'apply' as const }, pageType: 'analysis' as const,
  features: { export: false, savedView: true, annotate: false, compare: false, board: true },
});
const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'first' })],
  groups: [{ id: groupId('g'), label: { ko: 'G', en: 'G' }, icon: House, space: spaceId('mars') }],
  menus: [{ ...menu('first', ['/mars/old-first']), primary: true }, menu('second', ['/mars/old-second'])],
});
const SUPPORTS = Object.fromEntries(['first', 'second'].map((menuId): [string, SavedViewSupport] => [menuId, { menuId, menuSchemaVersion: 1, contextKeys: [], pageKeys: [] }]));
const chart: MenuViewPanels = { version: 1, instances: [{ id: 'chart-1', source: { kind: 'declared', panel: 'trend' }, inputs: [], outputs: [] }] };
const beside = (menuId: string): PaneScreen => ({ menuId, params: {}, query: '' });

type ReceiptWork = { made: string | null; lifetime: object; saved: boolean };
let receiptProbe = false;
let queryHistory: QueryHistoryStore | undefined;
type Shown = { keep?: (value: string | null, unsaved: boolean) => boolean; made: string | null; tab: boolean; make: (made: string | null) => void; type: (dirty: boolean) => void; navigate: (to: string) => void };
type Place = 'main' | 'side' | 'pane';
const shown: Partial<Record<Place, Shown>> = {};
let tabs: NonNullable<ReturnType<typeof useMainTabOptional>>;
let leave: LeaveRequest | null = null;
let openRecords: OpenRecords;
let mainTabsForProbe: MainTabs;
const views: Partial<Record<Place, ReturnType<typeof useSavedViews>>> = {};
const drafts: Partial<Record<Place, ReturnType<typeof useHostPlatform>['queryDraft']>> = {};
const histories: Partial<Record<Place, ReturnType<typeof useHostPlatform>['queryHistory']>> = {};

/** A screen that keeps what was made in it with its tab, as `useWorkspacePanels` does, and which has an ordinary form. */
function Page({ at }: { at: Place }) {
  const { navigate, route, queryDraft, queryHistory } = useHostPlatform();
  drafts[at] = queryDraft;
  histories[at] = queryHistory;
  const work = useTabWork<string | null | ReceiptWork>();
  const kept = typeof work?.left === 'object' ? work.left : null;
  const [made, make] = useState(typeof work?.left === 'string' ? work.left : kept?.made ?? null);
  const [dirty, type] = useState(false);
  const [lifetime] = useState(() => kept?.lifetime ?? {});
  const [saved, setSaved] = useState(kept?.saved ?? false);
  const costly = made !== null && !saved;
  useLayoutEffect(() => { work?.keep(receiptProbe ? { made, lifetime, saved } : made, costly); });
  useSavedViewSupport(SUPPORTS[route!.menu.id]!);
  useSavedViewPanels({
    value: made ? chart : null, unsaved: costly ? 'costly' : null, lifetime, staysInTab: work !== null, onOpen: () => {},
    ...(receiptProbe && { onViewIdChange: (_id, stored) => { if (stored) setSaved(true); } }),
  });
  useUnsavedGuard(dirty);
  views[at] = useSavedViews();
  openRecords = useContext(AppContext)!.internal.openRecords;
  shown[at] = { keep: work?.keep, made, tab: work !== null, make, type, navigate };
  return receiptProbe ? <output data-testid={at}>{saved ? 'saved' : made ? 'unsaved' : 'empty'}</output> : null;
}
/** Another tab or menu is another screen, as in an outlet. */
function Outlet({ at }: { at: Place }) {
  const { route } = useHostPlatform();
  const tab = useMainTabOptional()?.screenKey ?? '';
  return route ? <Page key={`${tab} ${route.menu.id}`} at={at} /> : null;
}
function Side() {
  mainTabsForProbe = useContext(MainTabContext)!;
  tabs = useMainTabOptional()!;
  if (!tabs.side) delete shown.side;
  return <SideScreenProvider onLeave={() => {}}><Outlet at="side" /></SideScreenProvider>;
}
function Leave() { leave = useLeaveRequest(); return null; }
const HOPS = 8;
/** jsdom runs a traversal as chained zero-delay timers, and a guarded Back adds a correction. */
const settle = (move: () => void) => act(async () => { move(); for (let i = 0; i < HOPS; i++) await new Promise(done => setTimeout(done, 0)); });
const reloadAsks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
/** `shell` stands for the shell's screen key: another adapter is another screen, whose first render is all that reads what was left. */
const screen = (session: Session, mainTabs = true, adapter = testAdapter({ session: () => session }), shell = '') => <StrictMode><I18nProvider>
  <PlatformProvider adapter={adapter} registry={registry} savedViews={store} queryHistory={queryHistory} mainTabs={mainTabs}><Leave /><Outlet key={shell} at="main" />{mainTabs && <Side />}</PlatformProvider>
</I18nProvider></StrictMode>;
const session = testSession(['platform:view']);
let store = createFakeSavedViewStore();
async function mount(mainTabs = true) {
  const view = render(screen(session, mainTabs));
  await settle(() => {});
  return view;
}
const show = (tab: string, side: PaneScreen[] = []) => settle(() => { tabs.activate(tab, '/mars/first?v=1', side); });

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  sessionStorage.setItem(`platform:tab:${session.user.id}`, 'a');
  store = createFakeSavedViewStore();
  window.history.replaceState(null, '', '/mars/first?v=1');
});
afterEach(() => {
  cleanup();
  leave = null;
  receiptProbe = false;
  queryHistory = undefined;
  for (const at of ['main', 'side', 'pane'] as const) {
    delete shown[at];
    delete histories[at];
  }
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

it('a tab keeps what was made in its screen: another tab of the same menu starts new, and each gets its own back', async () => {
  await mount();
  await settle(() => { shown.main!.make('chart of a'); });
  await show('b');
  expect([leave, shown.main!.made, reloadAsks()]).toEqual([null, null, true]);
  await settle(() => { shown.main!.make('chart of b'); });
  await settle(() => { window.history.back(); });
  expect([leave, tabs.tab, shown.main!.made]).toEqual([null, 'a', 'chart of a']);
  await show('b');
  expect(shown.main!.made).toBe('chart of b');
});

it('input in a form still asks as its tab is left, also beside a chart that stays', async () => {
  await mount();
  await settle(() => { shown.main!.make('chart'); shown.main!.type(true); });
  await show('b');
  expect([leave !== null, tabs.tab]).toEqual([true, 'a']);
  await settle(() => { leave!.confirm(); });
  expect(tabs.tab).toBe('b');
  await show('a');
  expect(shown.main!.made).toBe('chart');
});

it('leaving the menu inside its tab asks, and what was made there is gone', async () => {
  await mount();
  await settle(() => { shown.main!.make('chart'); });
  await settle(() => { shown.main!.navigate('/mars/second'); });
  expect([leave !== null, window.location.pathname]).toEqual([true, '/mars/first']);
  await settle(() => { leave!.confirm(); });
  expect([window.location.pathname, reloadAsks()]).toEqual(['/mars/second', false]);
  await settle(() => { window.history.back(); });
  expect([window.location.pathname, shown.main!.made]).toEqual(['/mars/first', null]);
});

it('the screen beside the first one stays with the tab, and closing it asks and ends its work', async () => {
  await mount();
  await settle(() => { tabs.setSide(beside('second')); });
  await settle(() => { shown.side!.make('side chart'); });
  await show('b');
  expect([leave, shown.side, reloadAsks()]).toEqual([null, undefined, true]);
  await show('a', [beside('second')]);
  expect([shown.main!.made, shown.side!.made]).toEqual([null, 'side chart']);
  await settle(() => { tabs.setSide(null); });
  expect([leave !== null, tabs.side !== null]).toEqual([true, true]);
  await settle(() => { leave!.confirm(); });
  await settle(() => { tabs.setSide(beside('second')); });
  expect([shown.side!.made, reloadAsks()]).toEqual([null, false]);
});

it('the shell reads which screen of the shown tab has unsaved work, and follows it', async () => {
  const seen: string[] = [];
  function Lines() {
    const { unsavedWork } = useMainTabOptional()!;
    const main = useSyncExternalStore(unsavedWork.subscribe, () => unsavedWork.read('main', 'made'));
    const side = useSyncExternalStore(unsavedWork.subscribe, () => unsavedWork.read('side:side', 'made'));
    useLayoutEffect(() => { seen.push([main && 'main', side && 'side'].filter(Boolean).join(' ') || 'none'); });
    return null;
  }
  render(<StrictMode><I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry} savedViews={store} mainTabs><Outlet at="main" /><Side /><Lines /></PlatformProvider></I18nProvider></StrictMode>);
  await settle(() => {});
  const now = async (move: () => void) => { await settle(move); return seen.at(-1); };
  expect(seen.at(-1)).toBe('none');
  expect(await now(() => { shown.main!.make('chart'); })).toBe('main');
  await settle(() => { tabs.setSide(beside('second')); });
  expect(await now(() => { shown.side!.make('side chart'); })).toBe('main side');
  // Typing in a form is no work of the tab.
  expect(await now(() => { shown.main!.make(null); shown.main!.type(true); })).toBe('side');
  await settle(() => { shown.main!.type(false); });
  expect(await now(() => { tabs.activate('b', '/mars/second', []); })).toBe('none');
  expect(await now(() => { tabs.activate('a', '/mars/first', [beside('second')]); })).toBe('side');
});

it('a closed tab keeps it while it can be opened again; a reload asks for open tabs only', async () => {
  await mount();
  await settle(() => { shown.main!.make('chart'); });
  await show('b');
  act(() => { tabs.holdTabs(['b'], ['a']); });
  expect(reloadAsks()).toBe(false);
  act(() => { tabs.holdTabs(['a', 'b'], []); });
  expect(reloadAsks()).toBe(true);
  await show('a');
  expect(shown.main!.made).toBe('chart');
  await show('b');
  act(() => { tabs.holdTabs(['b'], []); });
  expect(reloadAsks()).toBe(false);
  await show('a');
  expect(shown.main!.made).toBe(null);
});

it('the list names the tabs a step late: work on screen is not dropped by a list without its tab', async () => {
  await mount();
  await settle(() => { shown.main!.make('chart'); });
  act(() => { tabs.holdTabs(['b'], []); });
  await show('b');
  await show('a');
  expect(shown.main!.made).toBe('chart');
});

it.each([['another person', () => testSession(['platform:view'], { user: { id: 'someone-else' } })], ['a new session of the same person', () => testSession(['platform:view'])]])('%s finds nothing of it, and nothing asks for it any more', async (_who, next) => {
  const { rerender } = await mount();
  await settle(() => { shown.main!.make('chart'); });
  await show('b');
  expect(reloadAsks()).toBe(true);
  const after = next();
  rerender(screen(after));
  await settle(() => {});
  expect(reloadAsks()).toBe(false);
  await show('a');
  expect(shown.main!.made).toBe(null);
});

it('the session renewed for the same person ends it too, in the tab that is shown and in the others', async () => {
  let renew = () => {};
  render(screen(session, true, testAdapter({ session: () => session, subscribe: listener => { renew = listener; return () => {}; } })));
  await settle(() => {});
  await settle(() => { shown.main!.make('chart of a'); });
  await show('b');
  expect(reloadAsks()).toBe(true);
  await settle(() => { renew(); });
  expect(reloadAsks()).toBe(false);
  await show('a');
  expect(shown.main!.made).toBe(null);
});

it('another adapter ends it by the first render, also with the same session snapshot and revision', async () => {
  const { rerender } = await mount();
  await settle(() => { shown.main!.make('chart of a'); });
  await show('b');
  await settle(() => { shown.main!.make('chart of b'); });
  const another = testAdapter({ session: () => session });
  await settle(() => { rerender(screen(session, true, another, 'another')); });
  expect([shown.main!.made, reloadAsks()]).toEqual([null, false]);
  await show('a');
  expect(shown.main!.made).toBe(null);
});

/** Goes to the entry of the first tab from before its screen beside, from another tab. */
async function backBeforeSide() {
  await mount();
  await settle(() => { shown.main!.make('main chart'); });
  await settle(() => { tabs.setSide(beside('second')); });
  await settle(() => { shown.side!.make('side chart'); });
  await show('b');
  await settle(() => { window.history.go(-2); });
}

it('a jump to the entry of another tab from before its screen beside asks for that screen, and ends its work only', async () => {
  await backBeforeSide();
  expect([leave !== null, tabs.tab]).toEqual([true, 'b']);
  await settle(() => { leave!.confirm(); });
  expect([tabs.tab, tabs.side, shown.main!.made]).toEqual(['a', null, 'main chart']);
  await settle(() => { tabs.setSide(beside('second')); });
  expect(shown.side!.made).toBe(null);
});

it('refusing that jump leaves both tabs and what each kept', async () => {
  await backBeforeSide();
  await settle(() => { leave!.cancel(); });
  expect([tabs.tab, reloadAsks()]).toEqual(['b', true]);
  await show('a', [beside('second')]);
  expect([shown.main!.made, shown.side!.made]).toEqual(['main chart', 'side chart']);
});

// A short address that is still being read, or cannot be read, names no menu, though its path is one of a menu.
const LOGICAL = '/mars/first?v=1&q=short', COLD = '/mars/first?s=' + addressStateId(LOGICAL);
let arrival: ReturnType<typeof useShareArrival> | null = null;
function Share() { arrival = useShareArrival(); return null; }
/** As the shell's outlet: the share screen reads the address, and the menu is drawn once it is read. */
function ShareOutlet() {
  if (useHostPlatform().platformScreen === 'share') return <Share />;
  arrival = null;
  return <Outlet at="main" />;
}
async function mountShort(open: AddressStateStore['open'] = async () => ({ ok: false, reason: 'unavailable' })) {
  const states: AddressStateStore = { put: async href => ({ ok: true, value: { id: addressStateId(href) } }), open };
  render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry} savedViews={store} mainTabs addressMode="state" addressStates={states}>
    <Leave /><ShareOutlet /><Side />
  </PlatformProvider></I18nProvider>);
  await settle(() => {});
}

it('a link to a short address of the same menu that cannot be read ends no work: Back shows it again', async () => {
  await mountShort();
  await settle(() => { shown.main!.make('chart'); });
  await settle(() => { shown.main!.navigate(COLD); });
  expect([leave, arrival?.kind, reloadAsks()]).toEqual([null, 'unavailable', true]);
  await settle(() => { window.history.back(); });
  expect([leave, arrival, shown.main!.made]).toEqual([null, null, 'chart']);
});

it('one that is read as the same screen keeps its work', async () => {
  await mountShort(async () => ({ ok: true, value: { href: LOGICAL } }));
  await settle(() => { shown.main!.make('chart'); });
  await settle(() => { shown.main!.navigate(COLD); });
  expect([leave, arrival, shown.main!.made]).toEqual([null, null, 'chart']);
});

it('a jump to such an entry of another tab asks for the missing side screen, and refusing keeps both tabs and both charts', async () => {
  await mountShort();
  await settle(() => { tabs.activate('b', COLD, []); });
  await show('a');
  await show('b', [beside('second')]);
  await settle(() => { shown.main!.make('main chart'); });
  await settle(() => { shown.side!.make('side chart'); });
  await show('a');
  await settle(() => { window.history.go(-3); });
  expect([leave !== null, tabs.tab, reloadAsks()]).toEqual([true, 'a', true]);
  await settle(() => { leave!.cancel(); });
  expect([leave, tabs.tab, reloadAsks()]).toEqual([null, 'a', true]);
  await show('b', [beside('second')]);
  expect([leave, tabs.tab, shown.main!.made, shown.side!.made]).toEqual([null, 'b', 'main chart', 'side chart']);
});

it('an entry of another tab that is read then ends what it does not show', async () => {
  let read: () => void = () => {};
  const waits = new Promise<void>(done => { read = done; });
  await mountShort(async () => { await waits; return { ok: true, value: { href: LOGICAL } }; });
  await show('b', [beside('second')]);
  await settle(() => { shown.main!.make('main chart'); });
  await settle(() => { shown.side!.make('side chart'); });
  await show('a');
  await settle(() => { tabs.activate('b', COLD, []); });
  // The unread short address already knows its stamp has no side screen, so it asks at activation before moving.
  expect([leave !== null, tabs.tab]).toEqual([true, 'a']);
  await settle(() => { leave!.confirm(); });
  expect([arrival?.kind, reloadAsks()]).toEqual(['loading', true]);
  await settle(() => { read(); });
  expect([arrival, shown.main!.made]).toEqual([null, 'main chart']);
  await settle(() => { tabs.setSide(beside('second')); });
  expect(shown.side!.made).toBe(null);
});

it('a host without live tabs and a board pane keep nothing: leaving asks as before', async () => {
  await mount(false);
  expect(shown.main!.tab).toBe(false);
  await settle(() => { shown.main!.make('chart'); });
  await settle(() => { shown.main!.navigate('/mars/second'); });
  expect(leave).not.toBeNull();
  cleanup();
  render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry} savedViews={store} mainTabs>
    <PaneScreenProvider paneId="p" screen={beside('first')} onChange={() => {}} onLeave={() => {}}><Outlet at="pane" /></PaneScreenProvider>
  </PlatformProvider></I18nProvider>);
  await settle(() => {});
  expect(shown.pane!.tab).toBe(false);
});

describe('entry kinds × same or another tab × agree or refuse (#4523)', () => {
  const SECOND_LOGICAL = '/mars/second?v=1&q=short', SECOND_COLD = '/mars/second?s=' + addressStateId(SECOND_LOGICAL);
  const SHARE = '/share/snap-1', BOARD = '/board';
  type EntryKind = 'menu address' | 'read short address' | 'unread short address' | 'unread share link' | 'board';
  const CASES: readonly (readonly [EntryKind, 'same tab' | 'another tab', 'agree' | 'refuse', boolean])[] = [
    ...(['menu address', 'read short address', 'unread short address', 'unread share link', 'board'] as const).flatMap(kind =>
      (['same tab', 'another tab'] as const).flatMap(where =>
        (['agree', 'refuse'] as const).map(answer => [kind, where, answer, kind !== 'board'] as const),
      ),
    ),
  ];

  it.each(CASES)('%s, %s, %s (asks=%s)', async (kind, where, answer, expectsAsk) => {
    const shareStore: ShareSnapshotStore = {
      issue: async () => ({ ok: false, reason: 'unavailable' }),
      revoke: async () => ({ ok: false, reason: 'unavailable' }),
      open: async () => ({ ok: false, reason: 'unavailable' }),
    };
    const states: AddressStateStore = {
      put: async href => ({ ok: true, value: { id: addressStateId(href) } }),
      open: async id => (kind === 'read short address' && id === addressStateId(SECOND_LOGICAL)
        ? { ok: true, value: { href: SECOND_LOGICAL } }
        : { ok: false, reason: 'unavailable' }),
    };
    let asks = 0;
    function CountLeave() {
      const req = useLeaveRequest();
      if (req && req !== leave) asks += 1;
      leave = req;
      return null;
    }
    render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry} savedViews={store} shareSnapshots={shareStore} mainTabs addressMode="state" addressStates={states}>
      <CountLeave /><ShareOutlet /><Side />
    </PlatformProvider></I18nProvider>);
    await settle(() => {});

    // Pre-cache read short address if needed.
    if (kind === 'read short address') {
      await settle(() => { tabs.activate('c', SECOND_COLD, []); });
      await show('a');
    }

    await settle(() => { shown.main!.make('chart'); });
    const target = kind === 'menu address' ? '/mars/second?v=1'
      : kind === 'read short address' || kind === 'unread short address' ? SECOND_COLD
        : kind === 'unread share link' ? SHARE
          : BOARD;

    if (where === 'another tab') {
      await show('b');
      await settle(() => { tabs.activate('a', target, []); });
    } else {
      await settle(() => { shown.main!.navigate(target); });
    }

    expect([leave !== null, asks]).toEqual([expectsAsk, expectsAsk ? 1 : 0]);
    if (!expectsAsk) {
      // Board ends nothing: returning brings the chart back.
      await show('a');
      expect(shown.main!.made).toBe('chart');
      return;
    }
    if (answer === 'refuse') {
      await settle(() => { leave!.cancel(); });
      expect([leave, asks]).toEqual([null, 1]);
      if (where === 'same tab') {
        expect([window.location.pathname, shown.main!.made]).toEqual(['/mars/first', 'chart']);
      } else {
        expect(tabs.tab).toBe('b');
        await show('a');
        expect(shown.main!.made).toBe('chart');
      }
    } else {
      await settle(() => { leave!.confirm(); });
      expect([leave, asks]).toEqual([null, 1]);
      if (kind === 'menu address' || kind === 'read short address') {
        expect([window.location.pathname, reloadAsks()]).toEqual(['/mars/second', false]);
        await show('a');
        expect(shown.main!.made).toBe(null);
      } else {
        // Dead unread short/share link: given-up work does not ask at reload.
        expect(reloadAsks()).toBe(false);
      }
    }
  });
});

describe('kept work lifetime table (#4523)', () => {
  type Transition = 'other tab' | 'board' | 'tab closed and reopened' | 'tab out of the closed list' | 'another menu in the place' | 'another side screen' | 'session renewal' | 'another adapter' | 'another saved view store' | 'another Scope' | 'same Scope checked again';
  it.each<[Transition, boolean]>([
    ['other tab', true],
    ['board', true],
    ['tab closed and reopened', true],
    ['tab out of the closed list', false],
    ['another menu in the place', false],
    ['another side screen', false],
    ['session renewal', false],
    ['another adapter', false],
    ['another saved view store', true],
    ['another Scope', false],
    ['same Scope checked again', true],
  ])('%s -> kept=%s', async (transition, kept) => {
    let renew = () => {};
    let currentStore = createFakeSavedViewStore();
    let currentAdapter = testAdapter({ session: () => session, subscribe: l => { renew = l; return () => {}; } });
    let plat!: ReturnType<typeof useHostPlatform>;
    function ReadPlatform() { plat = useHostPlatform(); return null; }
    const tree = (shell = '') => <I18nProvider><PlatformProvider adapter={currentAdapter} registry={registry} savedViews={currentStore} mainTabs><ReadPlatform /><Leave /><Outlet key={shell} at="main" /><Side /></PlatformProvider></I18nProvider>;
    window.history.replaceState(null, '', '/mars/first?v=1&scopeId=MEM');
    const { rerender } = render(tree());
    await settle(() => {});
    if (transition === 'another side screen') {
      await settle(() => { tabs.setSide(beside('second')); });
      await settle(() => { shown.side!.make('side chart'); });
    } else {
      await settle(() => { shown.main!.make('main chart'); });
    }

    switch (transition) {
      case 'other tab':
        await show('b');
        await settle(() => { tabs.activate('a', '/mars/first?v=1&scopeId=MEM', []); });
        break;
      case 'board':
        await settle(() => { plat.navigate('/board'); });
        expect(leave).toBeNull();
        await settle(() => { tabs.activate('a', '/mars/first?v=1&scopeId=MEM', []); });
        break;
      case 'tab closed and reopened':
        await show('b');
        act(() => { tabs.holdTabs(['b'], ['a']); });
        act(() => { tabs.holdTabs(['a', 'b'], []); });
        await settle(() => { tabs.activate('a', '/mars/first?v=1&scopeId=MEM', []); });
        break;
      case 'tab out of the closed list':
        await show('b');
        act(() => { tabs.holdTabs(['b'], []); });
        await settle(() => { tabs.activate('a', '/mars/first?v=1&scopeId=MEM', []); });
        break;
      case 'another menu in the place':
        await settle(() => { plat.navigate('/mars/second?v=1&scopeId=MEM'); });
        await settle(() => { leave!.confirm(); });
        await settle(() => { window.history.back(); });
        break;
      case 'another side screen':
        await settle(() => { tabs.setSide(beside('first')); });
        await settle(() => { leave!.confirm(); });
        await settle(() => { tabs.setSide(beside('second')); });
        break;
      case 'session renewal':
        await show('b');
        await settle(() => { renew(); });
        await settle(() => { tabs.activate('a', '/mars/first?v=1&scopeId=MEM', []); });
        break;
      case 'another adapter':
        await show('b');
        currentAdapter = testAdapter({ session: () => session });
        await settle(() => { rerender(tree('other')); });
        await settle(() => { tabs.activate('a', '/mars/first?v=1&scopeId=MEM', []); });
        break;
      case 'another saved view store':
        currentStore = createFakeSavedViewStore();
        await settle(() => { rerender(tree()); });
        break;
      case 'another Scope':
        await settle(() => { plat.setGlobal({ scopeId: 'MEM2' }); });
        expect(leave).toBeNull();
        await show('b');
        await settle(() => { tabs.activate('a', '/mars/first?v=1&scopeId=MEM', []); });
        break;
      case 'same Scope checked again':
        await settle(() => { plat.retryScope(); });
        break;
    }
    const value = transition === 'another side screen' ? shown.side!.made : shown.main!.made;
    expect(value !== null).toBe(kept);
  });
});

it('N1: agree to a dead unread short link, come back, keep using the chart, and leave -> asks again; leaving from the dead link does not ask again', async () => {
  const DEAD_SECOND = '/mars/second?s=' + addressStateId('/mars/second?v=1&q=dead');
  await mountShort();
  await settle(() => { shown.main!.make('chart'); });
  await settle(() => { shown.main!.navigate(DEAD_SECOND); });
  expect(leave).not.toBeNull();
  await settle(() => { leave!.confirm(); });
  expect([arrival?.kind, reloadAsks()]).toEqual(['unavailable', false]);
  // Come back from the dead link: given-up mark is removed in arrive.
  await settle(() => { window.history.back(); });
  expect([arrival, shown.main!.made]).toEqual([null, 'chart']);
  // Leave again -> asks again!
  await settle(() => { shown.main!.navigate('/mars/second?v=1'); });
  expect([leave !== null, window.location.pathname]).toEqual([true, '/mars/first']);
});

it('N1 dead-link departure: a same-menu dead short link does not ask, then leaving to another menu asks once', async () => {
  let plat!: ReturnType<typeof useHostPlatform>;
  function ReadPlatform() { plat = useHostPlatform(); return null; }
  const states: AddressStateStore = { put: async href => ({ ok: true, value: { id: addressStateId(href) } }), open: async () => ({ ok: false, reason: 'unavailable' }) };
  render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry} savedViews={store} mainTabs addressMode="state" addressStates={states}>
    <ReadPlatform /><Leave /><ShareOutlet /><Side />
  </PlatformProvider></I18nProvider>);
  await settle(() => {});
  await settle(() => { shown.main!.make('chart'); });
  await settle(() => { plat.navigate(COLD); });
  expect([leave, arrival?.kind, reloadAsks()]).toEqual([null, 'unavailable', true]);
  await settle(() => { plat.navigate('/mars/second?v=1'); });
  expect(leave).not.toBeNull();
  await settle(() => { leave!.confirm(); });
  expect([window.location.pathname, reloadAsks()]).toEqual(['/mars/second', false]);
});

it('Rule 9: alias redirect, period rewrite, address-open, Scope change, and confirmed-leave replay never ask', async () => {
  let plat!: ReturnType<typeof useHostPlatform>;
  function ReadPlatform() { plat = useHostPlatform(); return null; }
  const SCOPED_LOGICAL = '/mars/first?v=1&scopeId=MEM2&q=short', SCOPED_COLD = '/mars/first?s=' + addressStateId(SCOPED_LOGICAL);
  const states: AddressStateStore = {
    put: async href => ({ ok: true, value: { id: addressStateId(href) } }),
    open: async () => ({ ok: true, value: { href: SCOPED_LOGICAL } }),
  };
  window.history.replaceState(null, '', '/mars/old-first?v=1&scopeId=MEM');
  render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry} savedViews={store} mainTabs addressMode="state" addressStates={states}>
    <ReadPlatform /><Leave /><ShareOutlet /><Side />
  </PlatformProvider></I18nProvider>);
  await settle(() => {});
  // Alias redirect landed without asking.
  expect([window.location.pathname, leave]).toEqual(['/mars/first', null]);
  await settle(() => { shown.main!.make('chart'); });
  // Scope change never asks.
  await settle(() => { plat.setGlobal({ scopeId: 'MEM2' }); });
  expect(leave).toBeNull();
  await settle(() => { shown.main!.make('chart-2'); });
  // Address-open of a read short address never asks.
  await settle(() => { plat.navigate(SCOPED_COLD); });
  expect([leave, window.location.pathname, shown.main!.made]).toEqual([null, '/mars/first', 'chart-2']);
});

it('two screens left at once ask once', async () => {
  let asks = 0;
  function CountLeave() {
    const req = useLeaveRequest();
    if (req && req !== leave) asks += 1;
    leave = req;
    return null;
  }
  const shareStore: ShareSnapshotStore = {
    issue: async () => ({ ok: false, reason: 'unavailable' }),
    revoke: async () => ({ ok: false, reason: 'unavailable' }),
    open: async () => ({ ok: false, reason: 'unavailable' }),
  };
  render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry} savedViews={store} shareSnapshots={shareStore} mainTabs>
    <CountLeave /><Outlet at="main" /><Side />
  </PlatformProvider></I18nProvider>);
  await settle(() => {});
  await settle(() => { shown.main!.make('main chart'); });
  await settle(() => { tabs.setSide(beside('second')); });
  await settle(() => { shown.side!.make('side chart'); });
  await settle(() => { shown.main!.navigate('/share/snap-both'); });
  expect([leave !== null, asks]).toEqual([true, 1]);
  await settle(() => { leave!.confirm(); });
  expect([leave, asks, reloadAsks()]).toEqual([null, 1, false]);
});

it('keeps work per side screen id across board, tab return with ids, and ending one id leaves the other (#4523)', async () => {
  const owner = JSON.stringify([window.location.origin + '/', session.user.id]);
  window.history.replaceState({
    apIdx: 0, apSeg: 's',
    apTab: { v: 1, owner, tab: 'a', side: [beside('second'), { ...beside('first'), id: 'b' }] },
  }, '', '/mars/first?v=1');
  const perId: Partial<Record<string, Shown>> = {};
  function IdPage({ id }: { id: string }) {
    const { navigate, route } = useHostPlatform();
    const work = useTabWork<string | null>();
    const [made, make] = useState(work?.left ?? null);
    const [lifetime] = useState(() => ({}));
    useLayoutEffect(() => { work?.keep(made, made !== null); });
    useSavedViewSupport(SUPPORTS[route!.menu.id]!);
    useSavedViewPanels({ value: made ? chart : null, unsaved: made ? 'costly' : null, lifetime, staysInTab: work !== null, onOpen: () => {} });
    useSavedViews();
    perId[id] = { made, tab: work !== null, make, type: () => {}, navigate };
    return null;
  }
  function IdOutlet({ id }: { id: string }) {
    const { route } = useHostPlatform();
    const tab = useMainTabOptional()?.screenKey ?? '';
    return route ? <IdPage key={`${tab} ${id} ${route.menu.id}`} id={id} /> : null;
  }
  function MultiSide() {
    tabs = useMainTabOptional()!;
    return <>
      <SideScreenProvider side="side" onLeave={() => {}}><IdOutlet id="side" /></SideScreenProvider>
      <SideScreenProvider side="b" onLeave={() => {}}><IdOutlet id="b" /></SideScreenProvider>
    </>;
  }
  render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry} savedViews={store} mainTabs>
    <Leave /><Outlet at="main" /><MultiSide />
  </PlatformProvider></I18nProvider>);
  await settle(() => {});
  await settle(() => { perId.side!.make('chart-side'); perId.b!.make('chart-b'); });

  // Board and back keeps both.
  await settle(() => { shown.main!.navigate('/board'); });
  expect(leave).toBeNull();
  await settle(() => { window.history.back(); });
  expect([perId.side!.made, perId.b!.made]).toEqual(['chart-side', 'chart-b']);

  // Tab switch and return with ids keeps both.
  await show('b');
  expect(leave).toBeNull();
  await settle(() => { tabs.activate('a', '/mars/first?v=1', [{ id: 'side', screen: beside('second') }, { id: 'b', screen: beside('first') }]); });
  expect([perId.side!.made, perId.b!.made]).toEqual(['chart-side', 'chart-b']);

  // Ending one id ('side') asks once and leaves the other ('b').
  await settle(() => { tabs.setSide(null); });
  expect(leave).not.toBeNull();
  await settle(() => { leave!.confirm(); });
  expect([leave, tabs.sides.map(s => s.id), perId.b!.made]).toEqual([null, ['b'], 'chart-b']);
  // Returning to 'side' starts fresh while 'b' still has its work.
  await settle(() => { tabs.activate('b', '/mars/first?v=1', []); });
  await settle(() => { tabs.activate('a', '/mars/first?v=1', [{ id: 'side', screen: beside('second') }, { id: 'b', screen: beside('first') }]); });
  expect([perId.side!.made, perId.b!.made]).toEqual([null, 'chart-b']);
});

it('a pane draws and writes the work of the main place named by its entry', async () => {
  await mount();
  const origin = 'origin-work-home', host = 'host-work-home';
  await show(origin);
  await settle(() => { shown.main!.make('chart from the origin'); });
  await show(host, [{ ...beside('first'), home: { tab: origin, side: null } }]);
  await settle(() => {
    tabs.holdTabs([host], [origin], [
      { tab: host, side: 'side', screen: { ...beside('first'), home: { tab: origin, side: null } } },
      { tab: origin, side: null, screen: beside('first') },
    ]);
  });
  expect([shown.main!.made, shown.side!.made, leave, reloadAsks()]).toEqual([null, 'chart from the origin', null, true]);
  await settle(() => { shown.side!.make('edited in the pane'); });
  await show(origin);
  expect([shown.main!.made, leave]).toEqual(['edited in the pane', null]);
});

async function drawHome(source: string, host: string, held = true) {
  const query = '?v=1&from=2026-09-01T00%3A00%3A00&to=2026-10-01T00%3A00%3A00';
  const first = { ...beside('first'), query };
  await settle(() => { tabs.activate(source, '/mars/first' + query); });
  await settle(() => { shown.main!.make('source panels'); });
  const sourceWriter = shown.main!.keep!;
  const pane = { ...first, home: { tab: source, side: null } };
  await show(host, [pane]);
  await settle(() => {
    tabs.holdTabs([host], held ? [source] : [], [
      { tab: host, side: 'side', screen: pane },
      ...(held ? [{ tab: source, side: null, screen: first }] : []),
    ]);
  });
  expect(shown.side!.made).toBe('source panels');
  return sourceWriter;
}

it('acknowledges Apply in a home draft and reconciles Back and Forward', async () => {
  const record = vi.fn(async () => {});
  queryHistory = { list: async () => [], record, remove: async () => {}, clear: async () => {} };
  await mount();
  await drawHome('apply-source', 'apply-host');
  await settle(() => { drafts.side!.setDraftPage({ q: 'new' }); });
  await settle(() => { drafts.side!.apply(); });
  expect([drafts.side!.draft.page, drafts.side!.canApply]).toEqual([[['q', 'new']], true]);
  await settle(() => { window.history.back(); });
  expect([drafts.side!.draft.page, drafts.side!.canApply]).toEqual([[], true]);
  await settle(() => { window.history.forward(); });
  expect([drafts.side!.draft.page, drafts.side!.canApply]).toEqual([[['q', 'new']], true]);
  expect(record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ menuId: 'first' }), expect.objectContaining({ query: expect.stringContaining('q=new') }));
});

it.each(['reset', 'edit'] as const)('refuses a retained home draft %s after the main drawing takes over', async action => {
  await mount();
  const source = `late-${action}-source`;
  await drawHome(source, `late-${action}-host`);
  const retained = drafts.side!;
  await settle(() => { tabs.activate(source, '/mars/first' + tabs.side!.query); });
  await settle(() => { drafts.main!.setDraftPage({ q: 'kept' }); });
  await settle(() => {
    if (action === 'reset') retained.reset();
    else retained.setDraftPage({ q: 'late' });
  });
  expect(drafts.main!.draft.page).toEqual([['q', 'kept']]);
});

const draftVisitQuery = '?v=1&from=2026-09-01T00%3A00%3A00&to=2026-10-01T00%3A00%3A00';
const draftVisitHref = '/mars/first' + draftVisitQuery;

it.each(['main-to-pane', 'pane-to-main', 'scope-round-trip'] as const)('refuses every draft write after %s', async direction => {
  const source = 'draft-writer-source', host = 'draft-writer-host';
  const pane = { ...beside('first'), query: draftVisitQuery, home: { tab: source, side: null } };
  queryHistory = {
    list: async () => [{ id: 'old', query: draftVisitQuery + '&q=history', schemaVersion: 1, lastAppliedAt: 1, count: 1 }],
    record: async () => {}, remove: async () => {}, clear: async () => {},
  };
  await mount();
  await settle(() => { tabs.activate(source, draftVisitHref); });
  const before = direction === 'main-to-pane' ? 'main' : 'side';
  const after = direction === 'pane-to-main' ? 'main' : 'side';
  if (before === 'side') await show(host, [pane]);
  await settle(() => { histories[before]!.open(); });
  const writer = drafts[before]!;
  const history = histories[before]!;
  const row = history.entries[0]!;
  expect(row.status).toBe('ready');

  if (direction === 'main-to-pane') {
    await show(host, [pane]);
  } else if (direction === 'pane-to-main') {
    await settle(() => { tabs.activate(source, draftVisitHref); });
  } else {
    await settle(() => { drafts.side!.setDraftGlobal({ scopeId: 'MEM2' }); });
    expect(drafts.side!.draft.global.scopeId).toBe('MEM2');
    await settle(() => { drafts.side!.setDraftGlobal({ scopeId: null }); });
    expect(drafts.side!.draft.global.scopeId).toBeNull();
  }

  const run = {
    reset: () => writer.reset(),
    setDraftPage: () => writer.setDraftPage({ q: 'retired' }),
    setDraftGlobal: () => writer.setDraftGlobal({ from: '2026-09-02T00:00:00' }),
    revert: () => writer.revert(),
    apply: () => writer.apply(),
  };
  const address = [window.location.href, tabs.side?.query];
  await settle(() => { drafts[after]!.setDraftPage({ q: 'current' }); });
  const kept = drafts[after]!.draft;
  const observations = [];
  for (const [operation, write] of Object.entries(run)) {
    await settle(write);
    observations.push({ operation, draft: drafts[after]!.draft, address: [window.location.href, tabs.side?.query] });
    await settle(() => { drafts[after]!.setDraftPage({ q: 'current' }); });
  }
  let restored: boolean | undefined;
  await act(async () => { restored = await history.restore(row); });
  observations.push({ operation: 'restore', draft: drafts[after]!.draft, address: [window.location.href, tabs.side?.query] });
  expect(observations).toEqual([...Object.keys(run), 'restore'].map(operation => ({ operation, draft: kept, address })));
  expect(restored).toBe(false);
});

it('a failed source Apply cannot replace the draft after its pane takes over', async () => {
  const source = 'failed-apply-source', host = 'failed-apply-host';
  const pane = { ...beside('first'), query: draftVisitQuery, home: { tab: source, side: null } };
  await mount();
  await settle(() => { tabs.activate(source, draftVisitHref); });
  await settle(() => { drafts.main!.setDraftPage({ q: 'source edit' }); });
  const writer = drafts.main!;
  const push = vi.spyOn(window.history, 'pushState').mockImplementationOnce(() => {
    flushSync(() => { tabs.activate(host, '/mars/first?v=1', [pane]); });
    expect(tabs.tab).toBe(host);
    flushSync(() => { drafts.side!.setDraftPage({ q: 'pane edit' }); });
    throw new Error('Apply write refused');
  });
  try {
    await settle(() => { expect(() => writer.apply()).toThrow('Apply write refused'); });
  } finally {
    push.mockRestore();
  }
  expect([drafts.side!.draft.page, drafts.side!.canApply, drafts.side!.applying, tabs.side?.query, new URLSearchParams(window.location.search).get('q')])
    .toEqual([[['q', 'pane edit']], true, false, draftVisitQuery, null]);
});

it.each([
  ['held', true, false, false],
  ['unheld', false, false, true],
  ['form', true, true, true],
] as const)('closing a home pane asks only for work that ends (%s)', async (kind, held, dirty, asks) => {
  await mount();
  const source = `close-${kind}-source`;
  await drawHome(source, `close-${kind}-host`, held);
  const query = tabs.side!.query;
  if (dirty) await settle(() => { shown.side!.type(true); });
  await settle(() => { tabs.closeSide('side'); });
  expect([leave !== null, tabs.side !== null]).toEqual([asks, asks]);
  if (asks) await settle(() => { leave!.confirm(); });
  expect(tabs.side).toBeNull();
  await settle(() => { tabs.activate(source, '/mars/first' + query); });
  expect(shown.main!.made).toBe(held ? 'source panels' : null);
});

it('closes the source open record while keeping its selection and permitting another overwrite', async () => {
  store = createFakeSavedViewStore([testSavedView({ id: 'home-chart', kind: 'menu-view', menuId: 'first', menuSchemaVersion: 1, page: [], chartOptions: {}, layout: null, panels: null })]);
  await mount();
  await drawHome('open-record-source', 'open-record-host');
  const pane = tabs.side!;
  await settle(() => { tabs.activate('open-record-source', '/mars/first' + pane.query); });
  await act(async () => { expect(await views.main!.select('home-chart')).toMatchObject({ ok: true }); });
  expect(openRecords.all().map(open => open.tab)).toContain('open-record-source');
  await show('open-record-host', [pane]);
  await settle(() => {
    tabs.holdTabs(['open-record-host'], ['open-record-source'], [
      { tab: 'open-record-host', side: 'side', screen: pane },
      { tab: 'open-record-source', side: null, screen: beside('first') },
    ]);
    tabs.closeSide('side');
  });
  expect(openRecords.all().filter(open => open.tab === 'open-record-source')).toEqual([]);
  await show('open-record-source');
  expect(views.main!.selected?.view.id).toBe('home-chart');
  await act(async () => { expect(await views.main!.select('home-chart')).toMatchObject({ ok: true }); });
  const overwrite = views.main!.startSave().overwrite();
  await act(async () => {
    expect(await overwrite.save({ confirmedVersion: overwrite.loss?.newerCopy?.version })).toMatchObject({ ok: true });
  });
});

it('follows the drawn pane through a second put, eviction, reopen and Back', async () => {
  await mount();
  const source = 'chain-source', host = 'chain-host', next = 'chain-next';
  const oldSource = await drawHome(source, host);
  const p1 = tabs.side!;
  const p2 = { id: 'p2', screen: p1 };
  const sourcePlace = { tab: source, side: null, screen: { ...p1, home: undefined } };
  const hostPlace = { tab: host, side: 'side', screen: p1 };
  const nextPlace = { tab: next, side: p2.id, screen: p2.screen };
  const reads = (id: string) => [tabs.unsavedWork.read(`side:${id}`, 'made'), shown.side?.made];
  const closeQuestion = async (id: string, asks: boolean) => {
    // Cancel each probe before the address is written.
    const stop = () => false;
    await settle(() => { mainTabsForProbe.writeSide(tabs.screenKey, { do: 'close', id }, { kind: 'navigate', run: stop }); });
    expect(leave !== null).toBe(asks);
    if (leave) await settle(() => { leave!.cancel(); });
  };

  expect(reads('side')).toEqual([true, 'source panels']);
  expect(oldSource('late source', true)).toBe(false);
  await closeQuestion('side', false);
  const oldP1 = shown.side!.keep!;
  await settle(() => { tabs.activate(next, '/mars/first?v=1', [p2]); });
  await settle(() => { tabs.holdTabs([next], [host, source], [nextPlace, hostPlace, sourcePlace]); });
  expect(reads('p2')).toEqual([true, 'source panels']);
  expect(oldP1('late P1', true)).toBe(false);
  await closeQuestion('p2', false);

  await settle(() => { tabs.holdTabs([next], [host], [nextPlace, hostPlace]); });
  expect(reads('p2')).toEqual([true, 'source panels']);
  expect(oldP1('late P1', true)).toBe(false);
  await closeQuestion('p2', false);

  const oldP2 = shown.side!.keep!;
  await show(host, [p1]);
  await settle(() => { tabs.holdTabs([host, next], [], [hostPlace]); });
  expect(reads('side')).toEqual([true, 'source panels']);
  expect(oldP2('late P2', true)).toBe(false);
  await closeQuestion('side', true);

  const reopened = shown.side!.keep!;
  await settle(() => { window.history.back(); });
  await settle(() => { tabs.holdTabs([next, host], [], [nextPlace]); });
  expect(reads('p2')).toEqual([true, 'source panels']);
  expect(reopened('late reopened H', true)).toBe(false);
  await closeQuestion('p2', true);
});

it('marks the drawn home panels saved when the source overwrite returns, without selecting a view in the pane', async () => {
  receiptProbe = true;
  const id = 'receipt-chart';
  store = createFakeSavedViewStore([testSavedView({
    id, kind: 'menu-view', menuId: 'first', menuSchemaVersion: 1, page: [], chartOptions: {}, layout: null, panels: null,
  })]);
  const update = store.update.bind(store);
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const sent = vi.spyOn(store, 'update').mockImplementation(async (...args) => {
    await pending;
    return update(...args);
  });
  const view = await mount();
  await show('receipt-source');
  await act(async () => { expect(await views.main!.select(id)).toMatchObject({ ok: true }); });
  await settle(() => { shown.main!.make('unsaved panels'); });
  let save!: ReturnType<NonNullable<typeof views.main>['saveToSelected']>;
  act(() => { save = views.main!.saveToSelected(); });
  expect(sent).toHaveBeenCalledTimes(1);
  const pane = { ...beside('first'), home: { tab: 'receipt-source', side: null } };
  await show('receipt-host', [pane]);
  await settle(() => {
    tabs.holdTabs(['receipt-host'], ['receipt-source'], [
      { tab: 'receipt-host', side: 'side', screen: pane },
      { tab: 'receipt-source', side: null, screen: beside('first') },
    ]);
  });
  expect(view.getByTestId('side').textContent).toBe('unsaved');
  await act(async () => { release(); expect(await save).toMatchObject({ ok: true }); });
  expect([view.getByTestId('side').textContent, views.side!.selected, tabs.unsavedWork.read('side:side', 'made')]).toEqual(['saved', null, false]);
});

it('keeps the home draft attached through a Scope change and lets the source take its new draft', async () => {
  await mount();
  const source = 'scope-draft-source', host = 'scope-draft-host';
  await drawHome(source, host);
  await settle(() => { drafts.side!.setDraftGlobal({ scopeId: 'MEM2' }); });
  const pane = tabs.side!;
  expect(new URLSearchParams(pane.query).get('scopeId')).toBe('MEM2');
  await settle(() => {
    tabs.holdTabs([host], [source], [
      { tab: host, side: 'side', screen: pane },
      { tab: source, side: null, screen: { ...pane, home: undefined } },
    ]);
  });
  await settle(() => { drafts.side!.setDraftPage({ q: 'new scope draft' }); });
  await settle(() => { tabs.activate(source, '/mars/first' + pane.query); });
  expect([drafts.main!.draft.global.scopeId, drafts.main!.draft.page]).toEqual(['MEM2', [['q', 'new scope draft']]]);
});

it.each(['navigate', 'open'] as const)('keeps the source record when another screen replaces the pane through %s', async method => {
  await mount();
  const source = `replace-${method}-source`, host = `replace-${method}-host`;
  await drawHome(source, host);
  const query = tabs.side!.query;
  await settle(() => {
    if (method === 'navigate') shown.side!.navigate('/mars/second');
    else tabs.setSide(beside('first'));
  });
  expect([leave, tabs.side?.home, shown.side?.made]).toEqual([null, undefined, null]);
  await settle(() => { tabs.activate(source, '/mars/first' + query); });
  expect(shown.main!.made).toBe('source panels');
});
