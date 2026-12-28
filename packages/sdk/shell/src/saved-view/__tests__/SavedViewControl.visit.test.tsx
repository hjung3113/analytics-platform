import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { House } from 'lucide-react';
import { Activity, useContext } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupId, spaceId, type PlatformAdapter, type SavedViewSupport, type Session } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry, useSavedViewSupport } from '@ap/kernel';
import { PaneScreenProvider, useHostPlatform, type PaneScreen } from '@ap/kernel/host';
import { ToastProbe, createFakeSavedViewStore, memoryStorage, noContext, testAdapter, testSavedView, testSession, testSpace, testViewCapabilities as ALL } from '@ap/kernel/testing';
import { GlobalContextBar } from '../../context/GlobalContextBar';
import { AppShell } from '../../frame/AppShell';
import { SHELL_MESSAGES } from '../../messages';
import { SAVED_VIEW_MESSAGES } from '../text';
import { OpenApprovalReview, type ApprovalReview, type ReviewHandle } from '../approvalReview';
import { REVIEW_PARTS } from '../reviewParts';

function Conditions() { return <p>{useHostPlatform().global.roomNames?.join(',') ?? '기존 화면'}</p>; }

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
const doneToasts = () =>
  Array.from(document.querySelectorAll('[data-toast-item]'))
    .map(el => (el.textContent ?? '').trim())
    .filter(text => text.includes(SAVED_VIEW_MESSAGES.savedViewReviewDone.ko));

function stubRaf() {
  const rafQueue = new Map<number, FrameRequestCallback>();
  let nextId = 0;
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    const id = ++nextId;
    rafQueue.set(id, cb);
    return id;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => { rafQueue.delete(id); });
  return () => {
    const callbacks = [...rafQueue.values()];
    rafQueue.clear();
    for (const cb of callbacks) cb(0);
  };
}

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
    ui, user, store, owned, waiting, approved, startUrl,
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

function setupOpener(menu: 'home' | 'open' = 'home', shellUnderActivityOnly = false) {
  if (baseView.kind !== 'menu-view') throw new Error('Expected menu view');
  const approved = { ...baseView, id: `${menu}-req`, menuId: menu, ownerId: 'u9', approval: 'approved' as const };
  const waiting = { ...approved, name: '신청', approval: 'pending' as const, menuSchemaVersion: 1, context: { ...baseView.context, roomNames: ['CVD'] }, version: approved.version + 1 };
  const store = createFakeSavedViewStore([approved, waiting]);
  const owned = makeControlAdapter();
  let host!: ReturnType<typeof useHostPlatform>;
  let openReviewFn: ((r: ApprovalReview) => ReviewHandle | null) | null = null;
  function Opener() {
    host = useHostPlatform();
    useSavedViewSupport({ ...baseSupport, menuId: menu });
    openReviewFn = useContext(OpenApprovalReview);
    return null;
  }
  const startUrl = `${menu === 'open' ? '/open' : '/'}?v=1&scopeId=MEM&${period}&roomNames=PHOTO&page=1`;
  window.history.replaceState(null, '', startUrl);
  const tree = (mode: 'visible' | 'hidden' = 'visible', shellKey = 'shell') => shellUnderActivityOnly ? (
    <I18nProvider>
      <PlatformProvider registry={registry} adapter={owned.adapter} savedViews={store}>
        <Activity mode={mode}><AppShell key={shellKey}><Opener /></AppShell></Activity>
        <ToastProbe />
      </PlatformProvider>
    </I18nProvider>
  ) : (
    <Activity mode={mode}>
      <I18nProvider>
        <PlatformProvider registry={registry} adapter={owned.adapter} savedViews={store}>
          <AppShell key={shellKey}><Opener /></AppShell>
          <ToastProbe />
        </PlatformProvider>
      </I18nProvider>
    </Activity>
  );
  const ui = render(tree('visible'));
  return {
    ui, store, owned, waiting, approved, startUrl, tree,
    getHost: () => host,
    open: (r: ApprovalReview) => openReviewFn!(r),
  };
}

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  localStorage.setItem('platform:query-bar-collapsed:v1:u1:home', 'false');
  localStorage.setItem('platform:query-bar-collapsed:v1:u1:open', 'false');
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  window.sessionStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

describe('P17 & P5: approval review pending reads', () => {
  it.each(['departure', 'pop', 'session', 'revision', 'hide', 'same-visit-edit'] as const)('P17: refuses pending read after %s without error notice', async kind => {
    const ctx = setupApproval();
    const button = await ctx.openManageAndGetReviewButton();
    const original = ctx.getHost().appliedUrl;
    const altMenu = `/live?v=1&scopeId=MEM&${period}&roomNames=PHOTO&page=1`;
    const gate = deferred();
    const settled = deferred();
    if (kind === 'pop') {
      vi.spyOn(ctx.store, 'get').mockImplementation(async () => {
        await gate.promise;
        try { throw new Error('boom'); } finally { settled.resolve(); }
      });
    } else {
      const origGet = ctx.store.get.bind(ctx.store);
      vi.spyOn(ctx.store, 'get').mockImplementation(async id => {
        await gate.promise;
        try { return await origGet(id); } finally { settled.resolve(); }
      });
    }
    await ctx.user.click(button);
    await act(async () => { await flushMicrotasks(); });

    if (kind === 'departure') {
      act(() => { ctx.getHost().navigate(altMenu); });
    } else if (kind === 'pop') {
      act(() => { popTo(original.replace('page=1', 'page=2')); popTo(original); });
    } else if (kind === 'session') {
      ctx.replaceAdapter(makeControlAdapter(testSession(['platform:view'], { user: { id: 'u1' }, scopes: session.scopes })).adapter);
    } else if (kind === 'revision') {
      act(() => { ctx.owned.bump(session); });
    } else if (kind === 'hide') {
      await act(async () => { ctx.setActivity('hidden'); });
    } else {
      act(() => { ctx.getHost().setPage({ page: '2' }); });
    }
    const dialogBeforeRelease = manageDialog() !== null;
    await act(async () => {
      await flushMicrotasks();
      gate.release();
      await settled.promise;
      await flushMicrotasks();
    });
    if (kind === 'hide') await act(async () => { ctx.setActivity('visible'); await flushMicrotasks(); });

    expect(frame()).toBeNull();
    expect(errorNotice()).toBeNull();
    expect(manageDialog() !== null).toBe(kind === 'departure' ? false : dialogBeforeRelease);
  });

  it('P17: admits same-visit page round-trip and detail expansion, refuses A->B->A in one batch', async () => {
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
    act(() => {
      const before = ctx.getHost().visit;
      ctx.getHost().navigate(`/live?v=1&scopeId=MEM&${period}&roomNames=PHOTO&page=1`);
      ctx.getHost().navigate(original);
      expect(before.isCurrent()).toBe(false);
    });
    await act(async () => { gate.release(); await settled.promise; await flushMicrotasks(); });
    expect(frame()).toBeNull();
    expect(manageDialog()).not.toBeNull();

    // Detail expansion toggle keeps review open.
    const gate2 = deferred();
    const settled2 = deferred();
    vi.spyOn(ctx.store, 'get').mockImplementation(async id => {
      await gate2.promise;
      try { return await origGet(id); } finally { settled2.resolve(); }
    });
    await ctx.user.click(within(manageDialog()!).getByRole('button', { name: '검토 열기' }));
    await act(async () => { await flushMicrotasks(); });
    act(() => { ctx.getHost().setDetailExpanded(true); });
    await act(async () => { gate2.release(); await settled2.promise; await flushMicrotasks(); });
    expect(frame()).not.toBeNull();
  });

  it('P5: keeps Manage open when a same-visit page edit happens before React commits the held list read', async () => {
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
      await flushMicrotasks();
    });
    expect(ctx.getHost().appliedUrl).toContain('page=2');
    expect(frame()).toBeNull();
    expect(manageDialog()).not.toBeNull();
    expect(errorNotice()).toBeNull();
  });
});

describe('P14: openReview checks live required Scope', () => {
  it('N-10: refuses review admission and keeps Manage open while required Scope is validating', async () => {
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

    holdValidate = true;
    act(() => { ctx.getHost().retryScope(); });
    await act(async () => { await flushMicrotasks(); });
    expect(ctx.getHost().scope.status).toBe('validating');

    await act(async () => { listGate.release(); await listSettled.promise; await flushMicrotasks(); });
    expect(frame()).toBeNull();
    expect(manageDialog()).not.toBeNull();
    validateGate.release();
  });

  it('F2: retryScope then openReview in one batch refuses admission via live Scope read', async () => {
    const ctx = setupOpener('home');
    await waitFor(() => expect(ctx.getHost().scope.status).toBe('valid'));
    const validateGate = deferred();
    const origValidate = ctx.owned.adapter.validateScope.bind(ctx.owned.adapter);
    vi.spyOn(ctx.owned.adapter, 'validateScope').mockImplementation(async (scopeId, signal) => {
      await validateGate.promise;
      return origValidate(scopeId, signal);
    });
    let handle: ReviewHandle | null = null;
    const retainedRetry = ctx.getHost().retryScope;
    const origin = { visit: ctx.getHost().visit, entry: ctx.getHost().appliedUrl };
    act(() => {
      retainedRetry();
      handle = ctx.open({
        proposal: { view: ctx.waiting, href: ctx.startUrl },
        requester: 'u9',
        origin,
        parts: REVIEW_PARTS, frame: { scope: 'MEM', canDecide: true, canApprove: true, canWithdraw: false, onAction: async () => ({ ok: true as const, value: null }) },
      });
    });
    expect(handle).toBeNull();
    expect(frame()).toBeNull();
    validateGate.release();
  });
});

describe('P7, P8, P10, P18 & R5-1: single review slot store', () => {
  it('N-12 (P8): keeps an open review shown across Activity hide and reveal when origin stays eligible', async () => {
    const ctx = setupOpener('open');
    await act(async () => { await flushMicrotasks(); });
    act(() => {
      ctx.open({
        proposal: { view: ctx.waiting, href: ctx.startUrl },
        requester: 'u9',
        origin: { visit: ctx.getHost().visit, entry: ctx.getHost().appliedUrl },
        parts: REVIEW_PARTS, frame: { scope: 'MEM', canDecide: true, canApprove: true, canWithdraw: false, onAction: async () => ({ ok: true as const, value: null }) },
      });
    });
    expect(await screen.findByRole('region', { name: '승인 검토' })).toBeVisible();
    await act(async () => { ctx.ui.rerender(ctx.tree('hidden')); });
    expect(ctx.getHost().visit.isCurrent()).toBe(false);
    act(() => { ctx.getHost().setDetailExpanded(true); });
    expect(screen.queryByRole('region', { name: '승인 검토', hidden: true })).not.toBeNull();
    await act(async () => { ctx.ui.rerender(ctx.tree('visible')); await flushMicrotasks(); });
    expect(ctx.getHost().visit.isCurrent()).toBe(true);
    expect(frame()).not.toBeNull();
  });

  it('R4-1 & hidden failure (P6): hidden approval retires slot on success with zero done toast and settles error on failure', async () => {
    const ctx = setupOpener('open');
    await act(async () => { await flushMicrotasks(); });
    const runHidden = async (ok: boolean) => {
      const gate = deferred();
      const settled = deferred();
      let handle: ReviewHandle | null = null;
      const openerToast = ctx.getHost().toast;
      act(() => {
        handle = ctx.open({
          proposal: { view: ctx.waiting, href: ctx.startUrl },
          requester: 'u9',
          origin: { visit: ctx.getHost().visit, entry: ctx.getHost().appliedUrl },
          parts: REVIEW_PARTS, frame: {
            scope: 'MEM', canDecide: true, canApprove: true, canWithdraw: false,
            onAction: async () => {
              await gate.promise;
              settled.resolve();
              if (ok && handle?.isOpen()) openerToast(SAVED_VIEW_MESSAGES.savedViewReviewDone.ko);
              return ok ? { ok: true as const, value: null } : { ok: false as const, reason: 'unavailable' as const };
            },
          },
        });
      });
      const region = await screen.findByRole('region', { name: '승인 검토' });
      await userEvent.setup().click(within(region).getByRole('button', { name: '승인' }));
      await act(async () => { ctx.ui.rerender(ctx.tree('hidden')); });
      await act(async () => { gate.release(); await settled.promise; await flushMicrotasks(); });
      expect(handle!.isOpen()).toBe(false);
      await act(async () => { ctx.ui.rerender(ctx.tree('visible')); await flushMicrotasks(); });
      expect(doneToasts()).toEqual([]);
      if (ok) {
        expect(frame()).toBeNull();
        expect(handle!.isOpen()).toBe(false);
      } else {
        const live = await screen.findByRole('region', { name: '승인 검토' });
        expect(within(live).getByRole('button', { name: '승인' })).toBeEnabled();
        expect(within(live).getByRole('alert')).toBeVisible();
      }
    };
    await runHidden(true);
    await runHidden(false);
  });

  it('R4-2a (P18) & R5-1: page 1->2->1 (visible and hidden AppShell) retires the review and blocks withdraw', async () => {
    for (const hideShell of [false, true]) {
      const approved = { ...(baseView as Extract<typeof baseView, { kind: 'menu-view' }>), id: `r5-${hideShell}`, menuId: 'open', ownerId: 'u1', approval: 'approved' as const };
      const waiting = { ...approved, name: `내 신청 ${hideShell}`, approval: 'pending' as const, menuSchemaVersion: 1, context: { ...(baseView as Extract<typeof baseView, { kind: 'menu-view' }>).context, roomNames: ['CVD'] }, version: approved.version + 1 };
      const store = createFakeSavedViewStore([approved, waiting]);
      store.caps.set(waiting.id, { ...ALL, canWithdraw: true });
      const owned = makeControlAdapter();
      let host!: ReturnType<typeof useHostPlatform>;
      let openReviewFn: ((r: ApprovalReview) => ReviewHandle | null) | null = null;
      function Probe() {
        host = useHostPlatform();
        useSavedViewSupport({ ...baseSupport, menuId: 'open' });
        openReviewFn = useContext(OpenApprovalReview);
        return null;
      }
      const openUrl = `/open?v=1&scopeId=MEM&${period}&roomNames=PHOTO&page=1`;
      window.history.replaceState(null, '', openUrl);
      const tree = (mode: 'visible' | 'hidden') => (
        <I18nProvider>
          <PlatformProvider registry={registry} adapter={owned.adapter} savedViews={store}>
            <Activity mode={mode}><AppShell><Probe /><GlobalContextBar /></AppShell></Activity>
            <ToastProbe />
          </PlatformProvider>
        </I18nProvider>
      );
      const ui = render(tree('visible'));
      await act(async () => { await flushMicrotasks(); });
      const mainEl = document.getElementById('platform-main');
      if (mainEl) Object.defineProperty(mainEl, 'scrollTo', { configurable: true, value: () => {} });

      const user = userEvent.setup();
      await user.click(await screen.findByRole('button', { name: /^저장된 뷰:/, hidden: true }));
      await user.click(await screen.findByRole('button', { name: '뷰 관리' }));
      const dialog = within(await screen.findByRole('dialog', { name: '뷰 관리' }));
      await user.click(dialog.getByRole('radio', { name: '승인 대기' }));
      await user.click(await dialog.findByRole('button', { name: new RegExp(`^내 신청 ${hideShell}(?! 동작)`) }));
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

      if (hideShell) await act(async () => { ui.rerender(tree('hidden')); });
      act(() => { host.setPage({ page: '2' }); });
      await act(async () => { await flushMicrotasks(); });
      act(() => { host.setPage({ page: '1' }); });
      await act(async () => { await flushMicrotasks(); });
      if (hideShell) await act(async () => { ui.rerender(tree('visible')); await flushMicrotasks(); });

      expect(frame()).toBeNull();
      await act(async () => { readGate.release(); await flushMicrotasks(); });
      expect(withdrawSpy).not.toHaveBeenCalled();
      expect(doneToasts()).toEqual([]);

      // Direct handle check on the same sequence.
      let handle: ReviewHandle | null = null;
      act(() => {
        handle = openReviewFn!({
          proposal: { view: waiting, href: openUrl },
          requester: 'u1',
          origin: { visit: host.visit, entry: host.appliedUrl },
          parts: REVIEW_PARTS, frame: { scope: 'MEM', canDecide: true, canApprove: false, canWithdraw: true, onAction: async () => ({ ok: true as const, value: null }) },
        });
      });
      expect(handle!.isOpen()).toBe(true);
      if (hideShell) await act(async () => { ui.rerender(tree('hidden')); });
      act(() => { host.setPage({ page: '2' }); });
      await act(async () => { await flushMicrotasks(); });
      act(() => { host.setPage({ page: '1' }); });
      await act(async () => { await flushMicrotasks(); });
      if (hideShell) await act(async () => { ui.rerender(tree('visible')); await flushMicrotasks(); });
      expect(frame()).toBeNull();
      expect(handle!.isOpen()).toBe(false);
      cleanup();
      vi.restoreAllMocks();
    }
  });

  it('R4-2b: restoring required Scope validity after invalidation does not revive the old handle', async () => {
    const ctx = setupOpener('home');
    await waitFor(() => expect(ctx.getHost().scope.status).toBe('valid'));
    const validateGate = deferred();
    let holdValidate = false;
    const origValidate = ctx.owned.adapter.validateScope.bind(ctx.owned.adapter);
    vi.spyOn(ctx.owned.adapter, 'validateScope').mockImplementation(async (scopeId, signal) => {
      if (holdValidate) await validateGate.promise;
      return origValidate(scopeId, signal);
    });
    let handle: ReviewHandle | null = null;
    act(() => {
      handle = ctx.open({
        proposal: { view: ctx.waiting, href: ctx.startUrl },
        requester: 'u9',
        origin: { visit: ctx.getHost().visit, entry: ctx.getHost().appliedUrl },
        parts: REVIEW_PARTS, frame: { scope: 'MEM', canDecide: true, canApprove: true, canWithdraw: false, onAction: async () => ({ ok: true as const, value: null }) },
      });
    });
    expect(handle!.isOpen()).toBe(true);
    holdValidate = true;
    act(() => { ctx.getHost().retryScope(); });
    await act(async () => { await flushMicrotasks(); });
    expect(ctx.getHost().scope.status).toBe('validating');
    expect(frame()).toBeNull();
    await act(async () => { validateGate.release(); await flushMicrotasks(); });
    await waitFor(() => expect(ctx.getHost().scope.status).toBe('valid'));
    expect(frame()).toBeNull();
    expect(handle!.isOpen()).toBe(false);
  });

  it('R3-4 (P7): opening review B cancels review A deferred close focus', async () => {
    const flushRaf = stubRaf();
    const ctx = setupApproval();
    const buttonA = await ctx.openManageAndGetReviewButton();
    await ctx.user.click(buttonA);
    const reviewA = await screen.findByRole('region', { name: '승인 검토' });
    await ctx.user.click(within(reviewA).getByRole('button', { name: '검토 닫기' }));

    const buttonB = await ctx.openManageAndGetReviewButton();
    await ctx.user.click(buttonB);
    const reviewB = await screen.findByRole('region', { name: '승인 검토' });
    const closeB = within(reviewB).getByRole('button', { name: '검토 닫기' });
    expect(document.activeElement).toBe(closeB);
    act(() => { flushRaf(); });
    expect(document.activeElement).toBe(closeB);
  });

  it('F5b (P7): retained approved toggle for slot A cannot toggle slot B installed before commit', async () => {
    const ctx = setupOpener('home');
    await waitFor(() => expect(ctx.getHost().scope.status).toBe('valid'));
    const makeReview = (name: string): ApprovalReview => ({
      proposal: { view: { ...ctx.waiting, name }, href: ctx.startUrl },
      approved: { view: ctx.approved, href: ctx.startUrl },
      requester: 'u9',
      origin: { visit: ctx.getHost().visit, entry: ctx.getHost().appliedUrl },
      parts: REVIEW_PARTS, frame: { scope: 'MEM', canDecide: true, canApprove: true, canWithdraw: false, onAction: async () => ({ ok: true as const, value: null }) },
    });
    act(() => { ctx.open(makeReview('신청 A')); });
    const aside = await screen.findByRole('complementary', { name: '승인 검토' });
    const toggleBtn = within(aside).getByRole('button', { name: /승인본|현재 승인본/ });
    const reactPropsKey = Object.keys(toggleBtn).find(k => k.startsWith('__reactProps$'))!;
    const staleOnClick = (toggleBtn as unknown as Record<string, { onClick: () => void }>)[reactPropsKey]!.onClick;

    act(() => { ctx.open(makeReview('신청 B')); staleOnClick(); });
    const regionB = await screen.findByRole('region', { name: '승인 검토' });
    expect(within(regionB).getByText('신청 B')).toBeVisible();
    expect(within(regionB).getByRole('status')).toHaveTextContent(SHELL_MESSAGES.savedViewReviewProposal.ko);
  });

  it('N-11 (P10): replacing review A with review B resets ApprovalReviewFrame state', async () => {
    const ctx = setupOpener('home');
    await waitFor(() => expect(ctx.getHost().scope.status).toBe('valid'));
    const gateA = deferred();
    const settledA = deferred();
    const makeReview = (name: string, onAction: () => Promise<{ ok: false; reason: 'unavailable' }>): ApprovalReview => ({
      proposal: { view: { ...ctx.waiting, name }, href: ctx.startUrl },
      requester: 'u9',
      origin: { visit: ctx.getHost().visit, entry: ctx.getHost().appliedUrl },
      parts: REVIEW_PARTS, frame: { scope: 'MEM', canDecide: true, canApprove: true, canWithdraw: false, onAction },
    });
    act(() => {
      ctx.open(makeReview('신청 A', async () => { await gateA.promise; settledA.resolve(); return { ok: false, reason: 'unavailable' }; }));
    });
    const regionA = await screen.findByRole('region', { name: '승인 검토' });
    await userEvent.setup().click(within(regionA).getByRole('button', { name: '승인' }));
    expect(within(regionA).getByRole('button', { name: '검토 닫기' })).toBeDisabled();

    act(() => { ctx.open(makeReview('신청 B', async () => ({ ok: false, reason: 'unavailable' }))); });
    const regionB = await screen.findByRole('region', { name: '승인 검토' });
    expect(within(regionB).getByText('신청 B')).toBeVisible();
    expect(within(regionB).getByRole('button', { name: '검토 닫기' })).toBeEnabled();

    await act(async () => { gateA.release(); await settledA.promise; await flushMicrotasks(); });
    expect(within(regionB).getByRole('button', { name: '검토 닫기' })).toBeEnabled();
    expect(within(regionB).queryByRole('alert')).toBeNull();
  });

  it('F4: remounting AppShell at the same address retires old slot and late close never focuses replacement Shell', async () => {
    const flushRaf = stubRaf();
    const ctx = setupOpener('home');
    await waitFor(() => expect(ctx.getHost().scope.status).toBe('valid'));
    const actionGate = deferred();
    const actionSettled = deferred();
    let handleA: ReviewHandle | null = null;
    act(() => {
      handleA = ctx.open({
        proposal: { view: ctx.waiting, href: ctx.startUrl },
        requester: 'u9',
        origin: { visit: ctx.getHost().visit, entry: ctx.getHost().appliedUrl },
        parts: REVIEW_PARTS, frame: {
          scope: 'MEM', canDecide: true, canApprove: true, canWithdraw: false,
          onAction: async () => { await actionGate.promise; actionSettled.resolve(); return { ok: true as const, value: null }; },
        },
      });
    });
    await userEvent.setup().click(within(await screen.findByRole('region', { name: '승인 검토' })).getByRole('button', { name: '승인' }));

    await act(async () => { ctx.ui.rerender(ctx.tree('visible', 'shell-b')); await flushMicrotasks(); });
    expect(handleA!.isOpen()).toBe(false);
    const controlB = document.createElement('button');
    document.body.append(controlB);
    controlB.focus();
    await act(async () => { actionGate.release(); await actionSettled.promise; await flushMicrotasks(); flushRaf(); });
    expect(document.activeElement).toBe(controlB);
    controlB.remove();
  });
});

describe('P9 & P13: deferred focus, ReviewHandle, and completion toast', () => {
  it('P9: focuses main only when staying on origin, never after leaving or navigating before rAF', async () => {
    const flushRaf = stubRaf();
    const ctx = setupApproval();
    const button = await ctx.openManageAndGetReviewButton();
    await ctx.user.click(button);
    await ctx.user.click(within(await screen.findByRole('region', { name: '승인 검토' })).getByRole('button', { name: '검토 닫기' }));
    act(() => { flushRaf(); });
    expect(document.activeElement).toBe(document.getElementById('platform-main'));

    // Navigate between closeReview and its animation frame.
    const button2 = await ctx.openManageAndGetReviewButton();
    await ctx.user.click(button2);
    await ctx.user.click(within(await screen.findByRole('region', { name: '승인 검토' })).getByRole('button', { name: '검토 닫기' }));
    act(() => { ctx.getHost().navigate(`/live?v=1&scopeId=MEM&${period}&roomNames=PHOTO&page=1`); });
    const controlB = document.createElement('button');
    document.body.append(controlB);
    controlB.focus();
    act(() => { flushRaf(); });
    expect(document.activeElement).toBe(controlB);
    controlB.remove();
  });

  it('P9 & P13: pending approval resolving after departure keeps focus on B and emits zero done toast', async () => {
    const flushRaf = stubRaf();
    const ctx = setupApproval();
    const button = await ctx.openManageAndGetReviewButton();
    const origDecide = ctx.store.decide.bind(ctx.store);
    const decideGate = deferred();
    const decideSettled = deferred();
    let decideResult: Awaited<ReturnType<typeof origDecide>> | undefined;
    vi.spyOn(ctx.store, 'decide').mockImplementation(async (id, decision, note, opts) => {
      await decideGate.promise;
      try { decideResult = await origDecide(id, decision, note, opts); return decideResult; }
      finally { decideSettled.resolve(); }
    });
    await ctx.user.click(button);
    await ctx.user.click(within(await screen.findByRole('region', { name: '승인 검토' })).getByRole('button', { name: '승인' }));
    await act(async () => { await flushMicrotasks(); });

    act(() => { ctx.getHost().navigate(`/live?v=1&scopeId=MEM&${period}&roomNames=PHOTO&page=1`); });
    const controlB = document.createElement('button');
    document.body.append(controlB);
    controlB.focus();
    await act(async () => { decideGate.release(); await decideSettled.promise; await flushMicrotasks(); flushRaf(); });
    expect(decideResult?.ok).toBe(true);
    expect(document.activeElement).toBe(controlB);
    expect(doneToasts()).toEqual([]);
    controlB.remove();
  });

  it('P13 & F5a: replacing or reopening exact same review payload mints a new slot id and invalidates the old handle', async () => {
    const ctx = setupOpener('home');
    await waitFor(() => expect(ctx.getHost().scope.status).toBe('valid'));
    const samePayload: ApprovalReview = {
      proposal: { view: ctx.waiting, href: ctx.startUrl },
      requester: 'u9',
      origin: { visit: ctx.getHost().visit, entry: ctx.getHost().appliedUrl },
      parts: REVIEW_PARTS, frame: { scope: 'MEM', canDecide: true, canApprove: true, canWithdraw: false, onAction: async () => ({ ok: true as const, value: null }) },
    };
    let h1: ReviewHandle | null = null;
    let h2: ReviewHandle | null = null;
    act(() => { h1 = ctx.open(samePayload); });
    expect(h1!.isOpen()).toBe(true);
    act(() => { h2 = ctx.open(samePayload); });
    expect(h1!.isOpen()).toBe(false);
    expect(h2!.isOpen()).toBe(true);
  });

  it('F5c: done toast follows the Shell review slot even when the initiating SavedViewControl unmounts', async () => {
    if (baseView.kind !== 'menu-view') throw new Error('Expected menu view');
    const approved = { ...baseView, id: 'f5c-req', ownerId: 'u9', approval: 'approved' as const };
    const waiting = { ...approved, name: '공식 신청', approval: 'pending' as const, menuSchemaVersion: 1, context: { ...baseView.context, roomNames: ['CVD'] }, version: approved.version + 1 };
    const store = createFakeSavedViewStore([approved, waiting]);
    store.caps.set(waiting.id, { ...ALL, canApprove: true });
    store.requests = [{ viewId: waiting.id, requestedBy: 'u9', requestedAt: 1, targetVersion: waiting.version, changes: [], approvedCopy: approved }];
    const owned = makeControlAdapter();
    let host!: ReturnType<typeof useHostPlatform>;
    function Probe() { host = useHostPlatform(); useSavedViewSupport(baseSupport); return null; }
    window.history.replaceState(null, '', `/?v=1&scopeId=MEM&${period}&roomNames=PHOTO&page=1`);
    const tree = (showBar: boolean) => (
      <I18nProvider>
        <PlatformProvider registry={registry} adapter={owned.adapter} savedViews={store}>
          <AppShell><Probe />{showBar ? <GlobalContextBar /> : null}</AppShell>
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
    await user.click(within(await screen.findByRole('region', { name: '승인 검토' })).getByRole('button', { name: '승인' }));

    await act(async () => { ui.rerender(tree(false)); await flushMicrotasks(); });
    expect(frame()).not.toBeNull();
    await act(async () => { decideGate.release(); await decideSettled.promise; await flushMicrotasks(); });
    expect(doneToasts().length).toBe(1);
  });
});

describe('S1-S3: controlled PaneScreenProvider review slot under Activity (DESIGN3)', () => {
  function setupControlledPane() {
    if (baseView.kind !== 'menu-view') throw new Error('Expected menu view');
    const approved = { ...baseView, id: 'pane-req', menuId: 'open', ownerId: 'u1', approval: 'approved' as const };
    const waiting = { ...approved, name: '칸 신청', approval: 'pending' as const, menuSchemaVersion: 1, context: { ...baseView.context, roomNames: ['CVD'] }, version: approved.version + 1 };
    const store = createFakeSavedViewStore([approved, waiting]);
    store.caps.set(waiting.id, { ...ALL, canWithdraw: true });
    const owned = makeControlAdapter();
    let paneHost!: ReturnType<typeof useHostPlatform>;
    let openReviewFn: ((r: ApprovalReview) => ReviewHandle | null) | null = null;
    function Opener() {
      paneHost = useHostPlatform();
      useSavedViewSupport({ ...baseSupport, menuId: 'open' });
      openReviewFn = useContext(OpenApprovalReview);
      return null;
    }
    const startUrl = `/open?v=1&scopeId=MEM&${period}&roomNames=PHOTO&page=2`;
    window.history.replaceState(null, '', startUrl);
    const makePaneScreen = (page: string): PaneScreen => ({
      menuId: 'open',
      params: {},
      query: `?v=1&scopeId=MEM&${period}&roomNames=PHOTO&page=${page}`,
    });
    const tree = (mode: 'visible' | 'hidden', page: string) => (
      <I18nProvider>
        <PlatformProvider registry={registry} adapter={owned.adapter} savedViews={store}>
          <Activity mode={mode}>
            <PaneScreenProvider paneId="ctrl-pane" screen={makePaneScreen(page)} onChange={() => {}} onLeave={() => {}}>
              <AppShell><Opener /></AppShell>
            </PaneScreenProvider>
          </Activity>
          <ToastProbe />
        </PlatformProvider>
      </I18nProvider>
    );
    const ui = render(tree('visible', '2'));
    return {
      ui, store, owned, waiting, startUrl, tree,
      getHost: () => paneHost,
      open: (r: ApprovalReview) => openReviewFn!(r),
    };
  }

  it('S1: controlled pane hidden page 2 -> 3 -> 2 retires the review and blocks withdraw on reveal', async () => {
    const ctx = setupControlledPane();
    await act(async () => { await flushMicrotasks(); });
    const withdrawSpy = vi.spyOn(ctx.store, 'withdraw');
    const lookupGate = deferred();
    const lookupSettled = deferred();
    const origGet = ctx.store.get.bind(ctx.store);
    vi.spyOn(ctx.store, 'get').mockImplementation(async id => {
      await lookupGate.promise;
      try { return await origGet(id); } finally { lookupSettled.resolve(); }
    });
    let handle: ReviewHandle | null = null;
    let withdrawn = false;
    act(() => {
      const origin = { visit: ctx.getHost().visit, entry: ctx.getHost().appliedUrl };
      handle = ctx.open({
        proposal: { view: ctx.waiting, href: ctx.startUrl },
        requester: 'u1',
        origin,
        parts: REVIEW_PARTS, frame: {
          scope: 'MEM', canDecide: true, canApprove: false, canWithdraw: true,
          onAction: async () => {
            await ctx.store.get(ctx.waiting.id);
            if (!handle?.isOpen()) return { ok: false as const, reason: 'unavailable' as const };
            withdrawn = true;
            const res = await ctx.store.withdraw!(ctx.waiting.id, { expectedVersion: ctx.waiting.version });
            if (handle.isOpen()) ctx.getHost().toast(SAVED_VIEW_MESSAGES.savedViewReviewDone.ko);
            return res;
          },
        },
      });
    });
    expect(handle!.isOpen()).toBe(true);
    const region = await screen.findByRole('region', { name: '승인 검토' });
    await userEvent.setup().click(within(region).getByRole('button', { name: SHELL_MESSAGES.savedViewWithdraw.ko }));

    await act(async () => { ctx.ui.rerender(ctx.tree('hidden', '2')); });
    await act(async () => { ctx.ui.rerender(ctx.tree('hidden', '3')); });
    expect(handle!.isOpen()).toBe(false);
    await act(async () => { ctx.ui.rerender(ctx.tree('hidden', '2')); });
    expect(handle!.isOpen()).toBe(false);
    await act(async () => { ctx.ui.rerender(ctx.tree('visible', '2')); await flushMicrotasks(); });

    expect(frame()).toBeNull();
    expect(handle!.isOpen()).toBe(false);
    await act(async () => { lookupGate.release(); await lookupSettled.promise; await flushMicrotasks(); });
    expect(withdrawn).toBe(false);
    expect(withdrawSpy).not.toHaveBeenCalled();
    expect(doneToasts()).toEqual([]);
  });

  it('S2: controlled pane hidden re-render with unchanged page 2 keeps the review on reveal', async () => {
    const ctx = setupControlledPane();
    await act(async () => { await flushMicrotasks(); });
    let handle: ReviewHandle | null = null;
    act(() => {
      handle = ctx.open({
        proposal: { view: ctx.waiting, href: ctx.startUrl },
        requester: 'u1',
        origin: { visit: ctx.getHost().visit, entry: ctx.getHost().appliedUrl },
        parts: REVIEW_PARTS, frame: { scope: 'MEM', canDecide: true, canApprove: false, canWithdraw: true, onAction: async () => ({ ok: true as const, value: null }) },
      });
    });
    expect(await screen.findByRole('region', { name: '승인 검토' })).toBeVisible();
    await act(async () => { ctx.ui.rerender(ctx.tree('hidden', '2')); });
    await act(async () => { ctx.ui.rerender(ctx.tree('hidden', '2')); });
    await act(async () => { ctx.ui.rerender(ctx.tree('visible', '2')); await flushMicrotasks(); });
    expect(frame()).not.toBeNull();
    expect(handle!.isOpen()).toBe(true);
  });

  it('S3: visible controlled pane prop change retires review without insertion-effect state update error', async () => {
    const ctx = setupControlledPane();
    await act(async () => { await flushMicrotasks(); });
    let handle: ReviewHandle | null = null;
    act(() => {
      handle = ctx.open({
        proposal: { view: ctx.waiting, href: ctx.startUrl },
        requester: 'u1',
        origin: { visit: ctx.getHost().visit, entry: ctx.getHost().appliedUrl },
        parts: REVIEW_PARTS, frame: { scope: 'MEM', canDecide: true, canApprove: false, canWithdraw: true, onAction: async () => ({ ok: true as const, value: null }) },
      });
    });
    expect(await screen.findByRole('region', { name: '승인 검토' })).toBeVisible();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await act(async () => { ctx.ui.rerender(ctx.tree('visible', '3')); await flushMicrotasks(); });
    expect(frame()).toBeNull();
    expect(handle!.isOpen()).toBe(false);
    const insertionErrors = errorSpy.mock.calls.filter(call => call.some(arg => String(arg).includes('useInsertionEffect must not schedule updates')));
    expect(insertionErrors).toEqual([]);
  });
});

describe('D7: parity positives and P9 close-time check', () => {
  it('D7: pending read held across committed page 1 -> 2 -> 1 still opens the review', async () => {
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

    act(() => { ctx.getHost().setPage({ page: '2' }); });
    await act(async () => { await flushMicrotasks(); });
    act(() => { ctx.getHost().setPage({ page: '1' }); });
    await act(async () => { await flushMicrotasks(); });

    await act(async () => { gate.release(); await settled.promise; await flushMicrotasks(); });
    expect(frame()).not.toBeNull();
    expect(manageDialog()).toBeNull();
  });

  it('D7 (P9): close() does not schedule deferred focus when origin is no longer live at close time', async () => {
    const ctx = setupOpener('open');
    await act(async () => { await flushMicrotasks(); });
    const origin = { visit: ctx.getHost().visit, entry: ctx.getHost().appliedUrl };
    act(() => {
      ctx.open({
        proposal: { view: ctx.waiting, href: ctx.startUrl },
        requester: 'u1',
        origin,
        parts: REVIEW_PARTS, frame: { scope: 'MEM', canDecide: true, canApprove: true, canWithdraw: false, onAction: async () => ({ ok: true as const, value: null }) },
      });
    });
    const region = await screen.findByRole('region', { name: '승인 검토' });
    // Simulate origin losing liveness right as close() runs while the Shell slot is still open and visible.
    const liveSpy = vi.spyOn(origin.visit, 'isCurrentAt').mockReturnValue(false);
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 1);
    await userEvent.setup().click(within(region).getByRole('button', { name: '검토 닫기' }));
    expect(frame()).toBeNull();
    expect(liveSpy).toHaveBeenCalledWith(origin.entry);
    expect(rafSpy).not.toHaveBeenCalled();
  });
});
