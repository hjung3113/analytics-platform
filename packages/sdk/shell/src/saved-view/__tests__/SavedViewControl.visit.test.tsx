import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { House } from 'lucide-react';
import { Activity } from 'react';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupId, spaceId, type PlatformAdapter, type SavedViewSupport, type Session } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry, useSavedViewSupport } from '@ap/kernel';
import { useHostPlatform } from '@ap/kernel/host';
import { ToastProbe, createFakeSavedViewStore, memoryStorage, noContext, testAdapter, testSavedView, testSession, testSpace, testViewCapabilities as ALL } from '@ap/kernel/testing';
import { GlobalContextBar } from '../../context/GlobalContextBar';
import { AppShell } from '../../frame/AppShell';
import { SHELL_MESSAGES } from '../../messages';

const VISIT_TABLE_PATH = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../kernel/src/platform/__tests__/visit-table.json');
const SHELL_THINGS = ['review-start', 'review-slot', 'review-focus', 'review-toast', 'frame-submission'] as const;
const BOUNDARIES = [
  'departure-sync', 'departure-committed', 'leave-and-return', 'pop-away-and-back', 'same-visit-edit',
  'session-change', 'revision-same-session', 'hidden', 'hidden-then-revealed', 'pane-replacement',
  'precommit-acceptance', 'control',
] as const;
type ShellThing = typeof SHELL_THINGS[number];
type Boundary = typeof BOUNDARIES[number];
const VALID_EXPECTS = new Set(['refused', 'runs', 'dropped', 'settles']);
const VALID_OBSERVABLES = new Set([
  'url', 'pane-url', 'pane-buffer', 'preview-entry', 'scope-validate', 'drill-notice',
  'isCurrentAt', 'parked-storage', 'review-open', 'review-slot', 'focus-target', 'done-toast', 'frame-busy',
]);
const VALID_GUARDS = new Set([
  'base-parity', 'K8-generation-gate', 'lent-alive', 'M1-entry', 'M1-instance', 'M2-isCurrentAt',
  'M3-post', 'K7-notice-owner', 'M4-onWritten', 'M6-pending', 'M6-openReview', 'M6-slot-identity',
  'M6-originShown', 'M6-originLive', 'M6-handle-isOpen', 'M6-frame-key', 'M7-settles-always',
]);
const VALID_FAULTS = new Set([
  'none', 'P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7',
  'P8', 'P9', 'P10', 'P11', 'P12', 'P13', 'P14',
  'P15', 'P16', 'P17', 'P18',
]);
const GUARD_FAULTS: Record<string, readonly string[]> = {
  'base-parity': ['none'],
  'K8-generation-gate': ['P12'],
  'lent-alive': ['P15'],
  'M1-entry': ['P1'],
  'M1-instance': ['P11'],
  'M2-isCurrentAt': ['P4', 'P5'],
  'M3-post': ['P2'],
  'K7-notice-owner': ['P16'],
  'M4-onWritten': ['P3'],
  'M6-pending': ['P17'],
  'M6-openReview': ['P14'],
  'M6-slot-identity': ['P7'],
  'M6-originShown': ['P8', 'P18'],
  'M6-originLive': ['P9'],
  'M6-handle-isOpen': ['P13'],
  'M6-frame-key': ['P10'],
  'M7-settles-always': ['P6'],
};
const assertExactKeys = (obj: Record<string, unknown>, expected: readonly string[], label: string) => {
  const actual = Object.keys(obj).sort();
  const wanted = [...expected].sort();
  if (actual.length !== wanted.length || actual.some((k, i) => k !== wanted[i])) {
    throw new Error(`Invalid keys in ${label}: expected [${wanted.join(', ')}], got [${actual.join(', ')}]`);
  }
};
const asList = (v: unknown): readonly unknown[] => Array.isArray(v) ? v : [v];
const sameList = (a: unknown, b: unknown): boolean => {
  const la = asList(a);
  const lb = asList(b);
  return la.length === lb.length && la.every((item, i) => item === lb[i]);
};

function loadValidatedVisitTable(): { things: string[]; boundaries: string[]; table: Record<string, Record<string, Record<string, unknown>>> } {
  const raw = JSON.parse(readFileSync(VISIT_TABLE_PATH, 'utf8')) as unknown;
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('visit-table.json must be an object');
  const obj = raw as Record<string, unknown>;
  assertExactKeys(obj, ['boundaries', 'table', 'things'], 'visit-table.json');
  if (!Array.isArray(obj.things) || !Array.isArray(obj.boundaries) || typeof obj.table !== 'object' || obj.table === null || Array.isArray(obj.table)) {
    throw new Error('visit-table.json missing axes or table');
  }
  const things = obj.things.map(t => { if (typeof t !== 'string') throw new Error('non-string thing'); return t; });
  const boundaries = obj.boundaries.map(b => { if (typeof b !== 'string') throw new Error('non-string boundary'); return b; });
  if (boundaries.length !== BOUNDARIES.length || boundaries.some((b, i) => b !== BOUNDARIES[i])) {
    throw new Error('visit-table.json boundaries axis mismatch');
  }
  const table = obj.table as Record<string, Record<string, Record<string, unknown>>>;
  assertExactKeys(table, things, 'visit-table.json table');
  const checkList = (val: unknown, allowed: ReadonlySet<string>, label: string): readonly string[] => {
    if (typeof val === 'string') { if (!allowed.has(val)) throw new Error(`Invalid ${label}: ${val}`); return [val]; }
    if (Array.isArray(val) && val.length > 0 && val.every((item): item is string => typeof item === 'string' && allowed.has(item))) return val;
    throw new Error(`Invalid ${label}: ${JSON.stringify(val)}`);
  };
  for (const thing of things) {
    const row = table[thing];
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error(`Missing row ${thing}`);
    assertExactKeys(row, boundaries, `visit-table.json row ${thing}`);
    for (const boundary of boundaries) {
      const cell = row[boundary];
      const key = `${thing} × ${boundary}`;
      if (!cell || typeof cell !== 'object' || Array.isArray(cell)) throw new Error(`Missing cell ${key}`);
      if ('todo' in cell) {
        assertExactKeys(cell, ['todo'], key);
        throw new Error(`Todo cell ${key}`);
      }
      if ('na' in cell) {
        assertExactKeys(cell, ['na'], key);
        if (typeof cell.na !== 'string' || cell.na.trim().length === 0) throw new Error(`Invalid na reason in ${key}`);
      } else {
        assertExactKeys(cell, ['expect', 'fault', 'guard', 'observable'], key);
        if (typeof cell.expect !== 'string' || !VALID_EXPECTS.has(cell.expect)) throw new Error(`Invalid expect in ${key}`);
        if (typeof cell.observable !== 'string' || !VALID_OBSERVABLES.has(cell.observable)) throw new Error(`Invalid observable in ${key}`);
        const guards = checkList(cell.guard, VALID_GUARDS, `guard in ${key}`);
        const faults = checkList(cell.fault, VALID_FAULTS, `fault in ${key}`);
        if (faults.includes('none') && (cell.expect !== 'runs' || cell.guard !== 'base-parity')) {
          throw new Error(`Cell ${key} may use fault 'none' only for base-parity 'runs' rows`);
        }
        if (guards.length !== faults.length) throw new Error(`Cell ${key} guard/fault length mismatch`);
        for (let i = 0; i < guards.length; i++) {
          if (!GUARD_FAULTS[guards[i]!]?.includes(faults[i]!)) {
            throw new Error(`Cell ${key} fault ${faults[i]} does not match guard ${guards[i]}`);
          }
        }
      }
    }
  }
  return { things, boundaries, table };
}

const VALIDATED_TABLE = loadValidatedVisitTable();
const TABLE = VALIDATED_TABLE.table;
const isExecutableCell = (thing: ShellThing, boundary: Boundary) => !('na' in TABLE[thing]![boundary]!);
const executedShellCells = new Set<string>();
const shellCells = {
  record(thing: ShellThing, boundary: Boundary, evidence: { expect: string; guard: string | readonly string[]; observable: string }) {
    const cell = TABLE[thing]![boundary]!;
    if ('na' in cell) throw new Error(`Cell ${thing} × ${boundary} is na`);
    expect(evidence.expect, `${thing} × ${boundary} expect`).toBe(cell.expect);
    expect(evidence.observable, `${thing} × ${boundary} observable`).toBe(cell.observable);
    expect(sameList(evidence.guard, cell.guard), `${thing} × ${boundary} guard`).toBe(true);
    executedShellCells.add(`${thing} × ${boundary}`);
  },
  assertComplete() {
    const missing: string[] = [];
    for (const thing of SHELL_THINGS) {
      for (const boundary of BOUNDARIES) {
        if (isExecutableCell(thing, boundary) && !executedShellCells.has(`${thing} × ${boundary}`)) missing.push(`${thing} × ${boundary}`);
      }
    }
    expect(missing).toEqual([]);
  },
};
const assertTableComplete = () => {
  expect(VALIDATED_TABLE.things.length).toBe(17);
  expect(VALIDATED_TABLE.boundaries).toEqual([...BOUNDARIES]);
  expect(Object.keys(TABLE).length * BOUNDARIES.length).toBe(204);
};
const captureWorldSnapshot = () => ({
  toasts: Array.from(document.querySelectorAll('[data-toast-item]')).map(el => (el.textContent ?? '').trim()),
  openDialogs: Array.from(document.querySelectorAll('[role="dialog"], [role="alertdialog"], dialog[open]')).map(el => el.getAttribute('aria-label') ?? el.textContent ?? ''),
  activeElement: document.activeElement,
});

function Conditions() { return <p>{useHostPlatform().global.roomNames?.join(',') ?? '기존 화면'}</p>; }

const __dirname = dirname(fileURLToPath(import.meta.url));
const BASE_FILE = resolve(__dirname, '../../../../kernel/src/platform/__tests__/visit-table.base.json');
const RECORD_TARGET = process.env.RECORD_VISIT_BASE;
const RECORDING = Boolean(RECORD_TARGET);
const BASE_SHA = 'a0ad0597d16a0b7e4a887b5c946e718472376c13';

type BaseOutcome = Record<string, unknown>;
type BaseRecording = { baseSha: string; kernel: Record<string, BaseOutcome>; shell?: Record<string, BaseOutcome> };

const recordedShell: Record<string, BaseOutcome> = {};
const loadedBase: BaseRecording | null = (() => {
  if (RECORDING) return null;
  try {
    return JSON.parse(readFileSync(BASE_FILE, 'utf8')) as BaseRecording;
  } catch {
    return null;
  }
})();

function checkOrRecordShell(key: string, actual: BaseOutcome) {
  if (RECORDING) {
    recordedShell[key] = actual;
    return;
  }
  if (!loadedBase?.shell?.[key]) {
    throw new Error(`Missing base shell recording for ${key}`);
  }
  expect(actual).toEqual(loadedBase.shell[key]);
}

afterAll(() => {
  if (!RECORDING || !RECORD_TARGET) return;
  let existing: BaseRecording = { baseSha: BASE_SHA, kernel: {} };
  try {
    existing = JSON.parse(readFileSync(RECORD_TARGET, 'utf8')) as BaseRecording;
  } catch {
    // new file
  }
  writeFileSync(RECORD_TARGET, JSON.stringify({ ...existing, baseSha: BASE_SHA, shell: recordedShell }, null, 2) + '\n', 'utf8');
});

const period = 'from=2026-09-25T09%3A00%3A00&to=2026-09-26T09%3A00%3A00';
const baseSupport: SavedViewSupport = { menuId: 'home', menuSchemaVersion: 1, contextKeys: ['time', 'roomNames'], pageKeys: ['page'] };
const baseView = testSavedView({
  id: 'l1', name: '포토 뷰', kind: 'menu-view', menuId: 'home', menuSchemaVersion: 1,
  page: [], chartOptions: {}, layout: null, panels: [{ id: 'p' }],
  context: { from: '2026-09-25T09:00:00', to: '2026-09-26T09:00:00', roomNames: ['PHOTO'] },
} as never);

const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [
    {
      id: 'home', group: groupId('overview'), primary: true, label: { ko: 'home', en: 'home' }, description: { ko: '', en: '' },
      path: '/', icon: House, permission: 'platform:view', requiresScope: true,
      context: { ...noContext, time: 'apply', roomNames: 'apply' },
      savedViews: 'screen', query: { mode: 'apply', required: { context: ['time'] } },
      pageKeys: ['page'], pageType: 'analysis',
      features: { export: false, savedView: true, annotate: false, compare: false },
      component: Conditions as never,
    },
    {
      id: 'live', group: groupId('overview'), primary: false, label: { ko: 'live', en: 'live' }, description: { ko: '', en: '' },
      path: '/live', icon: House, permission: 'platform:view', requiresScope: false,
      context: { ...noContext, time: 'apply', roomNames: 'apply' },
      pageKeys: ['page'], pageType: 'analysis',
      features: { export: false, savedView: false, annotate: false, compare: false },
    },
    {
      id: 'open', group: groupId('overview'), primary: false, label: { ko: 'open', en: 'open' }, description: { ko: '', en: '' },
      path: '/open', icon: House, permission: 'platform:view', requiresScope: false,
      context: { ...noContext, time: 'apply', roomNames: 'apply' },
      savedViews: 'screen', query: { mode: 'apply', required: { context: ['time'] } },
      pageKeys: ['page'], pageType: 'analysis',
      features: { export: false, savedView: true, annotate: false, compare: false },
      component: Conditions as never,
    },
  ],
});

const session = testSession(['platform:view'], {
  user: { id: 'u1' },
  scopes: [
    { id: 'MEM', label: 'MEM', grantedRooms: 1, totalRooms: 1 },
    { id: 'FDRY', label: 'FDRY', grantedRooms: 1, totalRooms: 1 },
  ],
});

function deferred() {
  let release!: () => void;
  const promise = new Promise<void>(r => { release = r; });
  return { promise, resolve: release, release };
}

function makeControlAdapter(initial: Session = session) {
  let current = initial;
  const listeners = new Set<() => void>();
  const adapter: PlatformAdapter = testAdapter({
    session: () => current,
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  });
  return {
    adapter,
    bump(next: Session = testSession(['platform:view'], { user: { id: 'u1' }, scopes: session.scopes })) {
      current = next;
      for (const listener of listeners) listener();
    },
  };
}

function popTo(url: string) {
  window.history.replaceState(null, '', url);
  window.dispatchEvent(new PopStateEvent('popstate'));
}

async function flushMicrotasks() {
  await Promise.resolve();
  await Promise.resolve();
}

const frame = () => screen.queryByRole('region', { name: '승인 검토' });
const manageDialog = () => screen.queryByRole('dialog', { name: '뷰 관리' });
const errorNotice = () => screen.queryByText('뷰를 불러오지 못했습니다.', { selector: 'li' });

function setupApproval() {
  if (baseView.kind !== 'menu-view') throw new Error('Expected menu view');
  const approved = { ...baseView, id: 'request', ownerId: 'u9', approval: 'approved' as const };
  const waiting = {
    ...approved, name: '공식 신청', approval: 'pending' as const, menuSchemaVersion: 1,
    context: { ...baseView.context, roomNames: ['CVD'] }, version: approved.version + 1,
  };
  const store = createFakeSavedViewStore([baseView, waiting]);
  store.caps.set(waiting.id, { ...ALL, canApprove: true });
  store.requests = [{ viewId: waiting.id, requestedBy: 'u9', requestedAt: 1, targetVersion: waiting.version, changes: [], approvedCopy: approved }];
  const owned = makeControlAdapter();
  let host!: ReturnType<typeof useHostPlatform>;
  function Probe() {
    useSavedViewSupport(baseSupport);
    host = useHostPlatform();
    return null;
  }
  const startUrl = `/?v=1&scopeId=MEM&${period}&roomNames=PHOTO&page=1`;
  window.history.replaceState(null, '', startUrl);
  const tree = (adapter: PlatformAdapter, mode: 'visible' | 'hidden' = 'visible') => (
    <Activity mode={mode}>
      <I18nProvider>
        <PlatformProvider registry={registry} adapter={adapter} savedViews={store}>
          <Probe />
          <AppShell><GlobalContextBar /></AppShell>
          <ToastProbe />
        </PlatformProvider>
      </I18nProvider>
    </Activity>
  );
  const ui = render(tree(owned.adapter));
  const user = userEvent.setup();
  return {
    ui, user, store, owned, waiting, startUrl,
    getHost: () => host,
    replaceAdapter: (next: PlatformAdapter) => ui.rerender(tree(next)),
    setActivity: (mode: 'visible' | 'hidden') => ui.rerender(tree(owned.adapter, mode)),
    async openManageAndGetReviewButton() {
      await waitFor(() => expect(host.scope.status).toBe('valid'));
      const mainEl = document.getElementById('platform-main');
      if (mainEl) Object.defineProperty(mainEl, 'scrollTo', { configurable: true, value: () => {} });
      await user.click(screen.getByRole('button', { name: /^저장된 뷰:/, hidden: true }));
      await user.click(await screen.findByRole('button', { name: '뷰 관리' }));
      const dialog = within(await screen.findByRole('dialog', { name: '뷰 관리' }));
      await user.click(dialog.getByRole('radio', { name: '승인 대기' }));
      await user.click(await dialog.findByRole('button', { name: /^공식 신청(?! 동작)/ }));
      return dialog.getByRole('button', { name: '검토 열기' });
    },
  };
}

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  localStorage.setItem('platform:query-bar-collapsed:v1:u1:home', 'false');
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  window.sessionStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

type ApprovalRow = 'view-read' | 'list-read' | 'read-rejects';
type ApprovalCol = 'a' | 'b' | 'c' | 'd' | 'e' | 'f' | 'g' | 'h' | 'i';

const ROWS: ApprovalRow[] = ['view-read', 'list-read', 'read-rejects'];
const COLS: ApprovalCol[] = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'];

describe('visit table — shell approval review', () => {
  const cases = ROWS.flatMap(row => COLS.map(col => ({ row, col })));

  it.each(cases)('approval/$row/$col', async ({ row, col }) => {
    const ctx = setupApproval();
    const button = await ctx.openManageAndGetReviewButton();
    const original = ctx.getHost().appliedUrl;
    const altMenu = `/live?v=1&scopeId=MEM&${period}&roomNames=PHOTO&page=1`;
    const altScope = original.replace('scopeId=MEM', 'scopeId=FDRY');
    const page2 = original.replace('page=1', 'page=2');

    const gate = deferred();
    const settled = deferred();
    let armed = false;

    if (row === 'view-read') {
      const origGet = ctx.store.get.bind(ctx.store);
      vi.spyOn(ctx.store, 'get').mockImplementation(async id => {
        if (!armed) return origGet(id);
        await gate.promise;
        try { return await origGet(id); } finally { settled.resolve(); }
      });
    } else if (row === 'list-read') {
      const origList = ctx.store.listApprovalRequests.bind(ctx.store);
      vi.spyOn(ctx.store, 'listApprovalRequests').mockImplementation(async args => {
        if (armed && args.menuId === baseSupport.menuId) {
          await gate.promise;
          try { return await origList(args); } finally { settled.resolve(); }
        }
        return origList(args);
      });
    } else {
      vi.spyOn(ctx.store, 'get').mockImplementation(async () => {
        await gate.promise;
        try { throw new Error('boom'); } finally { settled.resolve(); }
      });
    }

    armed = true;
    await ctx.user.click(button);

    // Wait until the mocked promise is actually awaiting gate.
    await act(async () => { await flushMicrotasks(); });

    let dialogBeforeRelease = manageDialog() !== null;
    const releaseAndAwait = async () => {
      dialogBeforeRelease = manageDialog() !== null;
      await act(async () => {
        gate.release();
        await settled.promise;
        await flushMicrotasks();
      });
    };

    switch (col) {
      case 'a':
        await act(async () => {
          ctx.getHost().navigate(altMenu);
          dialogBeforeRelease = manageDialog() !== null;
          gate.release();
          await settled.promise;
          await flushMicrotasks();
        });
        break;
      case 'b':
        await act(async () => {
          ctx.getHost().setGlobal({ scopeId: 'FDRY' });
          dialogBeforeRelease = manageDialog() !== null;
          gate.release();
          await settled.promise;
          await flushMicrotasks();
        });
        break;
      case 'c':
        act(() => { ctx.getHost().navigate(altMenu); });
        await act(async () => { await flushMicrotasks(); });
        await releaseAndAwait();
        break;
      case 'd':
        ctx.replaceAdapter(makeControlAdapter(testSession(['platform:view'], { user: { id: 'u1' }, scopes: session.scopes })).adapter);
        await releaseAndAwait();
        break;
      case 'e':
        act(() => { ctx.owned.bump(testSession(['platform:view'], { user: { id: 'u1' }, scopes: session.scopes })); });
        await act(async () => { await flushMicrotasks(); });
        await releaseAndAwait();
        break;
      case 'f':
        act(() => { ctx.getHost().navigate(altMenu); });
        act(() => { ctx.getHost().navigate(original); });
        await act(async () => { await flushMicrotasks(); });
        await releaseAndAwait();
        break;
      case 'g':
        act(() => { popTo(page2); });
        act(() => { popTo(original); });
        await act(async () => { await flushMicrotasks(); });
        await releaseAndAwait();
        break;
      case 'h':
        act(() => { ctx.getHost().setGlobal({ scopeId: 'FDRY' }); });
        act(() => { ctx.getHost().setGlobal({ scopeId: 'MEM' }); });
        await act(async () => { await flushMicrotasks(); });
        await releaseAndAwait();
        break;
      case 'i':
        act(() => { ctx.getHost().setPage({ page: '2' }); });
        await act(async () => { await flushMicrotasks(); });
        await releaseAndAwait();
        break;
    }
    void altScope;

    const actual = {
      frameOpen: frame() !== null,
      dialogOpen: manageDialog() !== null,
      errorShown: errorNotice() !== null,
    };

    if (col === 'i') {
      if (row === 'read-rejects') {
        checkOrRecordShell(`approval/${row}/${col}`, actual);
      } else if (!RECORDING) {
        expect(actual.frameOpen).toBe(false);
        expect(actual.dialogOpen).toBe(dialogBeforeRelease);
        expect(actual.errorShown).toBe(false);
      }
      return;
    }

    if (!RECORDING) {
      expect(actual.frameOpen).toBe(false);
      // On menu/Scope changes (a, b) SavedViewControl unmounts and remounts, closing Manage.
      expect(actual.dialogOpen).toBe(col === 'a' || col === 'b' ? false : dialogBeforeRelease);
      expect(actual.errorShown).toBe(false);
    }
    // Also note for `f` inside one visit on same URL: menu-home -> menu-live -> menu-home remounts control;
    // keep a clear check in extra test below where two acceptances happen in one batch.
  });

  it('admits when a same-visit page edit returns to the starting URL', async () => {
    const ctx = setupApproval();
    const button = await ctx.openManageAndGetReviewButton();
    const original = ctx.getHost().appliedUrl;
    const gate = deferred();
    const settled = deferred();
    const origGet = ctx.store.get.bind(ctx.store);
    vi.spyOn(ctx.store, 'get').mockImplementation(async id => {
      await gate.promise;
      try { return await origGet(id); } finally { settled.resolve(); }
    });
    await ctx.user.click(button);
    await act(async () => { await flushMicrotasks(); });
    act(() => { ctx.getHost().setPage({ page: '2' }); });
    act(() => { ctx.getHost().setPage({ page: '1' }); });
    expect(ctx.getHost().appliedUrl).toBe(original);
    await act(async () => {
      gate.release();
      await settled.promise;
      await flushMicrotasks();
    });
    checkOrRecordShell('approval/extra/page-roundtrip', { frameOpen: frame() !== null, dialogOpen: manageDialog() !== null });
  });

  it('admits when detail expansion is toggled while pending', async () => {
    const ctx = setupApproval();
    const button = await ctx.openManageAndGetReviewButton();
    const gate = deferred();
    const settled = deferred();
    const origGet = ctx.store.get.bind(ctx.store);
    vi.spyOn(ctx.store, 'get').mockImplementation(async id => {
      await gate.promise;
      try { return await origGet(id); } finally { settled.resolve(); }
    });
    await ctx.user.click(button);
    await act(async () => { await flushMicrotasks(); });
    act(() => { ctx.getHost().setDetailExpanded(true); });
    await act(async () => {
      gate.release();
      await settled.promise;
      await flushMicrotasks();
    });
    checkOrRecordShell('approval/extra/detail-expanded', { frameOpen: frame() !== null, dialogOpen: manageDialog() !== null });
  });

  it.skipIf(RECORDING)('refuses when two acceptances happen in one batch (A -> B -> A)', async () => {
    const ctx = setupApproval();
    const button = await ctx.openManageAndGetReviewButton();
    const original = ctx.getHost().appliedUrl;
    const altMenu = `/live?v=1&scopeId=MEM&${period}&roomNames=PHOTO&page=1`;
    const gate = deferred();
    const settled = deferred();
    const origGet = ctx.store.get.bind(ctx.store);
    vi.spyOn(ctx.store, 'get').mockImplementation(async id => {
      await gate.promise;
      try { return await origGet(id); } finally { settled.resolve(); }
    });
    await ctx.user.click(button);
    await act(async () => { await flushMicrotasks(); });
    await act(async () => {
      const beforeVisit = ctx.getHost().visit;
      ctx.getHost().navigate(altMenu);
      ctx.getHost().navigate(original);
      expect(beforeVisit.isCurrent()).toBe(false);
      gate.release();
      await settled.promise;
      await flushMicrotasks();
    });
    expect(frame()).toBeNull();
    expect(manageDialog()).not.toBeNull();
    expect(errorNotice()).toBeNull();
  });

  it.skipIf(RECORDING)('refuses an approval read that resolves while hidden by Activity', async () => {
    const ctx = setupApproval();
    const button = await ctx.openManageAndGetReviewButton();
    const beforeVisit = ctx.getHost().visit;
    const gate = deferred();
    const settled = deferred();
    const origGet = ctx.store.get.bind(ctx.store);
    vi.spyOn(ctx.store, 'get').mockImplementation(async id => {
      await gate.promise;
      try { return await origGet(id); } finally { settled.resolve(); }
    });
    await ctx.user.click(button);
    await act(async () => { await flushMicrotasks(); });
    await act(async () => { ctx.setActivity('hidden'); });
    const dialogAfterHide = manageDialog() !== null;
    expect(beforeVisit.isCurrent()).toBe(false);
    await act(async () => {
      gate.release();
      await settled.promise;
      await flushMicrotasks();
    });
    await act(async () => { ctx.setActivity('visible'); await flushMicrotasks(); });
    expect(ctx.getHost().visit).toBe(beforeVisit);
    expect(beforeVisit.isCurrent()).toBe(true);
    expect(frame()).toBeNull();
    expect(manageDialog() !== null).toBe(dialogAfterHide);
    expect(errorNotice()).toBeNull();
  });

  it.skipIf(RECORDING)('keeps the manage dialog open when a same-visit page edit happens before React commits the held list read', async () => {
    const ctx = setupApproval();
    const button = await ctx.openManageAndGetReviewButton();
    const preloaded = await ctx.store.listApprovalRequests({ userId: 'u1', menuId: baseSupport.menuId });
    const listStarted = deferred();
    let releaseList!: (value: typeof preloaded) => void;
    const listPromise = new Promise<typeof preloaded>(r => { releaseList = r; });
    const origList = ctx.store.listApprovalRequests.bind(ctx.store);
    const origSetPage = ctx.getHost().setPage;
    vi.spyOn(ctx.store, 'listApprovalRequests').mockImplementation(args => {
      if (args.menuId === baseSupport.menuId) {
        listStarted.resolve();
        return listPromise;
      }
      return origList(args);
    });
    await ctx.user.click(button);
    await listStarted.promise;
    await act(async () => {
      releaseList(preloaded);
      origSetPage({ page: '2' });
      // Do NOT await settled before openReview runs; wait only for the microtasks queued by releaseList.
      await flushMicrotasks();
    });
    expect(ctx.getHost().appliedUrl).toContain('page=2');
    expect(frame()).toBeNull();
    expect(manageDialog()).not.toBeNull();
    expect(errorNotice()).toBeNull();
  });

  it.skipIf(RECORDING)('does not steal focus when a pending approval write resolves after leaving or closing navigates before rAF', async () => {
    const rafQueue: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    vi.stubGlobal('cancelAnimationFrame', () => {});
    const flushRaf = () => {
      const callbacks = rafQueue.splice(0);
      for (const cb of callbacks) cb(0);
    };

    const ctx = setupApproval();
    const button = await ctx.openManageAndGetReviewButton();
    const origDecide = ctx.store.decide.bind(ctx.store);
    const decideGate = deferred();
    const decideSettled = deferred();
    let decideResult: Awaited<ReturnType<typeof origDecide>> | undefined;
    vi.spyOn(ctx.store, 'decide').mockImplementation(async (id, decision, note, opts) => {
      await decideGate.promise;
      try {
        decideResult = await origDecide(id, decision, note, opts);
        return decideResult;
      } finally {
        decideSettled.resolve();
      }
    });

    await ctx.user.click(button);
    const reviewRegion = await screen.findByRole('region', { name: '승인 검토' });
    await ctx.user.click(within(reviewRegion).getByRole('button', { name: '승인' }));
    await act(async () => { await flushMicrotasks(); });

    // Leave to /live and focus a control on B before the approval write completes.
    const liveUrl = `/live?v=1&scopeId=MEM&${period}&roomNames=PHOTO&page=1`;
    act(() => { ctx.getHost().navigate(liveUrl); });
    const controlB = document.createElement('button');
    controlB.textContent = 'Control B';
    document.body.append(controlB);
    controlB.focus();
    expect(document.activeElement).toBe(controlB);

    await act(async () => {
      decideGate.release();
      await decideSettled.promise;
      await flushMicrotasks();
      flushRaf();
    });
    // Store write keeps its result.
    expect(decideResult?.ok).toBe(true);
    // Focus stays on B's control and no completion toast leaks onto B.
    expect(document.activeElement).toBe(controlB);
    expect(screen.queryByText(SHELL_MESSAGES.savedViewReviewDone.ko)).toBeNull();
    controlB.remove();
  });

  it.skipIf(RECORDING)('does not focus main on B if navigation occurs between closeReview and its animation frame', async () => {
    const rafQueue: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    vi.stubGlobal('cancelAnimationFrame', () => {});
    const flushRaf = () => {
      const callbacks = rafQueue.splice(0);
      for (const cb of callbacks) cb(0);
    };

    const ctx = setupApproval();
    const button = await ctx.openManageAndGetReviewButton();
    await ctx.user.click(button);
    const reviewRegion = await screen.findByRole('region', { name: '승인 검토' });
    await ctx.user.click(within(reviewRegion).getByRole('button', { name: '검토 닫기' }));

    const liveUrl = `/live?v=1&scopeId=MEM&${period}&roomNames=PHOTO&page=1`;
    act(() => { ctx.getHost().navigate(liveUrl); });
    const controlB = document.createElement('button');
    controlB.textContent = 'Control B';
    document.body.append(controlB);
    controlB.focus();
    expect(document.activeElement).toBe(controlB);

    act(() => { flushRaf(); });
    expect(document.activeElement).toBe(controlB);
    controlB.remove();
  });

  it.skipIf(RECORDING)('focuses main when closing a review while staying on the owning origin', async () => {
    const rafQueue: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    vi.stubGlobal('cancelAnimationFrame', () => {});
    const flushRaf = () => {
      const callbacks = rafQueue.splice(0);
      for (const cb of callbacks) cb(0);
    };

    const ctx = setupApproval();
    const button = await ctx.openManageAndGetReviewButton();
    await ctx.user.click(button);
    const reviewRegion = await screen.findByRole('region', { name: '승인 검토' });
    await ctx.user.click(within(reviewRegion).getByRole('button', { name: '검토 닫기' }));

    act(() => { flushRaf(); });
    expect(document.activeElement).toBe(document.getElementById('platform-main'));
  });

  it.skipIf(RECORDING)('R3-4: opening review B cancels review A deferred close focus', async () => {
    const rafQueue = new Map<number, FrameRequestCallback>();
    let nextId = 0;
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      const id = ++nextId;
      rafQueue.set(id, cb);
      return id;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => { rafQueue.delete(id); });
    const flushRaf = () => {
      const callbacks = [...rafQueue.values()];
      rafQueue.clear();
      for (const cb of callbacks) cb(0);
    };

    const ctx = setupApproval();
    const buttonA = await ctx.openManageAndGetReviewButton();
    await ctx.user.click(buttonA);
    const reviewA = await screen.findByRole('region', { name: '승인 검토' });
    await ctx.user.click(within(reviewA).getByRole('button', { name: '검토 닫기' }));

    // Before releasing A's rAF, reopen Manage and open review B at the same applied URL.
    const buttonB = await ctx.openManageAndGetReviewButton();
    await ctx.user.click(buttonB);
    const reviewB = await screen.findByRole('region', { name: '승인 검토' });
    const closeB = within(reviewB).getByRole('button', { name: '검토 닫기' });
    expect(document.activeElement).toBe(closeB);

    act(() => { flushRaf(); });
    expect(document.activeElement).toBe(closeB);
  });

  it.skipIf(RECORDING)('N-10: refuses review admission and keeps Manage open while required Scope is validating', async () => {
    const ctx = setupApproval();
    const button = await ctx.openManageAndGetReviewButton();
    const validateGate = deferred();
    const origValidate = ctx.owned.adapter.validateScope.bind(ctx.owned.adapter);
    let holdValidate = false;
    vi.spyOn(ctx.owned.adapter, 'validateScope').mockImplementation(async (scopeId, signal) => {
      if (holdValidate) await validateGate.promise;
      return origValidate(scopeId, signal);
    });
    const listGate = deferred();
    const listSettled = deferred();
    const origList = ctx.store.listApprovalRequests.bind(ctx.store);
    let holdList = false;
    vi.spyOn(ctx.store, 'listApprovalRequests').mockImplementation(async args => {
      if (holdList && args.menuId === baseSupport.menuId) {
        await listGate.promise;
        try { return await origList(args); } finally { listSettled.resolve(); }
      }
      return origList(args);
    });

    holdList = true;
    await ctx.user.click(button);
    await act(async () => { await flushMicrotasks(); });

    // Start revalidation so scope.status becomes 'validating' while Manage stays mounted.
    holdValidate = true;
    act(() => { ctx.getHost().retryScope(); });
    await act(async () => { await flushMicrotasks(); });
    expect(ctx.getHost().scope.status).toBe('validating');

    await act(async () => {
      listGate.release();
      await listSettled.promise;
      await flushMicrotasks();
    });
    expect(frame()).toBeNull();
    expect(manageDialog()).not.toBeNull();
    validateGate.release();
  });

  it.skipIf(RECORDING)('N-11: replacing review A with review B resets ApprovalReviewFrame state', async () => {
    if (baseView.kind !== 'menu-view') throw new Error('Expected menu view');
    const approvedA = { ...baseView, id: 'req-a', ownerId: 'u9', approval: 'approved' as const };
    const waitingA = { ...approvedA, name: '신청 A', approval: 'pending' as const, menuSchemaVersion: 1, context: { ...baseView.context, roomNames: ['CVD'] }, version: approvedA.version + 1 };
    const approvedB = { ...baseView, id: 'req-b', ownerId: 'u9', approval: 'approved' as const };
    const waitingB = { ...approvedB, name: '신청 B', approval: 'pending' as const, menuSchemaVersion: 1, context: { ...baseView.context, roomNames: ['CVD'] }, version: approvedB.version + 1 };
    const store = createFakeSavedViewStore([baseView, waitingA, waitingB]);
    store.caps.set(waitingA.id, { ...ALL, canApprove: true });
    store.caps.set(waitingB.id, { ...ALL, canApprove: true });
    store.requests = [
      { viewId: waitingA.id, requestedBy: 'u9', requestedAt: 1, targetVersion: waitingA.version, changes: [], approvedCopy: approvedA },
      { viewId: waitingB.id, requestedBy: 'u9', requestedAt: 2, targetVersion: waitingB.version, changes: [], approvedCopy: approvedB },
    ];
    const owned = makeControlAdapter();
    let host!: ReturnType<typeof useHostPlatform>;
    const approvalMod = await import('../approvalReview');
    let openReviewFn: ((r: import('../approvalReview').ApprovalReview) => unknown) | null = null;
    const { useContext } = await import('react');
    function Opener() {
      host = useHostPlatform();
      useSavedViewSupport(baseSupport);
      openReviewFn = useContext(approvalMod.OpenApprovalReview);
      return null;
    }
    const startUrl = `/?v=1&scopeId=MEM&${period}&roomNames=PHOTO&page=1`;
    window.history.replaceState(null, '', startUrl);
    render(
      <I18nProvider>
        <PlatformProvider registry={registry} adapter={owned.adapter} savedViews={store}>
          <AppShell><Opener /></AppShell>
          <ToastProbe />
        </PlatformProvider>
      </I18nProvider>,
    );
    await waitFor(() => expect(host.scope.status).toBe('valid'));

    const gateA = deferred();
    const settledA = deferred();
    const makeReview = (name: string, onAction: () => Promise<{ ok: false; reason: 'unavailable' }>): import('../approvalReview').ApprovalReview => ({
      proposal: { view: { ...waitingA, name }, href: startUrl },
      requester: 'u9',
      origin: { visit: host.visit, entry: host.appliedUrl },
      frame: { scope: 'MEM', canDecide: true, canApprove: true, canWithdraw: false, onAction },
    });

    act(() => {
      openReviewFn!(makeReview('신청 A', async () => {
        await gateA.promise;
        settledA.resolve();
        return { ok: false, reason: 'unavailable' };
      }));
    });
    const regionA = await screen.findByRole('region', { name: '승인 검토' });
    await userEvent.setup().click(within(regionA).getByRole('button', { name: '승인' }));
    expect(within(regionA).getByRole('button', { name: '검토 닫기' })).toBeDisabled();

    // Replace review A with review B while A's action is still pending.
    act(() => {
      openReviewFn!(makeReview('신청 B', async () => ({ ok: false, reason: 'unavailable' })));
    });
    const regionB = await screen.findByRole('region', { name: '승인 검토' });
    expect(within(regionB).getByText('신청 B')).toBeVisible();
    expect(within(regionB).getByRole('button', { name: '검토 닫기' })).toBeEnabled();

    await act(async () => {
      gateA.release();
      await settledA.promise;
      await flushMicrotasks();
    });
    expect(within(regionB).getByRole('button', { name: '검토 닫기' })).toBeEnabled();
    expect(within(regionB).queryByRole('alert')).toBeNull();
  });

  it.skipIf(RECORDING)('N-12: keeps an open review shown across Activity hide and reveal', async () => {
    if (baseView.kind !== 'menu-view') throw new Error('Expected menu view');
    const openSupport: SavedViewSupport = { menuId: 'open', menuSchemaVersion: 1, contextKeys: ['time', 'roomNames'], pageKeys: ['page'] };
    const approved = { ...baseView, id: 'open-req', menuId: 'open', ownerId: 'u9', approval: 'approved' as const };
    const waiting = { ...approved, name: '공식 신청', approval: 'pending' as const, menuSchemaVersion: 1, context: { ...baseView.context, roomNames: ['CVD'] }, version: approved.version + 1 };
    const store = createFakeSavedViewStore([approved, waiting]);
    store.caps.set(waiting.id, { ...ALL, canApprove: true });
    store.requests = [{ viewId: waiting.id, requestedBy: 'u9', requestedAt: 1, targetVersion: waiting.version, changes: [], approvedCopy: approved }];
    const owned = makeControlAdapter();
    let host!: ReturnType<typeof useHostPlatform>;
    function Probe() {
      useSavedViewSupport(openSupport);
      host = useHostPlatform();
      return null;
    }
    const startUrl = `/open?v=1&scopeId=MEM&${period}&roomNames=PHOTO&page=1`;
    localStorage.setItem('platform:query-bar-collapsed:v1:u1:open', 'false');
    window.history.replaceState(null, '', startUrl);
    const tree = (mode: 'visible' | 'hidden') => (
      <Activity mode={mode}>
        <I18nProvider>
          <PlatformProvider registry={registry} adapter={owned.adapter} savedViews={store}>
            <Probe />
            <AppShell><GlobalContextBar /></AppShell>
            <ToastProbe />
          </PlatformProvider>
        </I18nProvider>
      </Activity>
    );
    const ui = render(tree('visible'));
    const user = userEvent.setup();
    const mainEl = document.getElementById('platform-main');
    if (mainEl) Object.defineProperty(mainEl, 'scrollTo', { configurable: true, value: () => {} });
    await user.click(await screen.findByRole('button', { name: /^저장된 뷰:/, hidden: true }));
    await user.click(await screen.findByRole('button', { name: '뷰 관리' }));
    const dialog = within(await screen.findByRole('dialog', { name: '뷰 관리' }));
    await user.click(dialog.getByRole('radio', { name: '승인 대기' }));
    await user.click(await dialog.findByRole('button', { name: /^공식 신청(?! 동작)/ }));
    await user.click(dialog.getByRole('button', { name: '검토 열기' }));
    expect(await screen.findByRole('region', { name: '승인 검토' })).toBeVisible();

    await act(async () => { ui.rerender(tree('hidden')); });
    expect(host.visit.isCurrent()).toBe(false);
    // Trigger a host snapshot change while hidden so the render selector reruns.
    act(() => { host.setDetailExpanded(true); });
    await act(async () => { ui.rerender(tree('visible')); await flushMicrotasks(); });

    expect(host.visit.isCurrent()).toBe(true);
    expect(frame()).not.toBeNull();
  });

  it.skipIf(RECORDING)('checks the shared Thing × Boundary table is strictly validated with zero todo cells', () => {
    assertTableComplete();
    // Verify shell matrix owns exactly 5 × 12 = 60 cells.
    expect(SHELL_THINGS.length * BOUNDARIES.length).toBe(60);
    expect(Object.keys(TABLE).length * BOUNDARIES.length).toBe(204);
  });

  it.skipIf(RECORDING)('P13: handle.isOpen() returns false once the slot is replaced on the same live origin', async () => {
    if (baseView.kind !== 'menu-view') throw new Error('Expected menu view');
    const approved = { ...baseView, id: 'p13-a', ownerId: 'u9', approval: 'approved' as const };
    const waitingA = { ...approved, name: '신청 A', approval: 'pending' as const, menuSchemaVersion: 1, context: { ...baseView.context, roomNames: ['CVD'] }, version: approved.version + 1 };
    const waitingB = { ...approved, id: 'p13-b', name: '신청 B', approval: 'pending' as const, menuSchemaVersion: 1, context: { ...baseView.context, roomNames: ['CVD'] }, version: approved.version + 1 };
    const store = createFakeSavedViewStore([baseView, waitingA, waitingB]);
    const owned = makeControlAdapter();
    let host!: ReturnType<typeof useHostPlatform>;
    const approvalMod = await import('../approvalReview');
    let openReviewFn: ((r: import('../approvalReview').ApprovalReview) => import('../approvalReview').ReviewHandle | null) | null = null;
    const { useContext } = await import('react');
    function Opener() {
      host = useHostPlatform();
      useSavedViewSupport(baseSupport);
      openReviewFn = useContext(approvalMod.OpenApprovalReview);
      return null;
    }
    const startUrl = `/?v=1&scopeId=MEM&${period}&roomNames=PHOTO&page=1`;
    window.history.replaceState(null, '', startUrl);
    render(
      <I18nProvider>
        <PlatformProvider registry={registry} adapter={owned.adapter} savedViews={store}>
          <AppShell><Opener /></AppShell>
          <ToastProbe />
        </PlatformProvider>
      </I18nProvider>,
    );
    await waitFor(() => expect(host.scope.status).toBe('valid'));

    const makeReview = (name: string): import('../approvalReview').ApprovalReview => ({
      proposal: { view: { ...waitingA, name }, href: startUrl },
      requester: 'u9',
      origin: { visit: host.visit, entry: host.appliedUrl },
      frame: { scope: 'MEM', canDecide: true, canApprove: true, canWithdraw: false, onAction: async () => ({ ok: true as const, value: null }) },
    });

    let handleA: import('../approvalReview').ReviewHandle | null = null;
    let handleB: import('../approvalReview').ReviewHandle | null = null;
    act(() => { handleA = openReviewFn!(makeReview('신청 A')); });
    expect(handleA!.isOpen()).toBe(true);

    // Replace review A with review B on the exact same visit and applied URL.
    act(() => { handleB = openReviewFn!(makeReview('신청 B')); });
    expect(handleA!.isOpen()).toBe(false);
    expect(handleB!.isOpen()).toBe(true);
  });

  it.skipIf(RECORDING)('F2: retryScope then review admission in one batch refuses admission and keeps Manage open', async () => {
    if (baseView.kind !== 'menu-view') throw new Error('Expected menu view');
    const approved = { ...baseView, id: 'f2-req', ownerId: 'u9', approval: 'approved' as const };
    const waiting = { ...approved, name: '신청 F2', approval: 'pending' as const, menuSchemaVersion: 1, context: { ...baseView.context, roomNames: ['CVD'] }, version: approved.version + 1 };
    const store = createFakeSavedViewStore([baseView, waiting]);
    const owned = makeControlAdapter();
    const validateGate = deferred();
    let holdValidate = false;
    const origValidate = owned.adapter.validateScope.bind(owned.adapter);
    vi.spyOn(owned.adapter, 'validateScope').mockImplementation(async (scopeId, signal) => {
      if (holdValidate) await validateGate.promise;
      return origValidate(scopeId, signal);
    });
    let host!: ReturnType<typeof useHostPlatform>;
    const approvalMod = await import('../approvalReview');
    let openReviewFn: ((r: import('../approvalReview').ApprovalReview) => import('../approvalReview').ReviewHandle | null) | null = null;
    const { useContext } = await import('react');
    function Opener() {
      host = useHostPlatform();
      useSavedViewSupport(baseSupport);
      openReviewFn = useContext(approvalMod.OpenApprovalReview);
      return null;
    }
    const startUrl = `/?v=1&scopeId=MEM&${period}&roomNames=PHOTO&page=1`;
    window.history.replaceState(null, '', startUrl);
    render(
      <I18nProvider>
        <PlatformProvider registry={registry} adapter={owned.adapter} savedViews={store}>
          <AppShell><Opener /></AppShell>
          <ToastProbe />
        </PlatformProvider>
      </I18nProvider>,
    );
    await waitFor(() => expect(host.scope.status).toBe('valid'));

    // Same synchronous batch: retryScope masks the verdict inside the source, then openReview runs before React commits 'validating'.
    holdValidate = true;
    let handle: import('../approvalReview').ReviewHandle | null = null;
    const retainedRetry = host.retryScope;
    const origin = { visit: host.visit, entry: host.appliedUrl };
    act(() => {
      retainedRetry();
      handle = openReviewFn!({
        proposal: { view: waiting, href: startUrl },
        requester: 'u9',
        origin,
        frame: { scope: 'MEM', canDecide: true, canApprove: true, canWithdraw: false, onAction: async () => ({ ok: true as const, value: null }) },
      });
    });
    expect(handle).toBeNull();
    expect(frame()).toBeNull();
    validateGate.release();
  });

  it.skipIf(RECORDING)('F4: remounting AppShell at the same address retires old slot and late close never focuses replacement Shell', async () => {
    const rafQueue = new Map<number, FrameRequestCallback>();
    let nextId = 0;
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      const id = ++nextId;
      rafQueue.set(id, cb);
      return id;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => { rafQueue.delete(id); });
    const flushRaf = () => {
      const callbacks = [...rafQueue.values()];
      rafQueue.clear();
      for (const cb of callbacks) cb(0);
    };

    if (baseView.kind !== 'menu-view') throw new Error('Expected menu view');
    const approved = { ...baseView, id: 'f4-req', ownerId: 'u9', approval: 'approved' as const };
    const waiting = { ...approved, name: '신청 F4', approval: 'pending' as const, menuSchemaVersion: 1, context: { ...baseView.context, roomNames: ['CVD'] }, version: approved.version + 1 };
    const store = createFakeSavedViewStore([baseView, waiting]);
    const owned = makeControlAdapter();
    let host!: ReturnType<typeof useHostPlatform>;
    const approvalMod = await import('../approvalReview');
    let openReviewFn: ((r: import('../approvalReview').ApprovalReview) => import('../approvalReview').ReviewHandle | null) | null = null;
    const { useContext } = await import('react');
    function Opener() {
      host = useHostPlatform();
      useSavedViewSupport(baseSupport);
      openReviewFn = useContext(approvalMod.OpenApprovalReview);
      return null;
    }
    const startUrl = `/?v=1&scopeId=MEM&${period}&roomNames=PHOTO&page=1`;
    window.history.replaceState(null, '', startUrl);
    const tree = (shellKey: string) => (
      <I18nProvider>
        <PlatformProvider registry={registry} adapter={owned.adapter} savedViews={store}>
          <AppShell key={shellKey}><Opener /></AppShell>
          <ToastProbe />
        </PlatformProvider>
      </I18nProvider>
    );
    const ui = render(tree('shell-a'));
    await waitFor(() => expect(host.scope.status).toBe('valid'));

    const actionGate = deferred();
    const actionSettled = deferred();
    let handleA: import('../approvalReview').ReviewHandle | null = null;
    act(() => {
      handleA = openReviewFn!({
        proposal: { view: waiting, href: startUrl },
        requester: 'u9',
        origin: { visit: host.visit, entry: host.appliedUrl },
        frame: {
          scope: 'MEM', canDecide: true, canApprove: true, canWithdraw: false,
          onAction: async () => {
            await actionGate.promise;
            actionSettled.resolve();
            return { ok: true as const, value: null };
          },
        },
      });
    });
    const regionA = await screen.findByRole('region', { name: '승인 검토' });
    await userEvent.setup().click(within(regionA).getByRole('button', { name: '승인' }));

    // Remount ONLY AppShell under the same live PlatformProvider and visit.
    await act(async () => { ui.rerender(tree('shell-b')); await flushMicrotasks(); });
    expect(handleA!.isOpen()).toBe(false);

    const controlB = document.createElement('button');
    controlB.textContent = 'Control in Shell B';
    document.body.append(controlB);
    controlB.focus();
    expect(document.activeElement).toBe(controlB);

    await act(async () => {
      actionGate.release();
      await actionSettled.promise;
      await flushMicrotasks();
      flushRaf();
    });
    expect(document.activeElement).toBe(controlB);
    controlB.remove();
  });

  it.skipIf(RECORDING)('F5a: reopening the exact same review payload mints a new slot id and invalidates the old handle', async () => {
    if (baseView.kind !== 'menu-view') throw new Error('Expected menu view');
    const approved = { ...baseView, id: 'f5a-req', ownerId: 'u9', approval: 'approved' as const };
    const waiting = { ...approved, name: '신청 F5a', approval: 'pending' as const, menuSchemaVersion: 1, context: { ...baseView.context, roomNames: ['CVD'] }, version: approved.version + 1 };
    const store = createFakeSavedViewStore([baseView, waiting]);
    const owned = makeControlAdapter();
    let host!: ReturnType<typeof useHostPlatform>;
    const approvalMod = await import('../approvalReview');
    let openReviewFn: ((r: import('../approvalReview').ApprovalReview) => import('../approvalReview').ReviewHandle | null) | null = null;
    const { useContext } = await import('react');
    function Opener() {
      host = useHostPlatform();
      useSavedViewSupport(baseSupport);
      openReviewFn = useContext(approvalMod.OpenApprovalReview);
      return null;
    }
    const startUrl = `/?v=1&scopeId=MEM&${period}&roomNames=PHOTO&page=1`;
    window.history.replaceState(null, '', startUrl);
    render(
      <I18nProvider>
        <PlatformProvider registry={registry} adapter={owned.adapter} savedViews={store}>
          <AppShell><Opener /></AppShell>
          <ToastProbe />
        </PlatformProvider>
      </I18nProvider>,
    );
    await waitFor(() => expect(host.scope.status).toBe('valid'));

    const samePayload: import('../approvalReview').ApprovalReview = {
      proposal: { view: waiting, href: startUrl },
      requester: 'u9',
      origin: { visit: host.visit, entry: host.appliedUrl },
      frame: { scope: 'MEM', canDecide: true, canApprove: true, canWithdraw: false, onAction: async () => ({ ok: true as const, value: null }) },
    };
    let h1: import('../approvalReview').ReviewHandle | null = null;
    let h2: import('../approvalReview').ReviewHandle | null = null;
    act(() => { h1 = openReviewFn!(samePayload); });
    act(() => { h2 = openReviewFn!(samePayload); });
    expect(h1!.isOpen()).toBe(false);
    expect(h2!.isOpen()).toBe(true);
  });

  it.skipIf(RECORDING)('F5c: done toast follows the Shell review slot even when the initiating SavedViewControl unmounts', async () => {
    if (baseView.kind !== 'menu-view') throw new Error('Expected menu view');
    const approved = { ...baseView, id: 'f5c-req', ownerId: 'u9', approval: 'approved' as const };
    const waiting = { ...approved, name: '공식 신청', approval: 'pending' as const, menuSchemaVersion: 1, context: { ...baseView.context, roomNames: ['CVD'] }, version: approved.version + 1 };
    const store = createFakeSavedViewStore([approved, waiting]);
    store.caps.set(waiting.id, { ...ALL, canApprove: true });
    store.requests = [{ viewId: waiting.id, requestedBy: 'u9', requestedAt: 1, targetVersion: waiting.version, changes: [], approvedCopy: approved }];
    const owned = makeControlAdapter();
    let host!: ReturnType<typeof useHostPlatform>;
    function Probe() {
      host = useHostPlatform();
      useSavedViewSupport(baseSupport);
      return null;
    }
    const startUrl = `/?v=1&scopeId=MEM&${period}&roomNames=PHOTO&page=1`;
    localStorage.setItem('platform:query-bar-collapsed:v1:u1:home', 'false');
    window.history.replaceState(null, '', startUrl);
    const tree = (showBar: boolean) => (
      <I18nProvider>
        <PlatformProvider registry={registry} adapter={owned.adapter} savedViews={store}>
          <AppShell>
            <Probe />
            {showBar ? <GlobalContextBar /> : null}
          </AppShell>
          <ToastProbe />
        </PlatformProvider>
      </I18nProvider>
    );
    const ui = render(tree(true));
    await waitFor(() => expect(host.scope.status).toBe('valid'));
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /^저장된 뷰:/, hidden: true }));
    await user.click(await screen.findByRole('button', { name: '뷰 관리' }));
    const dialog = within(await screen.findByRole('dialog', { name: '뷰 관리' }));
    await user.click(dialog.getByRole('radio', { name: '승인 대기' }));
    await user.click(await dialog.findByRole('button', { name: /^공식 신청(?! 동작)/ }));
    const origDecide = store.decide.bind(store);
    const decideGate = deferred();
    const decideSettled = deferred();
    vi.spyOn(store, 'decide').mockImplementation(async (id, decision, note, opts) => {
      await decideGate.promise;
      try { return await origDecide(id, decision, note, opts); } finally { decideSettled.resolve(); }
    });
    await user.click(dialog.getByRole('button', { name: '검토 열기' }));
    const region = await screen.findByRole('region', { name: '승인 검토' });
    await user.click(within(region).getByRole('button', { name: '승인' }));

    // Unmount ONLY the initiating SavedViewControl while the Shell review remains open.
    await act(async () => { ui.rerender(tree(false)); await flushMicrotasks(); });
    expect(frame()).not.toBeNull();

    await act(async () => {
      decideGate.release();
      await decideSettled.promise;
      await flushMicrotasks();
    });
    const toasts = Array.from(document.querySelectorAll('[data-toast-item]')).map(el => (el.textContent ?? '').trim());
    expect(toasts.some(text => text.includes(SHELL_MESSAGES.savedViewReviewDone.ko))).toBe(true);
    expect(captureWorldSnapshot().toasts.some(text => text.includes(SHELL_MESSAGES.savedViewReviewDone.ko))).toBe(true);
  });

  it.skipIf(RECORDING)('F5b: retained approved toggle for slot A cannot toggle slot B installed before commit', async () => {
    if (baseView.kind !== 'menu-view') throw new Error('Expected menu view');
    const approved = { ...baseView, id: 'f5b-req', ownerId: 'u9', approval: 'approved' as const };
    const waitingA = { ...approved, name: '신청 A', approval: 'pending' as const, menuSchemaVersion: 1, context: { ...baseView.context, roomNames: ['CVD'] }, version: approved.version + 1 };
    const waitingB = { ...approved, name: '신청 B', approval: 'pending' as const, menuSchemaVersion: 1, context: { ...baseView.context, roomNames: ['CVD'] }, version: approved.version + 1 };
    const store = createFakeSavedViewStore([baseView, waitingA, waitingB]);
    const owned = makeControlAdapter();
    let host!: ReturnType<typeof useHostPlatform>;
    const approvalMod = await import('../approvalReview');
    let openReviewFn: ((r: import('../approvalReview').ApprovalReview) => import('../approvalReview').ReviewHandle | null) | null = null;
    const { useContext } = await import('react');
    function Opener() {
      host = useHostPlatform();
      useSavedViewSupport(baseSupport);
      openReviewFn = useContext(approvalMod.OpenApprovalReview);
      return null;
    }
    const startUrl = `/?v=1&scopeId=MEM&${period}&roomNames=PHOTO&page=1`;
    window.history.replaceState(null, '', startUrl);
    render(
      <I18nProvider>
        <PlatformProvider registry={registry} adapter={owned.adapter} savedViews={store}>
          <AppShell><Opener /></AppShell>
          <ToastProbe />
        </PlatformProvider>
      </I18nProvider>,
    );
    await waitFor(() => expect(host.scope.status).toBe('valid'));

    const makeReview = (view: typeof waitingA): import('../approvalReview').ApprovalReview => ({
      proposal: { view, href: startUrl },
      approved: { view: approved, href: startUrl },
      requester: 'u9',
      origin: { visit: host.visit, entry: host.appliedUrl },
      frame: { scope: 'MEM', canDecide: true, canApprove: true, canWithdraw: false, onAction: async () => ({ ok: true as const, value: null }) },
    });

    act(() => { openReviewFn!(makeReview(waitingA)); });
    const aside = await screen.findByRole('complementary', { name: '승인 검토' });
    const toggleBtn = within(aside).getByRole('button', { name: /승인본|현재 승인본/ });
    const reactPropsKey = Object.keys(toggleBtn).find(k => k.startsWith('__reactProps$'))!;
    const staleOnClick = (toggleBtn as unknown as Record<string, { onClick: () => void }>)[reactPropsKey]!.onClick;

    // Install B synchronously and invoke A's retained toggle before React commits B.
    act(() => {
      openReviewFn!(makeReview(waitingB));
      staleOnClick();
    });
    const regionB = await screen.findByRole('region', { name: '승인 검토' });
    expect(within(regionB).getByText('신청 B')).toBeVisible();
    // B must still show proposal copy (not toggled to approved by A's stale handler).
    expect(within(regionB).getByRole('status')).toHaveTextContent(SHELL_MESSAGES.savedViewReviewProposal.ko);
  });

  it.skipIf(RECORDING)('covers all non-na shell matrix cells (review-start/slot/focus/toast/frame-submission)', async () => {
    if (baseView.kind !== 'menu-view') throw new Error('Expected menu view');
    const rafQueue = new Map<number, FrameRequestCallback>();
    let nextId = 0;
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      const id = ++nextId;
      rafQueue.set(id, cb);
      return id;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => { rafQueue.delete(id); });
    const flushRaf = () => {
      const callbacks = [...rafQueue.values()];
      rafQueue.clear();
      for (const cb of callbacks) cb(0);
    };

    const approved = { ...baseView, id: 'cov-req', ownerId: 'u9', approval: 'approved' as const };
    const waiting = { ...approved, name: '신청 COV', approval: 'pending' as const, menuSchemaVersion: 1, context: { ...baseView.context, roomNames: ['CVD'] }, version: approved.version + 1 };
    const store = createFakeSavedViewStore([baseView, waiting]);
    const owned = makeControlAdapter();
    let host!: ReturnType<typeof useHostPlatform>;
    const approvalMod = await import('../approvalReview');
    let openReviewFn: ((r: import('../approvalReview').ApprovalReview) => import('../approvalReview').ReviewHandle | null) | null = null;
    const { useContext } = await import('react');
    function Opener() {
      host = useHostPlatform();
      useSavedViewSupport(baseSupport);
      openReviewFn = useContext(approvalMod.OpenApprovalReview);
      return null;
    }
    const startUrl = `/?v=1&scopeId=MEM&${period}&roomNames=PHOTO&page=1`;
    const liveUrl = `/live?v=1&scopeId=MEM&${period}&roomNames=PHOTO&page=1`;
    window.history.replaceState(null, '', startUrl);
    const tree = (adapter: PlatformAdapter, mode: 'visible' | 'hidden' = 'visible') => (
      <Activity mode={mode}>
        <I18nProvider>
          <PlatformProvider registry={registry} adapter={adapter} savedViews={store}>
            <AppShell><Opener /></AppShell>
            <ToastProbe />
          </PlatformProvider>
        </I18nProvider>
      </Activity>
    );
    const ui = render(tree(owned.adapter));
    await waitFor(() => expect(host.scope.status).toBe('valid'));
    const mainEl = document.getElementById('platform-main');
    if (mainEl) Object.defineProperty(mainEl, 'scrollTo', { configurable: true, value: () => {} });

    const openWith = (
      entry = host.appliedUrl,
      visit = host.visit,
      onAction: () => Promise<{ ok: true; value: null } | { ok: false; reason: 'unavailable' }> = async () => ({ ok: true as const, value: null }),
    ) => openReviewFn!({
      proposal: { view: waiting, href: startUrl },
      approved: { view: approved, href: startUrl },
      requester: 'u9',
      origin: { visit, entry },
      frame: { scope: 'MEM', canDecide: true, canApprove: true, canWithdraw: false, onAction },
    });

    const user = userEvent.setup();
    const runActionAcross = async (
      boundary: Boundary,
      mutate: () => Promise<void> | void,
      opts: { returnError?: boolean; syncPrecommit?: boolean } = {},
    ) => {
      const gate = deferred();
      const settled = deferred();
      const handleRef: { current: import('../approvalReview').ReviewHandle | null } = { current: null };
      const origVisit = host.visit;
      const origEntry = host.appliedUrl;
      const openerToast = host.toast;
      act(() => {
        handleRef.current = openWith(origEntry, origVisit, async () => {
          await gate.promise;
          settled.resolve();
          const res = opts.returnError
            ? { ok: false as const, reason: 'unavailable' as const }
            : { ok: true as const, value: null };
          if (res.ok && handleRef.current?.isOpen()) openerToast(SHELL_MESSAGES.savedViewReviewDone.ko);
          return res;
        });
      });
      const region = await screen.findByRole('region', { name: '승인 검토' });
      const approveBtn = within(region).getByRole('button', { name: '승인' });
      await user.click(approveBtn);
      expect(approveBtn).toBeDisabled();
      let reopened: import('../approvalReview').ReviewHandle | null = null;
      let openAtMutation = false;
      if (opts.syncPrecommit) {
        act(() => {
          mutate();
          openAtMutation = handleRef.current?.isOpen() === true;
          reopened = openWith(origEntry, origVisit);
        });
      } else {
        await mutate();
        openAtMutation = handleRef.current?.isOpen() === true;
        if (boundary !== 'hidden-then-revealed') {
          act(() => { reopened = openWith(origEntry, origVisit); });
        }
      }
      if (boundary !== 'control' && boundary !== 'hidden-then-revealed') {
        expect(openAtMutation).toBe(false);
        expect(reopened).toBeNull();
        if (isExecutableCell('review-start', boundary)) {
          const expectedGuard = boundary === 'same-visit-edit' || boundary === 'precommit-acceptance' ? 'M2-isCurrentAt' : 'M6-pending';
          shellCells.record('review-start', boundary, { expect: reopened === null ? 'refused' : 'runs', guard: expectedGuard, observable: 'review-open' });
        }
      } else if (boundary === 'control') {
        expect(openAtMutation).toBe(true);
        shellCells.record('review-start', 'control', { expect: reopened !== null ? 'runs' : 'refused', guard: 'M6-openReview', observable: 'review-open' });
        // Re-open the original review so close focus / toast tests the control path cleanly.
        const freshGate = deferred();
        const freshSettled = deferred();
        act(() => {
          handleRef.current = openWith(origEntry, origVisit, async () => {
            await freshGate.promise;
            freshSettled.resolve();
            if (handleRef.current?.isOpen()) openerToast(SHELL_MESSAGES.savedViewReviewDone.ko);
            return { ok: true as const, value: null };
          });
        });
        await user.click(within(await screen.findByRole('region', { name: '승인 검토' })).getByRole('button', { name: '승인' }));
        await act(async () => { freshGate.release(); await freshSettled.promise; await flushMicrotasks(); flushRaf(); });
        const ctrlFocus = document.activeElement === document.getElementById('platform-main');
        expect(ctrlFocus).toBe(true);
        const ctrlToast = captureWorldSnapshot().toasts.some(text => text.includes(SHELL_MESSAGES.savedViewReviewDone.ko));
        expect(ctrlToast).toBe(true);
        shellCells.record('review-slot', 'control', { expect: 'runs', guard: 'M6-slot-identity', observable: 'review-slot' });
        shellCells.record('review-focus', 'control', { expect: ctrlFocus ? 'runs' : 'dropped', guard: 'M6-originLive', observable: 'focus-target' });
        shellCells.record('review-toast', 'control', { expect: ctrlToast ? 'runs' : 'dropped', guard: 'M6-handle-isOpen', observable: 'done-toast' });
        shellCells.record('frame-submission', 'control', { expect: 'settles', guard: 'M6-frame-key', observable: 'frame-busy' });
        gate.release();
        return;
      } else {
        expect(openAtMutation).toBe(true);
      }

      if (boundary === 'hidden') {
        const slotKept = screen.queryByRole('region', { name: '승인 검토', hidden: true }) !== null;
        expect(slotKept).toBe(true);
        shellCells.record('review-slot', 'hidden', { expect: slotKept ? 'runs' : 'dropped', guard: 'M6-originShown', observable: 'review-slot' });
      } else if (boundary === 'hidden-then-revealed') {
        const slotKept = frame() !== null;
        expect(slotKept).toBe(true);
        shellCells.record('review-slot', 'hidden-then-revealed', { expect: slotKept ? 'runs' : 'dropped', guard: 'M6-originShown', observable: 'review-slot' });
      } else if (boundary === 'precommit-acceptance') {
        shellCells.record('review-slot', 'precommit-acceptance', { expect: reopened === null ? 'refused' : 'runs', guard: 'M6-openReview', observable: 'review-slot' });
      } else {
        const slotGone = frame() === null;
        expect(slotGone).toBe(true);
        shellCells.record('review-slot', boundary, { expect: slotGone ? 'dropped' : 'runs', guard: 'M6-originShown', observable: 'review-slot' });
      }

      const toastsBefore = captureWorldSnapshot().toasts.filter(text => text.includes(SHELL_MESSAGES.savedViewReviewDone.ko)).length;
      const decoyFocus = document.createElement('button');
      decoyFocus.textContent = 'Decoy focus';
      document.body.append(decoyFocus);
      decoyFocus.focus();
      await act(async () => {
        gate.release();
        await settled.promise;
        await flushMicrotasks();
        flushRaf();
      });
      const movedToMain = document.activeElement === document.getElementById('platform-main');
      expect(movedToMain).toBe(false);
      decoyFocus.remove();

      if (isExecutableCell('review-focus', boundary)) {
        shellCells.record('review-focus', boundary, { expect: movedToMain ? 'runs' : 'dropped', guard: 'M6-originLive', observable: 'focus-target' });
      }
      if (isExecutableCell('review-toast', boundary)) {
        const toastsAfter = captureWorldSnapshot().toasts.filter(text => text.includes(SHELL_MESSAGES.savedViewReviewDone.ko)).length;
        const firedToast = toastsAfter > toastsBefore;
        expect(firedToast).toBe(false);
        shellCells.record('review-toast', boundary, { expect: firedToast ? 'runs' : 'dropped', guard: 'M6-handle-isOpen', observable: 'done-toast' });
      }
      if (isExecutableCell('frame-submission', boundary)) {
        if (boundary === 'hidden') {
          await act(async () => { ui.rerender(tree(nextAdapter, 'visible')); await flushMicrotasks(); });
        }
        const liveRegion = screen.queryByRole('region', { name: '승인 검토' });
        const settledBtn = liveRegion ? within(liveRegion).getByRole('button', { name: '승인' }) : null;
        expect(settledBtn).not.toBeNull();
        await waitFor(() => {
          expect(settledBtn).not.toBeDisabled();
          expect(liveRegion ? within(liveRegion).queryByRole('alert') : null).not.toBeNull();
        });
        const alertShown = liveRegion ? within(liveRegion).queryByRole('alert') !== null : false;
        shellCells.record('frame-submission', boundary, { expect: settledBtn && !settledBtn.hasAttribute('disabled') && alertShown ? 'settles' : 'refused', guard: 'M7-settles-always', observable: 'frame-busy' });
      }
    };

    // control
    await runActionAcross('control', () => {});

    // same-visit-edit
    await runActionAcross('same-visit-edit', () => { host.setPage({ page: '2' }); });
    // precommit-acceptance (synchronous before commit)
    await runActionAcross('precommit-acceptance', () => { host.setPage({ page: '3' }); }, { syncPrecommit: true });
    // departure-sync
    await runActionAcross('departure-sync', () => { host.navigate(liveUrl); });
    act(() => { host.navigate(startUrl); });
    await act(async () => { await flushMicrotasks(); });
    // departure-committed
    await runActionAcross('departure-committed', async () => {
      act(() => { host.navigate(liveUrl); });
      await act(async () => { await flushMicrotasks(); });
    });
    act(() => { host.navigate(startUrl); });
    await act(async () => { await flushMicrotasks(); });
    // leave-and-return
    await runActionAcross('leave-and-return', async () => {
      act(() => { host.navigate(liveUrl); });
      await act(async () => { await flushMicrotasks(); });
      act(() => { host.navigate(startUrl); });
      await act(async () => { await flushMicrotasks(); });
    });
    // pop-away-and-back
    await runActionAcross('pop-away-and-back', async () => {
      act(() => { popTo(liveUrl); });
      await act(async () => { await flushMicrotasks(); });
      act(() => { popTo(startUrl); });
      await act(async () => { await flushMicrotasks(); });
    });
    // revision-same-session (same exact session object)
    await runActionAcross('revision-same-session', () => { owned.bump(session); });
    await waitFor(() => expect(host.scope.status).toBe('valid'));
    // session-change
    const nextAdapter = makeControlAdapter(testSession(['platform:view'], { user: { id: 'u2' }, scopes: session.scopes })).adapter;
    await runActionAcross('session-change', async () => {
      await act(async () => { ui.rerender(tree(nextAdapter)); await flushMicrotasks(); });
    });
    await waitFor(() => expect(host.scope.status).toBe('valid'));

    // hidden & hidden-then-revealed (use /open so Activity reveal keeps the review open without restarting required-Scope validation)
    act(() => { host.navigate(`/open?v=1&scopeId=MEM&${period}&roomNames=PHOTO&page=1`); });
    await act(async () => { await flushMicrotasks(); });
    await runActionAcross('hidden', async () => {
      await act(async () => { ui.rerender(tree(nextAdapter, 'hidden')); });
    }, { returnError: true });
    await act(async () => { ui.rerender(tree(nextAdapter, 'visible')); await flushMicrotasks(); });
    await runActionAcross('hidden-then-revealed', async () => {
      await act(async () => { ui.rerender(tree(nextAdapter, 'hidden')); });
      await act(async () => { ui.rerender(tree(nextAdapter, 'visible')); await flushMicrotasks(); });
    }, { returnError: true });

    shellCells.assertComplete();
  });

  it.skipIf(RECORDING)('R4-1: successful approval while hidden by Activity retires the review so reveal shows no zombie review', async () => {
    if (baseView.kind !== 'menu-view') throw new Error('Expected menu view');
    const approved = { ...baseView, id: 'r4-1-req', menuId: 'open', ownerId: 'u9', approval: 'approved' as const };
    const waiting = { ...approved, name: '신청 R4-1', approval: 'pending' as const, menuSchemaVersion: 1, context: { ...baseView.context, roomNames: ['CVD'] }, version: approved.version + 1 };
    const store = createFakeSavedViewStore([approved, waiting]);
    const owned = makeControlAdapter();
    let host!: ReturnType<typeof useHostPlatform>;
    const approvalMod = await import('../approvalReview');
    let openReviewFn: ((r: import('../approvalReview').ApprovalReview) => import('../approvalReview').ReviewHandle | null) | null = null;
    const { useContext } = await import('react');
    function Opener() {
      host = useHostPlatform();
      openReviewFn = useContext(approvalMod.OpenApprovalReview);
      return null;
    }
    const openUrl = `/open?v=1&scopeId=MEM&${period}&roomNames=PHOTO&page=1`;
    window.history.replaceState(null, '', openUrl);
    const tree = (mode: 'visible' | 'hidden') => (
      <Activity mode={mode}>
        <I18nProvider>
          <PlatformProvider registry={registry} adapter={owned.adapter} savedViews={store}>
            <AppShell><Opener /></AppShell>
            <ToastProbe />
          </PlatformProvider>
        </I18nProvider>
      </Activity>
    );
    const ui = render(tree('visible'));
    await act(async () => { await flushMicrotasks(); });

    const actionGate = deferred();
    const actionSettled = deferred();
    let handle: import('../approvalReview').ReviewHandle | null = null;
    act(() => {
      handle = openReviewFn!({
        proposal: { view: waiting, href: openUrl },
        requester: 'u9',
        origin: { visit: host.visit, entry: host.appliedUrl },
        frame: {
          scope: 'MEM', canDecide: true, canApprove: true, canWithdraw: false,
          onAction: async () => {
            await actionGate.promise;
            actionSettled.resolve();
            return { ok: true as const, value: null };
          },
        },
      });
    });
    const region = await screen.findByRole('region', { name: '승인 검토' });
    await userEvent.setup().click(within(region).getByRole('button', { name: '승인' }));

    await act(async () => { ui.rerender(tree('hidden')); });
    await act(async () => {
      actionGate.release();
      await actionSettled.promise;
      await flushMicrotasks();
    });
    expect(handle!.isOpen()).toBe(false);

    await act(async () => { ui.rerender(tree('visible')); await flushMicrotasks(); });
    expect(frame()).toBeNull();
    expect(handle!.isOpen()).toBe(false);
  });

  it.skipIf(RECORDING)('R4-2a: restoring page=1 after a render-removed review does not revive the old handle, toast, or withdraw', async () => {
    if (baseView.kind !== 'menu-view') throw new Error('Expected menu view');
    const approved = { ...baseView, id: 'r4-2a-req', ownerId: 'u1', approval: 'approved' as const };
    const waiting = { ...approved, name: '내 신청 R4-2a', approval: 'pending' as const, menuSchemaVersion: 1, context: { ...baseView.context, roomNames: ['CVD'] }, version: approved.version + 1 };
    const store = createFakeSavedViewStore([approved, waiting]);
    store.caps.set(waiting.id, { ...ALL, canWithdraw: true });
    const owned = makeControlAdapter();
    let host!: ReturnType<typeof useHostPlatform>;
    function Probe() {
      host = useHostPlatform();
      useSavedViewSupport(baseSupport);
      return null;
    }
    const startUrl = `/?v=1&scopeId=MEM&${period}&roomNames=PHOTO&page=1`;
    localStorage.setItem('platform:query-bar-collapsed:v1:u1:home', 'false');
    window.history.replaceState(null, '', startUrl);
    render(
      <I18nProvider>
        <PlatformProvider registry={registry} adapter={owned.adapter} savedViews={store}>
          <AppShell>
            <Probe />
            <GlobalContextBar />
          </AppShell>
          <ToastProbe />
        </PlatformProvider>
      </I18nProvider>,
    );
    await waitFor(() => expect(host.scope.status).toBe('valid'));
    const mainEl = document.getElementById('platform-main');
    if (mainEl) Object.defineProperty(mainEl, 'scrollTo', { configurable: true, value: () => {} });

    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /^저장된 뷰:/, hidden: true }));
    await user.click(await screen.findByRole('button', { name: '뷰 관리' }));
    const dialog = within(await screen.findByRole('dialog', { name: '뷰 관리' }));
    await user.click(dialog.getByRole('radio', { name: '승인 대기' }));
    await user.click(await dialog.findByRole('button', { name: /^내 신청 R4-2a(?! 동작)/ }));
    const origWithdraw = store.withdraw!.bind(store);
    const withdrawSpy = vi.spyOn(store, 'withdraw').mockImplementation(origWithdraw);
    const readGate = deferred();
    let holdRead = false;
    const origRead = store.get.bind(store);
    vi.spyOn(store, 'get').mockImplementation(async id => {
      if (holdRead) await readGate.promise;
      return origRead(id);
    });
    await user.click(dialog.getByRole('button', { name: '검토 열기' }));
    const region = await screen.findByRole('region', { name: '승인 검토' });
    holdRead = true;
    await user.click(within(region).getByRole('button', { name: SHELL_MESSAGES.savedViewWithdraw.ko }));

    // Commit page=2 (review disappears), then restore page=1 without reopening.
    act(() => { host.setPage({ page: '2' }); });
    await act(async () => { await flushMicrotasks(); });
    expect(frame()).toBeNull();

    act(() => { host.setPage({ page: '1' }); });
    await act(async () => { await flushMicrotasks(); });
    expect(frame()).toBeNull();

    await act(async () => {
      readGate.release();
      await flushMicrotasks();
    });
    expect(withdrawSpy).not.toHaveBeenCalled();
    expect(captureWorldSnapshot().toasts.some(text => text.includes(SHELL_MESSAGES.savedViewReviewDone.ko))).toBe(false);
  });

  it.skipIf(RECORDING)('R4-2b: restoring required Scope validity after invalidation does not revive the old handle', async () => {
    if (baseView.kind !== 'menu-view') throw new Error('Expected menu view');
    const approved = { ...baseView, id: 'r4-2b-req', ownerId: 'u9', approval: 'approved' as const };
    const waiting = { ...approved, name: '신청 R4-2b', approval: 'pending' as const, menuSchemaVersion: 1, context: { ...baseView.context, roomNames: ['CVD'] }, version: approved.version + 1 };
    const store = createFakeSavedViewStore([approved, waiting]);
    const owned = makeControlAdapter();
    const validateGate = deferred();
    let holdValidate = false;
    const origValidate = owned.adapter.validateScope.bind(owned.adapter);
    vi.spyOn(owned.adapter, 'validateScope').mockImplementation(async (scopeId, signal) => {
      if (holdValidate) await validateGate.promise;
      return origValidate(scopeId, signal);
    });
    let host!: ReturnType<typeof useHostPlatform>;
    const approvalMod = await import('../approvalReview');
    let openReviewFn: ((r: import('../approvalReview').ApprovalReview) => import('../approvalReview').ReviewHandle | null) | null = null;
    const { useContext } = await import('react');
    function Opener() {
      host = useHostPlatform();
      useSavedViewSupport(baseSupport);
      openReviewFn = useContext(approvalMod.OpenApprovalReview);
      return null;
    }
    const startUrl = `/?v=1&scopeId=MEM&${period}&roomNames=PHOTO&page=1`;
    window.history.replaceState(null, '', startUrl);
    render(
      <I18nProvider>
        <PlatformProvider registry={registry} adapter={owned.adapter} savedViews={store}>
          <AppShell><Opener /></AppShell>
          <ToastProbe />
        </PlatformProvider>
      </I18nProvider>,
    );
    await waitFor(() => expect(host.scope.status).toBe('valid'));

    let handle: import('../approvalReview').ReviewHandle | null = null;
    act(() => {
      handle = openReviewFn!({
        proposal: { view: waiting, href: startUrl },
        requester: 'u9',
        origin: { visit: host.visit, entry: host.appliedUrl },
        frame: { scope: 'MEM', canDecide: true, canApprove: true, canWithdraw: false, onAction: async () => ({ ok: true as const, value: null }) },
      });
    });
    expect(handle!.isOpen()).toBe(true);

    holdValidate = true;
    act(() => { host.retryScope(); });
    await act(async () => { await flushMicrotasks(); });
    expect(host.scope.status).toBe('validating');
    expect(frame()).toBeNull();

    await act(async () => {
      validateGate.release();
      await flushMicrotasks();
    });
    await waitFor(() => expect(host.scope.status).toBe('valid'));
    expect(frame()).toBeNull();
    expect(handle!.isOpen()).toBe(false);
  });
});
