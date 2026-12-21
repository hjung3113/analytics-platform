import { act, cleanup, render } from '@testing-library/react';
import { House } from 'lucide-react';
import { Activity, useContext, useLayoutEffect, useState, type ReactNode } from 'react';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { groupId, spaceId, type MenuView, type PlatformAdapter, type Session } from '@ap/contracts';
import { useDrill } from '../../context/drill';
import { I18nProvider } from '../../i18n';
import { LentPanel, registerLentPanel, type LentPanelProps } from '../../registry/LentPanel';
import { createRegistry } from '../../registry/registry';
import { SavedViewPreview } from '../../saved-view/SavedViewPreview';
import { noContext, testAdapter, testMenu, testSavedView, testScreen, testSession, testSpace } from '../../testing';
import { LentPanelOutputsContext, type LentPanelOutputs } from '../contexts';
import { useLeaveRequest } from '../hooks';
import { PaneScreenProvider, PlatformProvider, useHostPlatform, type HostPlatform, type PaneScreen } from '../platform';
import { assertTableComplete, captureWorldSnapshot, createCellRecorder, expectSameWorld, parseVisitTable, VISIT_TABLE_FILE, type Boundary, type Guard } from './visit-table';

const kernelCells = createCellRecorder('kernel');
const recordWriter = (thing: 'main-writer' | 'draft-setter' | 'pane-writer' | 'pane-switchSpace' | 'preview-switchSpace' | 'lent-output', boundary: Boundary | undefined, ran: boolean, guard: Guard | readonly Guard[], observable: 'url' | 'pane-url') => {
  if (!boundary) return;
  kernelCells.record(thing, boundary, { expect: ran ? 'runs' : 'refused', guard, observable });
};
const COL_TO_BOUNDARY: Partial<Record<Column, Boundary>> = {
  a: 'departure-sync',
  c: 'departure-committed',
  d: 'session-change',
  e: 'revision-same-session',
  f: 'leave-and-return',
  g: 'pop-away-and-back',
  i: 'same-visit-edit',
  j: 'control',
};

const __dirname = dirname(fileURLToPath(import.meta.url));
const BASE_FILE = resolve(__dirname, 'visit-table.base.json');
const RECORD_TARGET = process.env.RECORD_VISIT_BASE;
const RECORDING = Boolean(RECORD_TARGET);
const BASE_SHA = 'a0ad0597d16a0b7e4a887b5c946e718472376c13';

type BaseOutcome = Record<string, unknown>;
type BaseRecording = { baseSha: string; kernel: Record<string, BaseOutcome>; shell?: Record<string, BaseOutcome> };

const recorded: Record<string, BaseOutcome> = {};
const loadedBase: BaseRecording | null = (() => {
  if (RECORDING) return null;
  try {
    return JSON.parse(readFileSync(BASE_FILE, 'utf8')) as BaseRecording;
  } catch {
    return null;
  }
})();

function checkOrRecordBase(key: string, actual: BaseOutcome) {
  if (RECORDING) {
    recorded[key] = actual;
    return;
  }
  if (!loadedBase) {
    throw new Error(`Missing ${BASE_FILE}; record origin/main outcomes first`);
  }
  expect(loadedBase.kernel[key], `Missing base recording for ${key}`).toBeDefined();
  expect(actual).toEqual(loadedBase.kernel[key]);
}

afterAll(() => {
  if (!RECORDING || !RECORD_TARGET) return;
  let existing: BaseRecording = { baseSha: BASE_SHA, kernel: {} };
  try {
    existing = JSON.parse(readFileSync(RECORD_TARGET, 'utf8')) as BaseRecording;
  } catch {
    // new file
  }
  writeFileSync(RECORD_TARGET, JSON.stringify({ ...existing, baseSha: BASE_SHA, kernel: recorded }, null, 2) + '\n', 'utf8');
});

afterEach(() => {
  cleanup();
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

const currentUrl = () => window.location.pathname + window.location.search;
const paneUrlOf = (p: PaneScreen) => `/${p.menuId}${p.query}`;

function makeAdapter(initialSession: Session = sessionA, onValidate?: (scopeId: string) => void, writes?: string[]) {
  let current = initialSession;
  const listeners = new Set<() => void>();
  const adapter: PlatformAdapter = testAdapter({
    session: () => current,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    async validateScope(scopeId) {
      onValidate?.(scopeId);
      return { status: 'valid', grantedRooms: [] };
    },
    async recordUsage(events) {
      for (const e of events) writes?.push(`usage:${e.name}:${e.menuId}`);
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

function makeErrorAdapter(onValidate: (scopeId: string) => void) {
  let current = sessionA;
  const listeners = new Set<() => void>();
  const adapter: PlatformAdapter = testAdapter({
    session: () => current,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    async validateScope(scopeId) {
      onValidate(scopeId);
      throw new Error('synthetic scope validation error');
    },
  });
  return {
    adapter,
    bump(next: Session = sessionB) {
      current = next;
      for (const listener of listeners) listener();
    },
  };
}

type Column = 'a' | 'b' | 'c' | 'd' | 'e' | 'f' | 'g' | 'h' | 'i' | 'j';
type MainWriter = 'navigate' | 'setPage' | 'setGlobal' | 'resetContext' | 'setDetailExpanded' | 'switchSpace';
type DraftWriter = 'setDraftPage' | 'setDraftGlobal';
type PaneWriter = 'navigate' | 'setPage' | 'setGlobal' | 'resetContext' | 'setDetailExpanded';

function invokeMainWriter(host: Pick<HostPlatform, MainWriter>, writer: MainWriter): boolean | void {
  switch (writer) {
    case 'navigate': return host.navigate(MENU_TARGET);
    case 'setPage': host.setPage({ page: '9' }); return;
    case 'setGlobal': host.setGlobal({ roomNames: ['PHOTO'] }); return;
    case 'resetContext': host.resetContext(); return;
    case 'setDetailExpanded': host.setDetailExpanded(true); return;
    case 'switchSpace': host.switchSpace(beta.id); return;
  }
}

function invokeDraftWriter(draft: Pick<HostPlatform['queryDraft'], DraftWriter>, writer: DraftWriter) {
  switch (writer) {
    case 'setDraftPage': draft.setDraftPage({ page: '9' }); return;
    case 'setDraftGlobal': draft.setDraftGlobal({ roomNames: ['PHOTO'] }); return;
  }
}

function invokePaneWriter(host: Pick<HostPlatform, PaneWriter>, writer: PaneWriter): boolean | void {
  switch (writer) {
    case 'navigate': return host.navigate('/mars/menu-d?v=1&scopeId=scope-a');
    case 'setPage': host.setPage({ page: '9' }); return;
    case 'setGlobal': host.setGlobal({ roomNames: ['PHOTO'] }); return;
    case 'resetContext': host.resetContext(); return;
    case 'setDetailExpanded': host.setDetailExpanded(true); return;
  }
}

function popTo(url: string) {
  window.history.replaceState(null, '', url);
  window.dispatchEvent(new PopStateEvent('popstate'));
}

async function flushMicrotasks() {
  await Promise.resolve();
  await Promise.resolve();
}

const ALL_COLS: Column[] = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'];
const PANE_COLS: Column[] = ['a', 'b', 'c', 'd', 'e', 'f', 'h', 'i', 'j'];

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
    ui,
    owned,
    getHost: () => host,
    getDrill: () => drill,
    replaceAdapter: (next: PlatformAdapter) => ui.rerender(tree(next)),
  };
}

async function performMainMove(ctx: ReturnType<typeof mountMain>, col: Column, retained: Pick<HostPlatform, 'navigate' | 'setGlobal'>, runBeforeCommit?: () => void) {
  switch (col) {
    case 'a':
      act(() => {
        retained.navigate(MENU_B);
        runBeforeCommit?.();
      });
      return;
    case 'b':
      act(() => {
        retained.setGlobal({ scopeId: 'scope-b' });
        runBeforeCommit?.();
      });
      return;
    case 'c':
      act(() => { retained.navigate(MENU_B); });
      await act(async () => {
        await flushMicrotasks();
        runBeforeCommit?.();
      });
      return;
    case 'd': {
      const next = makeAdapter(sessionB).adapter;
      ctx.replaceAdapter(next);
      act(() => { runBeforeCommit?.(); });
      return;
    }
    case 'e':
      act(() => { ctx.owned.bump(testSession(['platform:view'], { user: { id: 'u1' }, scopes: sessionA.scopes })); });
      await act(async () => {
        await flushMicrotasks();
        runBeforeCommit?.();
      });
      return;
    case 'f':
      act(() => { retained.navigate(MENU_B); });
      act(() => { ctx.getHost().navigate(START); });
      await act(async () => {
        await flushMicrotasks();
        runBeforeCommit?.();
      });
      return;
    case 'g':
      act(() => { popTo(MENU_B); });
      act(() => { popTo(START); });
      await act(async () => {
        await flushMicrotasks();
        runBeforeCommit?.();
      });
      return;
    case 'h':
      act(() => { retained.setGlobal({ scopeId: 'scope-b' }); });
      act(() => { ctx.getHost().setGlobal({ scopeId: 'scope-a' }); });
      await act(async () => {
        await flushMicrotasks();
        runBeforeCommit?.();
      });
      return;
    case 'i':
      act(() => { ctx.getHost().setPage({ page: '2' }); });
      await act(async () => {
        await flushMicrotasks();
        runBeforeCommit?.();
      });
      return;
    case 'j':
      // Capture started at START_NO_PREFIX; wait for canonicalization redirect + default period materialization.
      await act(async () => {
        await flushMicrotasks();
        runBeforeCommit?.();
      });
      return;
  }
}

describe('visit table — main writers', () => {
  const writers: MainWriter[] = ['navigate', 'setPage', 'setGlobal', 'resetContext', 'setDetailExpanded', 'switchSpace'];
  const cases = writers.flatMap(writer => ALL_COLS.map(col => ({ writer, col })));

  it.each(cases)('main/$writer/$col', async ({ writer, col }) => {
    const startUrl = col === 'j' ? START_NO_PREFIX : START;
    const ctx = mountMain(startUrl);
    await act(async () => { await flushMicrotasks(); });
    const captured = ctx.getHost();
    const retained = {
      navigate: captured.navigate,
      setPage: captured.setPage,
      setGlobal: captured.setGlobal,
      resetContext: captured.resetContext,
      setDetailExpanded: captured.setDetailExpanded,
      switchSpace: captured.switchSpace,
    };
    const urlBeforeCall = col === 'd' || col === 'e' ? currentUrl() : '';
    let result: boolean | void = undefined;
    await performMainMove(ctx, col, retained, () => {
      result = invokeMainWriter(retained, writer);
    });
    const actual: BaseOutcome = {
      url: currentUrl(),
      ...(writer === 'navigate' ? { moved: result } : {}),
    };
    if (col === 'd' || col === 'e') {
      if (!RECORDING) {
        expect(currentUrl()).toBe(urlBeforeCall);
        if (writer === 'navigate') expect(result).toBe(false);
      }
    } else {
      checkOrRecordBase(`main/${writer}/${col}`, actual);
    }
    const boundary = COL_TO_BOUNDARY[col];
    const refusedCol = col === 'd' || col === 'e';
    recordWriter('main-writer', boundary, !refusedCol && (writer === 'navigate' ? (result as boolean | undefined) !== false : currentUrl() !== urlBeforeCall), refusedCol ? 'K8-generation-gate' : 'base-parity', 'url');
  });
});

describe('visit table — draft live setters', () => {
  const writers: DraftWriter[] = ['setDraftPage', 'setDraftGlobal'];
  const cases = writers.flatMap(writer => ALL_COLS.map(col => ({ writer, col })));

  it.each(cases)('draft/$writer/$col', async ({ writer, col }) => {
    const startUrl = col === 'j' ? START_NO_PREFIX : START;
    const ctx = mountMain(startUrl);
    await act(async () => { await flushMicrotasks(); });
    const captured = ctx.getHost();
    const retainedNav = { navigate: captured.navigate, setGlobal: captured.setGlobal };
    const retainedDraft = {
      setDraftPage: captured.queryDraft.setDraftPage,
      setDraftGlobal: captured.queryDraft.setDraftGlobal,
    };
    const urlBeforeCall = col === 'd' || col === 'e' ? currentUrl() : '';
    await performMainMove(ctx, col, retainedNav, () => {
      invokeDraftWriter(retainedDraft, writer);
    });
    if (col === 'd' || col === 'e') {
      if (!RECORDING) expect(currentUrl()).toBe(urlBeforeCall);
    } else {
      checkOrRecordBase(`draft/${writer}/${col}`, { url: currentUrl() });
    }
    const boundary = COL_TO_BOUNDARY[col];
    const refusedCol = col === 'd' || col === 'e';
    recordWriter('draft-setter', boundary, !refusedCol, refusedCol ? 'K8-generation-gate' : 'base-parity', 'url');
  });
});

function mountPane(initialMain = START, initialPane: PaneScreen = PANE_START, firstAdapter?: PlatformAdapter) {
  window.history.replaceState(null, '', initialMain);
  const owned = firstAdapter ? { adapter: firstAdapter, bump: () => {} } : makeAdapter();
  let mainHost!: HostPlatform;
  let paneHost!: HostPlatform;
  let setPaneExternal!: (next: PaneScreen) => void;
  const leaves: string[] = [];
  function MainProbe() {
    mainHost = useHostPlatform();
    return null;
  }
  function PaneProbe() {
    paneHost = useHostPlatform();
    return null;
  }
  function PaneHolder() {
    const [pane, setPane] = useState<PaneScreen>(initialPane);
    useLayoutEffect(() => { setPaneExternal = setPane; }, []);
    return (
      <PaneScreenProvider paneId="pane-1" screen={pane} onChange={next => setPane(next)} onLeave={href => leaves.push(href)}>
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
    ui,
    owned,
    leaves,
    getMain: () => mainHost,
    getPane: () => paneHost,
    setPane: (next: PaneScreen) => setPaneExternal(next),
    replaceAdapter: (next: PlatformAdapter) => ui.rerender(tree(next)),
  };
}

describe('visit table — five pane writers (pane moves)', () => {
  const writers: PaneWriter[] = ['navigate', 'setPage', 'setGlobal', 'resetContext', 'setDetailExpanded'];
  const cases = writers.flatMap(writer => PANE_COLS.map(col => ({ writer, col })));

  it.each(cases)('pane/$writer/$col', async ({ writer, col }) => {
    const initialPane: PaneScreen = col === 'j' ? { menuId: 'menu-a', params: {}, query: '?v=1&scopeId=scope-a&page=1' } : PANE_START;
    const ctx = mountPane(START, initialPane);
    await act(async () => { await flushMicrotasks(); });
    const captured = ctx.getPane();
    const retained = {
      navigate: captured.navigate,
      setPage: captured.setPage,
      setGlobal: captured.setGlobal,
      resetContext: captured.resetContext,
      setDetailExpanded: captured.setDetailExpanded,
    };
    const paneBefore = paneUrlOf({ menuId: ctx.getPane().route?.menu.id ?? '', params: {}, query: ctx.getPane().url.includes('?') ? ctx.getPane().url.slice(ctx.getPane().url.indexOf('?')) : '' });
    const leavesBefore = ctx.leaves.length;
    let result: boolean | void = undefined;
    const run = () => { result = invokePaneWriter(retained, writer); };
    switch (col) {
      case 'a':
        act(() => {
          retained.navigate(`/mars/menu-b?v=1&scopeId=scope-a&${PERIOD}`);
          run();
        });
        break;
      case 'b':
        act(() => {
          retained.setGlobal({ scopeId: 'scope-b' });
          run();
        });
        break;
      case 'c':
        act(() => { ctx.setPane(PANE_B); });
        await act(async () => { await flushMicrotasks(); run(); });
        break;
      case 'd':
        ctx.replaceAdapter(makeAdapter(sessionB).adapter);
        act(run);
        break;
      case 'e':
        act(() => { ctx.owned.bump(testSession(['platform:view'], { user: { id: 'u1' }, scopes: sessionA.scopes })); });
        await act(async () => { await flushMicrotasks(); run(); });
        break;
      case 'f':
        act(() => { ctx.setPane(PANE_B); });
        act(() => { ctx.setPane(PANE_START); });
        await act(async () => { await flushMicrotasks(); run(); });
        break;
      case 'h':
        act(() => { ctx.setPane(PANE_SCOPE_B); });
        act(() => { ctx.setPane(PANE_START); });
        await act(async () => { await flushMicrotasks(); run(); });
        break;
      case 'i':
        act(() => { ctx.setPane(PANE_PAGE_2); });
        await act(async () => { await flushMicrotasks(); run(); });
        break;
      case 'j':
        await act(async () => { await flushMicrotasks(); run(); });
        break;
    }
    const paneNow = ctx.getPane().url;
    if (col === 'd' || col === 'e') {
      if (!RECORDING) {
        expect(paneNow).toBe(`/mars${paneBefore}`);
        expect(ctx.leaves.length).toBe(leavesBefore);
        if (writer === 'navigate') expect(result).toBe(false);
      }
    } else {
      const actual: BaseOutcome = {
        mainUrl: currentUrl(),
        paneUrl: paneNow,
        leaves: ctx.leaves.slice(leavesBefore),
        ...(writer === 'navigate' ? { moved: result } : {}),
      };
      checkOrRecordBase(`pane/${writer}/${col}`, actual);
    }
    const boundary = COL_TO_BOUNDARY[col];
    if (boundary && boundary !== 'pop-away-and-back') {
      const refusedCol = col === 'd' || col === 'e';
      recordWriter('pane-writer', boundary, !refusedCol, refusedCol ? 'K8-generation-gate' : 'base-parity', 'pane-url');
    }
  });
});

describe('visit table — pane switchSpace (main moves)', () => {
  const targets = [
    { name: 'origin-mars', target: mars.id },
    { name: 'third-gamma', target: gamma.id },
  ] as const;
  const cases = targets.flatMap(({ name, target }) => ALL_COLS.map(col => ({ name, target, col })));

  it.each(cases)('pane-switchSpace/$name/$col', async ({ name, target, col }) => {
    const startUrl = col === 'j' ? START_NO_PREFIX : START;
    const ctx = mountPane(startUrl, PANE_START);
    await act(async () => { await flushMicrotasks(); });
    const retainedSwitch = ctx.getPane().switchSpace;
    const retainedMain = { navigate: ctx.getMain().navigate, setGlobal: ctx.getMain().setGlobal };
    const urlBeforeCall = col === 'd' || col === 'e' ? currentUrl() : '';
    const moveAndCall = async () => {
      switch (col) {
        case 'a': act(() => { retainedMain.navigate(MENU_B); retainedSwitch(target); }); return;
        case 'b': act(() => { retainedMain.setGlobal({ scopeId: 'scope-b' }); retainedSwitch(target); }); return;
        case 'c': act(() => { retainedMain.navigate(MENU_B); }); await act(async () => { await flushMicrotasks(); retainedSwitch(target); }); return;
        case 'd': ctx.replaceAdapter(makeAdapter(sessionB).adapter); act(() => { retainedSwitch(target); }); return;
        case 'e': act(() => { ctx.owned.bump(testSession(['platform:view'], { user: { id: 'u1' }, scopes: sessionA.scopes })); }); await act(async () => { await flushMicrotasks(); retainedSwitch(target); }); return;
        case 'f': act(() => { retainedMain.navigate(MENU_B); }); act(() => { ctx.getMain().navigate(START); }); await act(async () => { await flushMicrotasks(); retainedSwitch(target); }); return;
        case 'g': act(() => { popTo(MENU_B); }); act(() => { popTo(START); }); await act(async () => { await flushMicrotasks(); retainedSwitch(target); }); return;
        case 'h': act(() => { retainedMain.setGlobal({ scopeId: 'scope-b' }); }); act(() => { ctx.getMain().setGlobal({ scopeId: 'scope-a' }); }); await act(async () => { await flushMicrotasks(); retainedSwitch(target); }); return;
        case 'i': act(() => { ctx.getMain().setPage({ page: '2' }); }); await act(async () => { await flushMicrotasks(); retainedSwitch(target); }); return;
        case 'j': await act(async () => { await flushMicrotasks(); retainedSwitch(target); }); return;
      }
    };
    await moveAndCall();
    if (col === 'd' || col === 'e') {
      if (!RECORDING) expect(currentUrl()).toBe(urlBeforeCall);
    } else {
      checkOrRecordBase(`pane-switchSpace/${name}/${col}`, { url: currentUrl() });
    }
    const boundary = COL_TO_BOUNDARY[col];
    const refusedCol = col === 'd' || col === 'e';
    recordWriter('pane-switchSpace', boundary, !refusedCol, refusedCol ? 'K8-generation-gate' : 'base-parity', 'url');
  });

  it('round 2 Major 1: pane switchSpace captured on Mars after main moves to Beta', async () => {
    const ctx = mountPane(START, PANE_START);
    await act(async () => { await flushMicrotasks(); });
    const retainedMars = ctx.getPane().switchSpace;
    const betaScopeB = `/beta/menu-c?v=1&scopeId=scope-b&${PERIOD}`;
    act(() => { ctx.getMain().navigate(betaScopeB); });
    const onBeta = currentUrl();
    expect(onBeta).toContain('/beta/menu-c');
    expect(onBeta).toContain('scopeId=scope-b');
    await act(async () => {
      await flushMicrotasks();
      retainedMars(mars.id);
    });
    expect(currentUrl()).toBe(onBeta);

    await act(async () => {
      await flushMicrotasks();
      retainedMars(gamma.id);
    });
    expect(currentUrl()).toContain('/gamma/menu-d');
    expect(currentUrl()).toContain('scopeId=scope-a');
  });
});

describe('visit table — preview switchSpace and lent output setPage', () => {
  const previewView = testSavedView({ id: 'pv-1', name: 'PV', kind: 'menu-view', menuId: 'menu-a', menuSchemaVersion: 1, context: {}, page: [], chartOptions: {}, layout: null }) as MenuView;

  it.each(['c', 'd', 'g'] as const)('preview-switchSpace/%s', async col => {
    window.history.replaceState(null, '', START);
    const owned = makeAdapter();
    let mainHost!: HostPlatform;
    let previewHost!: HostPlatform;
    function MainProbe() { mainHost = useHostPlatform(); return null; }
    function PreviewProbe() { previewHost = useHostPlatform(); return null; }
    const tree = (adapter: PlatformAdapter) => (
      <I18nProvider>
        <PlatformProvider adapter={adapter} registry={registry}>
          <MainProbe />
          <SavedViewPreview view={previewView} href={START}><PreviewProbe /></SavedViewPreview>
        </PlatformProvider>
      </I18nProvider>
    );
    const ui = render(tree(owned.adapter));
    await act(async () => { await flushMicrotasks(); });
    const retainedSwitch = previewHost.switchSpace;
    if (col === 'c') {
      act(() => { mainHost.navigate(MENU_B); });
      await act(async () => { await flushMicrotasks(); retainedSwitch(gamma.id); });
      checkOrRecordBase(`preview-switchSpace/${col}`, { url: currentUrl() });
    } else if (col === 'g') {
      act(() => { popTo(MENU_B); });
      act(() => { popTo(START); });
      await act(async () => { await flushMicrotasks(); retainedSwitch(gamma.id); });
      checkOrRecordBase(`preview-switchSpace/${col}`, { url: currentUrl() });
    } else {
      ui.rerender(tree(makeAdapter(sessionB).adapter));
      const before = currentUrl();
      act(() => { retainedSwitch(gamma.id); });
      if (!RECORDING) expect(currentUrl()).toBe(before);
    }
    const boundary = COL_TO_BOUNDARY[col];
    const refusedCol = col === 'd';
    recordWriter('preview-switchSpace', boundary, !refusedCol, refusedCol ? 'K8-generation-gate' : 'base-parity', 'url');
  });

  it.each(['c', 'd', 'e', 'g'] as const)('lent-output-setPage/%s', async col => {
    let capturedOutputs: LentPanelOutputs | null = null;
    function LentBody(_props: LentPanelProps) {
      const outputs = useContext(LentPanelOutputsContext);
      useLayoutEffect(() => { capturedOutputs = outputs; }, [outputs]);
      return null;
    }
    registerLentPanel(LENT_SOURCE, LentBody);
    window.history.replaceState(null, '', START);
    const owned = makeAdapter(sessionA);
    let mainHost!: HostPlatform;
    function MainProbe() {
      mainHost = useHostPlatform();
      return <LentPanel source={LENT_SOURCE} values={{ synthetic: 'v1' }} />;
    }
    const tree = (adapter: PlatformAdapter) => (
      <I18nProvider>
        <PlatformProvider adapter={adapter} registry={registry}><MainProbe /></PlatformProvider>
      </I18nProvider>
    );
    const ui = render(tree(owned.adapter));
    await act(async () => { await flushMicrotasks(); });
    const retainedSetPage = capturedOutputs!.receiver.setPage;
    if (col === 'c') {
      act(() => { mainHost.navigate(MENU_B); });
      await act(async () => { await flushMicrotasks(); retainedSetPage({ out: 'from-lent' }); });
      checkOrRecordBase(`lent-output-setPage/${col}`, { url: currentUrl() });
    } else if (col === 'g') {
      act(() => { popTo(MENU_B); });
      act(() => { popTo(START); });
      await act(async () => { await flushMicrotasks(); retainedSetPage({ out: 'from-lent' }); });
      checkOrRecordBase(`lent-output-setPage/${col}`, { url: currentUrl() });
    } else if (col === 'e') {
      const before = currentUrl();
      // Same exact sessionA object -> same-session revision notice.
      act(() => { owned.bump(sessionA); });
      await act(async () => { await flushMicrotasks(); retainedSetPage({ out: 'from-lent' }); });
      if (!RECORDING) expect(currentUrl()).toBe(before);
    } else {
      ui.rerender(tree(makeAdapter(sessionB).adapter));
      const before = currentUrl();
      act(() => { retainedSetPage({ out: 'from-lent' }); });
      if (!RECORDING) expect(currentUrl()).toBe(before);
    }
    const boundary = COL_TO_BOUNDARY[col];
    const refusedCol = col === 'd' || col === 'e';
    recordWriter('lent-output', boundary, !refusedCol, refusedCol ? ['lent-alive', 'K8-generation-gate'] : 'base-parity', 'url');
  });
});

describe.skipIf(RECORDING)('visit table — retryScope (main & pane)', () => {
  it.each(ALL_COLS)('retryScope/main/%s', async col => {
    const boundary = COL_TO_BOUNDARY[col];
    const calls: string[] = [];
    const owned = makeErrorAdapter(scopeId => calls.push(scopeId));
    const ctx = mountMain(col === 'j' ? START_NO_PREFIX : START, owned.adapter);
    await act(async () => { await flushMicrotasks(); });
    const captured = ctx.getHost();
    const retainedRetry = captured.retryScope;
    const retainedNav = { navigate: captured.navigate, setGlobal: captured.setGlobal };
    let countBefore = 0;
    let verdictBefore = '';
    const snapBefore = () => {
      countBefore = calls.length;
      verdictBefore = ctx.getHost().scope.status;
    };
    const recordRetry = (ran: boolean) => {
      if (boundary) kernelCells.record('retryScope', boundary, { expect: ran ? 'runs' : 'refused', guard: 'M3-post', observable: 'scope-validate' });
    };
    switch (col) {
      case 'a':
        act(() => {
          retainedNav.navigate(MENU_B);
          snapBefore();
          retainedRetry();
        });
        await act(async () => { await flushMicrotasks(); });
        expect(calls.length).toBe(countBefore);
        recordRetry(false);
        return;
      case 'b': {
        const beforeVisit = captured.visit;
        act(() => {
          retainedNav.setGlobal({ scopeId: 'scope-b' });
          expect(beforeVisit.isCurrent()).toBe(false);
          snapBefore();
          retainedRetry();
        });
        await act(async () => { await flushMicrotasks(); });
        expect(calls.slice(countBefore)).toEqual(['scope-b']); // only scope-b's mandatory check
        // Calling again once scope-b has settled must not retry scope-b either.
        const settledCount = calls.length;
        act(() => { retainedRetry(); });
        await act(async () => { await flushMicrotasks(); });
        expect(calls.length).toBe(settledCount);
        recordRetry(false);
        return;
      }
      case 'c':
        act(() => { retainedNav.navigate(MENU_B); });
        await act(async () => { await flushMicrotasks(); });
        snapBefore();
        act(() => { retainedRetry(); });
        await act(async () => { await flushMicrotasks(); });
        expect(calls.length).toBe(countBefore);
        expect(ctx.getHost().scope.status).toBe(verdictBefore);
        recordRetry(calls.length > countBefore);
        return;
      case 'd': {
        const nextOwned = makeErrorAdapter(scopeId => calls.push(scopeId));
        ctx.replaceAdapter(nextOwned.adapter);
        await act(async () => { await flushMicrotasks(); });
        snapBefore();
        act(() => { retainedRetry(); });
        await act(async () => { await flushMicrotasks(); });
        expect(calls.length).toBe(countBefore);
        expect(ctx.getHost().scope.status).toBe(verdictBefore);
        recordRetry(calls.length > countBefore);
        return;
      }
      case 'e':
        act(() => { owned.bump(testSession(['platform:view'], { user: { id: 'u1' }, scopes: sessionA.scopes })); });
        await act(async () => { await flushMicrotasks(); });
        snapBefore();
        act(() => { retainedRetry(); });
        await act(async () => { await flushMicrotasks(); });
        expect(calls.length).toBe(countBefore);
        expect(ctx.getHost().scope.status).toBe(verdictBefore);
        recordRetry(calls.length > countBefore);
        return;
      case 'f':
        act(() => { retainedNav.navigate(MENU_B); });
        act(() => { ctx.getHost().navigate(START); });
        await act(async () => { await flushMicrotasks(); });
        snapBefore();
        act(() => { retainedRetry(); });
        await act(async () => { await flushMicrotasks(); });
        expect(calls.length).toBe(countBefore);
        expect(ctx.getHost().scope.status).toBe(verdictBefore);
        recordRetry(calls.length > countBefore);
        return;
      case 'g':
        act(() => { popTo(MENU_B); });
        act(() => { popTo(START); });
        await act(async () => { await flushMicrotasks(); });
        snapBefore();
        act(() => { retainedRetry(); });
        await act(async () => { await flushMicrotasks(); });
        expect(calls.length).toBe(countBefore);
        expect(ctx.getHost().scope.status).toBe(verdictBefore);
        recordRetry(calls.length > countBefore);
        return;
      case 'h':
        act(() => { retainedNav.setGlobal({ scopeId: 'scope-b' }); });
        act(() => { ctx.getHost().setGlobal({ scopeId: 'scope-a' }); });
        await act(async () => { await flushMicrotasks(); });
        snapBefore();
        act(() => { retainedRetry(); });
        await act(async () => { await flushMicrotasks(); });
        expect(calls.length).toBe(countBefore);
        expect(ctx.getHost().scope.status).toBe(verdictBefore);
        recordRetry(calls.length > countBefore);
        return;
      case 'i':
        act(() => { ctx.getHost().setPage({ page: '2' }); });
        await act(async () => { await flushMicrotasks(); });
        snapBefore();
        act(() => { retainedRetry(); });
        await act(async () => { await flushMicrotasks(); });
        expect(calls.length).toBe(countBefore + 1);
        recordRetry(calls.length === countBefore + 1);
        return;
      case 'j':
        await act(async () => { await flushMicrotasks(); });
        snapBefore();
        act(() => { retainedRetry(); });
        await act(async () => { await flushMicrotasks(); });
        expect(calls.length).toBe(countBefore + 1);
        recordRetry(calls.length === countBefore + 1);
        return;
    }
  });

  it.each(PANE_COLS)('retryScope/pane/%s', async col => {
    const calls: string[] = [];
    const owned = makeErrorAdapter(scopeId => calls.push(scopeId));
    const initialPane: PaneScreen = col === 'j' ? { menuId: 'menu-a', params: {}, query: '?v=1&scopeId=scope-a&page=1' } : PANE_START;
    const ctx = mountPane(`/mars/menu-a?v=1&${PERIOD}&page=1`, initialPane, owned.adapter);
    await act(async () => { await flushMicrotasks(); });
    const captured = ctx.getPane();
    const retainedRetry = captured.retryScope;
    let countBefore = 0;
    let verdictBefore = '';
    const snapBefore = () => {
      countBefore = calls.length;
      verdictBefore = ctx.getPane().scope.status;
    };
    switch (col) {
      case 'a':
        act(() => {
          snapBefore();
          ctx.setPane(PANE_B);
          retainedRetry();
        });
        await act(async () => { await flushMicrotasks(); });
        // Controlled pane has not rendered PANE_B yet (§1.4 asymmetry): the retry ran against the still-rendered visit.
        expect(calls.length).toBe(countBefore + 1);
        return;
      case 'b':
        act(() => {
          snapBefore();
          ctx.setPane(PANE_SCOPE_B);
          retainedRetry();
        });
        await act(async () => { await flushMicrotasks(); });
        expect(calls.slice(countBefore)).toEqual(['scope-b']);
        // Once scope-b has committed, the old retry must not trigger another check.
        const settledCount = calls.length;
        act(() => { retainedRetry(); });
        await act(async () => { await flushMicrotasks(); });
        expect(calls.length).toBe(settledCount);
        return;
      case 'c':
        act(() => { ctx.setPane(PANE_B); });
        await act(async () => { await flushMicrotasks(); });
        snapBefore();
        act(() => { retainedRetry(); });
        await act(async () => { await flushMicrotasks(); });
        expect(calls.length).toBe(countBefore);
        expect(ctx.getPane().scope.status).toBe(verdictBefore);
        return;
      case 'd': {
        const nextOwned = makeErrorAdapter(scopeId => calls.push(scopeId));
        ctx.replaceAdapter(nextOwned.adapter);
        await act(async () => { await flushMicrotasks(); });
        snapBefore();
        act(() => { retainedRetry(); });
        await act(async () => { await flushMicrotasks(); });
        expect(calls.length).toBe(countBefore);
        expect(ctx.getPane().scope.status).toBe(verdictBefore);
        return;
      }
      case 'e':
        act(() => { owned.bump(testSession(['platform:view'], { user: { id: 'u1' }, scopes: sessionA.scopes })); });
        await act(async () => { await flushMicrotasks(); });
        snapBefore();
        act(() => { retainedRetry(); });
        await act(async () => { await flushMicrotasks(); });
        expect(calls.length).toBe(countBefore);
        expect(ctx.getPane().scope.status).toBe(verdictBefore);
        return;
      case 'f':
        act(() => { ctx.setPane(PANE_B); });
        act(() => { ctx.setPane(PANE_START); });
        await act(async () => { await flushMicrotasks(); });
        snapBefore();
        act(() => { retainedRetry(); });
        await act(async () => { await flushMicrotasks(); });
        expect(calls.length).toBe(countBefore);
        expect(ctx.getPane().scope.status).toBe(verdictBefore);
        return;
      case 'h':
        act(() => { ctx.setPane(PANE_SCOPE_B); });
        act(() => { ctx.setPane(PANE_START); });
        await act(async () => { await flushMicrotasks(); });
        snapBefore();
        act(() => { retainedRetry(); });
        await act(async () => { await flushMicrotasks(); });
        expect(calls.length).toBe(countBefore);
        expect(ctx.getPane().scope.status).toBe(verdictBefore);
        return;
      case 'i':
        act(() => { ctx.setPane(PANE_PAGE_2); });
        await act(async () => { await flushMicrotasks(); });
        snapBefore();
        act(() => { retainedRetry(); });
        await act(async () => { await flushMicrotasks(); });
        expect(calls.length).toBe(countBefore + 1);
        return;
      case 'j':
        await act(async () => { await flushMicrotasks(); });
        snapBefore();
        act(() => { retainedRetry(); });
        await act(async () => { await flushMicrotasks(); });
        expect(calls.length).toBe(countBefore + 1);
        return;
    }
  });
});

describe('visit table — stored refused-basis notice', () => {
  const NOTICE_COLS: Column[] = ['c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'];

  it.each(NOTICE_COLS)('basis-notice/%s', async col => {
    const startUrl = col === 'j' ? START_NO_PREFIX : START;
    const ctx = mountMain(startUrl);
    await act(async () => { await flushMicrotasks(); });
    act(() => { ctx.getHost().setPage({ step: 'a', basis: 'raw' }); });
    await act(async () => { await flushMicrotasks(); });
    expect(ctx.getDrill().rejectedBasis).toEqual({ levelKey: 'step', addressKept: true });

    const retainedNav = { navigate: ctx.getHost().navigate, setGlobal: ctx.getHost().setGlobal };
    await performMainMove(ctx, col, retainedNav);
    const actual = { notice: ctx.getDrill().rejectedBasis };
    if (col === 'i' || col === 'j') {
      checkOrRecordBase(`basis-notice/${col}`, actual);
    } else if (!RECORDING) {
      expect(actual.notice).toBeNull();
    }
    const boundary = COL_TO_BOUNDARY[col];
    if (boundary) {
      const kept = col === 'i' || col === 'j';
      kernelCells.record('basis-notice', boundary, {
        expect: kept ? 'runs' : 'dropped',
        guard: kept ? 'base-parity' : 'K7-notice-owner',
        observable: 'drill-notice',
      });
    }
  });

  it.skipIf(RECORDING)('clears the refused-basis notice on a direct equal-URL pop without leaving to another menu', async () => {
    const ctx = mountMain(START);
    await act(async () => { await flushMicrotasks(); });
    act(() => { ctx.getHost().setPage({ step: 'a', basis: 'raw' }); });
    await act(async () => { await flushMicrotasks(); });
    expect(ctx.getDrill().rejectedBasis).toEqual({ levelKey: 'step', addressKept: true });

    act(() => { popTo(START); });
    await act(async () => { await flushMicrotasks(); });
    expect(ctx.getDrill().rejectedBasis).toBeNull();
  });
});

describe.skipIf(RECORDING)('visit table — identity, nested pane, nested preview, Activity', () => {
  it('keeps writer and visit identity across same-visit edits and mints new ones after arrivals', async () => {
    const subsPath = '../subscriptions';
    const { useHostPlatformSelector } = await import(/* @vite-ignore */ subsPath);
    window.history.replaceState(null, '', START_NO_PREFIX);
    let current!: HostPlatform;
    let visit!: HostPlatform['visit'];
    let firstVisit: HostPlatform['visit'] | null = null;
    let firstWriter: HostPlatform['setPage'] | null = null;
    function Probe() {
      current = useHostPlatform();
      visit = useHostPlatformSelector((p: HostPlatform) => p.visit);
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
    // j: canonicalization redirect + default period materialization ran from START_NO_PREFIX -> same visit/writer.
    expect(currentUrl()).toContain('/mars/menu-a');
    expect(currentUrl()).toContain('from=');
    const v0 = firstVisit!;
    const w0 = firstWriter!;
    expect(visit).toBe(v0);
    expect(current.setPage).toBe(w0);

    // i: same-visit page edit -> same visit/writer.
    act(() => { current.setPage({ page: '2' }); });
    await act(async () => { await flushMicrotasks(); });
    expect(visit).toBe(v0);
    expect(current.setPage).toBe(w0);

    // A -> B -> A by writes (f): three distinct visits
    act(() => {
      current.navigate(MENU_B);
      expect(v0.isCurrent()).toBe(false);
    });
    const vB = visit;
    const wB = current.setPage;
    expect(vB).not.toBe(v0);
    expect(wB).not.toBe(w0);
    act(() => { current.navigate(currentUrl()); });
    act(() => { current.navigate(START); });
    const vA2 = visit;
    expect(vA2).not.toBe(v0);
    expect(vA2).not.toBe(vB);
    expect(current.setPage).not.toBe(w0);

    // Back / Forward to identical URL (g): three distinct visits
    act(() => { popTo(MENU_B); });
    const vBack = visit;
    act(() => { popTo(START); });
    const vFwd = visit;
    expect(vBack).not.toBe(vA2);
    expect(vFwd).not.toBe(vA2);
    expect(vFwd).not.toBe(vBack);
    expect(current.setPage).not.toBe(w0);

    // Scope A -> B -> A (h)
    act(() => { current.setGlobal({ scopeId: 'scope-b' }); });
    const vSB = visit;
    act(() => { current.setGlobal({ scopeId: 'scope-a' }); });
    expect(vSB).not.toBe(vFwd);
    expect(visit).not.toBe(vFwd);
    expect(visit).not.toBe(vSB);

    // Adapter replacement (d)
    const beforeAdapter = visit;
    const secondOwned = makeAdapter(sessionB);
    ui.rerender(tree(secondOwned.adapter));
    expect(visit).not.toBe(beforeAdapter);

    // Revision bump (e)
    const beforeBump = visit;
    act(() => { secondOwned.bump(testSession(['platform:view'], { user: { id: 'u1' }, scopes: sessionA.scopes })); });
    await act(async () => { await flushMicrotasks(); });
    expect(visit).not.toBe(beforeBump);
  });

  it('gives a nested pane its own singular filter value instead of the outer repeated values', async () => {
    const subsPath = '../subscriptions';
    const { usePageParam, usePageParams } = await import(/* @vite-ignore */ subsPath);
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

  it('gives a SavedViewPreview nested inside a controlled pane its own screen and writers', async () => {
    const subsPath = '../subscriptions';
    const { usePageParam, usePlatformSelector } = await import(/* @vite-ignore */ subsPath);
    const pv = testSavedView({ id: 'pv-nested', name: 'PV', kind: 'menu-view', menuId: 'menu-a', menuSchemaVersion: 1, context: {}, page: [], chartOptions: {}, layout: null }) as MenuView;
    let paneState: PaneScreen = { menuId: 'menu-a', params: {}, query: `?v=1&scopeId=scope-a&${PERIOD}&page=1` };
    let previewSetPage!: HostPlatform['setPage'];
    function PreviewBody() {
      const page = usePageParam('page');
      previewSetPage = usePlatformSelector((p: Pick<HostPlatform, 'setPage'>) => p.setPage);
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
    function Probe() {
      current = useHostPlatform();
      return null;
    }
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

  it('retires retained pane writers when PaneScreenProvider is replaced by another pane id', async () => {
    let paneHost!: HostPlatform;
    function PaneProbe() {
      paneHost = useHostPlatform();
      return null;
    }
    const onChangeA = () => {};
    const onLeaveA = () => {};
    const changesB: PaneScreen[] = [];
    const leavesB: string[] = [];
    const changesA2: PaneScreen[] = [];
    const leavesA2: string[] = [];
    const owned = makeAdapter();
    const tree = (paneId: string, onChange: (next: PaneScreen) => void, onLeave: (href: string) => void) => (
      <I18nProvider>
        <PlatformProvider adapter={owned.adapter} registry={registry}>
          <PaneScreenProvider paneId={paneId} screen={PANE_START} onChange={onChange} onLeave={onLeave}>
            <PaneProbe />
          </PaneScreenProvider>
        </PlatformProvider>
      </I18nProvider>
    );
    window.history.replaceState(null, '', START);
    const ui = render(tree('pane-a', onChangeA, onLeaveA));
    await act(async () => { await flushMicrotasks(); });
    const retainedA = {
      setPage: paneHost.setPage,
      setGlobal: paneHost.setGlobal,
      resetContext: paneHost.resetContext,
      setDetailExpanded: paneHost.setDetailExpanded,
      navigate: paneHost.navigate,
    };

    ui.rerender(tree('pane-b', next => changesB.push(next), href => leavesB.push(href)));
    await act(async () => { await flushMicrotasks(); });
    act(() => {
      retainedA.setPage({ page: '9' });
      retainedA.setGlobal({ roomNames: ['PHOTO'] });
      retainedA.resetContext();
      retainedA.setDetailExpanded(true);
      retainedA.navigate(`/mars/menu-b?v=1&scopeId=scope-a&${PERIOD}`);
      retainedA.navigate('/outside');
    });
    expect(changesB).toEqual([]);
    expect(leavesB).toEqual([]);

    // Pane B's own writer still works.
    act(() => { paneHost.setPage({ page: '2' }); });
    expect(changesB.length).toBe(1);
    expect(changesB[0]?.query).toContain('page=2');

    // Returning to pane-a mints a new pane instance; A1's writers remain retired.
    ui.rerender(tree('pane-a', next => changesA2.push(next), href => leavesA2.push(href)));
    await act(async () => { await flushMicrotasks(); });
    act(() => {
      retainedA.setPage({ page: '8' });
      retainedA.navigate(`/mars/menu-b?v=1&scopeId=scope-a&${PERIOD}`);
      retainedA.navigate('/outside');
    });
    expect(changesA2).toEqual([]);
    expect(leavesA2).toEqual([]);
  });

  it('refuses a precommit retryScope after a revision-only notice with an unchanged session', async () => {
    const calls: string[] = [];
    const owned = makeAdapter(sessionA, scopeId => calls.push(scopeId));
    const ctx = mountMain(START, owned.adapter);
    await act(async () => { await flushMicrotasks(); });
    expect(ctx.getHost().scope.status).toBe('valid');
    const retainedRetry = ctx.getHost().retryScope;
    const retainedVisit = ctx.getHost().visit;
    const countBefore = calls.length;

    act(() => {
      // Same exact session object -> revision-only notice.
      owned.bump(sessionA);
      expect(retainedVisit.isCurrent()).toBe(false);
      retainedRetry();
    });
    await act(async () => { await flushMicrotasks(); });
    expect(calls.length).toBe(countBefore);
    expect(ctx.getHost().scope.status).toBe('valid');
  });

  it('refuses a precommit pane retryScope after a revision-only notice with an unchanged session', async () => {
    const calls: string[] = [];
    const owned = makeAdapter(sessionA, scopeId => calls.push(scopeId));
    const ctx = mountPane(`/mars/menu-a?v=1&${PERIOD}&page=1`, PANE_START, owned.adapter);
    await act(async () => { await flushMicrotasks(); });
    expect(ctx.getPane().scope.status).toBe('valid');
    const retainedRetry = ctx.getPane().retryScope;
    const retainedVisit = ctx.getPane().visit;
    const countBefore = calls.length;

    act(() => {
      owned.bump(sessionA);
      expect(retainedVisit.isCurrent()).toBe(false);
      retainedRetry();
    });
    await act(async () => { await flushMicrotasks(); });
    expect(calls.length).toBe(countBefore);
    expect(ctx.getPane().scope.status).toBe('valid');
  });
});

describe.skipIf(RECORDING)('DESIGN2 §6.2 directed cases (kernel)', () => {
  it('checks the shared Thing × Boundary table is complete with no todo cells and rejects malformed metadata', () => {
    assertTableComplete();
    const clone = () => structuredClone(VISIT_TABLE_FILE) as unknown as {
      things: string[]; boundaries: string[]; table: Record<string, Record<string, Record<string, unknown>>>; extra?: boolean;
    };
    const withExtraRoot = clone();
    withExtraRoot.extra = true;
    expect(() => parseVisitTable(withExtraRoot)).toThrow(/Invalid keys/);

    const withExtraCellKey = clone();
    withExtraCellKey.table['main-writer']!['control']!.extra = true;
    expect(() => parseVisitTable(withExtraCellKey)).toThrow(/Invalid keys/);

    const withMixedNa = clone();
    withMixedNa.table['main-writer']!['pane-replacement'] = {
      na: 'reason', expect: 'runs', guard: 'base-parity', fault: 'none', observable: 'url',
    };
    expect(() => parseVisitTable(withMixedNa)).toThrow(/Invalid keys/);

    const withBadFault = clone();
    withBadFault.table['main-writer']!['session-change'] = {
      expect: 'refused', guard: 'K8-generation-gate', fault: 'P2', observable: 'url',
    };
    expect(() => parseVisitTable(withBadFault)).toThrow(/does not match guard/);

    const badRecorder = createCellRecorder('kernel');
    expect(() => badRecorder.record('main-writer', 'control', {
      expect: 'refused', guard: 'base-parity', observable: 'url',
    })).toThrow();
  });

  it('R3-1: drops a pane staged Scope proposal on a same-session revision notice', async () => {
    let paneHost!: HostPlatform;
    const sent: PaneScreen[] = [];
    function PaneProbe() { paneHost = useHostPlatform(); return null; }
    const owned = makeAdapter(sessionA);
    const tree = () => (
      <I18nProvider>
        <PlatformProvider adapter={owned.adapter} registry={registry}>
          <PaneScreenProvider paneId="pane-r3-1" screen={PANE_START} onChange={next => sent.push(next)} onLeave={() => {}}>
            <PaneProbe />
          </PaneScreenProvider>
        </PlatformProvider>
      </I18nProvider>
    );
    window.history.replaceState(null, '', START);
    render(tree());
    await act(async () => { await flushMicrotasks(); });

    // Parent ignores the proposal to scope-b.
    act(() => { paneHost.setGlobal({ scopeId: 'scope-b' }); });
    expect(sent.at(-1)?.query).toContain('scopeId=scope-b');

    // Same-session revision notice bumps generation without changing paneId, url, or visit continuity.
    act(() => { owned.bump(sessionA); });
    await act(async () => { await flushMicrotasks(); });

    // Fresh writer must compose on accepted scope-a, not staged scope-b.
    act(() => { paneHost.setPage({ page: '2' }); });
    expect(sent.at(-1)?.query).toContain('scopeId=scope-a');
    expect(sent.at(-1)?.query).toContain('page=2');
    kernelCells.record('pane-buffer', 'revision-same-session', {
      expect: sent.at(-1)?.query.includes('scopeId=scope-b') ? 'runs' : 'dropped',
      guard: 'M1-entry',
      observable: 'pane-buffer',
    });
  });

  it('R3-1b: useControlledEntry drops a staged preview write base on generation change', async () => {
    const { useControlledEntry } = await import('../visit');
    type Entry = ReturnType<typeof useControlledEntry>;
    const gen1 = () => true;
    const gen2 = () => true;
    let current!: Entry;
    function PreviewEntryProbe({ gen }: { gen: () => boolean }) {
      current = useControlledEntry(gen, registry, null, START);
      return null;
    }
    const ui = render(<PreviewEntryProbe gen={gen1} />);
    const first = current;
    // Simulate SavedViewPreview staging a proposal before url updates.
    first.url = START.replace('scopeId=scope-a', 'scopeId=scope-b');
    expect(current.url).toContain('scopeId=scope-b');

    // Generation change must mint a fresh entry whose write base resets to accepted START.
    ui.rerender(<PreviewEntryProbe gen={gen2} />);
    expect(current).not.toBe(first);
    expect(current.instance).toBe(first.instance);
    expect(current.visitKey).not.toBe(first.visitKey);
    expect(current.accepted).toBe(START);
    expect(current.url).toBe(START);
    kernelCells.record('preview-address', 'revision-same-session', {
      expect: current.url === START ? 'dropped' : 'runs',
      guard: 'M1-entry',
      observable: 'preview-entry',
    });
  });

  it('R3-3: visit.isCurrentAt answers accepted address, not pane proposal, and useReadAppliedUrl is removed', async () => {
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
    const visit = paneHost.visit as { isCurrent: () => boolean; isCurrentAt?: (url: string) => boolean };
    expect(typeof visit.isCurrentAt).toBe('function');
    expect(visit.isCurrentAt!(accepted)).toBe(true);
    expect(visit.isCurrentAt!(proposal)).toBe(false);

    const hostEntry = await import('../../host');
    expect('useReadAppliedUrl' in hostEntry).toBe(false);
    kernelCells.record('isCurrentAt', 'same-visit-edit', {
      expect: visit.isCurrentAt!(proposal) ? 'runs' : 'refused',
      guard: 'M2-isCurrentAt',
      observable: 'isCurrentAt',
    });
    kernelCells.record('isCurrentAt', 'control', {
      expect: visit.isCurrentAt!(accepted) ? 'runs' : 'refused',
      guard: 'M2-isCurrentAt',
      observable: 'isCurrentAt',
    });
  });

  it('R3-5: drops a refused-basis notice dispatched while hidden by Activity', async () => {
    let host!: HostPlatform;
    let drill!: ReturnType<typeof useDrill>;
    function Probe() {
      host = useHostPlatform();
      drill = useDrill();
      return null;
    }
    const owned = makeAdapter();
    const tree = (mode: 'visible' | 'hidden') => (
      <Activity mode={mode}>
        <I18nProvider>
          <PlatformProvider adapter={owned.adapter} registry={registry}><Probe /></PlatformProvider>
        </I18nProvider>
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
    kernelCells.record('basis-notice', 'hidden', {
      expect: drill.rejectedBasis === null ? 'dropped' : 'runs',
      guard: 'M3-post',
      observable: 'drill-notice',
    });
  });

  it('retryScope × hidden: drops retryScope dispatched while hidden by Activity with world snapshot unchanged', async () => {
    const adapterWrites: string[] = [];
    const paneEvents: string[] = [];
    const owned = makeAdapter(sessionA, undefined, adapterWrites);
    let host!: HostPlatform;
    const seenOnReveal: string[] = [];
    let recording = false;
    function Probe() {
      host = useHostPlatform();
      useLayoutEffect(() => {
        if (recording) seenOnReveal.push(host.scope.status);
      });
      return null;
    }
    const tree = (mode: 'visible' | 'hidden') => (
      <Activity mode={mode}>
        <I18nProvider>
          <PlatformProvider adapter={owned.adapter} registry={registry}><Probe /></PlatformProvider>
        </I18nProvider>
      </Activity>
    );
    window.history.replaceState(null, '', START);
    const ui = render(tree('visible'));
    await act(async () => { await flushMicrotasks(); });
    expect(host.scope.status).toBe('valid');
    const retainedRetry = host.retryScope;
    const readObservers = () => ({
      adapterWrites: [...adapterWrites],
      paneEvents: [...paneEvents],
      usageTrail: host.scope.status,
      notice: null,
    });

    await act(async () => { ui.rerender(tree('hidden')); });
    const beforeWorld = captureWorldSnapshot(readObservers());
    act(() => { retainedRetry(); });
    const afterWorld = captureWorldSnapshot(readObservers());
    // Compare right after the hidden retry call so reveal's own usage-entry timer cannot race the snapshot.
    expectSameWorld(afterWorld, beforeWorld);
    recording = true;
    await act(async () => { ui.rerender(tree('visible')); });
    // First layout effect on reveal runs before validateScope's useEffect; a hidden retry would mask the verdict to 'validating'.
    expect(seenOnReveal[0]).toBe('valid');
    kernelCells.record('retryScope', 'hidden', {
      expect: seenOnReveal[0] === 'valid' ? 'dropped' : 'runs',
      guard: 'M3-post',
      observable: 'scope-validate',
      worldBefore: beforeWorld,
      worldAfter: afterWorld,
    });
  });

  it('parked-filters × session-change: session-replacing adapter leaves parked return filters unchanged', async () => {
    window.sessionStorage.clear();
    const adapterWrites: string[] = [];
    const paneEvents: string[] = [];
    const owned = makeAdapter(sessionA, undefined, adapterWrites);
    const nextAdapter = makeAdapter(sessionB, undefined, adapterWrites).adapter;
    let host!: HostPlatform;
    function Probe() { host = useHostPlatform(); return null; }
    const tree = (adapter: PlatformAdapter) => (
      <I18nProvider>
        <PlatformProvider adapter={adapter} registry={registry}><Probe /></PlatformProvider>
      </I18nProvider>
    );
    window.history.replaceState(null, '', '/mars/items?v=1&q=x');
    const ui = render(tree(owned.adapter));
    await act(async () => { await flushMicrotasks(); });
    act(() => { host.setPage({ filter: ['old'] }); });
    const oldNavigate = host.navigate;

    ui.rerender(tree(nextAdapter));
    await act(async () => { await flushMicrotasks(); });
    act(() => { host.setPage({ filter: ['new'] }); });
    const detailUrl = host.linkTo('detail', { returnTo: true });
    act(() => { expect(host.navigate(detailUrl)).toBe(true); });
    const readObservers = () => ({
      adapterWrites: [...adapterWrites],
      paneEvents: [...paneEvents],
      usageTrail: host.returnTarget(),
      notice: null,
    });
    const beforeWorld = captureWorldSnapshot(readObservers());

    let moved = true;
    act(() => { moved = oldNavigate(detailUrl); });
    const afterWorld = captureWorldSnapshot(readObservers());
    expect(moved).toBe(false);
    expectSameWorld(afterWorld, beforeWorld);

    act(() => { host.navigate(host.returnTarget()); });
    expect(host.pageParams('filter')).toEqual(['new']);
    window.sessionStorage.clear();
    kernelCells.record('parked-filters', 'session-change', {
      expect: moved ? 'runs' : 'refused',
      guard: 'M4-onWritten',
      observable: 'parked-storage',
      worldBefore: beforeWorld,
      worldAfter: afterWorld,
    });
  });

  it('isCurrentAt rejects departure, hidden, session change, and same-session revision notice', async () => {
    let host!: HostPlatform;
    function Probe() { host = useHostPlatform(); return null; }
    const owned = makeAdapter(sessionA);
    const tree = (adapter: PlatformAdapter, mode: 'visible' | 'hidden' = 'visible') => (
      <Activity mode={mode}>
        <I18nProvider>
          <PlatformProvider adapter={adapter} registry={registry}><Probe /></PlatformProvider>
        </I18nProvider>
      </Activity>
    );
    window.history.replaceState(null, '', START);
    const ui = render(tree(owned.adapter));
    await act(async () => { await flushMicrotasks(); });
    const v0 = host.visit;
    const url0 = host.appliedUrl;
    expect(v0.isCurrentAt(url0)).toBe(true);

    await act(async () => { ui.rerender(tree(owned.adapter, 'hidden')); });
    const hiddenOk = v0.isCurrentAt(url0);
    expect(hiddenOk).toBe(false);
    await act(async () => { ui.rerender(tree(owned.adapter, 'visible')); await flushMicrotasks(); });
    const revealedOk = v0.isCurrentAt(url0);
    expect(revealedOk).toBe(true);

    act(() => { owned.bump(sessionA); });
    const revOk = v0.isCurrentAt(url0);
    expect(revOk).toBe(false);
    await act(async () => { await flushMicrotasks(); });
    const v1 = host.visit;
    expect(v1.isCurrentAt(url0)).toBe(true);

    ui.rerender(tree(makeAdapter(sessionB).adapter));
    const sessOk = v1.isCurrentAt(url0);
    expect(sessOk).toBe(false);
    await act(async () => { await flushMicrotasks(); });
    const v2 = host.visit;
    expect(v2.isCurrentAt(url0)).toBe(true);

    act(() => { host.navigate(MENU_B); });
    const depOk = v2.isCurrentAt(url0);
    expect(depOk).toBe(false);
    kernelCells.record('isCurrentAt', 'hidden', { expect: hiddenOk ? 'runs' : 'refused', guard: 'M2-isCurrentAt', observable: 'isCurrentAt' });
    kernelCells.record('isCurrentAt', 'hidden-then-revealed', { expect: revealedOk ? 'runs' : 'refused', guard: 'M2-isCurrentAt', observable: 'isCurrentAt' });
    kernelCells.record('isCurrentAt', 'revision-same-session', { expect: revOk ? 'runs' : 'refused', guard: 'M2-isCurrentAt', observable: 'isCurrentAt' });
    kernelCells.record('isCurrentAt', 'session-change', { expect: sessOk ? 'runs' : 'refused', guard: 'M2-isCurrentAt', observable: 'isCurrentAt' });
    kernelCells.record('isCurrentAt', 'departure-sync', { expect: depOk ? 'runs' : 'refused', guard: 'M2-isCurrentAt', observable: 'isCurrentAt' });
  });

  it('R3-6: retired main navigate leaves parked return filters byte-identical', async () => {
    window.sessionStorage.clear();
    const adapterWrites: string[] = [];
    const paneEvents: string[] = [];
    const owned = makeAdapter(sessionA, undefined, adapterWrites);
    let host!: HostPlatform;
    function Probe() { host = useHostPlatform(); return null; }
    window.history.replaceState(null, '', '/mars/items?v=1&q=x');
    render(
      <I18nProvider>
        <PlatformProvider adapter={owned.adapter} registry={registry}><Probe /></PlatformProvider>
      </I18nProvider>,
    );
    await act(async () => { await flushMicrotasks(); });
    act(() => { host.setPage({ filter: ['old'] }); });
    const oldNavigate = host.navigate;

    // Retire generation with the same session object.
    act(() => { owned.bump(sessionA); });
    await act(async () => { await flushMicrotasks(); });

    // Current writer parks ['new'] for /mars/items?v=1&q=x.
    act(() => { host.setPage({ filter: ['new'] }); });
    const detailUrl = host.linkTo('detail', { returnTo: true });
    act(() => { expect(host.navigate(detailUrl)).toBe(true); });
    const readObservers = () => ({
      adapterWrites: [...adapterWrites],
      paneEvents: [...paneEvents],
      usageTrail: host.returnTarget(),
      notice: null,
    });
    const beforeWorld = captureWorldSnapshot(readObservers());

    // Refused call on the retired writer must not touch sessionStorage.
    let moved = true;
    act(() => { moved = oldNavigate(detailUrl); });
    const afterWorld = captureWorldSnapshot(readObservers());
    expect(moved).toBe(false);
    expectSameWorld(afterWorld, beforeWorld);

    // Following the real return link must restore ['new'], not ['old'].
    act(() => { host.navigate(host.returnTarget()); });
    expect(host.pageParams('filter')).toEqual(['new']);
    window.sessionStorage.clear();
    kernelCells.record('parked-filters', 'revision-same-session', {
      expect: moved ? 'runs' : 'refused',
      guard: 'M4-onWritten',
      observable: 'parked-storage',
      worldBefore: beforeWorld,
      worldAfter: afterWorld,
    });
  });

  it('R3-6b: leave-guarded navigate parks return filters only when proceeded, not when cancelled', async () => {
    window.sessionStorage.clear();
    let host!: HostPlatform;
    let leave!: ReturnType<typeof useLeaveRequest>;
    function Probe() {
      host = useHostPlatform();
      leave = useLeaveRequest();
      return null;
    }
    const owned = makeAdapter(sessionA);
    window.history.replaceState(null, '', '/mars/items?v=1&q=x');
    const kernelIndex = await import('../../index');
    function GuardHost({ isDirty }: { isDirty: boolean }) {
      kernelIndex.useUnsavedGuard(isDirty);
      return <Probe />;
    }
    const tree = (isDirty: boolean) => (
      <I18nProvider>
        <PlatformProvider adapter={owned.adapter} registry={registry}><GuardHost isDirty={isDirty} /></PlatformProvider>
      </I18nProvider>
    );
    const ui = render(tree(false));
    await act(async () => { await flushMicrotasks(); });

    // First trip seeds the parked slot with ['old'].
    act(() => { host.setPage({ filter: ['old'] }); });
    const detailUrl = host.linkTo('detail', { returnTo: true });
    act(() => { expect(host.navigate(detailUrl)).toBe(true); });
    act(() => { expect(host.navigate(host.returnTarget())).toBe(true); });
    expect(host.pageParams('filter')).toEqual(['old']);
    const slotWithOld = captureWorldSnapshot().sessionStorage;

    // Now set ['new'] and arm the unsaved-edit guard.
    act(() => { host.setPage({ filter: ['new'] }); });
    ui.rerender(tree(true));
    await act(async () => { await flushMicrotasks(); });

    // Held then cancelled: parked slot must remain byte-identical with ['old'].
    act(() => { expect(host.navigate(detailUrl)).toBe(false); });
    expect(leave).not.toBeNull();
    act(() => { leave!.cancel(); });
    expect(captureWorldSnapshot().sessionStorage).toBe(slotWithOld);

    // Held then proceeded: parked slot must now carry ['new'].
    act(() => { expect(host.navigate(detailUrl)).toBe(false); });
    expect(leave).not.toBeNull();
    act(() => { leave!.confirm(); });
    expect(currentUrl()).toContain('/mars/detail');
    ui.rerender(tree(false));
    await act(async () => { await flushMicrotasks(); });
    act(() => { expect(host.navigate(host.returnTarget())).toBe(true); });
    expect(host.pageParams('filter')).toEqual(['new']);
    window.sessionStorage.clear();
    kernelCells.record('parked-filters', 'departure-committed', { expect: 'runs', guard: 'M4-onWritten', observable: 'parked-storage' });
    kernelCells.record('parked-filters', 'leave-and-return', { expect: 'runs', guard: 'M4-onWritten', observable: 'parked-storage' });
    kernelCells.record('parked-filters', 'control', { expect: 'runs', guard: 'M4-onWritten', observable: 'parked-storage' });
  });

  it('F1a: held navigation whose onDiscard publishes a same-session revision neither writes nor parks filters', async () => {
    window.sessionStorage.clear();
    let host!: HostPlatform;
    let leave!: ReturnType<typeof useLeaveRequest>;
    const owned = makeAdapter(sessionA);
    const kernelIndex = await import('../../index');
    function GuardHost() {
      host = useHostPlatform();
      leave = useLeaveRequest();
      kernelIndex.useUnsavedGuard(true, {
        onDiscard: () => { owned.bump(sessionA); },
      });
      return null;
    }
    window.history.replaceState(null, '', '/mars/items?v=1&q=x');
    render(
      <I18nProvider>
        <PlatformProvider adapter={owned.adapter} registry={registry}><GuardHost /></PlatformProvider>
      </I18nProvider>,
    );
    await act(async () => { await flushMicrotasks(); });

    // Seed parked slot with ['old'] via a clean detour (temporarily disable by using replace? No, navigate without guard isn't possible while dirty; seed before mounting guard).
    cleanup();
    let seedHost!: HostPlatform;
    function Seed() { seedHost = useHostPlatform(); return null; }
    render(
      <I18nProvider>
        <PlatformProvider adapter={owned.adapter} registry={registry}><Seed /></PlatformProvider>
      </I18nProvider>,
    );
    await act(async () => { await flushMicrotasks(); });
    act(() => { seedHost.setPage({ filter: ['old'] }); });
    const detailUrl = seedHost.linkTo('detail', { returnTo: true });
    act(() => { expect(seedHost.navigate(detailUrl)).toBe(true); });
    act(() => { expect(seedHost.navigate(seedHost.returnTarget())).toBe(true); });
    expect(seedHost.pageParams('filter')).toEqual(['old']);
    const slotWithOld = captureWorldSnapshot().sessionStorage;
    cleanup();

    window.history.replaceState(null, '', '/mars/items?v=1&q=x');
    render(
      <I18nProvider>
        <PlatformProvider adapter={owned.adapter} registry={registry}><GuardHost /></PlatformProvider>
      </I18nProvider>,
    );
    await act(async () => { await flushMicrotasks(); });
    act(() => { host.setPage({ filter: ['new'] }); });
    const beforeUrl = currentUrl();
    act(() => { expect(host.navigate(detailUrl)).toBe(false); });
    expect(leave).not.toBeNull();

    // Confirm runs onDiscard which bumps same-session revision synchronously before replay.
    act(() => { leave!.confirm(); });
    expect(currentUrl()).toBe(beforeUrl);
    expect(captureWorldSnapshot().sessionStorage).toBe(slotWithOld);
    window.sessionStorage.clear();
  });

  it('F1b: retained LeaveRequest.confirm after a same-session revision neither writes nor parks filters', async () => {
    window.sessionStorage.clear();
    const owned = makeAdapter(sessionA);
    let host!: HostPlatform;
    let leave!: ReturnType<typeof useLeaveRequest>;
    const kernelIndex = await import('../../index');
    function GuardHost({ dirty }: { dirty: boolean }) {
      host = useHostPlatform();
      leave = useLeaveRequest();
      kernelIndex.useUnsavedGuard(dirty);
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
    const slotWithOld = captureWorldSnapshot().sessionStorage;

    act(() => { host.setPage({ filter: ['new'] }); });
    ui.rerender(
      <I18nProvider>
        <PlatformProvider adapter={owned.adapter} registry={registry}><GuardHost dirty={true} /></PlatformProvider>
      </I18nProvider>,
    );
    await act(async () => { await flushMicrotasks(); });
    const beforeUrl = currentUrl();
    act(() => { expect(host.navigate(detailUrl)).toBe(false); });
    const retainedConfirm = leave!.confirm;

    // Retire generation in the same batch right before calling retained confirm().
    act(() => {
      owned.bump(sessionA);
      retainedConfirm();
    });
    expect(currentUrl()).toBe(beforeUrl);
    expect(captureWorldSnapshot().sessionStorage).toBe(slotWithOld);
    window.sessionStorage.clear();
  });

  it('F1c: held navigation whose run callback retires the generation neither writes nor parks filters', async () => {
    window.sessionStorage.clear();
    const owned = makeAdapter(sessionA);
    let host!: HostPlatform;
    let leave!: ReturnType<typeof useLeaveRequest>;
    const kernelIndex = await import('../../index');
    function GuardHost({ dirty }: { dirty: boolean }) {
      host = useHostPlatform();
      leave = useLeaveRequest();
      kernelIndex.useUnsavedGuard(dirty);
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
    const slotWithOld = captureWorldSnapshot().sessionStorage;

    act(() => { host.setPage({ filter: ['new'] }); });
    ui.rerender(
      <I18nProvider>
        <PlatformProvider adapter={owned.adapter} registry={registry}><GuardHost dirty={true} /></PlatformProvider>
      </I18nProvider>,
    );
    await act(async () => { await flushMicrotasks(); });
    const beforeUrl = currentUrl();
    act(() => {
      expect(host.navigate(detailUrl, { run: () => { owned.bump(sessionA); return true; } })).toBe(false);
    });
    act(() => { leave!.confirm(); });
    expect(currentUrl()).toBe(beforeUrl);
    expect(captureWorldSnapshot().sessionStorage).toBe(slotWithOld);
    window.sessionStorage.clear();
  });

  it('F3a: lent Host token returns false for old synthetic URL X when bound input changes to Y', async () => {
    let lentHost!: HostPlatform;
    function LentTokenBody(_props: LentPanelProps) {
      lentHost = useHostPlatform();
      return null;
    }
    registerLentPanel(LENT_SOURCE, LentTokenBody);
    window.history.replaceState(null, '', START);
    const owned = makeAdapter(sessionA);
    const tree = (val: string) => (
      <I18nProvider>
        <PlatformProvider adapter={owned.adapter} registry={registry}>
          <LentPanel source={LENT_SOURCE} values={{ synthetic: val }} />
        </PlatformProvider>
      </I18nProvider>
    );
    const ui = render(tree('x'));
    await act(async () => { await flushMicrotasks(); });
    const tokenX = lentHost.visit;
    const urlX = lentHost.appliedUrl;
    expect(tokenX.isCurrentAt(urlX)).toBe(true);

    await act(async () => { ui.rerender(tree('y')); await flushMicrotasks(); });
    const tokenY = lentHost.visit;
    const urlY = lentHost.appliedUrl;
    expect(urlY).not.toBe(urlX);
    expect(tokenX.isCurrent()).toBe(false);
    expect(tokenX.isCurrentAt(urlX)).toBe(false);
    expect(tokenY.isCurrentAt(urlY)).toBe(true);
    expect(tokenY.isCurrentAt(urlX)).toBe(false);
  });

  it('F3b: lent Host token follows lent-only mount and Activity visibility', async () => {
    let lentHost!: HostPlatform;
    let mainHost!: HostPlatform;
    function LentTokenBody(_props: LentPanelProps) {
      lentHost = useHostPlatform();
      return null;
    }
    registerLentPanel(LENT_SOURCE, LentTokenBody);
    window.history.replaceState(null, '', START);
    const owned = makeAdapter(sessionA);
    function MainProbe({ showLent, lentMode }: { showLent: boolean; lentMode: 'visible' | 'hidden' }) {
      mainHost = useHostPlatform();
      return showLent
        ? <Activity mode={lentMode}><LentPanel source={LENT_SOURCE} values={{ synthetic: 'x' }} /></Activity>
        : null;
    }
    const tree = (showLent = true, lentMode: 'visible' | 'hidden' = 'visible') => (
      <I18nProvider>
        <PlatformProvider adapter={owned.adapter} registry={registry}>
          <MainProbe showLent={showLent} lentMode={lentMode} />
        </PlatformProvider>
      </I18nProvider>
    );
    const ui = render(tree(true, 'visible'));
    await act(async () => { await flushMicrotasks(); });
    const token = lentHost.visit;
    const url = lentHost.appliedUrl;
    expect(token.isCurrent()).toBe(true);

    await act(async () => { ui.rerender(tree(true, 'hidden')); });
    expect(mainHost.visit.isCurrent()).toBe(true);
    expect(token.isCurrent()).toBe(false);
    expect(token.isCurrentAt(url)).toBe(false);

    await act(async () => { ui.rerender(tree(true, 'visible')); await flushMicrotasks(); });
    expect(lentHost.visit).toBe(token);
    expect(token.isCurrent()).toBe(true);
    expect(token.isCurrentAt(url)).toBe(true);

    await act(async () => { ui.rerender(tree(false, 'visible')); });
    expect(mainHost.visit.isCurrent()).toBe(true);
    expect(token.isCurrent()).toBe(false);
    expect(token.isCurrentAt(url)).toBe(false);
  });

  it('F3c: fixed lent binding keeps the exact same Host token across receiver snapshot updates', async () => {
    let lentHost!: HostPlatform;
    let mainHost!: HostPlatform;
    function LentTokenBody(_props: LentPanelProps) {
      lentHost = useHostPlatform();
      return null;
    }
    registerLentPanel(LENT_SOURCE, LentTokenBody);
    window.history.replaceState(null, '', START);
    const owned = makeAdapter(sessionA);
    function MainProbe() {
      mainHost = useHostPlatform();
      return <LentPanel source={LENT_SOURCE} values={{ synthetic: 'x' }} />;
    }
    render(
      <I18nProvider>
        <PlatformProvider adapter={owned.adapter} registry={registry}>
          <MainProbe />
        </PlatformProvider>
      </I18nProvider>,
    );
    await act(async () => { await flushMicrotasks(); });
    const tokenX = lentHost.visit;
    const urlX = lentHost.appliedUrl;
    act(() => { mainHost.setPage({ page: '2' }); });
    await act(async () => { await flushMicrotasks(); });
    expect(lentHost.visit).toBe(tokenX);
    expect(tokenX.isCurrentAt(urlX)).toBe(true);
  });
});

describe.skipIf(RECORDING)('executable table coverage (kernel)', () => {
  it('covers remaining non-na kernel writer, buffer, retry, notice, isCurrentAt, and parked-filters cells', async () => {
    const validateCalls: string[] = [];
    const owned = makeAdapter(sessionA, scopeId => validateCalls.push(scopeId));
    let host!: HostPlatform;
    let drill!: ReturnType<typeof useDrill>;
    function Probe() {
      host = useHostPlatform();
      drill = useDrill();
      return null;
    }
    const tree = (mode: 'visible' | 'hidden', adapter: PlatformAdapter = owned.adapter) => (
      <Activity mode={mode}>
        <I18nProvider>
          <PlatformProvider adapter={adapter} registry={registry}><Probe /></PlatformProvider>
        </I18nProvider>
      </Activity>
    );
    window.history.replaceState(null, '', START);
    const ui = render(tree('visible'));
    await act(async () => { await flushMicrotasks(); });
    const retainedSetPage = host.setPage;
    const retainedDraft = host.queryDraft.setDraftPage;
    const retainedRetry = host.retryScope;
    const v0 = host.visit;
    const url0 = host.appliedUrl;

    // hidden & hidden-then-revealed writers
    await act(async () => { ui.rerender(tree('hidden')); });
    act(() => { retainedSetPage({ page: '2' }); });
    const mainHiddenRan = currentUrl().includes('page=2');
    expect(mainHiddenRan).toBe(true);
    act(() => { retainedDraft({ page: '3' }); });
    const draftHiddenRan = currentUrl().includes('page=3');
    expect(draftHiddenRan).toBe(true);
    kernelCells.record('main-writer', 'hidden', { expect: mainHiddenRan ? 'runs' : 'refused', guard: 'base-parity', observable: 'url' });
    kernelCells.record('draft-setter', 'hidden', { expect: draftHiddenRan ? 'runs' : 'refused', guard: 'base-parity', observable: 'url' });
    await act(async () => { ui.rerender(tree('visible')); await flushMicrotasks(); });
    act(() => { retainedSetPage({ page: '4' }); });
    const mainRevRan = currentUrl().includes('page=4');
    expect(mainRevRan).toBe(true);
    const beforeRevealRetry = validateCalls.length;
    act(() => { retainedDraft({ page: '5' }); retainedRetry(); });
    await act(async () => { await flushMicrotasks(); });
    const draftRevRan = currentUrl().includes('page=5');
    const retryRevRan = validateCalls.length === beforeRevealRetry + 1;
    expect(draftRevRan).toBe(true);
    expect(retryRevRan).toBe(true);
    kernelCells.record('main-writer', 'hidden-then-revealed', { expect: mainRevRan ? 'runs' : 'refused', guard: 'base-parity', observable: 'url' });
    kernelCells.record('draft-setter', 'hidden-then-revealed', { expect: draftRevRan ? 'runs' : 'refused', guard: 'base-parity', observable: 'url' });
    kernelCells.record('retryScope', 'hidden-then-revealed', { expect: retryRevRan ? 'runs' : 'refused', guard: 'M3-post', observable: 'scope-validate' });

    // precommit acceptance (visit-changing Scope change -> retry dropped; main/draft still write)
    const beforePrecommitRetry = validateCalls.length;
    let precommitIsCurrentAt = true;
    act(() => {
      host.setGlobal({ scopeId: 'scope-b' });
      retainedSetPage({ page: '6' });
      retainedDraft({ page: '7' });
      retainedRetry();
      precommitIsCurrentAt = v0.isCurrentAt(url0);
    });
    await act(async () => { await flushMicrotasks(); });
    expect(precommitIsCurrentAt).toBe(false);
    // Only scope-b's mandatory validation may run — never a retry of scope-a!
    expect(validateCalls.slice(beforePrecommitRetry)).toEqual(['scope-b']);
    kernelCells.record('main-writer', 'precommit-acceptance', { expect: currentUrl().includes('page=6') || currentUrl().includes('page=7') ? 'runs' : 'refused', guard: 'base-parity', observable: 'url' });
    kernelCells.record('draft-setter', 'precommit-acceptance', { expect: currentUrl().includes('page=7') ? 'runs' : 'refused', guard: 'base-parity', observable: 'url' });
    kernelCells.record('retryScope', 'precommit-acceptance', { expect: validateCalls.slice(beforePrecommitRetry).includes('scope-a') ? 'runs' : 'refused', guard: 'M3-post', observable: 'scope-validate' });
    kernelCells.record('isCurrentAt', 'precommit-acceptance', { expect: precommitIsCurrentAt ? 'runs' : 'refused', guard: 'M2-isCurrentAt', observable: 'isCurrentAt' });

    // departure-committed, leave-and-return, pop-away-and-back for isCurrentAt
    await act(async () => { await flushMicrotasks(); });
    const vB = host.visit;
    const urlB = host.appliedUrl;
    act(() => { host.navigate(MENU_B); });
    await act(async () => { await flushMicrotasks(); });
    const depCommittedAt = vB.isCurrentAt(urlB);
    expect(depCommittedAt).toBe(false);
    kernelCells.record('isCurrentAt', 'departure-committed', { expect: depCommittedAt ? 'runs' : 'refused', guard: 'M2-isCurrentAt', observable: 'isCurrentAt' });
    act(() => { host.navigate(START); });
    await act(async () => { await flushMicrotasks(); });
    const leaveReturnAt = v0.isCurrentAt(url0);
    expect(leaveReturnAt).toBe(false);
    kernelCells.record('isCurrentAt', 'leave-and-return', { expect: leaveReturnAt ? 'runs' : 'refused', guard: 'M2-isCurrentAt', observable: 'isCurrentAt' });
    act(() => { popTo(MENU_B); popTo(START); });
    await act(async () => { await flushMicrotasks(); });
    const popBackAt = v0.isCurrentAt(url0);
    expect(popBackAt).toBe(false);
    kernelCells.record('isCurrentAt', 'pop-away-and-back', { expect: popBackAt ? 'runs' : 'refused', guard: 'M2-isCurrentAt', observable: 'isCurrentAt' });

    // basis-notice: departure-sync, hidden-then-revealed, precommit-acceptance
    const vCur = host.visit;
    act(() => {
      host.setPage({ step: 'a', basis: 'raw' });
      host.navigate(MENU_B);
    });
    expect(vCur.isCurrent()).toBe(false);
    expect(drill.rejectedBasis).toBeNull();
    kernelCells.record('basis-notice', 'departure-sync', { expect: drill.rejectedBasis === null ? 'dropped' : 'runs', guard: 'M3-post', observable: 'drill-notice' });
    act(() => { host.navigate(START); });
    await act(async () => { await flushMicrotasks(); });
    await act(async () => { ui.rerender(tree('hidden')); });
    await act(async () => { ui.rerender(tree('visible')); await flushMicrotasks(); });
    act(() => { host.setPage({ step: 'a', basis: 'raw' }); });
    await act(async () => { await flushMicrotasks(); });
    const basisRevOk = drill.rejectedBasis?.levelKey === 'step' && drill.rejectedBasis.addressKept === true;
    expect(basisRevOk).toBe(true);
    kernelCells.record('basis-notice', 'hidden-then-revealed', { expect: basisRevOk ? 'runs' : 'dropped', guard: 'base-parity', observable: 'drill-notice' });
    act(() => {
      host.setGlobal({ scopeId: 'scope-b' });
      host.setPage({ step: 'a', basis: 'raw' });
    });
    await act(async () => { await flushMicrotasks(); });
    expect(drill.rejectedBasis).toBeNull();
    kernelCells.record('basis-notice', 'precommit-acceptance', { expect: drill.rejectedBasis === null ? 'dropped' : 'runs', guard: 'M3-post', observable: 'drill-notice' });
    cleanup();

    // parked-filters: precommit-acceptance (same-session revision + retained navigate inside one synchronous batch)
    window.sessionStorage.clear();
    const pkWrites: string[] = [];
    const pkOwned = makeAdapter(sessionA, undefined, pkWrites);
    let pkHost!: HostPlatform;
    function PkProbe() { pkHost = useHostPlatform(); return null; }
    window.history.replaceState(null, '', '/mars/items?v=1&q=x');
    render(
      <I18nProvider>
        <PlatformProvider adapter={pkOwned.adapter} registry={registry}><PkProbe /></PlatformProvider>
      </I18nProvider>,
    );
    await act(async () => { await flushMicrotasks(); });
    act(() => { pkHost.setPage({ filter: ['old'] }); });
    const pkOldNav = pkHost.navigate;
    const pkDetail = pkHost.linkTo('detail', { returnTo: true });
    const pkBefore = captureWorldSnapshot({ adapterWrites: [...pkWrites], paneEvents: [], usageTrail: pkHost.url, notice: null });
    let pkMoved = true;
    act(() => {
      pkOwned.bump(sessionA);
      pkMoved = pkOldNav(pkDetail);
    });
    const pkAfter = captureWorldSnapshot({ adapterWrites: [...pkWrites], paneEvents: [], usageTrail: pkHost.url, notice: null });
    expect(pkMoved).toBe(false);
    expectSameWorld(pkAfter, pkBefore);
    kernelCells.record('parked-filters', 'precommit-acceptance', {
      expect: pkMoved ? 'runs' : 'refused',
      guard: 'M4-onWritten',
      observable: 'parked-storage',
      worldBefore: pkBefore,
      worldAfter: pkAfter,
    });
    window.sessionStorage.clear();
    cleanup();

    // pane-writer hidden/hidden-then-revealed, pane-switchSpace hidden/hidden-then-revealed/precommit-acceptance,
    // pane-buffer remaining cells (reading buffer after EVERY transition), retryScope/basis-notice/isCurrentAt pane-replacement (same adapter!)
    const sent: PaneScreen[] = [];
    const paneValidateCalls: string[] = [];
    let paneHost!: HostPlatform;
    let mainInPane!: HostPlatform;
    let paneDrill!: ReturnType<typeof useDrill>;
    function PaneProbe() { paneHost = useHostPlatform(); paneDrill = useDrill(); return null; }
    function MainInPane() { mainInPane = useHostPlatform(); return null; }
    const pAdapter = makeAdapter(sessionA, scopeId => paneValidateCalls.push(scopeId));
    const paneTree = (paneId: string, mode: 'visible' | 'hidden', adapter: PlatformAdapter = pAdapter.adapter, paneScreen: PaneScreen = PANE_START) => (
      <Activity mode={mode}>
        <I18nProvider>
          <PlatformProvider adapter={adapter} registry={registry}>
            <MainInPane />
            <PaneScreenProvider paneId={paneId} screen={paneScreen} onChange={next => sent.push(next)} onLeave={() => {}}>
              <PaneProbe />
            </PaneScreenProvider>
          </PlatformProvider>
        </I18nProvider>
      </Activity>
    );
    window.history.replaceState(null, '', START);
    const pUi = render(paneTree('pane-x', 'visible', pAdapter.adapter));
    await act(async () => { await flushMicrotasks(); });
    const pSetPage = paneHost.setPage;
    const pSwitch = paneHost.switchSpace;

    // pane-buffer same-visit-edit & control (unanswered scope-b proposal composes)
    act(() => { paneHost.setGlobal({ scopeId: 'scope-b' }); paneHost.setPage({ page: '2' }); });
    const bufKept = sent.at(-1)?.query.includes('scopeId=scope-b') ?? false;
    expect(bufKept).toBe(true);
    kernelCells.record('pane-buffer', 'same-visit-edit', { expect: bufKept ? 'runs' : 'dropped', guard: 'M1-entry', observable: 'pane-buffer' });
    kernelCells.record('pane-buffer', 'control', { expect: bufKept ? 'runs' : 'dropped', guard: 'M1-entry', observable: 'pane-buffer' });

    // pane hidden / hidden-then-revealed
    await act(async () => { pUi.rerender(paneTree('pane-x', 'hidden', pAdapter.adapter)); });
    act(() => { pSetPage({ page: '3' }); pSwitch(gamma.id); });
    const paneHiddenRan = sent.at(-1)?.query.includes('page=3') ?? false;
    const switchHiddenRan = currentUrl().includes('/gamma/menu-d');
    expect(paneHiddenRan).toBe(true);
    expect(switchHiddenRan).toBe(true);
    kernelCells.record('pane-writer', 'hidden', { expect: paneHiddenRan ? 'runs' : 'refused', guard: 'base-parity', observable: 'pane-url' });
    kernelCells.record('pane-switchSpace', 'hidden', { expect: switchHiddenRan ? 'runs' : 'refused', guard: 'base-parity', observable: 'url' });
    await act(async () => { pUi.rerender(paneTree('pane-x', 'visible', pAdapter.adapter)); await flushMicrotasks(); });
    act(() => { pSetPage({ page: '4' }); pSwitch(beta.id); });
    const paneRevRan = sent.at(-1)?.query.includes('page=4') ?? false;
    const bufRevKept = sent.at(-1)?.query.includes('scopeId=scope-b') ?? false;
    const switchRevRan = currentUrl().includes('/beta/menu-c');
    expect(paneRevRan).toBe(true);
    expect(bufRevKept).toBe(true);
    expect(switchRevRan).toBe(true);
    kernelCells.record('pane-writer', 'hidden-then-revealed', { expect: paneRevRan ? 'runs' : 'refused', guard: 'base-parity', observable: 'pane-url' });
    kernelCells.record('pane-switchSpace', 'hidden-then-revealed', { expect: switchRevRan ? 'runs' : 'refused', guard: 'base-parity', observable: 'url' });
    kernelCells.record('pane-buffer', 'hidden-then-revealed', { expect: bufRevKept ? 'runs' : 'dropped', guard: 'M1-entry', observable: 'pane-buffer' });
    act(() => { mainInPane.setGlobal({ scopeId: 'scope-b' }); pSwitch(gamma.id); });
    const switchPreRan = currentUrl().includes('/gamma/menu-d');
    expect(switchPreRan).toBe(true);
    kernelCells.record('pane-switchSpace', 'precommit-acceptance', { expect: switchPreRan ? 'runs' : 'refused', guard: 'base-parity', observable: 'url' });

    // pane-buffer departure-committed (stage scope-b on pane-x, move to PANE_B, fresh setPage must NOT carry scope-b)
    act(() => { paneHost.setGlobal({ scopeId: 'scope-b' }); });
    await act(async () => { pUi.rerender(paneTree('pane-x', 'visible', pAdapter.adapter, PANE_B)); await flushMicrotasks(); });
    act(() => { paneHost.setPage({ page: '5' }); });
    const bufDepDropped = !(sent.at(-1)?.query.includes('scopeId=scope-b') ?? true);
    expect(bufDepDropped).toBe(true);
    kernelCells.record('pane-buffer', 'departure-committed', { expect: bufDepDropped ? 'dropped' : 'runs', guard: 'M1-entry', observable: 'pane-buffer' });

    // pane-buffer leave-and-return
    act(() => { paneHost.setGlobal({ scopeId: 'scope-b' }); });
    await act(async () => { pUi.rerender(paneTree('pane-x', 'visible', pAdapter.adapter, PANE_START)); await flushMicrotasks(); });
    act(() => { paneHost.setPage({ page: '6' }); });
    const bufLeaveDropped = !(sent.at(-1)?.query.includes('scopeId=scope-b') ?? true);
    expect(bufLeaveDropped).toBe(true);
    kernelCells.record('pane-buffer', 'leave-and-return', { expect: bufLeaveDropped ? 'dropped' : 'runs', guard: 'M1-entry', observable: 'pane-buffer' });

    // pane-buffer session-change
    act(() => { paneHost.setGlobal({ scopeId: 'scope-b' }); });
    await act(async () => { pUi.rerender(paneTree('pane-x', 'visible', makeAdapter(sessionB).adapter, PANE_START)); await flushMicrotasks(); });
    act(() => { paneHost.setPage({ page: '7' }); });
    const bufSessDropped = !(sent.at(-1)?.query.includes('scopeId=scope-b') ?? true);
    expect(bufSessDropped).toBe(true);
    kernelCells.record('pane-buffer', 'session-change', { expect: bufSessDropped ? 'dropped' : 'runs', guard: 'M1-entry', observable: 'pane-buffer' });

    // pane-replacement (KEEP same adapter so M1-instance is NOT masked by session swap!)
    await act(async () => { pUi.rerender(paneTree('pane-x', 'visible', pAdapter.adapter, PANE_START)); await flushMicrotasks(); });
    const repSetPage = paneHost.setPage;
    const repRetry = paneHost.retryScope;
    const repVisit = paneHost.visit;
    const repUrl = paneHost.appliedUrl;
    expect(repVisit.isCurrentAt(repUrl)).toBe(true);
    act(() => { paneHost.setGlobal({ scopeId: 'scope-b' }); });
    await act(async () => { pUi.rerender(paneTree('pane-y', 'visible', pAdapter.adapter, PANE_START)); await flushMicrotasks(); });
    const repAt = repVisit.isCurrentAt(repUrl);
    expect(repAt).toBe(false);
    const sentBeforeRep = sent.length;
    const valBeforeRep = paneValidateCalls.length;
    act(() => {
      repSetPage({ page: '9' });
      repRetry();
      repSetPage({ step: 'a', basis: 'raw' });
    });
    const repWriterRan = sent.length > sentBeforeRep;
    const repRetryRan = paneValidateCalls.length > valBeforeRep;
    const repNoticeRan = paneDrill.rejectedBasis !== null;
    expect(repWriterRan).toBe(false);
    expect(repRetryRan).toBe(false);
    expect(repNoticeRan).toBe(false);
    act(() => { paneHost.setPage({ page: '8' }); });
    const repBufDropped = !(sent.at(-1)?.query.includes('scopeId=scope-b') ?? true);
    expect(repBufDropped).toBe(true);
    kernelCells.record('pane-writer', 'pane-replacement', { expect: repWriterRan ? 'runs' : 'refused', guard: 'M1-instance', observable: 'pane-url' });
    kernelCells.record('pane-buffer', 'pane-replacement', { expect: repBufDropped ? 'dropped' : 'runs', guard: 'M1-instance', observable: 'pane-buffer' });
    kernelCells.record('retryScope', 'pane-replacement', { expect: repRetryRan ? 'runs' : 'refused', guard: ['M1-instance', 'M3-post'], observable: 'scope-validate' });
    kernelCells.record('basis-notice', 'pane-replacement', { expect: repNoticeRan ? 'runs' : 'dropped', guard: ['M1-instance', 'M3-post'], observable: 'drill-notice' });
    kernelCells.record('isCurrentAt', 'pane-replacement', { expect: repAt ? 'runs' : 'refused', guard: 'M1-instance', observable: 'isCurrentAt' });
    cleanup();

    // preview-switchSpace revision-same-session & control
    const previewView = testSavedView({ id: 'pv-cov', name: 'PV', kind: 'menu-view', menuId: 'menu-a', menuSchemaVersion: 1, context: {}, page: [], chartOptions: {}, layout: null }) as MenuView;
    const pvOwned = makeAdapter(sessionA);
    let pvHost!: HostPlatform;
    function PvProbe() { pvHost = useHostPlatform(); return null; }
    window.history.replaceState(null, '', START);
    render(
      <I18nProvider>
        <PlatformProvider adapter={pvOwned.adapter} registry={registry}>
          <SavedViewPreview view={previewView} href={START}><PvProbe /></SavedViewPreview>
        </PlatformProvider>
      </I18nProvider>,
    );
    await act(async () => { await flushMicrotasks(); });
    const pvSwitch = pvHost.switchSpace;
    act(() => { pvSwitch(gamma.id); });
    const pvCtrlRan = currentUrl().includes('/gamma/menu-d');
    expect(pvCtrlRan).toBe(true);
    kernelCells.record('preview-switchSpace', 'control', { expect: pvCtrlRan ? 'runs' : 'refused', guard: 'base-parity', observable: 'url' });
    act(() => { pvOwned.bump(sessionA); pvSwitch(beta.id); });
    const pvRevRan = currentUrl().includes('/beta/menu-c');
    expect(pvRevRan).toBe(false);
    kernelCells.record('preview-switchSpace', 'revision-same-session', { expect: pvRevRan ? 'runs' : 'refused', guard: 'K8-generation-gate', observable: 'url' });
    cleanup();

    // lent-output control
    let capOut: LentPanelOutputs | null = null;
    registerLentPanel(LENT_SOURCE, () => {
      const outputs = useContext(LentPanelOutputsContext);
      useLayoutEffect(() => { capOut = outputs; }, [outputs]);
      return null;
    });
    window.history.replaceState(null, '', START);
    render(
      <I18nProvider>
        <PlatformProvider adapter={makeAdapter(sessionA).adapter} registry={registry}>
          <LentPanel source={LENT_SOURCE} values={{ synthetic: 'v1' }} />
        </PlatformProvider>
      </I18nProvider>,
    );
    await act(async () => { await flushMicrotasks(); });
    act(() => { capOut!.receiver.setPage({ out: 'ok-cov' }); });
    const lentCtrlRan = currentUrl().includes('out=ok-cov');
    expect(lentCtrlRan).toBe(true);
    kernelCells.record('lent-output', 'control', { expect: lentCtrlRan ? 'runs' : 'refused', guard: 'base-parity', observable: 'url' });
    cleanup();

    // preview-address remaining cells via useControlledEntry directly
    const { useControlledEntry } = await import('../visit');
    const g1 = () => true;
    const g2 = () => true;
    let pvEntry!: ReturnType<typeof useControlledEntry>;
    function PvEntryProbe({ gen }: { gen: () => boolean }) {
      pvEntry = useControlledEntry(gen, registry, null, START);
      return null;
    }
    const pvUi = render(<Activity mode="visible"><PvEntryProbe gen={g1} /></Activity>);
    const e1 = pvEntry;
    e1.url = START.replace('scopeId=scope-a', 'scopeId=scope-b');
    await act(async () => { pvUi.rerender(<Activity mode="hidden"><PvEntryProbe gen={g1} /></Activity>); });
    await act(async () => { pvUi.rerender(<Activity mode="visible"><PvEntryProbe gen={g1} /></Activity>); });
    const pvEntryKept = pvEntry === e1;
    expect(pvEntryKept).toBe(true);
    kernelCells.record('preview-address', 'hidden-then-revealed', { expect: pvEntryKept ? 'runs' : 'dropped', guard: 'M1-entry', observable: 'preview-entry' });
    kernelCells.record('preview-address', 'control', { expect: pvEntryKept ? 'runs' : 'dropped', guard: 'M1-entry', observable: 'preview-entry' });
    await act(async () => { pvUi.rerender(<Activity mode="visible"><PvEntryProbe gen={g2} /></Activity>); });
    const pvEntryDropped = pvEntry.url === START;
    expect(pvEntryDropped).toBe(true);
    kernelCells.record('preview-address', 'session-change', { expect: pvEntryDropped ? 'dropped' : 'runs', guard: 'M1-entry', observable: 'preview-entry' });

    kernelCells.assertComplete();
  });
});

// Keep unused imports quiet while allowing base-only compilation.
export type _UsedTypes = { ReactNode: ReactNode; TestScreen: typeof testScreen };
