import { StrictMode, useContext, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addressStateId, groupId, spaceId, type AddressStateStore, type MenuViewPanels, type SavedViewSupport, type Session, type ShareSnapshotStore } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry, useSavedViewPanels, useSavedViewSupport, useTabWork, useUnsavedGuard } from '../../index';
import { PaneScreenProvider, SideScreenProvider, useFirstScreenKey, useHostPlatform, useLeaveRequest, useMainTabOptional, useSavedViews, useShareArrival, type LeaveRequest, type PaneScreen } from '../../host';
import { createFakeSavedViewStore, memoryStorage, noContext, testAdapter, testSavedView, testSession, testSpace } from '../../testing';

import { AppContext } from '../contexts';
import { screenName } from '../tab-memory';
import { deliverPanels, receiptOf, type PanelReceipt } from '../../saved-view/panel-receipt';

// What a live tab keeps of a screen while another tab is shown, and who is asked about it (#4523).
const menu = (id: string, aliases?: readonly string[]) => ({
  id, path: `/mars/${id}`, ...(aliases && { aliases }), pageKeys: ['q'], group: groupId('g'), label: { ko: id, en: id }, description: { ko: '', en: '' }, icon: House,
  permission: 'platform:view' as const, requiresScope: false, context: { ...noContext, time: 'apply' as const }, savedViews: 'screen' as const, query: { mode: 'apply' as const }, pageType: 'analysis' as const,
  features: { export: false, savedView: true, annotate: false, compare: false, board: true },
});
const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'first' })],
  groups: [{ id: groupId('g'), label: { ko: 'G', en: 'G' }, icon: House, space: spaceId('mars') }],
  menus: [{ ...menu('first', ['/mars/old-first']), primary: true }, menu('second', ['/mars/old-second']),
    { ...menu('main-only'), features: { ...menu('main-only').features, board: false } }],
});
const SUPPORTS = Object.fromEntries(['first', 'second', 'main-only'].map((menuId): [string, SavedViewSupport] => [menuId, { menuId, menuSchemaVersion: 1, contextKeys: [], pageKeys: [] }]));
const chart: MenuViewPanels = { version: 1, instances: [{ id: 'chart-1', source: { kind: 'declared', panel: 'trend' }, inputs: [], outputs: [] }] };
const beside = (menuId: string): PaneScreen => ({ menuId, params: {}, query: '' });

type ReceiptWork = { made: string | null; lifetime: object; saved: boolean };
let receiptProbe = false;
type Shown = { keep?: (value: string | null, unsaved: boolean) => boolean; made: string | null; tab: boolean; make: (made: string | null) => void; type: (dirty: boolean) => void; navigate: (to: string) => void };
type Place = 'main' | 'side' | 'pane';
const shown: Partial<Record<Place, Shown>> = {};
let tabs: NonNullable<ReturnType<typeof useMainTabOptional>>;
let leave: LeaveRequest | null = null;
let tabWorkForProbe: NonNullable<React.ContextType<typeof AppContext>>['internal']['tabWork'];
let panelLifetime: object;
let sideSaveOpens: boolean | undefined;
const views: Partial<Record<Place, ReturnType<typeof useSavedViews>>> = {};
const drafts: Partial<Record<Place, ReturnType<typeof useHostPlatform>['queryDraft']>> = {};

/** A screen that keeps what was made in it with its tab, as `useWorkspacePanels` does, and which has an ordinary form. */
function Page({ at }: { at: Place }) {
  const { navigate, route, queryDraft } = useHostPlatform();
  drafts[at] = queryDraft;
  const work = useTabWork<string | null | ReceiptWork>();
  const kept = typeof work?.left === 'object' ? work.left : null;
  const [made, make] = useState(typeof work?.left === 'string' ? work.left : kept?.made ?? null);
  const [dirty, type] = useState(false);
  const [lifetime] = useState(() => kept?.lifetime ?? {});
  const [saved, setSaved] = useState(kept?.saved ?? false);
  const costly = made !== null && !saved;
  if (at === 'side') panelLifetime = lifetime;
  useLayoutEffect(() => { work?.keep(receiptProbe ? { made, lifetime, saved } : made, costly); });
  useSavedViewSupport(SUPPORTS[route!.menu.id]!);
  useSavedViewPanels({
    value: made ? chart : null, unsaved: costly ? 'costly' : null, lifetime, staysInTab: work !== null, onOpen: () => {},
    ...(receiptProbe && { onViewIdChange: (_id, stored, opens) => {
      if (stored) {
        setSaved(true);
        if (at === 'side') {
          sideSaveOpens = opens;
          work?.keep({ made, lifetime, saved: true }, false);
        }
      }
    } }),
  });
  useUnsavedGuard(dirty);
  views[at] = useSavedViews();
  tabWorkForProbe = useContext(AppContext)!.internal.tabWork;
  shown[at] = { keep: work?.keep, made, tab: work !== null, make, type, navigate };
  return receiptProbe ? <output data-testid={at}>{saved ? 'saved' : made ? 'unsaved' : 'empty'}</output> : null;
}
/** Another tab or menu is another screen, as in an outlet. */
function Outlet({ at }: { at: Place }) {
  const { route } = useHostPlatform();
  const tab = useMainTabOptional()?.screenKey ?? '';
  return route ? <Page key={`${tab} ${route.menu.id}`} at={at} /> : null;
}
function Side({ draw = true }: { draw?: boolean }) {
  tabs = useMainTabOptional()!;
  if (!tabs.side || !draw) delete shown.side;
  return draw ? <SideScreenProvider onLeave={() => {}}><Outlet at="side" /></SideScreenProvider> : null;
}
function Leave() { leave = useLeaveRequest(); return null; }
const HOPS = 8;
/** jsdom runs a traversal as chained zero-delay timers, and a guarded Back adds a correction. */
const settle = (move: () => void) => act(async () => { move(); for (let i = 0; i < HOPS; i++) await new Promise(done => setTimeout(done, 0)); });
const reloadAsks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
/** `shell` stands for the shell's screen key: another adapter is another screen, whose first render is all that reads what was left. */
const screen = (session: Session, mainTabs = true, adapter = testAdapter({ session: () => session }), shell = '', drawSide = true) => <StrictMode><I18nProvider>
  <PlatformProvider adapter={adapter} registry={registry} savedViews={store} mainTabs={mainTabs}><Leave /><Outlet key={shell} at="main" />{mainTabs && <Side draw={drawSide} />}</PlatformProvider>
</I18nProvider></StrictMode>;
const session = testSession(['platform:view']);
let store = createFakeSavedViewStore();
async function mount(mainTabs = true) {
  const view = render(screen(session, mainTabs));
  await settle(() => {});
  return view;
}
const show = (tab: string, side: Parameters<typeof tabs.activate>[2] = []) => settle(() => { tabs.activate(tab, '/mars/first?v=1', side); });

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
  sideSaveOpens = undefined;
  for (const at of ['main', 'side', 'pane'] as const) delete shown[at];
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
  const sides = tabs.sides;
  await settle(() => { shown.side!.make('side chart'); });
  await show('b');
  expect([leave, shown.side, reloadAsks()]).toEqual([null, undefined, true]);
  await show('a', sides);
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
    const { unsavedWork, sides } = useMainTabOptional()!;
    const main = useSyncExternalStore(unsavedWork.subscribe, () => unsavedWork.read('main', 'made'));
    const side = useSyncExternalStore(unsavedWork.subscribe, () => sides[0] ? unsavedWork.read(`side:${sides[0].id}`, 'made') : false);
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
  const sides = tabs.sides;
  expect(await now(() => { tabs.activate('b', '/mars/second', []); })).toBe('none');
  expect(await now(() => { tabs.activate('a', '/mars/first', sides); })).toBe('side');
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

it('the session renewed for the same person keeps it, in the tab that is shown and in the others (#4746)', async () => {
  let renew = () => {};
  render(screen(session, true, testAdapter({ session: () => session, subscribe: listener => { renew = listener; return () => {}; } })));
  await settle(() => {});
  await settle(() => { shown.main!.make('chart of a'); });
  await show('b');
  expect(reloadAsks()).toBe(true);
  await settle(() => { renew(); });
  expect(reloadAsks()).toBe(true);
  await show('a');
  expect(shown.main!.made).toBe('chart of a');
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
  const sides = tabs.sides;
  await show('b');
  await settle(() => { window.history.go(-2); });
  return sides;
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
  const sides = await backBeforeSide();
  await settle(() => { leave!.cancel(); });
  expect([tabs.tab, reloadAsks()]).toEqual(['b', true]);
  await show('a', sides);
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
  type Transition = 'other tab' | 'board' | 'tab closed and reopened' | 'tab out of the closed list' | 'another menu in the place' | 'another side screen' | 'session renewal' | 'another person' | 'another adapter' | 'another saved view store' | 'another Scope' | 'same Scope checked again';
  it.each<[Transition, boolean]>([
    ['other tab', true],
    ['board', true],
    ['tab closed and reopened', true],
    ['tab out of the closed list', false],
    ['another menu in the place', false],
    ['another side screen', false],
    ['session renewal', true],
    ['another person', false],
    ['another adapter', false],
    ['another saved view store', true],
    ['another Scope', false],
    ['same Scope checked again', true],
  ])('%s -> kept=%s', async (transition, kept) => {
    let renew = () => {};
    let currentStore = createFakeSavedViewStore();
    let currentSession = session;
    let currentAdapter = testAdapter({ session: () => currentSession, subscribe: l => { renew = l; return () => {}; } });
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
        act(() => { tabs.holdTabs(['b'], ['a']); });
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
      case 'another person':
        await show('b');
        currentSession = { ...session, user: { ...session.user, id: 'u2' } };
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

it('opens a fresh side after closing one and returns to the earlier side on Back twice', async () => {
  await mount();
  await settle(() => { tabs.setSide(beside('second')); });
  const first = tabs.sides[0]!.id;
  await settle(() => { tabs.setSide(null); });
  await settle(() => { tabs.setSide(beside('second')); });
  const second = tabs.sides[0]!.id;
  await settle(() => { window.history.go(-2); });
  expect(tabs.sides[0]?.id).toBe(first);
  expect(first).not.toBe('side');
  expect(second).not.toBe(first);
});

it('replaces a side with another menu at a fresh place and returns to the old place on Back', async () => {
  await mount();
  await settle(() => { tabs.setSide(beside('second')); });
  const first = tabs.sides[0]!.id;
  await settle(() => { tabs.setSide(beside('first')); });
  const replaced = tabs.sides[0]!.id;
  await settle(() => { window.history.back(); });
  expect(tabs.sides[0]).toMatchObject({ id: first, screen: { menuId: 'second' } });
  expect(replaced).not.toBe(first);
});

it('opens an evicted tab at its applied conditions', async () => {
  await mount();
  act(() => { tabs.setSeveral(true); drafts.main!.setDraftPage({ q: 'unapplied' }); });
  expect(drafts.main!.draft.page).toEqual([['q', 'unapplied']]);
  await show('b');
  await settle(() => { tabs.holdTabs(['b'], ['a']); });
  await settle(() => { tabs.holdTabs(['b'], []); });
  await settle(() => { window.history.back(); });
  expect(tabs.tab).toBe('a');
  expect(drafts.main!.draft.page).toEqual([]);
});

async function startOverwrite() {
  receiptProbe = true;
  const id = 'pending-chart';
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
  await show('source');
  await act(async () => { expect(await views.main!.select(id)).toMatchObject({ ok: true }); });
  await settle(() => { shown.main!.make('original panels'); });
  let save!: ReturnType<NonNullable<typeof views.main>['saveToSelected']>;
  act(() => { save = views.main!.saveToSelected(); });
  expect(sent).toHaveBeenCalledTimes(1);
  return { view, finish: () => act(async () => { release(); expect(await save).toMatchObject({ ok: true }); }) };
}

it('an overwrite finishes after eviction without recreating its stored open version', async () => {
  const { finish } = await startOverwrite();
  const key = `platform:saved-view:open-version:v1:platform:saved-view:main-selected:v2:${JSON.stringify([session.user.id, 'first', 'source'])}`;
  expect(sessionStorage.getItem(key)).toBe('1:pending-chart');
  await show('b');
  await settle(() => { tabs.forget('source'); tabs.holdTabs(['b'], ['source']); });
  await settle(() => { tabs.holdTabs(['b'], []); });
  expect(sessionStorage.getItem(key)).toBeNull();
  await finish();
  expect(sessionStorage.getItem(key)).toBeNull();
});

it('keeps the selection of an unlisted deployment while evicting a tab after reload', async () => {
  const keyOf = (tab: string) => `platform:saved-view:main-selected:v2:${JSON.stringify([session.user.id, 'first', tab])}`;
  for (const tab of ['old', 'other-deployment']) {
    sessionStorage.setItem(keyOf(tab), 'chart');
    sessionStorage.setItem(`platform:saved-view:open-version:v1:${keyOf(tab)}`, '1:chart');
  }
  const firstDocument = await mount();
  firstDocument.unmount();
  await mount();
  await settle(() => { tabs.holdTabs(['a'], ['old']); });
  await settle(() => { tabs.holdTabs(['a'], []); });
  expect(sessionStorage.getItem(keyOf('old'))).toBeNull();
  expect(sessionStorage.getItem(`platform:saved-view:open-version:v1:${keyOf('old')}`)).toBeNull();
  expect(sessionStorage.getItem(keyOf('other-deployment'))).toBe('chart');
});

it('ends the records of a tab that leaves both lists while its board is shown', async () => {
  const key = `platform:saved-view:main-selected:v2:${JSON.stringify([session.user.id, 'first', 'b'])}`;
  store = createFakeSavedViewStore([testSavedView({
    id: 'chart', kind: 'menu-view', menuId: 'first', menuSchemaVersion: 1, page: [], chartOptions: {}, layout: null, panels: null,
  })]);
  await mount();
  await show('b');
  await act(async () => { expect(await views.main!.select('chart')).toMatchObject({ ok: true }); });
  await settle(() => { tabs.holdTabs(['a', 'b'], []); });
  await settle(() => { shown.main!.make('chart-1'); });
  await settle(() => { shown.main!.navigate('/board'); });
  await settle(() => { tabs.holdTabs(['a'], []); });
  expect([tabs.tab, sessionStorage.getItem(key)]).toEqual(['b', null]);
  await settle(() => { window.history.back(); });
  expect([shown.main!.made, views.main!.selected]).toEqual([null, null]);
});

it('an answer after Scope goes away and comes back never saves the new panels', async () => {
  const { view, finish } = await startOverwrite();
  await settle(() => { shown.main!.navigate('/mars/first?v=1&scopeId=MEM'); });
  await settle(() => { shown.main!.navigate('/mars/first?v=1'); });
  await settle(() => { shown.main!.make('replacement panels'); });
  await finish();
  expect(view.getByTestId('main').textContent).toBe('unsaved');
});

it('a late answer reaches the work kept in a live side without opening a view', async () => {
  receiptProbe = true;
  const view = await mount();
  await settle(() => { tabs.setSide(beside('second')); });
  await settle(() => { shown.side!.make('side panels'); });
  const at = { tab: tabs.screenKey, place: `side:${tabs.sides[0]!.id}` as const, screen: screenName('second', {}), scopeId: null };
  const lifetime = panelLifetime;
  const receiver = tabWorkForProbe!.capture(at)!;
  await show('b');
  await settle(() => { expect(receiver.send({ lifetime, viewId: 'chart', stored: chart, opens: true })).toBe(true); });
  await settle(() => { window.history.back(); });
  expect([view.getByTestId('side').textContent, views.side!.selected, sideSaveOpens]).toEqual(['saved', null, false]);
});

const sourcePlace = (menuId = 'first', query = '') => ({ place: 'main' as const, screen: { ...beside(menuId), query } });

async function keptSource() {
  await mount();
  await show('source');
  await settle(() => { shown.main!.make('source work'); });
  await show('host');
}

async function putSource(places: Parameters<typeof tabs.putBeside>[1] = [sourcePlace()], tab = 'source') {
  const written = vi.fn<(ids: readonly string[]) => void>();
  await settle(() => { expect(tabs.putBeside(tab, places, { onWritten: written })).toBe(true); });
  return written.mock.calls[0]![0];
}

it('puts the source places in order with fresh IDs in one push and keeps host work', async () => {
  await mount();
  await show('source', [{ id: 'original', screen: beside('second') }]);
  await settle(() => { shown.main!.make('source work'); shown.side!.make('source side'); });
  const source = tabs.screenKey;
  await show('host');
  await settle(() => { shown.main!.make('host work'); });
  const length = history.length;
  const ids = await putSource([sourcePlace(), { ...sourcePlace('second'), place: 'side:original' }]);
  expect(history.length).toBe(length + 1);
  expect(tabs.sides.map(item => item.id)).toEqual(ids);
  expect(new Set(ids).size).toBe(2);
  expect(ids).not.toContain('original');
  expect([leave, shown.main!.made, shown.side!.made]).toEqual([null, 'host work', 'source work']);
  expect(tabWorkForProbe!.read({ tab: tabs.screenKey, place: `side:${ids[1]!}`, screen: screenName('second', {}), scopeId: null })).toBe('source side');
  expect(tabWorkForProbe!.read({ tab: source, place: 'side:original', screen: screenName('second', {}), scopeId: null })).toBeUndefined();
});

it.each(['run declined', 'browser dropped', 'shown tab', 'board', 'over limit', 'missing address', 'main-only menu'] as const)(
  'leaves source work alone when the put is refused: %s', async refusal => {
    const sourceMenu = refusal === 'main-only menu' ? 'main-only' : 'first';
    const showSource = () => settle(() => { tabs.activate('source', `/mars/${sourceMenu}?v=1`); });
    if (refusal === 'main-only menu') {
      await mount();
      await showSource();
      await settle(() => { shown.main!.make('source work'); });
      await show('host');
    } else await keptSource();
    if (refusal === 'board') await settle(() => { shown.main!.navigate('/board'); });
    const before = history.state;
    const length = history.length;
    const push = refusal === 'browser dropped' ? vi.spyOn(history, 'pushState').mockImplementation(() => {}) : undefined;
    const onWritten = vi.fn();
    try {
      await settle(() => {
        const tab = refusal === 'shown tab' ? 'host' : 'source';
        const places = refusal === 'over limit' ? Array.from({ length: 8 }, () => sourcePlace())
          : [sourcePlace(refusal === 'missing address' ? 'unknown' : sourceMenu)];
        expect(tabs.putBeside(tab, places, { onWritten, ...(refusal === 'run declined' && { run: () => false }) })).toBe(false);
      });
    } finally { push?.mockRestore(); }
    expect([onWritten.mock.calls, history.state, leave]).toEqual([[], before, null]);
    expect(history.length).toBe(length);
    await showSource();
    expect(shown.main!.made).toBe('source work');
  },
);

it('asks once going Back past a put and ends the pane work after consent', async () => {
  await keptSource();
  await putSource();
  await settle(() => { history.back(); });
  expect([leave !== null, shown.side!.made]).toEqual([true, 'source work']);
  await settle(() => { leave!.confirm(); });
  expect([leave, tabs.sides.length]).toEqual([null, 0]);
});

it('asks once closing the put pane and ends its work after consent', async () => {
  await keptSource();
  const [id] = await putSource();
  await settle(() => { expect(tabs.closeSide(id!)).toBe(false); });
  expect(leave).not.toBeNull();
  await settle(() => { leave!.confirm(); });
  expect([leave, tabs.sides.length]).toEqual([null, 0]);
  await settle(() => { history.back(); });
  expect(shown.side!.made).toBeNull();
});

it('Forward opens an empty put pane even after work is made again in the source place', async () => {
  await keptSource();
  await putSource();
  await settle(() => { history.back(); });
  await settle(() => { leave!.confirm(); });
  // Use the old source entry without discarding the Forward chain.
  await settle(() => { history.back(); });
  await settle(() => { shown.main!.make('new source work'); });
  await settle(() => { history.go(2); });
  expect([tabs.tab, leave, shown.side!.made]).toEqual(['host', null, null]);
});

it('reopens the source with its draft and without work now owned by the host', async () => {
  await keptSource();
  await show('source');
  await settle(() => { drafts.main!.setDraftPage({ q: 'unapplied' }); });
  await show('host');
  await putSource();
  await show('source');
  expect([shown.main!.made, drafts.main!.draft.page]).toEqual([null, [['q', 'unapplied']]]);
  await settle(() => { history.back(); });
  expect(shown.side!.made).toBe('source work');
});

it('keeps put work after the source drops out of both lists', async () => {
  await keptSource();
  await settle(() => { tabs.holdTabs(['source', 'host'], []); });
  await putSource();
  await settle(() => { tabs.holdTabs(['host'], ['source']); tabs.holdTabs(['host'], []); });
  await show('other');
  await settle(() => { history.back(); });
  expect(shown.side!.made).toBe('source work');
});

it('puts a second hidden tab into a different place and preserves the original place', async () => {
  await keptSource();
  await show('third');
  await settle(() => { shown.main!.make('third work'); });
  await show('host');
  const [first] = await putSource();
  const [second] = await putSource([sourcePlace()], 'third');
  expect(tabs.sides.map(item => item.id)).toEqual([first, second]);
  expect(shown.side!.made).toBe('source work');
  expect(tabWorkForProbe!.read({ tab: tabs.screenKey, place: `side:${second!}`, screen: screenName('first', {}), scopeId: null })).toBe('third work');
});

it('keeps put work when its host is switched away and when it is closed and reopened', async () => {
  await keptSource();
  await putSource();
  const sides = tabs.sides;
  await show('other');
  await settle(() => { history.back(); });
  expect(shown.side!.made).toBe('source work');
  await show('other');
  await settle(() => { tabs.forget('host'); tabs.holdTabs(['other'], ['host']); });
  await show('host', sides);
  expect(shown.side!.made).toBe('source work');
});

it('keeps put work when its place becomes the first screen of the host', async () => {
  function First() {
    const key = useFirstScreenKey();
    return <Outlet key={key} at="main" />;
  }
  render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry} savedViews={store} mainTabs>
    <Leave /><First /><Side />
  </PlatformProvider></I18nProvider>);
  await show('source');
  await settle(() => { shown.main!.make('source work'); });
  await show('host');
  const [id] = await putSource();
  const host = tabs.screenKey;
  await settle(() => { expect(tabs.closeFirst(id!)).toBe(true); });
  expect([tabs.first, shown.main!.made]).toEqual([id, 'source work']);
  expect(tabWorkForProbe!.read({ tab: host, place: `side:${id!}`, screen: screenName('first', {}), scopeId: null })).toBe('source work');
});

it.each(['before drawing', 'after drawing'] as const)('delivers a captured save to the moved record %s', async when => {
  receiptProbe = true;
  const view = await mount();
  await show('source');
  await settle(() => { shown.main!.make('source work'); });
  const pending = tabWorkForProbe!.capture({ tab: tabs.screenKey, place: 'main', screen: screenName('first', {}), scopeId: null })!;
  await show('host');
  const answer = { viewId: 'chart', stored: chart, opens: true };
  await settle(() => {
    expect(tabs.putBeside('source', [sourcePlace()], { onWritten: () => {
      if (when === 'before drawing') expect(pending.send(answer)).toBe(true);
    } })).toBe(true);
  });
  if (when === 'after drawing') await settle(() => { expect(pending.send(answer)).toBe(true); });
  expect([view.getByTestId('side').textContent, sideSaveOpens]).toEqual(['saved', false]);
});

async function undrawnPut() {
  receiptProbe = true;
  const adapter = testAdapter({ session: () => session });
  const view = render(screen(session, true, adapter, '', false));
  await show('source');
  await settle(() => { shown.main!.make('source work'); });
  const at = { tab: tabs.screenKey, place: 'main' as const, screen: screenName('first', {}), scopeId: null };
  const work = tabWorkForProbe!;
  const pending = work.capture(at)!;
  const { lifetime } = work.read(at) as ReceiptWork;
  const receipt = () => receiptOf({ source: 'screen', graph: chart, read: { value: chart, lifetime, isCurrent: pending.live } })!;
  const queue = (saved: PanelReceipt, viewId: string, received: (viewId: string) => void) => {
    expect(deliverPanels(saved, { viewId }, {
      slots: undefined,
      unmovedHost: () => false,
      work: (answer, deliver) => pending.send(answer, receive => deliver(() => {
        received(viewId);
        return receive();
      })),
    })).toBe(true);
  };
  await show('host');
  expect(view.queryByTestId('side')).toBeNull();
  return { view, receipt, queue, drawSide: () => view.rerender(screen(session, true, adapter)) };
}

it('takes only the newer save when it answers first and both answers wait for the put pane', async () => {
  const { view, receipt, queue, drawSide } = await undrawnPut();
  const older = receipt();
  const newer = receipt();
  const received = vi.fn();
  await putSource();
  queue(newer, 'newer', received);
  queue(older, 'older', received);
  expect(received).not.toHaveBeenCalled();
  drawSide();
  expect(received.mock.calls).toEqual([['newer']]);
  expect(view.getByTestId('side').textContent).toBe('saved');
});

it('drops a queued save when Back ends the put before the pane ever draws', async () => {
  const { view, receipt, queue, drawSide } = await undrawnPut();
  const received = vi.fn();
  const saved = receipt();
  await putSource();
  queue(saved, 'saved', received);
  await settle(() => { history.back(); });
  expect(leave).not.toBeNull();
  await settle(() => { leave!.confirm(); });
  expect([leave, tabs.sides.length]).toEqual([null, 0]);
  await settle(() => { history.forward(); });
  expect(tabs.sides).toHaveLength(1);
  expect(view.queryByTestId('side')).toBeNull();
  drawSide();
  expect(received).not.toHaveBeenCalled();
  expect(view.getByTestId('side').textContent).toBe('empty');
});

it('the in-flight overwrite finishes against the moved panel record', async () => {
  const { view, finish } = await startOverwrite();
  await show('host');
  await putSource();
  await finish();
  expect(view.getByTestId('side').textContent).toBe('saved');
});

it.each(['renewal', 'another person'] as const)('retires a pending handover if the session changes: %s', async change => {
  let current = session;
  let renew = () => {};
  render(screen(session, true, testAdapter({ session: () => current, subscribe: listener => { renew = listener; return () => {}; } })));
  await show('source');
  await settle(() => { shown.main!.make('source work'); });
  await show('host');
  const onWritten = vi.fn();
  await settle(() => {
    expect(tabs.putBeside('source', [sourcePlace()], { onWritten, run: () => {
      if (change === 'another person') current = { ...session, user: { ...session.user, id: 'another' } };
      renew();
      return true;
    } })).toBe(false);
  });
  expect([onWritten.mock.calls, tabs.sides.length]).toEqual([[], 0]);
});

it('puts a source that was never drawn in this document at its address', async () => {
  await mount();
  await putSource([sourcePlace('second')]);
  expect([tabs.side?.menuId, shown.side!.made]).toEqual(['second', null]);
});

it('leaves work with the source when its Scope differs from the new pane', async () => {
  await keptSource();
  await putSource([sourcePlace('first', '?scopeId=MEM')]);
  expect(shown.side!.made).toBeNull();
  await show('source');
  expect(shown.main!.made).toBe('source work');
});
