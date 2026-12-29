import { act, cleanup, render, waitFor } from '@testing-library/react';
import { Activity, startTransition, Suspense, useInsertionEffect, useLayoutEffect, type ReactNode } from 'react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineEndpoint, groupId, spaceId, type ApiResponse } from '@ap/contracts';
import { I18nProvider } from '../../i18n';
import { LentPanelPlatformContext } from '../../platform/contexts';
import { useHierarchyRefreshSubscription } from '../../platform/hierarchy-refresh';
import { PaneScreenProvider, PlatformProvider, useHostPlatform } from '../../platform/platform';
import { createRegistry } from '../../registry/registry';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '../../testing';
import { IsolatedMenuReadProvider } from '../IsolatedMenuReadProvider';
import { useChartAnnotationList, useMenuQuery, usePlatformQuery } from '../query';
import { useProtectedPlatformQuery } from '../protected-query';
import { useProtectedCursorList } from '../cursor-paging';
import { useProtectedChunks } from '../chunks';

const label = { ko: '항목', en: 'Item' };
const groups = ['overview', 'secondary'].map(id => ({ id: groupId(id), label, icon: House, space: spaceId('mars') }));
const menu = {
  label, description: label, icon: House, permission: 'platform:view', requiresScope: false, context: noContext,
  pageType: 'overview', features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: ['page', 'hidden'], hiddenPageKeys: ['hidden'],
  navTree: { label, Source: () => null },
} as const;
const registry = createRegistry({
  spaces: [testSpace()], groups,
  menus: [
    { ...menu, id: 'home', group: groups[0]!.id, primary: true, path: '/' },
    { ...menu, id: 'other', group: groups[1]!.id, primary: true, path: '/other' },
  ],
});
const endpoint = defineEndpoint<{ from: string; to: string; filter?: string }, string[]>({
  id: 'fixture.refusal', menuId: 'home', paramKeys: { from: true, to: true, filter: true }, permission: 'platform:view',
  requiresScope: false, context: {}, kinds: ['collection'], mergeTimeDomain: false, chunk: { maxMinutes: 60 },
});
const first = ['2026-09-25T08:00:00', '2026-09-25T09:00:00'] as const;
const params = { from: first[0], to: first[1] };
const chunks = [{ key: 'first', params }];
const forbidden: ApiResponse<never> = { outcome: 'forbidden', data: null, assessments: [], trust: null, correlationId: 'refused' };
const missing: ApiResponse<never> = { ...forbidden, outcome: 'error', message: 'http_404' };
const ok: ApiResponse<never> = { ...forbidden, outcome: 'empty' };
type Run = (signal: AbortSignal) => Promise<ApiResponse<never>>;
type Read = { response: ApiResponse<unknown> | null; retry: () => void; cancel?: () => void };
const useDirectRead = (run: Run, pageInputs?: unknown): Read => {
  const query = usePlatformQuery(run, { identity: 'session', pageInputs });
  return { response: query.response, retry: query.refetch, cancel: query.cancel };
};
const useDirect = (run: Run): Read => useDirectRead(run);
const useFilterKeyedDirect = (run: Run, filter: string): Read => useDirectRead(run, filter);
function useGatedDirect(run: Run, filter: string, _spec: typeof endpoint, enabled: boolean): Read {
  const query = usePlatformQuery(run, { identity: 'session', pageInputs: filter, enabled });
  return { response: query.response, retry: query.refetch, cancel: query.cancel };
}
function useMenuKeyedDirect(run: Run): Read {
  return useDirectRead(run, useHostPlatform().route?.menu.id);
}
const useChart = (_run: Run, filter: string, _spec: typeof endpoint, enabled = true): Read => {
  const { query } = useChartAnnotationList({ chartId: filter || 'fixture-chart', scopeId: 'site-a' }, enabled);
  return { response: query.response, retry: query.refetch, cancel: query.cancel };
};
const useMenu = (run: Run, _filter: string, spec: typeof endpoint, enabled = true) =>
  useFilterKeyedMenu(run, '', spec, enabled);
const useFilterKeyedMenu = (_run: unknown, filter: string, spec: typeof endpoint, enabled: boolean) => {
  const query = useMenuQuery(spec, { ...params, ...(filter ? { filter } : {}) }, enabled);
  return { response: query.response, retry: query.refetch, cancel: query.cancel };
};
const useSingle = (run: Run) => {
  const query = useProtectedPlatformQuery(run, { identity: 'session' });
  return { response: query.response, retry: query.refetch, cancel: query.cancel };
};
const useCursor = (_run: unknown, filter: string, spec: typeof endpoint) => {
  const query = useProtectedCursorList(spec, { stacks: ['items'], params: () => ({ ...params, filter }), empty: [] });
  return { response: 'response' in query ? query.response : null, retry: query.retry };
};
function useChunkSet(spec: typeof endpoint, requestChunks: typeof chunks) {
  const query = useProtectedChunks(spec, { chunks: requestChunks, first, decode: data => data, empty: [] });
  const part = query.status === 'open' ? [...query.parts.values()].find(part => part.status === 'failed') : undefined;
  return { response: query.status === 'denied' ? query.response : part?.status === 'failed' ? part.response : null, retry: query.retry };
}

const useChunks = (_run: unknown, _filter: string, spec: typeof endpoint) => useChunkSet(spec, chunks);

function Lent({ children }: { children: ReactNode }) {
  const platform = useHostPlatform();
  return <LentPanelPlatformContext.Provider value={platform}>{children}</LentPanelPlatformContext.Provider>;
}

function mount(
  useRead: (run: Run, filter: string, spec: typeof endpoint, enabled: boolean) => Read,
  spec = endpoint,
  startAtSiteA = spec.requiresScope,
) {
  const calls: ((response: ApiResponse<never>) => void)[] = [];
  const signals: (AbortSignal | undefined)[] = [];
  const requests: { menu: string | undefined; filter: string }[] = [];
  const blockedRenders: string[] = [];
  const notices: string[] = [];
  const noticeFrames: number[] = [];
  const frames: { menu: string | undefined; outcome: string | undefined; notices: number }[] = [];
  let session = testSession(['platform:view'], {
    scopes: ['site-a', 'site-b'].map(id => ({ id, label: id, grantedRooms: 1, totalRooms: 1 })),
  });
  let notify = () => {};
  const run = (signal?: AbortSignal) => new Promise<ApiResponse<never>>(resolve => {
    calls.push(resolve);
    signals.push(signal);
  });
  const adapter = testAdapter({
    menuQuery: (_request, signal) => run(signal),
    listAnnotations: (_request, signal) => run(signal),
    session: () => session,
    subscribe: listener => { notify = listener; return () => {}; },
  });
  let host!: ReturnType<typeof useHostPlatform>;
  let retry = () => {};
  let cancel: Read['cancel'];
  let refetchOnLayout: string | undefined;
  let callsAtLayout = 0;
  let filter = '';
  let enabled = true;
  let retryOnClose = false;
  const committedFilters: string[] = [];
  let mode: 'visible' | 'hidden' = 'visible';
  let suspended = false;
  let isolation: 'none' | 'isolated' | 'lent' = 'none';
  let show = true;
  let pane: 'home' | 'other' | null = null;
  let second = false;
  const unresolved = new Promise<never>(() => {});
  function Barrier() {
    if (suspended) {
      blockedRenders.push(filter);
      throw unresolved;
    }
    return null;
  }
  function Host() {
    const current = useHostPlatform();
    const subscribe = useHierarchyRefreshSubscription();
    useLayoutEffect(() => { host = current; });
    useLayoutEffect(() => subscribe(event => {
      if (event.reason !== 'screen-refusal') return;
      notices.push(event.menuId);
      noticeFrames.push(frames.length);
    }), [subscribe]);
    return null;
  }
  function RetryOnClose({ retry }: { retry: Read['retry'] }) {
    useLayoutEffect(() => { retry(); }, [retry]);
    return null;
  }
  function Reader({ primary = true }: { primary?: boolean }) {
    const { route } = useHostPlatform();
    const readFilter = filter;
    const read = useRead(signal => {
      requests.push({ menu: route?.menu.id, filter: readFilter });
      return run(signal);
    }, readFilter, spec, enabled);
    useInsertionEffect(() => { if (primary) committedFilters.push(readFilter); }, [primary, readFilter]);
    useLayoutEffect(() => {
      if (primary) {
        retry = read.retry;
        cancel = read.cancel;
        if (refetchOnLayout !== undefined && route?.menu.id === refetchOnLayout) {
          refetchOnLayout = undefined;
          retry();
          callsAtLayout = calls.length;
        }
      }
      frames.push({ menu: route?.menu.id, outcome: read.response?.outcome, notices: notices.length });
    });
    return <output>{read.response?.outcome ?? 'waiting'}{!enabled && retryOnClose && <RetryOnClose retry={read.retry} />}</output>;
  }
  const tree = () => <I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
    <Host />
    <Activity mode={mode}><Suspense fallback={<span>Hidden reader</span>}>
      {show && (
        isolation === 'isolated' ? <IsolatedMenuReadProvider><Reader /></IsolatedMenuReadProvider>
          : isolation === 'lent' ? <Lent><Reader /></Lent>
            : <Reader />
      )}
      {pane && <PaneScreenProvider paneId="secondary" screen={{ menuId: pane, params: {}, query: '' }} onChange={() => {}} onLeave={() => {}}>
        <Reader primary={false} />
      </PaneScreenProvider>}
      {second && <Reader primary={false} />}
      <Barrier />
    </Suspense></Activity>
  </PlatformProvider></I18nProvider>;
  if (startAtSiteA) window.history.replaceState(null, '', '/?v=1&scopeId=site-a');
  const view = render(tree());
  const update = async (change: () => void) => act(async () => { change(); view.rerender(tree()); });
  const go = (menuId: string) => host.navigate(host.linkTo(menuId));
  const replaceSession = () => {
    session = testSession(['platform:view'], { user: { ...session.user, id: 'u2' } });
    notify();
  };
  return {
    calls, signals, notices, noticeFrames, frames, go, requests, blockedRenders, committedFilters,
    settle: async (answer = forbidden, after?: () => void, index = calls.length - 1) => act(async () => {
      calls[index]!(answer);
      // Let the adapter and acceptance continuations finish within the same React batch.
      for (let turn = 0; turn < (useRead === useSingle && after ? 3 : 20); turn++) await Promise.resolve();
      after?.();
    }),
    latest: () => frames.at(-1)?.outcome,
    retry: () => act(async () => retry()),
    abort: () => act(() => { expect(cancel).toBeTypeOf('function'); cancel!(); }),
    fastRetry: async (answer: ApiResponse<never>) => {
      let atAccept: string[] = [];
      await act(async () => {
        retry();
        expect(calls).toHaveLength(2);
        calls[1]!(answer);
        for (let turn = 0; turn < 20; turn++) await Promise.resolve();
        // The new answer arrived before React could commit the retry's re-enable.
        atAccept = [...notices];
      });
      return atAccept;
    },
    moveWithLayoutRetry: async (menuId: string) => {
      refetchOnLayout = menuId;
      await act(async () => go(menuId));
      return callsAtLayout;
    },
    changeSession: () => act(async () => replaceSession()),
    changeSessionBeforeCacheSuccess: (answer: ApiResponse<never>) => act(async () => {
      calls[0]!(answer);
      // The reported read, envelope wrapper and query function each resume in order.
      // The cache success handler runs in a later continuation in this same React batch.
      for (let turn = 0; turn < 3; turn++) await Promise.resolve();
      expect(notices).toEqual([]);
      expect(calls).toHaveLength(1);
      replaceSession();
      expect(calls).toHaveLength(1);
    }),
    holdCallbackInTransition: () => act(async () => {
      startTransition(() => { filter = 'uncommitted'; suspended = true; view.rerender(tree()); });
    }),
    retryOnReveal: (menuId: string) => { refetchOnLayout = menuId; },
    changeFilter: () => update(() => { filter = 'next'; }),
    resetFilter: () => update(() => { filter = ''; }),
    closeGate: (retryInLayout = false) => update(() => { enabled = false; retryOnClose = retryInLayout; }),
    savedRetry: () => retry,
    savedCancel: () => cancel,
    hide: (hidden: boolean) => update(() => { mode = hidden ? 'hidden' : 'visible'; }),
    suspend: (hidden: boolean) => { suspended = hidden; view.rerender(tree()); },
    isolate: (kind: 'isolated' | 'lent') => update(() => { isolation = kind; }),
    show: (visible: boolean) => update(() => { show = visible; }),
    pane: (menuId: typeof pane) => update(() => { pane = menuId; }),
    second: () => update(() => { second = true; }),
    changePageThenBack: async () => {
      await act(async () => host.setPage({ page: '2' }));
      const url = window.location.href;
      await act(async () => host.setPage({ hidden: 'selected' }));
      expect(host.pageParam('hidden')).toBe('selected');
      expect(window.location.href).toBe(url);
      await act(async () => window.history.back());
      await waitFor(() => expect(host.pageParam('hidden')).toBeNull());
      expect(window.location.href).toBe(url);
    },
    scope: () => host.global.scopeId,
    setScope: (scopeId: string) => act(async () => { host.setGlobal({ scopeId }); }),
    retryScope: () => act(async () => host.retryScope()),
    watch: () => act(async () => { host.refreshEpochs.bump([endpoint.id]); }),
  };
}

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  window.history.replaceState(null, '', '/');
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

const hooks = [
  { name: 'menu', useRead: useMenu, answer: forbidden, fastRetry: true, layoutRetry: false, scopeBound: true,
    layoutNote: 'the endpoint fixes the menu' },
  { name: 'single', useRead: useSingle, answer: forbidden, fastRetry: false, layoutRetry: true, scopeBound: false,
    cancelNote: 'the activation dispatches from its passive effect' },
  { name: 'cursor', useRead: useCursor, answer: forbidden, fastRetry: false, layoutRetry: false, scopeBound: true,
    cancelNote: 'the cursor reader exposes no cancel action', layoutNote: 'the endpoint fixes the menu' },
  { name: 'chunks', useRead: useChunks, answer: missing, fastRetry: false, layoutRetry: false, scopeBound: true,
    cancelNote: 'the chunk reader exposes no cancel action', layoutNote: 'the endpoint fixes the menu' },
];
type Harness = ReturnType<typeof mount>;
type Scenario = { name: string; run: (h: Harness, answer: ApiResponse<never>) => Promise<void>; quiet?: boolean };
const display = (h: Harness, answer: ApiResponse<never>) => waitFor(() => expect(h.latest()).toBe(answer.outcome));
const cases: Scenario[] = [
  { name: '1 accepts on A', async run(h, answer) {
    await h.settle(answer);
    await display(h, answer);
    expect(h.notices).toEqual(['home']);
    expect(h.frames.slice(h.noticeFrames[0]).every(frame => frame.outcome === answer.outcome)).toBe(true);
  } },
  { name: '2 accepts before leaving in the same batch', async run(h, answer) {
    const before = h.frames.length;
    let atAccept: string[] = [];
    await h.settle(answer, () => { atAccept = [...h.notices]; h.go('other'); });
    expect(atAccept).toEqual(['home']);
    await display(h, answer);
    const returning = h.frames.length;
    await act(async () => h.go('home'));
    expect(h.frames.length).toBeGreaterThan(returning);
    expect(h.frames.slice(returning).every(frame => frame.outcome === answer.outcome)).toBe(true);
    expect(h.notices).toEqual(['home']);
    expect(h.frames.slice(before).some(frame => frame.menu === 'other' && frame.outcome === answer.outcome)).toBe(true);
  } },
  { name: '3 accepts on B and shows the same refusal on return', async run(h, answer) {
    await act(async () => h.go('other'));
    await h.settle(answer);
    await display(h, answer);
    expect(h.notices).toEqual(['home']);
    await act(async () => h.go('home'));
    expect(h.latest()).toBe(answer.outcome);
    expect(h.notices).toEqual(['home']);
  } },
  { name: '4 accepts after returning to A', async run(h, answer) {
    await act(async () => h.go('other'));
    await act(async () => h.go('home'));
    expect(h.calls).toHaveLength(1);
    await h.settle(answer);
    await display(h, answer);
    expect(h.notices).toEqual(['home']);
  } },
  { name: '5 retains the accepted refusal across Activity hide and navigation', async run(h, answer) {
    await h.settle(answer);
    await display(h, answer);
    await h.hide(true);
    await act(async () => h.go('other'));
    await act(async () => h.go('home'));
    await h.hide(false);
    await display(h, answer);
    expect(h.notices).toEqual(['home']);
  } },
  { name: '5b accepts before leaving and hiding in the same Suspense batch', async run(h, answer) {
    await h.settle(answer, () => { h.suspend(true); h.go('other'); });
    expect(h.notices).toEqual(['home']);
    await act(async () => h.go('home'));
    await act(async () => h.suspend(false));
    await display(h, answer);
    expect(h.notices).toEqual(['home']);
  } },
  { name: '6 address-only changes before and after acceptance do not tell twice', async run(h, answer) {
    await h.changePageThenBack();
    await h.settle(answer);
    await display(h, answer);
    await h.changePageThenBack();
    expect(h.latest()).toBe(answer.outcome);
    expect(h.notices).toEqual(['home']);
  } },
  { name: '7 another refused retry tells again', async run(h, answer) {
    await h.settle(answer);
    await display(h, answer);
    await h.retry();
    await waitFor(() => expect(h.calls).toHaveLength(2));
    await h.settle(answer);
    await display(h, answer);
    expect(h.notices).toEqual(['home', 'home']);
  } },
  { name: '8a ignores an older session', quiet: true, async run(h, answer) {
    await h.changeSession();
    await waitFor(() => expect(h.calls).toHaveLength(2));
    await h.settle(answer, undefined, 0);
    expect(h.latest()).toBeUndefined();
    expect(h.notices).toEqual([]);
  } },
  { name: '8b an aborted read stays silent', quiet: true, async run(h, answer) {
    await h.show(false);
    expect(h.signals[0]?.aborted).toBe(true);
    await h.settle(answer);
    expect(h.notices).toEqual([]);
  } },
  { name: '8c an isolated reader stays silent', quiet: true, async run(h, answer) {
    await h.isolate('isolated');
    await waitFor(() => expect(h.calls).toHaveLength(2));
    await h.settle(answer);
    await display(h, answer);
    expect(h.notices).toEqual([]);
  } },
  { name: '8d a lent reader stays silent', quiet: true, async run(h, answer) {
    await h.isolate('lent');
    await waitFor(() => expect(h.calls).toHaveLength(2));
    await h.settle(answer);
    await display(h, answer);
    expect(h.notices).toEqual([]);
  } },
];

function expectNoticeBeforeDisplay(h: Harness, menuId: string, answer: ApiResponse<never>) {
  expect(h.notices).toEqual([menuId]);
  const firstDisplay = h.frames.findIndex(frame => frame.outcome === answer.outcome);
  expect(firstDisplay).toBeGreaterThanOrEqual(h.noticeFrames[0]!);
  expect(h.frames[firstDisplay]?.notices).toBe(1);
}

async function fastRetryAfterCancel(h: Harness, answer: ApiResponse<never>) {
  await h.abort();
  expect(h.signals[0]?.aborted).toBe(true);
  const atAccept = await h.fastRetry(answer);
  await display(h, answer);
  expect(atAccept).toEqual(['home']);
  expectNoticeBeforeDisplay(h, 'home', answer);
}

async function retryFromNewMenuLayout(h: Harness, answer: ApiResponse<never>, dispatchInLayout: boolean, readsRoute = true) {
  await h.settle(ok);
  await display(h, ok);
  expect(await h.moveWithLayoutRetry('other')).toBe(dispatchInLayout ? 2 : 1);
  await waitFor(() => expect(h.calls).toHaveLength(2));
  await h.settle(answer);
  await display(h, answer);
  if (readsRoute) expect(h.requests.map(request => request.menu)).toEqual(['home', 'other']);
  expectNoticeBeforeDisplay(h, 'other', answer);
}

async function acceptsAcrossScope(h: Harness, answer: ApiResponse<never>) {
  expect(h.scope()).toBe('site-a');
  await h.setScope('site-b');
  expect(h.scope()).toBe('site-b');
  expect(h.calls).toHaveLength(1);
  await h.settle(answer);
  await display(h, answer);
  expectNoticeBeforeDisplay(h, 'home', answer);
}

describe.each(hooks)('$name refusal notice', ({ useRead, answer, fastRetry, layoutRetry, scopeBound, cancelNote, layoutNote }) => {
  it.each(cases)('$name', async scenario => {
    const h = mount(useRead);
    await waitFor(() => expect(h.calls).toHaveLength(1));
    await scenario.run(h, answer);
    if (!scenario.quiet) expect(h.frames.filter(frame => frame.outcome && !frame.notices)).toEqual([]);
  });

  if (fastRetry) {
    it('F1 notifies for a refetch answered before re-enable after cancel', async () => fastRetryAfterCancel(mount(useRead), answer));
  } else {
    it.skip(`F1 does not apply because ${cancelNote}`, () => {});
  }

  if (layoutRetry) {
    it('F2 sends a layout refetch for the newly committed menu', async () => retryFromNewMenuLayout(mount(useRead), answer, false));
  } else {
    it.skip(`F2 does not apply because ${layoutNote}`, () => {});
  }

  it('F4 tells for a Scope-independent read it still shows', async () => acceptsAcrossScope(mount(useRead, endpoint, true), answer));

  it('8e accepts an older Scope answer only when the read survives the change', async () => {
    const h = mount(useRead, { ...endpoint, requiresScope: true });
    await waitFor(() => expect(h.calls).toHaveLength(1));
    if (scopeBound) {
      await h.setScope('site-b');
      await h.settle(answer, undefined, 0);
      expect(h.latest()).toBeUndefined();
      expect(h.notices).toEqual([]);
    } else {
      await acceptsAcrossScope(h, answer);
    }
  });
});

describe.each([{ name: 'platform query', useRead: useDirect }, { name: 'chart list', useRead: useChart }])('$name refusal notice', ({ useRead }) => {
  it('F1 notifies for a refetch answered before re-enable after cancel', async () => fastRetryAfterCancel(mount(useRead), forbidden));

  it('F2 sends a layout refetch for the newly committed menu', async () => retryFromNewMenuLayout(mount(useRead), forbidden, true, useRead === useDirect));

  it('F4 tells for a Scope-independent read it still shows', async () => acceptsAcrossScope(mount(useRead, endpoint, true), forbidden));
});

it.each(['same screen', 'different screens'])('9 shared menu fetch tells once with two readers on %s', async location => {
  const h = mount(useMenu);
  if (location === 'same screen') await h.second();
  else await h.pane('other');
  expect(h.calls).toHaveLength(1);
  await h.settle();
  await display(h, forbidden);
  expect(h.notices).toEqual(['home']);
});

it('9 cached menu refusal is shown on remount without another notice', async () => {
  const h = mount(useMenu);
  await h.settle();
  await display(h, forbidden);
  await h.show(false);
  await h.show(true);
  expect(h.latest()).toBe('forbidden');
  expect(h.calls).toHaveLength(2);
  expect(h.notices).toEqual(['home']);
  await h.settle();
  expect(h.notices).toEqual(['home', 'home']);
});

it('9 a shared fetch still accepts after the dispatching pane is gone', async () => {
  const h = mount(useMenu);
  await h.show(false);
  await h.pane('home');
  await h.show(true);
  expect(h.calls).toHaveLength(2);
  await h.pane(null);
  await h.settle();
  await display(h, forbidden);
  expect(h.notices).toEqual(['home']);
});

it('10 a latched cursor denial does not tell on filter, gate or watch changes', async () => {
  const h = mount(useCursor, { ...endpoint, requiresScope: true });
  await waitFor(() => expect(h.calls).toHaveLength(1));
  await h.settle();
  await display(h, forbidden);
  await h.changeFilter();
  await h.retryScope();
  await h.watch();
  expect(h.latest()).toBe('forbidden');
  expect(h.calls).toHaveLength(1);
  expect(h.notices).toEqual(['home']);
});

const manyChunks = Array.from({ length: 100 }, (_, index) => ({ key: index === 0 ? 'first' : `chunk-${index}`, params }));
const useManyChunks = (_run: unknown, _filter: string, spec: typeof endpoint) => useChunkSet(spec, manyChunks);

it('11 tells for all 100 accepted chunk refusals before publication', async () => {
  const h = mount(useManyChunks);
  await act(async () => {
    for (let index = 0; index < manyChunks.length; index++) {
      h.calls[index]!(missing);
      for (let turn = 0; turn < 12; turn++) await Promise.resolve();
    }
    expect(h.notices).toEqual(manyChunks.map(() => 'home'));
  });
  await display(h, missing);
  expect(h.frames.find(frame => frame.outcome === 'error')?.notices).toBe(100);
  expect(h.notices).toEqual(manyChunks.map(() => 'home'));
});

it.each([false, true])('11 a second chunk refusal tells independently of publication (published: %s)', async published => {
  vi.useFakeTimers();
  const publish = () => act(async () => { await vi.advanceTimersByTimeAsync(60); });
  const h = mount(useManyChunks);
  await act(async () => h.go('other'));
  await h.settle(missing, undefined, 0);
  expect(h.notices).toEqual(['home']);
  expect(h.latest()).toBeUndefined();
  if (published) {
    await publish();
    expect(h.latest()).toBe('error');
  }
  await act(async () => h.go('home'));
  await h.settle(missing, undefined, 1);
  expect(h.notices).toEqual(['home', 'home']);
  expect(h.latest()).toBe(published ? 'error' : undefined);
  await publish();
  expect(h.latest()).toBe('error');
  expect(h.frames.at(-1)?.notices).toBe(2);
});

it.each(['home', 'other'])('12 a Suspense-hidden single read accepts on %s', async screen => {
  const h = mount(useSingle);
  await act(async () => h.suspend(true));
  await act(async () => h.go(screen));
  await h.settle();
  expect(h.notices).toEqual(['home']);
  await act(async () => h.suspend(false));
  await display(h, forbidden);
  expect(h.calls).toHaveLength(1);
  expect(h.notices).toEqual(['home']);
});


describe('platform query committed dispatch', () => {
  it.each(['automatic Activity reveal', 'layout retry on Activity reveal', 'layout retry on Suspense reveal'])(
    'dispatches the revealed screen on %s', async scenario => {
      const h = mount(useDirect);
      await h.settle(ok);
      await display(h, ok);
      const suspense = scenario.includes('Suspense');
      if (suspense) await act(async () => h.suspend(true));
      else await h.hide(true);
      await act(async () => h.go('other'));
      expect(h.requests.map(request => request.menu)).toEqual(['home']);
      if (scenario.startsWith('layout')) h.retryOnReveal('other');
      if (suspense) await act(async () => h.suspend(false));
      else await h.hide(false);
      await waitFor(() => expect(h.calls).toHaveLength(2));
      await h.settle(forbidden);
      await display(h, forbidden);
      expect(h.requests.map(request => request.menu)).toEqual(['home', 'other']);
      expectNoticeBeforeDisplay(h, 'other', forbidden);
    },
  );

  it('keeps a layout retry of the previous key with that key until it is retired', async () => {
    const h = mount(useMenuKeyedDirect);
    await h.settle(ok);
    await display(h, ok);
    expect(await h.moveWithLayoutRetry('other')).toBe(2);
    await waitFor(() => expect(h.calls).toHaveLength(3));
    expect(h.requests.map(request => request.menu)).toEqual(['home', 'home', 'other']);
    expect(h.signals[1]?.aborted).toBe(true);
    await h.settle(forbidden, undefined, 1);
    expect(h.notices).toEqual([]);
    expect(h.latest()).toBeUndefined();
    await h.settle(forbidden);
    await display(h, forbidden);
    expectNoticeBeforeDisplay(h, 'other', forbidden);
  });

  it('uses the newest committed callback for a retry of the same key', async () => {
    const h = mount(useDirect);
    await h.settle(ok);
    await display(h, ok);
    await h.changeFilter();
    expect(h.calls).toHaveLength(1);
    await h.retry();
    expect(h.requests).toEqual([{ menu: 'home', filter: '' }, { menu: 'home', filter: 'next' }]);
  });

  it('keeps the committed callback while a transition suspends', async () => {
    const h = mount(useDirect);
    await h.settle(ok);
    await display(h, ok);
    await h.holdCallbackInTransition();
    expect(h.blockedRenders).toContain('uncommitted');
    expect(h.calls).toHaveLength(1);
    await h.retry();
    expect(h.requests).toEqual([{ menu: 'home', filter: '' }, { menu: 'home', filter: '' }]);
  });

  it('8a also ignores an older session replaced between transport settlement and cache acceptance', async () => {
    const h = mount(useDirect);
    await waitFor(() => expect(h.calls).toHaveLength(1));
    await h.changeSessionBeforeCacheSuccess(forbidden);
    await waitFor(() => expect(h.calls).toHaveLength(2));
    expect(h.notices).toEqual([]);
    expect(h.frames.some(frame => frame.outcome === 'forbidden')).toBe(false);
  });
});

describe('committed query controls', () => {
  it.each(['automatic reveal', 'layout retry'])('dispatches a returning Activity key on %s', async scenario => {
    const h = mount(useFilterKeyedDirect);
    await h.settle(ok);
    await display(h, ok);
    await h.hide(true);
    await h.changeFilter();
    await act(async () => h.go('other'));
    await h.resetFilter();
    expect(h.committedFilters).toEqual(['', 'next', '']);
    expect(h.requests).toEqual([{ menu: 'home', filter: '' }]);

    if (scenario === 'layout retry') h.retryOnReveal('other');
    await h.hide(false);
    await waitFor(() => expect(h.calls).toHaveLength(2));
    expect(h.signals[1]?.aborted).toBe(false);
    await h.settle(forbidden);
    await display(h, forbidden);
    expect(h.requests).toEqual([{ menu: 'home', filter: '' }, { menu: 'other', filter: '' }]);
    expectNoticeBeforeDisplay(h, 'other', forbidden);
  });

  it.each([['platform', useGatedDirect], ['menu', useMenu]] as const)(
    'keeps the closing %s gate closed during a descendant layout retry', async (_kind, useRead) => {
      const h = mount(useRead);
      await h.settle(missing);
      await display(h, missing);
      await h.closeGate(true);
      expect(h.calls).toHaveLength(1);
    },
  );

  it.each([['platform', useDirect], ['menu', useMenu], ['chart', useChart]] as const)(
    'ignores a saved %s retry after reader removal', async (_kind, useRead) => {
      const h = mount(useRead);
      await h.settle(missing);
      await display(h, missing);
      const retry = h.savedRetry();
      await h.show(false);
      await act(async () => retry());
      expect(h.calls).toHaveLength(1);
    },
  );

  it('keeps the current key paused when a retired cancel is called', async () => {
    const h = mount(useFilterKeyedDirect);
    await waitFor(() => expect(h.calls).toHaveLength(1));
    const cancel = h.savedCancel();
    expect(cancel).toBeTypeOf('function');
    await h.changeFilter();
    await waitFor(() => expect(h.calls).toHaveLength(2));
    await h.abort();
    expect(h.signals[1]?.aborted).toBe(true);
    await act(async () => cancel!());
    expect(h.calls).toHaveLength(2);
  });
});

describe.each([['platform', useGatedDirect], ['menu', useFilterKeyedMenu], ['chart', useChart]] as const)(
  '%s reads revealed from Activity', (_kind, useRead) => {
    it('aborts a same-key request when the gate closed while hidden', async () => {
      const h = mount(useRead);
      await waitFor(() => expect(h.calls).toHaveLength(1));
      await h.hide(true);
      expect(h.signals[0]?.aborted).toBe(true);
      await h.closeGate();
      expect(h.calls).toHaveLength(1);

      await h.hide(false);
      expect(h.calls).toHaveLength(2);
      expect(h.signals[1]?.aborted).toBe(true);
      await h.settle(forbidden);
      expect(h.frames.every(frame => frame.outcome === undefined)).toBe(true);
      expect(h.notices).toEqual([]);
    });

    it('aborts the earlier-key request when the key changed while hidden', async () => {
      const h = mount(useRead);
      await waitFor(() => expect(h.calls).toHaveLength(1));
      await h.hide(true);
      expect(h.signals[0]?.aborted).toBe(true);
      await h.changeFilter();
      expect(h.committedFilters).toEqual(['', 'next']);
      expect(h.calls).toHaveLength(1);

      await h.hide(false);
      await waitFor(() => expect(h.calls).toHaveLength(3));
      expect(h.signals[1]?.aborted).toBe(true);
      expect(h.signals[2]?.aborted).toBe(false);
      await h.settle(forbidden, undefined, 1);
      expect(h.frames.every(frame => frame.outcome === undefined)).toBe(true);
      expect(h.notices).toEqual([]);
      await h.settle(forbidden, undefined, 2);
      await display(h, forbidden);
      expectNoticeBeforeDisplay(h, 'home', forbidden);
    });
  },
);
