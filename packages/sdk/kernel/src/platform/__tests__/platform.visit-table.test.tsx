import { act, cleanup, render } from '@testing-library/react';
import { House } from 'lucide-react';
import { Activity, useContext, useLayoutEffect, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { groupId, spaceId, type MenuView, type PlatformAdapter, type Session } from '@ap/contracts';
import { useDrill } from '../../context/drill';
import { I18nProvider } from '../../i18n';
import { LentPanel, registerLentPanel, type LentPanelProps } from '../../registry/LentPanel';
import { createRegistry } from '../../registry/registry';
import { SavedViewPreview } from '../../saved-view/SavedViewPreview';
import { noContext, testAdapter, testMenu, testSavedView, testSession, testSpace } from '../../testing';
import { LentPanelOutputsContext, type LentPanelOutputs } from '../contexts';
import { useLeaveRequest } from '../hooks';
import { PaneScreenProvider, PlatformProvider, useHostPlatform, type HostPlatform, type PaneScreen } from '../platform';
import { useHostPlatformSelector, usePageParam, usePageParams, usePlatformSelector } from '../subscriptions';
import { useControlledEntry } from '../visit';

type WorldSnapshot = {
  url: string;
  historyIndex: number | null;
  sessionStorage: string;
  localStorage: string;
  toasts: readonly string[];
  notice: readonly string[];
  usageTrail: readonly string[];
  paneEvents: readonly string[];
  adapterWrites: readonly string[];
  openDialogs: readonly string[];
  activeElement: Element | null;
};

function dumpStorage(storage: Storage): string {
  const entries: [string, string][] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key !== null) entries.push([key, storage.getItem(key) ?? '']);
  }
  entries.sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify(entries);
}

function captureWorldSnapshot(observers: {
  usageTrail: readonly string[];
  paneEvents: readonly string[];
  adapterWrites: readonly string[];
}): WorldSnapshot {
  const state = window.history.state as { apIdx?: number } | null;
  return {
    url: window.location.pathname + window.location.search + window.location.hash,
    historyIndex: typeof state?.apIdx === 'number' ? state.apIdx : null,
    sessionStorage: dumpStorage(window.sessionStorage),
    localStorage: dumpStorage(window.localStorage),
    toasts: Array.from(document.querySelectorAll('[data-toast-item]')).map(el => (el.textContent ?? '').trim()),
    notice: Array.from(document.querySelectorAll('[role="alert"], [role="status"]')).map(el => (el.textContent ?? '').trim()),
    usageTrail: [...observers.usageTrail],
    paneEvents: [...observers.paneEvents],
    adapterWrites: [...observers.adapterWrites],
    openDialogs: Array.from(document.querySelectorAll('[role="dialog"], [role="alertdialog"], dialog[open]'))
      .map(el => el.getAttribute('aria-label') ?? el.textContent ?? ''),
    activeElement: document.activeElement,
  };
}

function expectSameWorld(after: WorldSnapshot, before: WorldSnapshot) {
  const { activeElement: afterFocus, ...afterRest } = after;
  const { activeElement: beforeFocus, ...beforeRest } = before;
  expect(afterRest).toEqual(beforeRest);
  expect(afterFocus).toBe(beforeFocus);
}

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  window.history.replaceState(null, '', '/');
});

const mars = testSpace({ id: spaceId('mars'), homeMenuId: 'menu-a' });
const beta = testSpace({ id: spaceId('beta'), homeMenuId: 'menu-c' });
const gamma = testSpace({ id: spaceId('gamma'), homeMenuId: 'menu-d' });
const gA = groupId('group-a');
const gB = groupId('group-b');
const gC = groupId('group-c');
const label = { ko: 'Synthetic', en: 'Synthetic' };

const LENT_SOURCE = 'visit-lent-source/summary';
const boardFeatures = { export: false, savedView: false, annotate: false, compare: false, board: true };

const registry = createRegistry({
  spaces: [mars, beta, gamma],
  groups: [
    { id: gA, label, icon: House, space: mars.id },
    { id: gB, label, icon: House, space: beta.id },
    { id: gC, label, icon: House, space: gamma.id },
  ],
  menus: [
    testMenu({
      id: 'menu-a', group: gA, path: '/menu-a', primary: true, permission: 'platform:view',
      requiresScope: true, query: { mode: 'live' }, features: boardFeatures,
      context: { ...noContext, time: 'apply', roomNames: 'apply' },
      pageKeys: ['page', 'filter', 'step', 'basis', 'out'],
      repeatedPageKeys: ['filter'],
      contextResetKeys: ['step', 'basis', 'out'],
      drill: {
        levels: [{ key: 'step', label, basisKey: 'basis', bases: [{ id: 'raw', label: 'Raw' }] }],
        isBasisAvailable: () => false,
      },
      analysisSelectionInbound: [{ key: 'out', dimension: 'synthetic', shape: 'range', label }],
      lentPanels: [{ source: LENT_SOURCE, context: {}, page: { page: { kind: 'value', key: 'synthetic' } }, outputs: { out: { kind: 'page', key: 'out' } } }],
    }),
    testMenu({
      id: 'menu-b', group: gA, path: '/menu-b', primary: false, permission: 'platform:view',
      requiresScope: true, query: { mode: 'live' }, features: boardFeatures,
      context: { ...noContext, time: 'apply', roomNames: 'apply' },
      pageKeys: ['page', 'filter'],
      repeatedPageKeys: ['filter'],
    }),
    testMenu({
      id: 'menu-c', group: gB, path: '/menu-c', primary: true, permission: 'platform:view',
      requiresScope: true, query: { mode: 'live' }, features: boardFeatures,
      context: { ...noContext, time: 'apply', roomNames: 'apply' },
      pageKeys: ['page'],
    }),
    testMenu({
      id: 'menu-d', group: gC, path: '/menu-d', primary: true, permission: 'platform:view',
      requiresScope: true, query: { mode: 'live' }, features: boardFeatures,
      context: { ...noContext, time: 'apply', roomNames: 'apply' },
      pageKeys: ['page'],
    }),
    testMenu({
      id: 'items', group: gA, path: '/items', primary: false, permission: 'platform:view',
      requiresScope: false, query: { mode: 'live' }, features: boardFeatures,
      context: noContext,
      pageKeys: ['q', 'filter'],
      repeatedPageKeys: ['filter'],
      hiddenPageKeys: ['filter'],
    }),
    testMenu({
      id: 'detail', group: gA, path: '/detail', primary: false, permission: 'platform:view',
      requiresScope: false, query: { mode: 'live' }, features: boardFeatures,
      context: noContext,
      pageKeys: ['returnTo'],
      navHidden: true,
    }),
    testMenu({
      id: 'visit-lent-source', group: gA, path: '/visit-lent-source', primary: false, permission: 'platform:view',
      pageKeys: ['page', 'out'], contextResetKeys: ['out'], context: noContext,
      panels: [{
        id: 'summary', title: label, queryInputs: { page: [{ key: 'page', required: true }] },
        displayInputs: {}, outputs: [{ key: 'out', action: 'pick', selection: { shape: 'range', dimension: 'synthetic' } }], grain: 'dailyStat', endpoints: [],
      }],
    }),
  ],
});

const sessionA = testSession(['platform:view'], {
  user: { id: 'u1' },
  scopes: [
    { id: 'scope-a', label: 'Scope A', grantedRooms: 1, totalRooms: 1 },
    { id: 'scope-b', label: 'Scope B', grantedRooms: 1, totalRooms: 1 },
  ],
});
const sessionB = testSession(['platform:view'], {
  user: { id: 'u1' },
  scopes: [
    { id: 'scope-a', label: 'Scope A', grantedRooms: 1, totalRooms: 1 },
    { id: 'scope-b', label: 'Scope B', grantedRooms: 1, totalRooms: 1 },
  ],
});

const PERIOD = 'from=2026-01-01T00:00:00&to=2026-01-02T00:00:00';
const START = `/mars/menu-a?v=1&scopeId=scope-a&${PERIOD}&page=1`;
const START_NO_PREFIX = `/menu-a?v=1&scopeId=scope-a&page=1`;
const MENU_B = `/mars/menu-b?v=1&scopeId=scope-a&${PERIOD}`;
const MENU_TARGET = `/mars/menu-c?v=1&scopeId=scope-a&${PERIOD}`;
const PANE_START: PaneScreen = { menuId: 'menu-a', params: {}, query: `?v=1&scopeId=scope-a&${PERIOD}&page=1` };
const PANE_B: PaneScreen = { menuId: 'menu-b', params: {}, query: `?v=1&scopeId=scope-a&${PERIOD}` };
const PANE_SCOPE_B: PaneScreen = { menuId: 'menu-a', params: {}, query: `?v=1&scopeId=scope-b&${PERIOD}&page=1` };
const PANE_PAGE_2: PaneScreen = { menuId: 'menu-a', params: {}, query: `?v=1&scopeId=scope-a&${PERIOD}&page=2` };
const EXACT_BASIS_NOTICE = { levelKey: 'step', addressKept: true } as const;

const currentUrl = () => window.location.pathname + window.location.search;
const popTo = (url: string) => {
  window.history.replaceState(null, '', url);
  window.dispatchEvent(new PopStateEvent('popstate'));
};
const flushMicrotasks = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

function makeAdapter(
  initialSession: Session = sessionA,
  opts: {
    onValidate?: (scopeId: string) => void;
    validateError?: boolean;
    writes?: string[];
    usageTrail?: string[];
  } = {},
) {
  let current = initialSession;
  const listeners = new Set<() => void>();
  const adapter: PlatformAdapter = testAdapter({
    session: () => current,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    async validateScope(scopeId) {
      opts.onValidate?.(scopeId);
      if (opts.validateError) throw new Error('synthetic scope validation error');
      return { status: 'valid', grantedRooms: [] };
    },
    async recordUsage(events) {
      for (const e of events) {
        opts.writes?.push(`usage:${e.name}:${e.menuId}:${e.via ?? 'none'}`);
        if (e.name === 'entry') opts.usageTrail?.push(`${e.menuId}:${e.via ?? 'none'}:${e.fromMenuId ?? 'none'}`);
      }
      return { accepted: events.length };
    },
  });
  return {
    adapter,
    bump(next: Session = testSession(['platform:view'], { user: { id: 'u1' }, scopes: sessionA.scopes })) {
      current = next;
      for (const listener of listeners) listener();
    },
  };
}

function mountMain(initialUrl = START, firstAdapter?: PlatformAdapter) {
  window.history.replaceState(null, '', initialUrl);
  const owned = firstAdapter ? { adapter: firstAdapter, bump: () => {} } : makeAdapter();
  let host!: HostPlatform;
  let drill!: ReturnType<typeof useDrill>;
  function Probe() {
    host = useHostPlatform();
    drill = useDrill();
    return null;
  }
  const tree = (adapter: PlatformAdapter) => (
    <I18nProvider>
      <PlatformProvider adapter={adapter} registry={registry}><Probe /></PlatformProvider>
    </I18nProvider>
  );
  const ui = render(tree(owned.adapter));
  return {
    ui, owned,
    getHost: () => host,
    getDrill: () => drill,
    replaceAdapter: (next: PlatformAdapter) => ui.rerender(tree(next)),
  };
}

function mountPane(initialMain = START, initialPane: PaneScreen = PANE_START, firstAdapter?: PlatformAdapter) {
  window.history.replaceState(null, '', initialMain);
  const owned = firstAdapter ? { adapter: firstAdapter, bump: () => {} } : makeAdapter();
  let mainHost!: HostPlatform;
  let paneHost!: HostPlatform;
  let paneDrill!: ReturnType<typeof useDrill>;
  let setPaneExternal!: (next: PaneScreen) => void;
  const leaves: string[] = [];
  const changes: PaneScreen[] = [];
  function MainProbe() { mainHost = useHostPlatform(); return null; }
  function PaneProbe() { paneHost = useHostPlatform(); paneDrill = useDrill(); return null; }
  function PaneHolder() {
    const [pane, setPane] = useState<PaneScreen>(initialPane);
    useLayoutEffect(() => { setPaneExternal = setPane; }, []);
    return (
      <PaneScreenProvider paneId="pane-1" screen={pane} onChange={next => { changes.push(next); setPane(next); }} onLeave={href => leaves.push(href)}>
        <PaneProbe />
      </PaneScreenProvider>
    );
  }
  const tree = (adapter: PlatformAdapter) => (
    <I18nProvider>
      <PlatformProvider adapter={adapter} registry={registry}>
        <MainProbe />
        <PaneHolder />
      </PlatformProvider>
    </I18nProvider>
  );
  const ui = render(tree(owned.adapter));
  return {
    ui, owned, leaves, changes,
    getMain: () => mainHost,
    getPane: () => paneHost,
    getDrill: () => paneDrill,
    setPane: (next: PaneScreen) => setPaneExternal(next),
    replaceAdapter: (next: PlatformAdapter) => ui.rerender(tree(next)),
  };
}

describe('visit identity and nesting invariants', () => {
  it('keeps writer and visit identity across same-visit edits and mints new ones after arrivals', async () => {
    window.history.replaceState(null, '', START_NO_PREFIX);
    let current!: HostPlatform;
    let visit!: HostPlatform['visit'];
    let firstVisit: HostPlatform['visit'] | null = null;
    let firstWriter: HostPlatform['setPage'] | null = null;
    function Probe() {
      current = useHostPlatform();
      visit = useHostPlatformSelector(p => p.visit);
      firstVisit ??= visit;
      firstWriter ??= current.setPage;
      return null;
    }
    const owned = makeAdapter();
    const tree = (adapter: PlatformAdapter) => (
      <I18nProvider><PlatformProvider adapter={adapter} registry={registry}><Probe /></PlatformProvider></I18nProvider>
    );
    const ui = render(tree(owned.adapter));
    await act(async () => { await flushMicrotasks(); });
    expect(currentUrl()).toContain('/mars/menu-a');
    expect(currentUrl()).toContain('from=');
    const v0 = firstVisit!;
    const w0 = firstWriter!;
    expect(visit).toBe(v0);
    expect(current.setPage).toBe(w0);

    act(() => { current.setPage({ page: '2' }); });
    await act(async () => { await flushMicrotasks(); });
    expect(visit).toBe(v0);
    expect(current.setPage).toBe(w0);

    act(() => {
      current.navigate(MENU_B);
      expect(v0.isCurrent()).toBe(false);
    });
    const vB = visit;
    expect(vB).not.toBe(v0);
    act(() => { current.navigate(START); });
    const vA2 = visit;
    expect(vA2).not.toBe(v0);
    expect(vA2).not.toBe(vB);

    act(() => { popTo(MENU_B); });
    const vBack = visit;
    act(() => { popTo(START); });
    const vFwd = visit;
    expect(vBack).not.toBe(vA2);
    expect(vFwd).not.toBe(vA2);
    expect(vFwd).not.toBe(vBack);

    act(() => { current.setGlobal({ scopeId: 'scope-b' }); });
    const vSB = visit;
    act(() => { current.setGlobal({ scopeId: 'scope-a' }); });
    expect(vSB).not.toBe(vFwd);
    expect(visit).not.toBe(vFwd);
    expect(visit).not.toBe(vSB);

    const beforeAdapter = visit;
    const secondOwned = makeAdapter(sessionB);
    ui.rerender(tree(secondOwned.adapter));
    expect(visit).not.toBe(beforeAdapter);

    const beforeBump = visit;
    act(() => { secondOwned.bump(sessionA); });
    await act(async () => { await flushMicrotasks(); });
    expect(visit).not.toBe(beforeBump);
  });

  it('gives a nested pane its own singular filter value instead of the outer repeated values', () => {
    const nestedRegistry = createRegistry({
      spaces: [testSpace({ id: spaceId('mars'), homeMenuId: 'outer-menu' })],
      groups: [{ id: gA, label, icon: House, space: mars.id }],
      menus: [
        testMenu({
          id: 'outer-menu', group: gA, path: '/outer-menu', primary: true, permission: 'platform:view',
          features: boardFeatures, context: noContext, pageKeys: ['filter'], repeatedPageKeys: ['filter'],
        }),
        testMenu({
          id: 'inner-menu', group: gA, path: '/inner-menu', primary: false, permission: 'platform:view',
          features: boardFeatures, context: noContext, pageKeys: ['filter'],
        }),
      ],
    });
    function Inner() {
      return <><span data-testid="inner-one">{usePageParam('filter')}</span><span data-testid="inner-all">{usePageParams('filter').join(',')}</span></>;
    }
    window.history.replaceState(null, '', '/mars/outer-menu?v=1');
    const ui = render(
      <I18nProvider>
        <PlatformProvider adapter={makeAdapter().adapter} registry={nestedRegistry}>
          <PaneScreenProvider paneId="outer" screen={{ menuId: 'outer-menu', params: {}, query: '?v=1&filter=alpha&filter=beta' }} onChange={() => {}} onLeave={() => {}}>
            <PaneScreenProvider paneId="inner" screen={{ menuId: 'inner-menu', params: {}, query: '?v=1&filter=gamma' }} onChange={() => {}} onLeave={() => {}}>
              <Inner />
            </PaneScreenProvider>
          </PaneScreenProvider>
        </PlatformProvider>
      </I18nProvider>,
    );
    expect(ui.getByTestId('inner-one').textContent).toBe('gamma');
    expect(ui.getByTestId('inner-all').textContent).toBe('gamma');
  });

  it('gives a SavedViewPreview nested inside a controlled pane its own screen and writers', () => {
    const pv = testSavedView({ id: 'pv-nested', name: 'PV', kind: 'menu-view', menuId: 'menu-a', menuSchemaVersion: 1, context: {}, page: [], chartOptions: {}, layout: null }) as MenuView;
    let paneState: PaneScreen = PANE_START;
    let previewSetPage!: HostPlatform['setPage'];
    function PreviewBody() {
      const page = usePageParam('page');
      previewSetPage = usePlatformSelector(p => p.setPage);
      return <span data-testid="preview-page">{page}</span>;
    }
    function Outer() {
      const [pane, setPane] = useState<PaneScreen>(paneState);
      return (
        <PaneScreenProvider paneId="outer-pane" screen={pane} onChange={next => { paneState = next; setPane(next); }} onLeave={() => {}}>
          <SavedViewPreview view={pv} href={`/mars/menu-a?v=1&scopeId=scope-a&${PERIOD}&page=77`}>
            <PreviewBody />
          </SavedViewPreview>
        </PaneScreenProvider>
      );
    }
    window.history.replaceState(null, '', START);
    const ui = render(
      <I18nProvider>
        <PlatformProvider adapter={makeAdapter().adapter} registry={registry}><Outer /></PlatformProvider>
      </I18nProvider>,
    );
    expect(ui.getByTestId('preview-page').textContent).toBe('77');
    act(() => { previewSetPage({ page: '99' }); });
    expect(paneState.query).toContain('page=1');
  });

  it('keeps the same visit and writers across Activity hide and reveal', async () => {
    let current!: HostPlatform;
    function Probe() { current = useHostPlatform(); return null; }
    const owned = makeAdapter();
    const fixture = (mode: 'visible' | 'hidden') => (
      <Activity mode={mode}>
        <I18nProvider><PlatformProvider adapter={owned.adapter} registry={registry}><Probe /></PlatformProvider></I18nProvider>
      </Activity>
    );
    window.history.replaceState(null, '', START);
    const ui = render(fixture('visible'));
    await act(async () => { await flushMicrotasks(); });
    const v0 = current.visit;
    const w0 = current.setPage;
    expect(v0.isCurrent()).toBe(true);
    await act(async () => { ui.rerender(fixture('hidden')); });
    expect(v0.isCurrent()).toBe(false);
    ui.rerender(fixture('visible'));
    expect(current.visit).toBe(v0);
    expect(v0.isCurrent()).toBe(true);
    expect(current.setPage).toBe(w0);
  });

  it('keeps pane switchSpace bound to its main visit after main moves spaces', async () => {
    const ctx = mountPane(START, PANE_START);
    await act(async () => { await flushMicrotasks(); });
    const retainedMars = ctx.getPane().switchSpace;
    const betaScopeB = `/beta/menu-c?v=1&scopeId=scope-b&${PERIOD}`;
    act(() => { ctx.getMain().navigate(betaScopeB); });
    const onBeta = currentUrl();
    expect(onBeta).toContain('/beta/menu-c');
    await act(async () => { await flushMicrotasks(); retainedMars(mars.id); });
    expect(currentUrl()).toBe(onBeta);
    await act(async () => { await flushMicrotasks(); retainedMars(gamma.id); });
    expect(currentUrl()).toContain('/gamma/menu-d');
    expect(currentUrl()).toContain('scopeId=scope-a');
  });
});

describe('P12 & P15: session generation gate and lent binding alive()', () => {
  it.each(['session-change', 'revision-same-session'] as const)('refuses retained main, draft, and pane writers on %s with world snapshot unchanged', async boundary => {
    const adapterWrites: string[] = [];
    const usageTrail: string[] = [];
    const owned = makeAdapter(sessionA, { writes: adapterWrites, usageTrail });
    const ctx = mountPane(START, PANE_START, owned.adapter);
    await act(async () => { await flushMicrotasks(); });
    const main = ctx.getMain();
    const pane = ctx.getPane();
    const retainedMain = {
      navigate: main.navigate, setPage: main.setPage, setGlobal: main.setGlobal,
      resetContext: main.resetContext, setDetailExpanded: main.setDetailExpanded, switchSpace: main.switchSpace,
    };
    const retainedDraft = { setDraftPage: main.queryDraft.setDraftPage, setDraftGlobal: main.queryDraft.setDraftGlobal };
    const retainedPane = {
      navigate: pane.navigate, setPage: pane.setPage, setGlobal: pane.setGlobal,
      resetContext: pane.resetContext, setDetailExpanded: pane.setDetailExpanded, switchSpace: pane.switchSpace,
    };

    if (boundary === 'session-change') {
      ctx.replaceAdapter(makeAdapter(sessionB, { writes: adapterWrites, usageTrail }).adapter);
    } else {
      act(() => { owned.bump(sessionA); });
      await act(async () => { await flushMicrotasks(); });
    }
    const paneEvents = () => [...ctx.changes.map(c => `${c.menuId}${c.query}`), ...ctx.leaves.map(l => `leave:${l}`)];
    const before = captureWorldSnapshot({ usageTrail, paneEvents: paneEvents(), adapterWrites });
    let mainMoved = true;
    let paneMoved = true;
    act(() => {
      mainMoved = retainedMain.navigate(MENU_TARGET);
      retainedMain.setPage({ page: '9' });
      retainedMain.setGlobal({ roomNames: ['PHOTO'] });
      retainedMain.resetContext();
      retainedMain.setDetailExpanded(true);
      retainedMain.switchSpace(beta.id);
      retainedDraft.setDraftPage({ page: '9' });
      retainedDraft.setDraftGlobal({ roomNames: ['PHOTO'] });
      paneMoved = retainedPane.navigate('/mars/menu-d?v=1&scopeId=scope-a');
      retainedPane.setPage({ page: '9' });
      retainedPane.setGlobal({ roomNames: ['PHOTO'] });
      retainedPane.resetContext();
      retainedPane.setDetailExpanded(true);
      retainedPane.switchSpace(beta.id);
    });
    const after = captureWorldSnapshot({ usageTrail, paneEvents: paneEvents(), adapterWrites });
    expect(mainMoved).toBe(false);
    expect(paneMoved).toBe(false);
    expectSameWorld(after, before);
  });

  it('refuses preview switchSpace on same-session revision while keeping exact destination /gamma/menu-d', async () => {
    const previewView = testSavedView({ id: 'pv-cov', name: 'PV', kind: 'menu-view', menuId: 'menu-a', menuSchemaVersion: 1, context: {}, page: [], chartOptions: {}, layout: null }) as MenuView;
    const owned = makeAdapter(sessionA);
    let pvHost!: HostPlatform;
    function PvProbe() { pvHost = useHostPlatform(); return null; }
    window.history.replaceState(null, '', START);
    render(
      <I18nProvider>
        <PlatformProvider adapter={owned.adapter} registry={registry}>
          <SavedViewPreview view={previewView} href={START}><PvProbe /></SavedViewPreview>
        </PlatformProvider>
      </I18nProvider>,
    );
    await act(async () => { await flushMicrotasks(); });
    const pvSwitch = pvHost.switchSpace;
    act(() => { pvSwitch(gamma.id); });
    expect(currentUrl()).toContain('/gamma/menu-d');
    const onGamma = currentUrl();
    act(() => { owned.bump(sessionA); pvSwitch(beta.id); });
    expect(currentUrl()).toBe(onGamma);
  });

  it.each(['session-change', 'revision-same-session'] as const)('P12+P15: refuses lent output setPage on %s', async boundary => {
    let capOut: LentPanelOutputs | null = null;
    registerLentPanel(LENT_SOURCE, () => {
      const outputs = useContext(LentPanelOutputsContext);
      useLayoutEffect(() => { capOut = outputs; }, [outputs]);
      return null;
    });
    window.history.replaceState(null, '', START);
    const owned = makeAdapter(sessionA);
    const tree = (adapter: PlatformAdapter) => (
      <I18nProvider>
        <PlatformProvider adapter={adapter} registry={registry}>
          <LentPanel source={LENT_SOURCE} values={{ synthetic: 'v1' }} />
        </PlatformProvider>
      </I18nProvider>
    );
    const ui = render(tree(owned.adapter));
    await act(async () => { await flushMicrotasks(); });
    const retainedSetPage = capOut!.receiver.setPage;
    if (boundary === 'session-change') ui.rerender(tree(makeAdapter(sessionB).adapter));
    else { act(() => { owned.bump(sessionA); }); await act(async () => { await flushMicrotasks(); }); }
    const before = currentUrl();
    act(() => { retainedSetPage({ out: 'from-lent' }); });
    expect(currentUrl()).toBe(before);

    // Control: fresh binding still writes.
    act(() => { capOut!.receiver.setPage({ out: 'ok-ctrl' }); });
    expect(currentUrl()).toContain('out=ok-ctrl');
  });

  it('F1a/F1b/F1c: held navigation whose onDiscard, retained confirm, or run retires the generation neither writes nor parks filters', async () => {
    const kernelIndex = await import('../../index');
    const runScenario = async (kind: 'onDiscard' | 'retainedConfirm' | 'run') => {
      window.sessionStorage.clear();
      const adapterWrites: string[] = [];
      const usageTrail: string[] = [];
      const owned = makeAdapter(sessionA, { writes: adapterWrites, usageTrail });
      let host!: HostPlatform;
      let leave!: ReturnType<typeof useLeaveRequest>;
      function GuardHost({ dirty }: { dirty: boolean }) {
        host = useHostPlatform();
        leave = useLeaveRequest();
        kernelIndex.useUnsavedGuard(dirty, kind === 'onDiscard' ? { onDiscard: () => { owned.bump(sessionA); } } : undefined);
        return null;
      }
      window.history.replaceState(null, '', '/mars/items?v=1&q=x');
      const ui = render(
        <I18nProvider>
          <PlatformProvider adapter={owned.adapter} registry={registry}><GuardHost dirty={false} /></PlatformProvider>
        </I18nProvider>,
      );
      await act(async () => { await flushMicrotasks(); });
      act(() => { host.setPage({ filter: ['old'] }); });
      const detailUrl = host.linkTo('detail', { returnTo: true });
      act(() => { expect(host.navigate(detailUrl)).toBe(true); });
      act(() => { expect(host.navigate(host.returnTarget())).toBe(true); });
      const slotWithOld = dumpStorage(window.sessionStorage);

      act(() => { host.setPage({ filter: ['new'] }); });
      ui.rerender(
        <I18nProvider>
          <PlatformProvider adapter={owned.adapter} registry={registry}><GuardHost dirty /></PlatformProvider>
        </I18nProvider>,
      );
      await act(async () => { await flushMicrotasks(); });
      const beforeUrl = currentUrl();
      if (kind === 'run') {
        act(() => { expect(host.navigate(detailUrl, { run: () => { owned.bump(sessionA); return true; } })).toBe(false); });
        act(() => { leave!.confirm(); });
      } else if (kind === 'retainedConfirm') {
        act(() => { expect(host.navigate(detailUrl)).toBe(false); });
        const confirm = leave!.confirm;
        act(() => { owned.bump(sessionA); confirm(); });
      } else {
        act(() => { expect(host.navigate(detailUrl)).toBe(false); });
        act(() => { leave!.confirm(); });
      }
      expect(currentUrl()).toBe(beforeUrl);
      expect(dumpStorage(window.sessionStorage)).toBe(slotWithOld);
      cleanup();
    };
    await runScenario('onDiscard');
    await runScenario('retainedConfirm');
    await runScenario('run');
  });

  it('D7 (P12c): admitWrite entry authority check blocks held replay before options.run executes', async () => {
    const kernelIndex = await import('../../index');
    for (const kind of ['onDiscard', 'retainedConfirm'] as const) {
      window.sessionStorage.clear();
      const owned = makeAdapter(sessionA);
      let host!: HostPlatform;
      let leave!: ReturnType<typeof useLeaveRequest>;
      function GuardHost({ dirty }: { dirty: boolean }) {
        host = useHostPlatform();
        leave = useLeaveRequest();
        kernelIndex.useUnsavedGuard(dirty, kind === 'onDiscard' ? { onDiscard: () => { owned.bump(sessionA); } } : undefined);
        return null;
      }
      window.history.replaceState(null, '', '/mars/items?v=1&q=x');
      render(
        <I18nProvider>
          <PlatformProvider adapter={owned.adapter} registry={registry}><GuardHost dirty /></PlatformProvider>
        </I18nProvider>,
      );
      await act(async () => { await flushMicrotasks(); });
      const detailUrl = host.linkTo('detail', { returnTo: true });
      const runSpy = vi.fn(() => true);
      act(() => { expect(host.navigate(detailUrl, { run: runSpy })).toBe(false); });
      expect(runSpy).not.toHaveBeenCalled();

      if (kind === 'retainedConfirm') {
        const confirm = leave!.confirm;
        act(() => { owned.bump(sessionA); confirm(); });
      } else {
        act(() => { leave!.confirm(); });
      }
      expect(runSpy).not.toHaveBeenCalled();
      cleanup();
    }
  });

  it('D7: retained live draft setter writes after Activity hide-then-reveal and after same-batch Scope change', async () => {
    let host!: HostPlatform;
    function Probe() { host = useHostPlatform(); return null; }
    const owned = makeAdapter(sessionA);
    const tree = (mode: 'visible' | 'hidden') => (
      <Activity mode={mode}>
        <I18nProvider><PlatformProvider adapter={owned.adapter} registry={registry}><Probe /></PlatformProvider></I18nProvider>
      </Activity>
    );
    window.history.replaceState(null, '', START);
    const ui = render(tree('visible'));
    await act(async () => { await flushMicrotasks(); });
    const retainedSetDraftPage = host.queryDraft.setDraftPage;

    await act(async () => { ui.rerender(tree('hidden')); });
    act(() => { retainedSetDraftPage({ page: '6' }); });
    expect(currentUrl()).toBe('/mars/menu-a?v=1&scopeId=scope-a&from=2026-01-01T00%3A00%3A00&to=2026-01-02T00%3A00%3A00&page=6');
    await act(async () => { ui.rerender(tree('visible')); await flushMicrotasks(); });
    act(() => { retainedSetDraftPage({ page: '7' }); });
    expect(currentUrl()).toContain('page=7');

    // Same-batch Scope change followed by retained live draft setter writes page=7.
    act(() => {
      host.setPage({ page: '1' });
      host.setGlobal({ scopeId: 'scope-b' });
      retainedSetDraftPage({ page: '7' });
    });
    expect(currentUrl()).toContain('scopeId=scope-b');
    expect(currentUrl()).toContain('page=7');
  });

  it('F3a/F3b/F3c: lent visit token tracks synthetic URL, lent-only mount/Activity visibility, and fixed binding stability', async () => {
    let lentHost!: HostPlatform;
    let mainHost!: HostPlatform;
    function LentTokenBody(_props: LentPanelProps) { lentHost = useHostPlatform(); return null; }
    registerLentPanel(LENT_SOURCE, LentTokenBody);
    window.history.replaceState(null, '', START);
    const owned = makeAdapter(sessionA);
    function MainProbe({ showLent, lentMode, val }: { showLent: boolean; lentMode: 'visible' | 'hidden'; val: string }) {
      mainHost = useHostPlatform();
      return showLent ? <Activity mode={lentMode}><LentPanel source={LENT_SOURCE} values={{ synthetic: val }} /></Activity> : null;
    }
    const tree = (val: string, showLent = true, lentMode: 'visible' | 'hidden' = 'visible') => (
      <I18nProvider>
        <PlatformProvider adapter={owned.adapter} registry={registry}>
          <MainProbe val={val} showLent={showLent} lentMode={lentMode} />
        </PlatformProvider>
      </I18nProvider>
    );
    const ui = render(tree('x'));
    await act(async () => { await flushMicrotasks(); });
    const tokenX = lentHost.visit;
    const urlX = lentHost.appliedUrl;
    expect(tokenX.isCurrentAt(urlX)).toBe(true);

    // F3c: receiver page edit keeps exact lent token.
    act(() => { mainHost.setPage({ page: '2' }); });
    await act(async () => { await flushMicrotasks(); });
    expect(lentHost.visit).toBe(tokenX);
    expect(tokenX.isCurrentAt(urlX)).toBe(true);

    // F3b: lent-only Activity hide/reveal and unmount.
    await act(async () => { ui.rerender(tree('x', true, 'hidden')); });
    expect(mainHost.visit.isCurrent()).toBe(true);
    expect(tokenX.isCurrent()).toBe(false);
    expect(tokenX.isCurrentAt(urlX)).toBe(false);
    await act(async () => { ui.rerender(tree('x', true, 'visible')); await flushMicrotasks(); });
    expect(lentHost.visit).toBe(tokenX);
    expect(tokenX.isCurrentAt(urlX)).toBe(true);

    // F3a: changing bound input mints new token and rejects old synthetic URL X.
    await act(async () => { ui.rerender(tree('y')); await flushMicrotasks(); });
    const tokenY = lentHost.visit;
    const urlY = lentHost.appliedUrl;
    expect(urlY).not.toBe(urlX);
    expect(tokenX.isCurrent()).toBe(false);
    expect(tokenX.isCurrentAt(urlX)).toBe(false);
    expect(tokenY.isCurrentAt(urlY)).toBe(true);
    expect(tokenY.isCurrentAt(urlX)).toBe(false);

    await act(async () => { ui.rerender(tree('y', false)); });
    expect(mainHost.visit.isCurrent()).toBe(true);
    expect(tokenY.isCurrent()).toBe(false);
  });
});

describe('P1 & P11: controlled entry and pane instance lifetime', () => {
  it('R3-1: drops a pane staged Scope proposal on same-session revision, departure, leave-and-return, and session change, and keeps it across hide/reveal', async () => {
    let paneHost!: HostPlatform;
    const sent: PaneScreen[] = [];
    function PaneProbe() { paneHost = useHostPlatform(); return null; }
    const owned = makeAdapter(sessionA);
    const tree = (mode: 'visible' | 'hidden', adapter: PlatformAdapter = owned.adapter, screen: PaneScreen = PANE_START) => (
      <Activity mode={mode}>
        <I18nProvider>
          <PlatformProvider adapter={adapter} registry={registry}>
            <PaneScreenProvider paneId="pane-r3-1" screen={screen} onChange={next => sent.push(next)} onLeave={() => {}}>
              <PaneProbe />
            </PaneScreenProvider>
          </PlatformProvider>
        </I18nProvider>
      </Activity>
    );
    window.history.replaceState(null, '', START);
    const ui = render(tree('visible'));
    await act(async () => { await flushMicrotasks(); });

    // Unanswered scope-b proposal composes inside same visit and across hide/reveal.
    act(() => { paneHost.setGlobal({ scopeId: 'scope-b' }); });
    await act(async () => { ui.rerender(tree('hidden')); });
    await act(async () => { ui.rerender(tree('visible')); await flushMicrotasks(); });
    act(() => { paneHost.setPage({ page: '2' }); });
    expect(sent.at(-1)?.query).toContain('scopeId=scope-b');

    // Same-session revision notice drops staged scope-b proposal (P1).
    act(() => { owned.bump(sessionA); });
    await act(async () => { await flushMicrotasks(); });
    act(() => { paneHost.setPage({ page: '3' }); });
    expect(sent.at(-1)?.query).toContain('scopeId=scope-a');
    expect(sent.at(-1)?.query).toContain('page=3');

    // Departure, leave-and-return, and session change all drop staged proposal.
    act(() => { paneHost.setGlobal({ scopeId: 'scope-b' }); });
    await act(async () => { ui.rerender(tree('visible', owned.adapter, PANE_B)); await flushMicrotasks(); });
    act(() => { paneHost.setPage({ page: '4' }); });
    expect(sent.at(-1)?.query).toContain('scopeId=scope-a');

    act(() => { paneHost.setGlobal({ scopeId: 'scope-b' }); });
    await act(async () => { ui.rerender(tree('visible', owned.adapter, PANE_START)); await flushMicrotasks(); });
    act(() => { paneHost.setPage({ page: '5' }); });
    expect(sent.at(-1)?.query).toContain('scopeId=scope-a');

    act(() => { paneHost.setGlobal({ scopeId: 'scope-b' }); });
    await act(async () => { ui.rerender(tree('visible', makeAdapter(sessionB).adapter, PANE_START)); await flushMicrotasks(); });
    act(() => { paneHost.setPage({ page: '6' }); });
    expect(sent.at(-1)?.query).toContain('scopeId=scope-a');
  });

  it('R3-1b: useControlledEntry drops a staged preview write base on generation change and keeps it across hide/reveal', async () => {
    const gen1 = () => true;
    const gen2 = () => true;
    let current!: ReturnType<typeof useControlledEntry>;
    function Probe({ gen }: { gen: () => boolean }) {
      current = useControlledEntry(gen, registry, null, START);
      return null;
    }
    const ui = render(<Activity mode="visible"><Probe gen={gen1} /></Activity>);
    const first = current;
    first.url = START.replace('scopeId=scope-a', 'scopeId=scope-b');
    await act(async () => { ui.rerender(<Activity mode="hidden"><Probe gen={gen1} /></Activity>); });
    await act(async () => { ui.rerender(<Activity mode="visible"><Probe gen={gen1} /></Activity>); });
    expect(current).toBe(first);

    ui.rerender(<Activity mode="visible"><Probe gen={gen2} /></Activity>);
    expect(current).not.toBe(first);
    expect(current.instance).toBe(first.instance);
    expect(current.visitKey).not.toBe(first.visitKey);
    expect(current.accepted).toBe(START);
    expect(current.url).toBe(START);
  });

  it('P11: retires retained pane writers, drops staged buffer, refuses retry/basis-notice, and invalidates isCurrentAt on same-adapter pane replacement', async () => {
    let paneHost!: HostPlatform;
    let paneDrill!: ReturnType<typeof useDrill>;
    const changes: PaneScreen[] = [];
    const leaves: string[] = [];
    const validateCalls: string[] = [];
    function PaneProbe() { paneHost = useHostPlatform(); paneDrill = useDrill(); return null; }
    const owned = makeAdapter(sessionA, { onValidate: s => validateCalls.push(s) });
    const tree = (paneId: string) => (
      <I18nProvider>
        <PlatformProvider adapter={owned.adapter} registry={registry}>
          <PaneScreenProvider paneId={paneId} screen={PANE_START} onChange={n => changes.push(n)} onLeave={l => leaves.push(l)}>
            <PaneProbe />
          </PaneScreenProvider>
        </PlatformProvider>
      </I18nProvider>
    );
    window.history.replaceState(null, '', START);
    const ui = render(tree('pane-a'));
    await act(async () => { await flushMicrotasks(); });
    const retainedA = {
      setPage: paneHost.setPage, setGlobal: paneHost.setGlobal, resetContext: paneHost.resetContext,
      setDetailExpanded: paneHost.setDetailExpanded, navigate: paneHost.navigate, retryScope: paneHost.retryScope,
    };
    const repVisit = paneHost.visit;
    const repUrl = paneHost.appliedUrl;
    expect(repVisit.isCurrentAt(repUrl)).toBe(true);
    // Stage unanswered scope-b proposal on pane-a before replacement.
    act(() => { paneHost.setGlobal({ scopeId: 'scope-b' }); });
    const changesBefore = changes.length;
    const leavesBefore = leaves.length;
    const validatesBefore = validateCalls.length;

    // Keep exact same adapter so M1-instance is isolated from session change.
    await act(async () => { ui.rerender(tree('pane-b')); await flushMicrotasks(); });
    expect(repVisit.isCurrentAt(repUrl)).toBe(false);
    act(() => {
      retainedA.setPage({ page: '9' });
      retainedA.setGlobal({ roomNames: ['PHOTO'] });
      retainedA.resetContext();
      retainedA.setDetailExpanded(true);
      retainedA.navigate(`/mars/menu-b?v=1&scopeId=scope-a&${PERIOD}`);
      retainedA.navigate('/outside');
      retainedA.retryScope();
      retainedA.setPage({ step: 'a', basis: 'raw' });
    });
    expect(changes.length).toBe(changesBefore);
    expect(leaves.length).toBe(leavesBefore);
    expect(validateCalls.length).toBe(validatesBefore);
    expect(paneDrill.rejectedBasis).toBeNull();

    // Pane B's fresh writer composes on accepted scope-a, not pane-a's staged scope-b.
    act(() => { paneHost.setPage({ page: '2' }); });
    expect(changes.at(-1)?.query).toContain('scopeId=scope-a');
    expect(changes.at(-1)?.query).toContain('page=2');

    // Returning to pane-a mints a new instance; A1's writers remain retired.
    await act(async () => { ui.rerender(tree('pane-a')); await flushMicrotasks(); });
    const changesA2 = changes.length;
    act(() => { retainedA.setPage({ page: '8' }); });
    expect(changes.length).toBe(changesA2);
  });
});

describe('P4 & P5: visit.isCurrentAt accepted-address check', () => {
  it('R3-3 (P4): visit.isCurrentAt answers accepted address, not pane proposal, and useReadAppliedUrl is removed', async () => {
    let paneHost!: HostPlatform;
    function PaneProbe() { paneHost = useHostPlatform(); return null; }
    window.history.replaceState(null, '', START);
    render(
      <I18nProvider>
        <PlatformProvider adapter={makeAdapter().adapter} registry={registry}>
          <PaneScreenProvider paneId="pane-r3-3" screen={PANE_START} onChange={() => {}} onLeave={() => {}}>
            <PaneProbe />
          </PaneScreenProvider>
        </PlatformProvider>
      </I18nProvider>,
    );
    await act(async () => { await flushMicrotasks(); });
    const accepted = paneHost.appliedUrl;
    const proposal = accepted.replace('page=1', 'page=2');
    act(() => { paneHost.setPage({ page: '2' }); });
    expect(paneHost.visit.isCurrentAt(accepted)).toBe(true);
    expect(paneHost.visit.isCurrentAt(proposal)).toBe(false);
    const hostEntry = await import('../../host');
    expect('useReadAppliedUrl' in hostEntry).toBe(false);
  });

  it('P5: visit.isCurrentAt rejects precommit Scope change, departure, hidden, session change, and same-session revision', async () => {
    let host!: HostPlatform;
    function Probe() { host = useHostPlatform(); return null; }
    const owned = makeAdapter(sessionA);
    const tree = (mode: 'visible' | 'hidden', adapter: PlatformAdapter = owned.adapter) => (
      <Activity mode={mode}>
        <I18nProvider><PlatformProvider adapter={adapter} registry={registry}><Probe /></PlatformProvider></I18nProvider>
      </Activity>
    );
    window.history.replaceState(null, '', START);
    const ui = render(tree('visible'));
    await act(async () => { await flushMicrotasks(); });
    const v0 = host.visit;
    const url0 = host.appliedUrl;
    expect(v0.isCurrentAt(url0)).toBe(true);

    // Precommit same-visit page edit: v0.isCurrent() stays true, so only live readAccepted() catches it.
    let precommitSameVisitCurrent = false;
    let precommitAt = true;
    act(() => {
      host.setPage({ page: '2' });
      precommitSameVisitCurrent = v0.isCurrent();
      precommitAt = v0.isCurrentAt(url0);
    });
    expect(precommitSameVisitCurrent).toBe(true);
    expect(precommitAt).toBe(false);
    await act(async () => { await flushMicrotasks(); });

    // Committed departure, leave-and-return, pop-away-and-back.
    const v1 = host.visit;
    const url1 = host.appliedUrl;
    act(() => { host.navigate(MENU_B); });
    await act(async () => { await flushMicrotasks(); });
    expect(v1.isCurrentAt(url1)).toBe(false);
    act(() => { host.navigate(START); });
    await act(async () => { await flushMicrotasks(); });
    expect(v0.isCurrentAt(url0)).toBe(false);
    act(() => { popTo(MENU_B); popTo(START); });
    await act(async () => { await flushMicrotasks(); });
    expect(v0.isCurrentAt(url0)).toBe(false);

    // Hidden & revealed.
    const v2 = host.visit;
    const url2 = host.appliedUrl;
    await act(async () => { ui.rerender(tree('hidden')); });
    expect(v2.isCurrentAt(url2)).toBe(false);
    await act(async () => { ui.rerender(tree('visible')); await flushMicrotasks(); });
    expect(v2.isCurrentAt(url2)).toBe(true);

    // Revision-same-session & session-change.
    act(() => { owned.bump(sessionA); });
    await act(async () => { await flushMicrotasks(); });
    expect(v2.isCurrentAt(url2)).toBe(false);
    const v3 = host.visit;
    const url3 = host.appliedUrl;
    await act(async () => { ui.rerender(tree('visible', makeAdapter(sessionB).adapter)); await flushMicrotasks(); });
    expect(v3.isCurrentAt(url3)).toBe(false);
  });
});

describe('P2 & P16: visit events post() and stored refused-basis notice', () => {
  it('R3-5 (P2): drops refused-basis notice while hidden and restores exact notice object after reveal', async () => {
    let host!: HostPlatform;
    let drill!: ReturnType<typeof useDrill>;
    function Probe() { host = useHostPlatform(); drill = useDrill(); return null; }
    const owned = makeAdapter();
    const tree = (mode: 'visible' | 'hidden') => (
      <Activity mode={mode}>
        <I18nProvider><PlatformProvider adapter={owned.adapter} registry={registry}><Probe /></PlatformProvider></I18nProvider>
      </Activity>
    );
    window.history.replaceState(null, '', START);
    const ui = render(tree('visible'));
    await act(async () => { await flushMicrotasks(); });
    const retainedSetPage = host.setPage;

    await act(async () => { ui.rerender(tree('hidden')); });
    act(() => { retainedSetPage({ step: 'a', basis: 'raw' }); });
    await act(async () => { ui.rerender(tree('visible')); await flushMicrotasks(); });
    expect(drill.rejectedBasis).toBeNull();

    // Exact notice object restored on visible same-visit edit after reveal.
    act(() => { host.setPage({ step: 'a', basis: 'raw' }); });
    await act(async () => { await flushMicrotasks(); });
    expect(drill.rejectedBasis).toEqual(EXACT_BASIS_NOTICE);

    // Sync departure and precommit Scope change drop basis-notice.
    act(() => { host.setPage({ step: 'a', basis: 'raw' }); host.navigate(MENU_B); });
    expect(drill.rejectedBasis).toBeNull();
    act(() => { host.navigate(START); });
    await act(async () => { await flushMicrotasks(); });
    act(() => { host.setGlobal({ scopeId: 'scope-b' }); host.setPage({ step: 'a', basis: 'raw' }); });
    await act(async () => { await flushMicrotasks(); });
    expect(drill.rejectedBasis).toBeNull();
  });

  it('P2: drops retryScope dispatched while hidden by Activity with full world snapshot and post-reveal check', async () => {
    const adapterWrites: string[] = [];
    const usageTrail: string[] = [];
    const validateCalls: string[] = [];
    const owned = makeAdapter(sessionA, { onValidate: s => validateCalls.push(s), writes: adapterWrites, usageTrail });
    let host!: HostPlatform;
    const seenOnReveal: string[] = [];
    let recording = false;
    function Probe() {
      host = useHostPlatform();
      useLayoutEffect(() => { if (recording) seenOnReveal.push(host.scope.status); });
      return null;
    }
    const tree = (mode: 'visible' | 'hidden') => (
      <Activity mode={mode}>
        <I18nProvider><PlatformProvider adapter={owned.adapter} registry={registry}><Probe /></PlatformProvider></I18nProvider>
      </Activity>
    );
    window.history.replaceState(null, '', START);
    const ui = render(tree('visible'));
    await act(async () => { await flushMicrotasks(); });
    expect(host.scope.status).toBe('valid');
    const retainedRetry = host.retryScope;
    const validatesBefore = validateCalls.length;
    const readObservers = () => ({ adapterWrites, usageTrail, paneEvents: [] });

    await act(async () => { ui.rerender(tree('hidden')); });
    const beforeWorld = captureWorldSnapshot(readObservers());
    act(() => { retainedRetry(); });
    const afterHidden = captureWorldSnapshot(readObservers());
    expectSameWorld(afterHidden, beforeWorld);
    expect(validateCalls.length).toBe(validatesBefore);

    recording = true;
    await act(async () => { ui.rerender(tree('visible')); });
    // First layout effect on reveal runs before validateScope's useEffect; a hidden retry would mask it to 'validating'.
    expect(seenOnReveal[0]).toBe('valid');
    const afterRevealCount = validateCalls.length;
    expect(afterRevealCount).toBe(validatesBefore + 1); // passive reveal effect only, never the dropped hidden retry
    const afterReveal = captureWorldSnapshot(readObservers());
    // Reveal restarts useUsageTracking's setTimeout(0) macrotask separately from retryScope; assert all other world fields stay identical.
    expectSameWorld(
      { ...afterReveal, adapterWrites: afterReveal.adapterWrites.filter(w => !w.startsWith('usage:entry:')), usageTrail: beforeWorld.usageTrail },
      { ...beforeWorld, adapterWrites: beforeWorld.adapterWrites.filter(w => !w.startsWith('usage:entry:')), usageTrail: beforeWorld.usageTrail },
    );

    // Control: calling retained retry after reveal works again.
    act(() => { retainedRetry(); });
    await act(async () => { await flushMicrotasks(); });
    expect(validateCalls.length).toBe(afterRevealCount + 1);
  });

  it('P2: refuses retained retryScope after departure, leave-and-return, pop, session change, and same-session revision (main & pane)', async () => {
    const calls: string[] = [];
    const owned = makeAdapter(sessionA, { onValidate: s => calls.push(s), validateError: true });
    const ctx = mountMain(START, owned.adapter);
    await act(async () => { await flushMicrotasks(); });
    const retainedRetry = ctx.getHost().retryScope;

    // Sync departure, precommit Scope change, committed departure, leave-and-return, pop-away-and-back.
    let before = calls.length;
    act(() => { ctx.getHost().navigate(MENU_B); retainedRetry(); });
    await act(async () => { await flushMicrotasks(); });
    expect(calls.length).toBe(before);

    act(() => { ctx.getHost().navigate(START); });
    await act(async () => { await flushMicrotasks(); });
    const r2 = ctx.getHost().retryScope;
    before = calls.length;
    act(() => { ctx.getHost().setGlobal({ scopeId: 'scope-b' }); r2(); });
    await act(async () => { await flushMicrotasks(); });
    expect(calls.slice(before)).toEqual(['scope-b']);

    before = calls.length;
    act(() => { r2(); });
    await act(async () => { await flushMicrotasks(); });
    expect(calls.length).toBe(before);

    act(() => { popTo(MENU_B); popTo(START); });
    await act(async () => { await flushMicrotasks(); });
    before = calls.length;
    act(() => { r2(); });
    await act(async () => { await flushMicrotasks(); });
    expect(calls.length).toBe(before);

    // Same-session revision and session change.
    const r3 = ctx.getHost().retryScope;
    act(() => { owned.bump(sessionA); });
    await act(async () => { await flushMicrotasks(); });
    before = calls.length;
    act(() => { r3(); });
    await act(async () => { await flushMicrotasks(); });
    expect(calls.length).toBe(before);

    const r4 = ctx.getHost().retryScope;
    ctx.replaceAdapter(makeAdapter(sessionB, { onValidate: s => calls.push(s), validateError: true }).adapter);
    await act(async () => { await flushMicrotasks(); });
    before = calls.length;
    act(() => { r4(); });
    await act(async () => { await flushMicrotasks(); });
    expect(calls.length).toBe(before);

    // Same-visit edit keeps retry live.
    const r5 = ctx.getHost().retryScope;
    act(() => { ctx.getHost().setPage({ page: '2' }); });
    await act(async () => { await flushMicrotasks(); });
    before = calls.length;
    act(() => { r5(); });
    await act(async () => { await flushMicrotasks(); });
    expect(calls.length).toBe(before + 1);
    cleanup();

    // Pane precommit retryScope after same-session revision.
    const paneCalls: string[] = [];
    const pOwned = makeAdapter(sessionA, { onValidate: s => paneCalls.push(s) });
    const pCtx = mountPane(`/mars/menu-a?v=1&${PERIOD}&page=1`, PANE_START, pOwned.adapter);
    await act(async () => { await flushMicrotasks(); });
    const pRetry = pCtx.getPane().retryScope;
    const pBefore = paneCalls.length;
    act(() => { pOwned.bump(sessionA); pRetry(); });
    await act(async () => { await flushMicrotasks(); });
    expect(paneCalls.length).toBe(pBefore);
  });

  it('P16: clears stored refused-basis notice on departure, equal-URL pop, session change, and same-session revision, keeping exact object on same-visit edit', async () => {
    const ctx = mountMain(START);
    await act(async () => { await flushMicrotasks(); });
    const seedNotice = async () => {
      act(() => { ctx.getHost().setPage({ step: 'a', basis: 'raw' }); });
      await act(async () => { await flushMicrotasks(); });
      expect(ctx.getDrill().rejectedBasis).toEqual(EXACT_BASIS_NOTICE);
    };

    await seedNotice();
    act(() => { ctx.getHost().setPage({ page: '2' }); });
    await act(async () => { await flushMicrotasks(); });
    expect(ctx.getDrill().rejectedBasis).toBeNull(); // URL changed

    await seedNotice();
    act(() => { popTo(START); });
    await act(async () => { await flushMicrotasks(); });
    expect(ctx.getDrill().rejectedBasis).toBeNull();

    await seedNotice();
    act(() => { ctx.getHost().navigate(MENU_B); });
    await act(async () => { await flushMicrotasks(); });
    expect(ctx.getDrill().rejectedBasis).toBeNull();

    act(() => { ctx.getHost().navigate(START); });
    await act(async () => { await flushMicrotasks(); });
    await seedNotice();
    act(() => { ctx.owned.bump(sessionA); });
    await act(async () => { await flushMicrotasks(); });
    expect(ctx.getDrill().rejectedBasis).toBeNull();

    await seedNotice();
    ctx.replaceAdapter(makeAdapter(sessionB).adapter);
    await act(async () => { await flushMicrotasks(); });
    expect(ctx.getDrill().rejectedBasis).toBeNull();
  });
});

describe('P3: parked return filters run only in onWritten', () => {
  it.each(['revision-same-session', 'session-change', 'precommit-acceptance'] as const)('R3-6 (P3): retired navigate (%s) leaves parked return filters byte-identical', async boundary => {
    const adapterWrites: string[] = [];
    const usageTrail: string[] = [];
    const owned = makeAdapter(sessionA, { writes: adapterWrites, usageTrail });
    let host!: HostPlatform;
    function Probe() { host = useHostPlatform(); return null; }
    const tree = (adapter: PlatformAdapter) => (
      <I18nProvider><PlatformProvider adapter={adapter} registry={registry}><Probe /></PlatformProvider></I18nProvider>
    );
    window.history.replaceState(null, '', '/mars/items?v=1&q=x');
    const ui = render(tree(owned.adapter));
    await act(async () => { await flushMicrotasks(); });
    act(() => { host.setPage({ filter: ['old'] }); });
    const oldNavigate = host.navigate;
    const detailUrl = host.linkTo('detail', { returnTo: true });

    if (boundary === 'precommit-acceptance') {
      const before = captureWorldSnapshot({ adapterWrites, usageTrail, paneEvents: [] });
      let moved = true;
      act(() => { owned.bump(sessionA); moved = oldNavigate(detailUrl); });
      const after = captureWorldSnapshot({ adapterWrites, usageTrail, paneEvents: [] });
      expect(moved).toBe(false);
      expectSameWorld(after, before);
      return;
    }

    if (boundary === 'session-change') ui.rerender(tree(makeAdapter(sessionB, { writes: adapterWrites, usageTrail }).adapter));
    else act(() => { owned.bump(sessionA); });
    await act(async () => { await flushMicrotasks(); });

    act(() => { host.setPage({ filter: ['new'] }); });
    act(() => { expect(host.navigate(detailUrl)).toBe(true); });
    const before = captureWorldSnapshot({ adapterWrites, usageTrail, paneEvents: [] });
    let moved = true;
    act(() => { moved = oldNavigate(detailUrl); });
    const after = captureWorldSnapshot({ adapterWrites, usageTrail, paneEvents: [] });
    expect(moved).toBe(false);
    expectSameWorld(after, before);

    act(() => { host.navigate(host.returnTarget()); });
    expect(host.pageParams('filter')).toEqual(['new']);
  });

  it('R3-6b (P3): leave-guarded navigate parks return filters only when proceeded, not when cancelled', async () => {
    const kernelIndex = await import('../../index');
    let host!: HostPlatform;
    let leave!: ReturnType<typeof useLeaveRequest>;
    function GuardHost({ isDirty }: { isDirty: boolean }) {
      host = useHostPlatform();
      leave = useLeaveRequest();
      kernelIndex.useUnsavedGuard(isDirty);
      return null;
    }
    const owned = makeAdapter(sessionA);
    const tree = (isDirty: boolean) => (
      <I18nProvider><PlatformProvider adapter={owned.adapter} registry={registry}><GuardHost isDirty={isDirty} /></PlatformProvider></I18nProvider>
    );
    window.history.replaceState(null, '', '/mars/items?v=1&q=x');
    const ui = render(tree(false));
    await act(async () => { await flushMicrotasks(); });

    act(() => { host.setPage({ filter: ['old'] }); });
    const detailUrl = host.linkTo('detail', { returnTo: true });
    act(() => { expect(host.navigate(detailUrl)).toBe(true); });
    act(() => { expect(host.navigate(host.returnTarget())).toBe(true); });
    expect(host.pageParams('filter')).toEqual(['old']);
    const slotWithOld = dumpStorage(window.sessionStorage);

    act(() => { host.setPage({ filter: ['new'] }); });
    ui.rerender(tree(true));
    await act(async () => { await flushMicrotasks(); });

    act(() => { expect(host.navigate(detailUrl)).toBe(false); });
    act(() => { leave!.cancel(); });
    expect(dumpStorage(window.sessionStorage)).toBe(slotWithOld);

    act(() => { expect(host.navigate(detailUrl)).toBe(false); });
    act(() => { leave!.confirm(); });
    expect(currentUrl()).toContain('/mars/detail');
    ui.rerender(tree(false));
    await act(async () => { await flushMicrotasks(); });
    act(() => { expect(host.navigate(host.returnTarget())).toBe(true); });
    expect(host.pageParams('filter')).toEqual(['new']);
  });
});
