import { act, cleanup, render } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { contextCapabilities, groupId, menuPermission, spaceId } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry, useSideBySide, useUnsavedGuard } from '../../index';
import { PaneScreenProvider, SavedViewPreview, SideScreenProvider, useCarriedPeriod, useHostPlatform, useLeaveRequest, useMainTab, useOpenBeside, type HostPlatform, type LeaveRequest, type OpenBeside } from '../../host';
import { TAB_STATE_KEY } from '../tab-stamp';
import { memoryStorage, testAdapter, testSession, testSpace } from '../../testing';

const features = { export: false, savedView: false, annotate: false, compare: false };
const entry = (id: string, extra: object = {}) => ({
  id, path: `/mars/${id}`, pageKeys: ['q'], group: groupId('g'), label: { ko: id, en: id }, description: { ko: '', en: '' }, icon: House,
  permission: 'platform:view' as const, requiresScope: false, context: contextCapabilities({ time: 'apply' }), pageType: 'overview' as const,
  features: { ...features, board: true }, ...extra,
});
const secret = menuPermission('secret:view');
const registry = createRegistry({
  permissions: [secret],
  spaces: [testSpace({ homeMenuId: 'first' })],
  groups: [{ id: groupId('g'), label: { ko: '그룹', en: 'G' }, icon: House, space: spaceId('mars') }],
  menus: [entry('first', { primary: true }), entry('reads', { context: contextCapabilities({ time: 'reference' }) }), entry('plain', { features }),
    entry('one', { path: '/mars/one/:id' }), entry('hidden', { navHidden: true }), entry('denied', { permission: secret })],
});
const session = testSession(['platform:view']);
const address = '/mars/first?v=1&from=2026-09-01T00%3A00%3A00&to=2026-10-01T00%3A00%3A00&scopeId=S1&q=x';
const range = { from: '2026-09-24T07:00:00', to: '2026-09-24T22:00:00' };

let beside: OpenBeside | null;
let tabs: ReturnType<typeof useMainTab> | undefined;
function Reader() { beside = useOpenBeside(); return null; }
function Tabs() { tabs = useMainTab(); return null; }
const load = (children: React.ReactNode, mainTabs = true) => render(<I18nProvider>
  <PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry} mainTabs={mainTabs}>{mainTabs && <Tabs />}{children}</PlatformProvider></I18nProvider>);
let carried: ReturnType<typeof useCarriedPeriod>;
let sideScreen: HostPlatform;
function Side() { carried = useCarriedPeriod(); sideScreen = useHostPlatform(); return null; }
const loadWithSide = () => { load(<><Reader /><SideScreenProvider onLeave={vi.fn()}><Side /></SideScreenProvider></>); };
const back = () => act(async () => { const done = new Promise(resolve => window.addEventListener('popstate', resolve, { once: true })); window.history.back(); await done; });
const queryOf = () => new URLSearchParams(tabs?.side?.query);

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage()); vi.stubGlobal('sessionStorage', memoryStorage());
  window.history.replaceState(null, '', address);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

it('offers the menus a pane can hold that the person can open, and says which of them use a period', () => {
  load(<Reader />);
  expect(beside?.menus.map(({ menu, usesPeriod }) => [menu.id, usesPeriod])).toEqual([['first', true], ['reads', false]]);
});

it('says that two screens share the window, on both of them and not in a pane, until the side one is closed', () => {
  const shared: Record<string, boolean> = {};
  const Shared = ({ name }: { name: string }) => { shared[name] = useSideBySide(); return null; };
  load(<><Reader /><Shared name="first" />
    <PaneScreenProvider paneId="p" screen={{ menuId: 'first', params: {}, query: '' }} onChange={vi.fn()} onLeave={vi.fn()}><Shared name="pane" /></PaneScreenProvider>
    <SideScreenProvider onLeave={vi.fn()}><Shared name="side" /></SideScreenProvider></>);
  expect(shared).toEqual({ first: false, pane: false });
  act(() => { beside!.open('first', range); });
  expect(shared).toEqual({ first: true, pane: false, side: true });
  act(() => { tabs!.setSide(null); });
  expect(shared).toMatchObject({ first: false, pane: false });
  cleanup();
  load(<Shared name="no tabs" />, false);
  expect(shared['no tabs']).toBe(false);
});

it('applies the range to the opened screen only and carries the Scope but no page state', () => {
  load(<Reader />);
  act(() => { beside!.open('first', range); });
  expect([tabs?.side?.menuId, queryOf().get('from'), queryOf().get('to'), queryOf().get('scopeId'), queryOf().get('q')])
    .toEqual(['first', range.from, range.to, 'S1', null]);
  expect(window.location.pathname + window.location.search).toBe(address);
});

it('opens a menu that does not use a period with the conditions of the first screen, not with the range', () => {
  load(<Reader />);
  act(() => { beside!.open('reads', range); });
  expect([tabs?.side?.menuId, queryOf().get('from')]).toEqual(['reads', '2026-09-01T00:00:00']);
});

it.each([
  ['starts before', { from: '2026-08-31T23:00:00', to: range.to }], ['ends after', { from: range.from, to: '2026-10-01T01:00:00' }], ['is reversed against', { from: range.to, to: range.from }],
])('refuses a range that %s the applied period, for a menu that would apply it', (_name, outside) => {
  load(<Reader />);
  act(() => { expect(beside!.open('first', outside)).toBe(false); });
  expect(tabs?.side).toBeNull();
  act(() => { expect(beside!.open('reads', outside)).toBe(true); });
});

it('refuses a menu outside the list', () => {
  load(<Reader />);
  act(() => { expect(['plain', 'one', 'hidden', 'denied', 'gone'].map(id => beside!.open(id, range))).toEqual([false, false, false, false, false]); });
  expect(tabs?.side).toBeNull();
});

it('is absent where there is no first screen to open beside', () => {
  load(<Reader />, false);
  expect(beside).toBeNull();
  cleanup();
  const screen = { menuId: 'first', params: {}, query: '' };
  load(<PaneScreenProvider paneId="p" screen={screen} onChange={vi.fn()} onLeave={vi.fn()}><Reader /></PaneScreenProvider>);
  expect(beside).toBeNull();
  cleanup();
  load(<SideScreenProvider onLeave={vi.fn()}><Reader /></SideScreenProvider>);
  beside = undefined as never;
  act(() => { tabs!.setSide(screen); });
  expect(beside).toBeNull();
  cleanup();
  const view = { id: 'v', kind: 'menu-view', menuId: 'first', version: 1 } as never;
  load(<SavedViewPreview view={view} href="/mars/first?v=1"><Reader /></SavedViewPreview>);
  expect(beside).toBeNull();
});

const opening = { from: '2026-09-01T00:00:00', to: '2026-10-01T00:00:00' };
const period = () => [queryOf().get('from'), queryOf().get('to')];

it('says which menu a carried range came from, and clearing it restores the period of the opening in one Back step', async () => {
  loadWithSide();
  act(() => { beside!.open('first', range); });
  expect(carried?.source?.id).toBe('first');
  act(() => { sideScreen.setPage({ q: 'y' }); });
  act(() => { sideScreen.setGlobal({ scopeId: 'S2' }); });
  expect([carried?.source?.id, period()]).toEqual(['first', [range.from, range.to]]);
  act(() => { carried!.clear(); });
  expect([carried, period(), queryOf().get('scopeId')]).toEqual([null, [opening.from, opening.to], 'S2']);
  expect(window.location.pathname + window.location.search).toBe(address);
  await back();
  expect([carried?.source?.id, period()]).toEqual(['first', [range.from, range.to]]);
});

it('keeps a carried range without naming its source when that menu is denied', () => {
  loadWithSide();
  act(() => { tabs!.setSide({
    menuId: 'first', params: {},
    query: `?v=1&from=${encodeURIComponent(range.from)}&to=${encodeURIComponent(range.to)}`,
    carried: { menuId: 'denied', before: opening },
  }); });
  expect(carried).toEqual({ source: undefined, clear: expect.any(Function) });
});

it('stops calling the period a carried range once it is edited, also when the edit is undone by hand', () => {
  loadWithSide();
  act(() => { beside!.open('first', range); });
  act(() => { sideScreen.setGlobal({ to: '2026-09-25T00:00:00' }); });
  expect(carried).toBeNull();
  act(() => { sideScreen.setGlobal({ to: range.to }); });
  expect([carried, period()]).toEqual([null, [range.from, range.to]]);
});

it('carries no range where the period stays the first screen’s own', () => {
  loadWithSide();
  act(() => { beside!.open('first', opening); });
  expect([tabs?.side?.menuId, carried]).toEqual(['first', null]);
  act(() => { beside!.open('reads', range); });
  expect([tabs?.side?.menuId, carried]).toEqual(['reads', null]);
});

it('opens the screen of a stamp whose carried range cannot be read, without the range', () => {
  loadWithSide();
  act(() => { beside!.open('first', range); });
  const state = window.history.state as Record<string, { side: object[] }>;
  const stamp = state[TAB_STATE_KEY]!;
  for (const [bad, source] of [['x', null], [{ menuId: 'first' }, null], [{ menuId: 'first', before: { from: 1, to: null } }, null], [{ menuId: 'gone', before: opening }, 'unknown']] as const) {
    cleanup();
    window.history.replaceState({ ...state, [TAB_STATE_KEY]: { ...stamp, side: [{ ...stamp.side[0], carried: bad }] } }, '', address);
    loadWithSide();
    const shown = carried && (carried.source?.id ?? 'unknown');
    expect([tabs?.side?.menuId, shown, period()]).toEqual(['first', source, [range.from, range.to]]);
  }
});

describe('unsaved input in the screen that the same menu is opened over (#4638)', () => {
  const earlier = { from: '2026-09-10T07:00:00', to: '2026-09-10T22:00:00' };
  let leave: LeaveRequest | null = null;
  let typed = false;
  const discarded = vi.fn();
  function Typed() { useUnsavedGuard(typed, { onDiscard: discarded }); return null; }
  function Asked() { leave = useLeaveRequest(); return null; }
  /** Opened twice, so Back stays in the menu. The input is there from the second opening on. */
  const openedTwice = () => {
    load(<><Reader /><Asked /><SideScreenProvider onLeave={vi.fn()}><Side /><Typed /></SideScreenProvider></>);
    act(() => { beside!.open('first', earlier); });
    typed = true;
    act(() => { beside!.open('first', range); });
  };
  const state = () => [tabs!.side, window.history.length, tabs!.sideOpenings];
  beforeEach(() => { typed = false; discarded.mockClear(); });

  it('asks before another range takes its place: staying changes nothing, leaving opens it once', () => {
    openedTwice();
    const before = state();
    act(() => { expect(beside!.open('first', earlier)).toBe(false); });
    expect(leave).not.toBeNull();
    act(() => leave!.cancel());
    expect([leave, state(), discarded.mock.calls.length]).toEqual([null, before, 0]);
    act(() => { beside!.open('first', earlier); });
    act(() => leave!.confirm());
    expect([leave, period(), discarded.mock.calls.length]).toEqual([null, [earlier.from, earlier.to], 1]);
    expect(state().slice(1)).toEqual([(before[1] as number) + 1, (before[2] as number) + 1]);
  });

  it('asks when the same range is opened again over a drill', () => {
    openedTwice();
    act(() => { sideScreen.setPage({ q: 'drill' }); });
    expect([leave, queryOf().get('q')]).toEqual([null, 'drill']);
    act(() => { beside!.open('first', range); });
    expect(leave).not.toBeNull();
    act(() => leave!.confirm());
    expect([queryOf().get('q'), period()]).toEqual([null, [range.from, range.to]]);
  });

  it('asks nothing when the address stays, inside the screen, or on Back in the same menu', async () => {
    openedTwice();
    const before = state();
    act(() => { expect(beside!.open('first', range)).toBe(false); });
    expect([leave, state()]).toEqual([null, before]);
    act(() => { sideScreen.setGlobal({ to: '2026-09-25T00:00:00' }); });
    expect([leave, queryOf().get('to')]).toEqual([null, '2026-09-25T00:00:00']);
    await back();
    await back();
    expect([leave, period()]).toEqual([null, [earlier.from, earlier.to]]);
  });
});

it('shows no carried range of the 1st side screen in the 2nd side screen (Q3)', () => {
  const owner = JSON.stringify([window.location.origin + '/', session.user.id]);
  window.history.replaceState({
    apIdx: 0, apSeg: 's',
    apTab: {
      v: 1, owner, tab: 'a',
      side: [
        { menuId: 'first', params: {}, query: `?v=1&from=${encodeURIComponent(range.from)}&to=${encodeURIComponent(range.to)}`, carried: { menuId: 'first', before: opening } },
        { id: 'b', menuId: 'first', params: {}, query: '?v=1' },
      ],
    },
  }, '', address);
  const seen: Record<string, ReturnType<typeof useCarriedPeriod>> = {};
  function CarriedProbe({ id }: { id: string }) { seen[id] = useCarriedPeriod(); return null; }
  load(<>
    <SideScreenProvider side="side" onLeave={vi.fn()}><CarriedProbe id="side" /></SideScreenProvider>
    <SideScreenProvider side="b" onLeave={vi.fn()}><CarriedProbe id="b" /></SideScreenProvider>
  </>);
  expect(seen.side?.source?.id).toBe('first');
  expect(seen.b).toBeNull();
});
