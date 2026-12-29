import { memo, useLayoutEffect, useState } from 'react';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, describe, expect, it } from 'vitest';
import { groupId } from '@ap/contracts';
import { I18nProvider } from '../../i18n';
import { LentPanel, registerLentPanel, type LentPanelProps } from '../../registry/LentPanel';
import { createRegistry } from '../../registry/registry';
import { noContext, testAdapter, testMenu, testScreen, testSession, testSpace } from '../../testing';
import { PaneScreenProvider, PlatformProvider, usePlatform, useScopeValidationId, type PaneScreen } from '../platform';
import { useHostPlatformSelector, usePageParam, usePageParams, usePlatformSelector, useScreenMetadata } from '../subscriptions';

const space = testSpace({ homeMenuId: 'fanout' });
const group = groupId('fanout');
const label = { ko: 'Fanout', en: 'Fanout' };
const registry = createRegistry({
  spaces: [space],
  groups: [{ id: group, label, icon: House, space: space.id }],
  menus: [{
    id: 'fanout', group, label, description: label, icon: House, path: '/fanout',
    primary: true, permission: 'platform:view', requiresScope: false, context: noContext,
    component: testScreen, pageType: 'management', query: { mode: 'live' },
    features: { export: false, savedView: false, annotate: false, compare: false, board: true },
    pageKeys: ['page', 'tab'], repeatedPageKeys: ['tab'],
  }],
});

it('reads and writes the controlled pane while the main page and equal repeated key are settled', () => {
  const reads = { main: 0, tabs: 0 };
  const Main = memo(function Main() { reads.main++; return <span>{usePageParam('page')}</span>; });
  const Tabs = memo(function Tabs() { reads.tabs++; return <span>{usePageParams('tab').join(',')}</span>; });
  const PanePage = memo(function PanePage() {
    const setPage = usePlatformSelector(platform => platform.setPage);
    return <button type="button" onClick={() => setPage({ page: '6' })}>{usePageParam('page')}</button>;
  });
  function Pane() {
    const [pane, setPane] = useState<PaneScreen>({ menuId: 'fanout', params: {}, query: '?v=1&page=5&tab=second&tab=first' });
    return <PaneScreenProvider paneId="synthetic-pane" screen={pane} onChange={setPane} onLeave={() => {}}>
      <PanePage /><Tabs />
    </PaneScreenProvider>;
  }
  window.history.replaceState(null, '', '/mars/fanout?v=1&page=2');
  const ui = render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><Main /><Pane /></PlatformProvider></I18nProvider>);
  const before = { ...reads };
  expect(ui.getByText('second,first')).toBeDefined();
  fireEvent.click(ui.getByRole('button', { name: '5' }));
  expect(ui.getByRole('button', { name: '6' })).toBeDefined();
  expect(ui.getByText('2')).toBeDefined();
  expect(reads).toEqual(before);
});

it('keeps one repeated page key settled when another repeated key changes in a controlled pane', () => {
  const twoKeyRegistry = createRegistry({
    spaces: [space],
    groups: registry.groups,
    menus: [{
      ...registry.menus[0]!,
      pageKeys: ['page', 'firstKey', 'secondKey'],
      repeatedPageKeys: ['firstKey', 'secondKey'],
    }],
  });
  const reads = { first: 0, second: 0 };
  const First = memo(function First() { reads.first++; return <span data-testid="first">{usePageParams('firstKey').join(',')}</span>; });
  const Second = memo(function Second() { reads.second++; return <span data-testid="second">{usePageParams('secondKey').join(',')}</span>; });
  const ChangeFirst = memo(function ChangeFirst() {
    const setPage = usePlatformSelector(platform => platform.setPage);
    return <button type="button" onClick={() => setPage({ firstKey: ['alpha', 'beta'] })}>change-first</button>;
  });
  function Pane() {
    const [pane, setPane] = useState<PaneScreen>({ menuId: 'fanout', params: {}, query: '?v=1&page=5&firstKey=alpha&secondKey=keep&secondKey=still' });
    return <PaneScreenProvider paneId="synthetic-pane" screen={pane} onChange={setPane} onLeave={() => {}}>
      <ChangeFirst /><First /><Second />
    </PaneScreenProvider>;
  }
  window.history.replaceState(null, '', '/mars/fanout?v=1&page=2');
  const ui = render(<I18nProvider><PlatformProvider adapter={adapter} registry={twoKeyRegistry}><Pane /></PlatformProvider></I18nProvider>);
  const before = { ...reads };
  fireEvent.click(ui.getByRole('button', { name: 'change-first' }));
  expect(ui.getByTestId('first').textContent).toBe('alpha,beta');
  expect(ui.getByTestId('second').textContent).toBe('keep,still');
  expect(reads.first).toBeGreaterThan(before.first);
  expect(reads.second).toBe(before.second);
});

it('ignores a retained retryScope after the screen changes in place', async () => {
  const scopeSpace = testSpace({ homeMenuId: 'first' });
  const scopeRegistry = createRegistry({
    spaces: [scopeSpace],
    groups: registry.groups,
    menus: [
      testMenu({ id: 'first', group, path: '/first', primary: true, permission: 'platform:view', requiresScope: true, context: noContext, pageKeys: ['page'] }),
      testMenu({ id: 'second', group, path: '/second', primary: false, permission: 'platform:view', requiresScope: true, context: noContext, pageKeys: ['page'] }),
    ],
  });
  const calls: string[] = [];
  const scopeSession = testSession(['platform:view'], { scopes: [{ id: 'scope-1', label: 'S1', grantedRooms: 1, totalRooms: 1 }] });
  const scopeAdapter = testAdapter({
    session: () => scopeSession,
    validateScope: async (scopeId) => { calls.push(scopeId); return { status: 'valid', grantedRooms: [] }; },
  });
  let firstRetry!: () => void;
  let move!: (href: string) => void;
  function Probe() {
    const retry = useHostPlatformSelector(p => p.retryScope);
    const nav = useHostPlatformSelector(p => p.navigate);
    const pathname = usePlatformSelector(p => p.pathname);
    useLayoutEffect(() => {
      if (pathname === '/mars/first') firstRetry = retry;
      move = nav;
    }, [pathname, retry, nav]);
    return null;
  }
  window.history.replaceState(null, '', '/mars/first?v=1&scopeId=scope-1');
  render(<I18nProvider><PlatformProvider adapter={scopeAdapter} registry={scopeRegistry}><Probe /></PlatformProvider></I18nProvider>);
  await act(async () => { await Promise.resolve(); });
  act(() => { move('/mars/second?v=1&scopeId=scope-1'); });
  await act(async () => { await Promise.resolve(); });
  const count = calls.length;
  act(() => { firstRetry(); });
  await act(async () => { await Promise.resolve(); });
  expect(calls).toHaveLength(count);
});

it('clears a refused-basis notice when the adapter generation changes at the same address and revision', () => {
  const drillSpace = testSpace({ homeMenuId: 'drill' });
  const drillRegistry = createRegistry({
    spaces: [drillSpace],
    groups: registry.groups,
    menus: [testMenu({
      id: 'drill', group, path: '/drill', primary: true, permission: 'platform:view', context: noContext,
      pageKeys: ['step', 'basis'], contextResetKeys: ['step', 'basis'],
      drill: { levels: [{ key: 'step', label: { ko: 'Step', en: 'Step' }, basisKey: 'basis', bases: [{ id: 'raw', label: 'Raw' }] }], isBasisAvailable: () => false },
    })],
  });
  const s1 = testSession(['platform:view'], { user: { id: 'u1' } });
  const s2 = testSession(['platform:view'], { user: { id: 'u2' } });
  const a1 = testAdapter({ session: () => s1 });
  const a2 = testAdapter({ session: () => s2 });
  let setPage!: ReturnType<typeof usePlatform>['setPage'];
  let seenNotice: unknown;
  function Probe() {
    const write = usePlatformSelector(p => p.setPage);
    const notice = useScreenMetadata(screen => screen?.rejectedBasis ?? null);
    useLayoutEffect(() => {
      setPage = write;
      seenNotice = notice;
    });
    return null;
  }
  window.history.replaceState(null, '', '/mars/drill?v=1');
  const ui = render(<I18nProvider><PlatformProvider adapter={a1} registry={drillRegistry}><Probe /></PlatformProvider></I18nProvider>);
  act(() => { setPage({ step: 'a', basis: 'raw' }); });
  expect(seenNotice).toEqual({ levelKey: 'step', addressKept: true });
  ui.rerender(<I18nProvider><PlatformProvider adapter={a2} registry={drillRegistry}><Probe /></PlatformProvider></I18nProvider>);
  expect(seenNotice).toBeNull();
});
const session = testSession(['platform:view']);
const adapter = testAdapter({ session: () => session });
afterEach(cleanup);

it('keeps a lent selector bound to the source and gives the header selector the receiving screen', () => {
  const source = 'synthetic-source/summary';
  const panelRegistry = createRegistry({
    spaces: [space],
    groups: registry.groups,
    menus: [
      testMenu({
        id: 'fanout', group, path: '/fanout', permission: 'platform:view', pageKeys: ['page'], context: noContext,
        lentPanels: [{ source, context: {}, page: { page: { kind: 'value', key: 'synthetic' } } }],
      }),
      testMenu({
        id: 'synthetic-source', group, path: '/synthetic-source', primary: false, permission: 'platform:view', pageKeys: ['page'], context: noContext,
        panels: [{
          id: 'summary', title: label, queryInputs: { page: [{ key: 'page', required: true }] },
          displayInputs: {}, outputs: [], grain: 'dailyStat', endpoints: [],
        }],
      }),
    ],
  });
  function Source({ actions }: LentPanelProps) {
    const page = usePageParam('page');
    const setPage = usePlatformSelector(platform => platform.setPage);
    return <><button type="button" onClick={() => setPage({ page: 'source-write' })}>{page}</button>{actions}</>;
  }
  function Header() {
    const page = usePageParam('page');
    const setPage = usePlatformSelector(platform => platform.setPage);
    return <button type="button" onClick={() => setPage({ page: '7' })}>{page}</button>;
  }
  registerLentPanel(source, Source);
  window.history.replaceState(null, '', '/mars/fanout?v=1&page=2');
  const ui = render(<I18nProvider><PlatformProvider adapter={adapter} registry={panelRegistry}>
    <LentPanel source={source} values={{ synthetic: 'synthetic-bound' }} actions={<Header />} />
  </PlatformProvider></I18nProvider>);
  fireEvent.click(ui.getByRole('button', { name: 'synthetic-bound' }));
  expect(new URLSearchParams(window.location.search).get('page')).toBe('2');
  fireEvent.click(ui.getByRole('button', { name: '2' }));
  expect(ui.getByRole('button', { name: '7' })).toBeDefined();
  expect(ui.getByRole('button', { name: 'synthetic-bound' })).toBeDefined();
});

describe('platform page-key subscription and whole-object compatibility', () => {
  it('only invalidates the page reader when the page key changes', () => {
    const reads = { tab: 0, page: 0, scope: 0 };
    let setPage: ReturnType<typeof usePlatform>['setPage'] | undefined;
    function TabReader() { reads.tab++; return <span>{usePageParam('tab')}</span>; }
    function ScopeReader() { reads.scope++; return <span>{useScopeValidationId()}</span>; }
    function PageReader() {
      reads.page++;
      const write = usePlatformSelector(platform => platform.setPage);
      useLayoutEffect(() => { setPage = write; }, [write]);
      return <span>{usePageParam('page')}</span>;
    }
    window.history.replaceState(null, '', '/mars/fanout?v=1&tab=summary');
    const ui = render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><TabReader /><PageReader /><ScopeReader /></PlatformProvider></I18nProvider>);
    expect(setPage).toBeDefined();
    const before = { ...reads };
    const writeBefore = setPage;
    act(() => setPage?.({ page: '2' }));
    expect(ui.getByText('2')).toBeDefined();
    expect(reads.page - before.page).toBe(1);
    expect(reads.tab - before.tab).toBe(0);
    expect(reads.scope - before.scope).toBe(0);
    expect(setPage).toBe(writeBefore);
  });

  it('refreshes a whole snapshot handed to an identity consumer even when its only getter read during render is pathname', () => {
    const snapshots: ReturnType<typeof usePlatform>[] = [];
    function EscapeReader() {
      const platform = usePlatform();
      useLayoutEffect(() => { snapshots.push(platform); }, [platform]);
      return <span>{platform.pathname}</span>;
    }
    window.history.replaceState(null, '', '/mars/fanout?v=1');
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><EscapeReader /></PlatformProvider></I18nProvider>);
    const previous = snapshots.at(-1);
    expect(previous).toBeDefined();
    act(() => previous?.setPage({ page: '2' }));
    expect(snapshots.at(-1)).not.toBe(previous);
    expect(previous?.pageParam('page')).toBeNull();
    expect(snapshots.at(-1)?.pageParam('page')).toBe('2');
  });
});

it('publishes the address to selected and whole readers in the same commit', () => {
  const observed: [string | null, string | null][] = [];
  let write: ReturnType<typeof usePlatform>['setPage'] | undefined;
  function checkCommit() {
    observed.push([document.querySelector('#whole-page')?.textContent ?? null, document.querySelector('#selected-page')?.textContent ?? null]);
  }
  function Whole() {
    const snapshot = usePlatform();
    useLayoutEffect(() => {
      write = snapshot.setPage;
      checkCommit();
    });
    return <span id="whole-page">{snapshot.pageParam('page')}</span>;
  }
  function Selected() {
    const value = usePageParam('page');
    useLayoutEffect(checkCommit);
    return <span id="selected-page">{value}</span>;
  }
  window.history.replaceState(null, '', '/mars/fanout?v=1&page=2');
  render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><Whole /><Selected /></PlatformProvider></I18nProvider>);
  act(() => write?.({ page: '3' }));
  expect(observed).toContainEqual(['2', '2']);
  expect(observed).toContainEqual(['3', '3']);
  expect(observed.every(([whole, selected]) => whole === selected)).toBe(true);
});

it('retires retained writers at the permission notice and publishes the new session together', () => {
  let current = session;
  const listeners = new Set<() => void>();
  const changingAdapter = testAdapter({
    session: () => current,
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  });
  const observed: [string, string, string][] = [];
  let write: ReturnType<typeof usePlatform>['setPage'] | undefined;
  function Permission() {
    const allowed = usePlatformSelector(platform => platform.canOpen('fanout'));
    const setPage = usePlatformSelector(platform => platform.setPage);
    useLayoutEffect(() => {
      write = setPage;
      const identity = document.querySelector('#read-session')?.textContent ?? '';
      const whole = document.querySelector('#read-whole')?.textContent ?? '';
      observed.push([String(allowed), identity, whole]);
    });
    return null;
  }
  function Identity() {
    const id = usePlatformSelector(platform => platform.session.user.id);
    return <span id="read-session">{id}</span>;
  }
  function Whole() {
    const platform = usePlatform();
    return <span id="read-whole">{String(platform.canOpen('fanout'))}/{platform.session.user.id}/{platform.revision}</span>;
  }
  window.history.replaceState(null, '', '/mars/fanout?v=1');
  render(<I18nProvider><PlatformProvider adapter={changingAdapter} registry={registry}><Identity /><Whole /><Permission /></PlatformProvider></I18nProvider>);
  const retained = write;
  const address = window.location.href;
  act(() => {
    current = testSession([], { user: { id: 'synthetic-next-user' } });
    listeners.forEach(listener => listener());
    retained?.({ page: '2' });
    expect(window.location.href).toBe(address);
  });
  expect(observed.at(-1)).toEqual(['false', current.user.id, `false/${current.user.id}/1`]);
  expect(observed.every(([allowed, id, whole]) => whole.startsWith(`${allowed}/${id}/`))).toBe(true);
  expect(write).not.toBe(retained);
  act(() => retained?.({ page: '3' }));
  expect(window.location.href).toBe(address);
});

describe('menu state changed together with the address', () => {
  // A menu may reset its own state when the address changes. A render with the new state and the old address breaks such a reset.
  function Filter({ seen }: { seen: string[] }) {
    const [draft, setDraft] = useState('closed');
    const page = usePageParam('page');
    const setPage = usePlatformSelector(platform => platform.setPage);
    seen.push(`${draft} ${page}`);
    return <button type="button" onClick={() => { setDraft('open'); setPage({ page: '3' }); }}>{page}</button>;
  }

  it('renders both in one step on the main screen', () => {
    const seen: string[] = [];
    window.history.replaceState(null, '', '/mars/fanout?v=1&page=2');
    const ui = render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><Filter seen={seen} /></PlatformProvider></I18nProvider>);
    fireEvent.click(ui.getByRole('button', { name: '2' }));
    expect(ui.getByRole('button', { name: '3' })).toBeDefined();
    expect([...new Set(seen)]).toEqual(['closed 2', 'open 3']);
  });

  it('renders both in one step in a pane', () => {
    const seen: string[] = [];
    function Pane() {
      const [pane, setPane] = useState<PaneScreen>({ menuId: 'fanout', params: {}, query: '?v=1&page=2' });
      return <PaneScreenProvider paneId="synthetic-pane" screen={pane} onChange={setPane} onLeave={() => {}}><Filter seen={seen} /></PaneScreenProvider>;
    }
    window.history.replaceState(null, '', '/mars/fanout?v=1');
    const ui = render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><Pane /></PlatformProvider></I18nProvider>);
    fireEvent.click(ui.getByRole('button', { name: '2' }));
    expect(ui.getByRole('button', { name: '3' })).toBeDefined();
    expect([...new Set(seen)]).toEqual(['closed 2', 'open 3']);
  });
});
