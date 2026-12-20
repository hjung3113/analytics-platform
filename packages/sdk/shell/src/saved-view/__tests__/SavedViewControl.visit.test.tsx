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

  it.skipIf(RECORDING)('checks the shared Thing × Boundary table has zero todo cells', () => {
    const matrix = JSON.parse(readFileSync(resolve(__dirname, '../../../../kernel/src/platform/__tests__/visit-table.json'), 'utf8')) as {
      things: string[];
      boundaries: string[];
      table: Record<string, Record<string, Record<string, unknown>>>;
    };
    let cells = 0;
    const todos: string[] = [];
    for (const thing of matrix.things) {
      for (const boundary of matrix.boundaries) {
        cells += 1;
        const cell = matrix.table[thing]?.[boundary];
        if (!cell) throw new Error(`Missing cell ${thing} × ${boundary}`);
        if ('todo' in cell) todos.push(`${thing} × ${boundary}`);
      }
    }
    expect(cells).toBe(matrix.things.length * matrix.boundaries.length);
    expect(todos).toEqual([]);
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
});
