import { act, cleanup, render } from '@testing-library/react';
import { onlineManager } from '@tanstack/react-query';
import { Activity, StrictMode, Suspense, useLayoutEffect, type ReactNode } from 'react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineEndpoint, groupId, spaceId, type ApiResponse, type MenuQuery, type MenuQueryResponse, type PlatformAdapter, type Session } from '@ap/contracts';
import { I18nProvider } from '../../i18n';
import { useHierarchyRefreshSubscription, type HierarchyRefresh } from '../../platform/hierarchy-refresh';
import { PlatformProvider, useHostPlatform } from '../../platform/platform';
import { createRegistry } from '../../registry/registry';
import { memoryStorage, testAdapter, testSession, testSpace } from '../../testing';
import { useProtectedChunks, type ProtectedChunkDescriptor, type ProtectedChunks } from '../chunks';
import { CHUNK_VERSION_CHANGED_MESSAGE, RATE_LIMIT_DEFAULT_DELAY_MS, RATE_LIMIT_GIVE_UP_MS } from '../chunks-state';

type Params = { from: string; to: string; version: string };
type Raw = { rows: string[] };
type Decoded = { items: string[]; version: string };

const endpoint = defineEndpoint<Params, Raw>({
  id: 'fixture.chunks',
  menuId: 'home',
  paramKeys: { from: true, to: true, version: true },
  permission: 'platform:view',
  requiresScope: false,
  context: { time: 'apply', line: 'apply' },
  kinds: ['collection'],
  mergeTimeDomain: false,
  chunk: { maxMinutes: 60 },
});

const extraWatchId = 'fixture.chunks.watch';
const emptyData: Raw = { rows: [] };
const label = { ko: '홈', en: 'Home' };

const homeMenu = {
  id: 'home',
  group: groupId('overview'),
  primary: true,
  label,
  description: { ko: '', en: '' },
  path: '/',
  icon: House,
  permission: 'platform:view',
  requiresScope: false,
  context: {
    time: 'apply', roomNames: 'unsupported', line: 'apply', prcGroup: 'unsupported', condition: 'unsupported',
    selection: 'unsupported', lot: 'unsupported', ppid: 'unsupported', recipe: 'unsupported', metric: 'unsupported',
  },
  pageType: 'overview',
  features: { export: false, savedView: false, annotate: false, compare: false },
  pageKeys: [] as string[],
} as const;

const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('overview'), label, icon: House, space: spaceId('mars') }],
  menus: [homeMenu],
});

const gateRegistry = createRegistry({
  spaces: registry.spaces,
  groups: registry.groups,
  menus: [{
    ...homeMenu,
    query: { mode: 'apply' as const },
    pageKeys: ['filter'],
    pageConditions: { categories: [{ id: 'filter', label, required: true, kind: { type: 'search' as const, key: 'filter' } }] },
  }],
});

const navTreeRegistry = createRegistry({
  spaces: registry.spaces,
  groups: registry.groups,
  menus: [{
    ...homeMenu,
    navTree: { label, Source: () => null },
  }],
});

const scopedEndpoint = defineEndpoint<Params, Raw>({
  ...endpoint,
  id: 'fixture.chunks.scoped',
  requiresScope: true,
});

const BASE_URL = '/?v=1&from=2026-09-25T08:00:00&to=2026-09-25T20:00:00';

const makeChunk = (i: number, version = 'v1'): ProtectedChunkDescriptor<Params> => {
  const pad = (n: number) => String(n).padStart(2, '0');
  const h = 8 + i;
  return {
    key: `c${i}`,
    params: {
      from: `2026-09-25T${pad(h)}:00:00`,
      to: `2026-09-25T${pad(h + 1)}:00:00`,
      version,
    },
  };
};

const fiveChunks = [0, 1, 2, 3, 4].map(i => makeChunk(i));
const tenChunks = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map(i => makeChunk(i));

const ok = (rows: string[]): ApiResponse<Raw> => ({
  outcome: 'ok', data: { rows }, assessments: [{ kind: 'collection', state: 'clear' }], trust: null, correlationId: 'ok',
});
const forbidden: ApiResponse<Raw> = {
  outcome: 'forbidden', data: null, assessments: [], trust: null, correlationId: 'deny-1',
};
const errResp = (message: string, extra: Partial<MenuQueryResponse<Raw>> = {}): MenuQueryResponse<Raw> => ({
  outcome: 'error', data: null, assessments: [], trust: null, correlationId: 'err-1', message, ...extra,
});
const rateLimited = (retryAfterSeconds?: number): MenuQueryResponse<Raw> => errResp('http_429', {
  capacity: retryAfterSeconds === undefined ? { reason: 'rate_limit' } : { reason: 'rate_limit', retryAfterSeconds },
});
const tooLarge: ApiResponse<Raw> = {
  outcome: 'too_large', data: null, assessments: [], trust: null, correlationId: 'big-1',
};
const versionChanged: ApiResponse<Raw> = errResp(CHUNK_VERSION_CHANGED_MESSAGE);

type PendingCall = {
  id: number;
  request: MenuQuery;
  params: Params;
  signal: AbortSignal | undefined;
  resolve: (response: ApiResponse<Raw>) => void;
  reject: (error: unknown) => void;
};

type HarnessOptions = {
  spec?: typeof endpoint;
  chunks?: readonly ProtectedChunkDescriptor<Params>[];
  first?: readonly [string, string];
  decode?: (data: Raw, params: Params) => Decoded;
  alsoInvalidatedBy?: readonly string[];
  selectedRegistry?: typeof registry;
  strictMode?: boolean;
  activityMode?: 'visible' | 'hidden';
  url?: string;
  validateScope?: PlatformAdapter['validateScope'];
};

function mountChunks(options: HarnessOptions = {}) {
  window.history.replaceState(null, '', options.url ?? BASE_URL);
  const spec = options.spec ?? endpoint;
  const calls: PendingCall[] = [];
  const commits: ProtectedChunks<Decoded, Raw>[] = [];
  const hierarchyEvents: HierarchyRefresh[] = [];
  let renderCount = 0;
  let session: Session = testSession(['platform:view'], { user: { id: 'u1', name: 'u1', title: { ko: 'u1', en: 'u1' } } });
  const subscribers = new Set<() => void>();

  const adapter = testAdapter({
    menuQuery: (request: MenuQuery, signal?: AbortSignal) => new Promise<ApiResponse<never>>((resolve, reject) => {
      calls.push({
        id: calls.length + 1,
        request,
        params: request.params as Params,
        signal,
        resolve: resp => resolve(resp as ApiResponse<never>),
        reject,
      });
    }),
    session: () => session,
    subscribe: listener => { subscribers.add(listener); return () => { subscribers.delete(listener); }; },
    ...(options.validateScope ? { validateScope: options.validateScope } : {}),
  });

  const defaultDecode = (data: Raw, params: Params): Decoded => ({ items: data.rows, version: params.version });
  let props = {
    chunks: options.chunks ?? fiveChunks,
    first: options.first ?? (['2026-09-25T08:00:00', '2026-09-25T09:00:00'] as readonly [string, string]),
    decode: options.decode ?? defaultDecode,
    alsoInvalidatedBy: options.alsoInvalidatedBy ?? ([] as readonly string[]),
    activityMode: options.activityMode ?? ('visible' as 'visible' | 'hidden'),
  };

  let latest!: ProtectedChunks<Decoded, Raw>;
  let platform!: ReturnType<typeof useHostPlatform>;

  function HierarchySubscriber() {
    const subscribe = useHierarchyRefreshSubscription();
    useLayoutEffect(() => subscribe(event => { hierarchyEvents.push(event); }), [subscribe]);
    return null;
  }

  function Probe({ chunks, first, decode, alsoInvalidatedBy }: Omit<typeof props, 'activityMode'>) {
    renderCount += 1;
    const host = useHostPlatform();
    const state = useProtectedChunks(spec, { chunks, first, decode, empty: emptyData, alsoInvalidatedBy });
    useLayoutEffect(() => {
      latest = state;
      platform = host;
      commits.push(state);
    });
    return <div data-testid="status">{state.status}</div>;
  }

  const wrap = (node: ReactNode) => (options.strictMode ? <StrictMode>{node}</StrictMode> : node);
  const tree = () => wrap(
    <I18nProvider>
      <PlatformProvider adapter={adapter} registry={options.selectedRegistry ?? registry}>
        <HierarchySubscriber />
        {options.activityMode !== undefined ? (
          <Activity mode={props.activityMode}>
            <Probe chunks={props.chunks} first={props.first} decode={props.decode} alsoInvalidatedBy={props.alsoInvalidatedBy} />
          </Activity>
        ) : (
          <Probe chunks={props.chunks} first={props.first} decode={props.decode} alsoInvalidatedBy={props.alsoInvalidatedBy} />
        )}
      </PlatformProvider>
    </I18nProvider>,
  );

  const view = render(tree());
  const update = (patch: Partial<typeof props>) => {
    props = { ...props, ...patch };
    view.rerender(tree());
  };

  return {
    calls,
    commits,
    hierarchyEvents,
    renderCount: () => renderCount,
    resetRenderCount: () => { renderCount = 0; },
    state: () => latest,
    platform: () => platform,
    update,
    unmount: () => view.unmount(),
    changeUser: (id = 'u2') => act(() => {
      session = testSession(['platform:view'], { user: { id, name: id, title: { ko: id, en: id } } });
      for (const notify of subscribers) notify();
    }),
    changeLine: (line: string) => act(() => {
      platform.setGlobal({ lineNames: [line] });
    }),
    bump: (id: string = endpoint.id) => act(() => {
      platform.refreshEpochs.bump([id]);
    }),
    retry: (key?: string) => act(() => {
      latest.retry(key);
    }),
    flushFrame: async () => {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20);
      });
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('localStorage', memoryStorage());
  onlineManager.setOnline(true);
});

afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('useProtectedChunks', () => {
  it('denies on forbidden with two other reads in flight, aborts them, and ignores late answers', async () => {
    const h = mountChunks();
    expect(h.calls).toHaveLength(3);
    const [c0, c1, c2] = h.calls;

    await act(async () => {
      c0!.resolve(forbidden);
      await Promise.resolve();
    });

    expect(c1!.signal?.aborted).toBe(true);
    expect(c2!.signal?.aborted).toBe(true);
    expect(h.state().status).toBe('denied');
    // Denial is never shown next to parts in any commit
    for (const commit of h.commits) {
      if (commit.status === 'denied') expect('parts' in commit).toBe(false);
    }

    // Late answer after denial is ignored
    await act(async () => {
      c1!.resolve(ok(['late-after-deny']));
      await Promise.resolve();
    });
    await h.flushFrame();
    expect(h.state().status).toBe('denied');
    expect(h.calls).toHaveLength(3);
  });

  it('drops parts in the same render and ignores late answers after a user change', async () => {
    const h = mountChunks();
    const [c0, c1] = h.calls;
    await act(async () => {
      c0!.resolve(ok(['u1-data']));
      await Promise.resolve();
    });
    await h.flushFrame();
    const open = h.state();
    expect(open.status).toBe('open');
    if (open.status === 'open') expect(open.parts.get('c0')?.status).toBe('ready');

    const beforeCommits = h.commits.length;
    h.changeUser('u2');
    // First commit after user change already dropped u1-data
    const firstCommitAfter = h.commits[beforeCommits]!;
    expect(firstCommitAfter.status).toBe('open');
    if (firstCommitAfter.status === 'open') {
      expect(firstCommitAfter.parts.get('c0')?.status).not.toBe('ready');
    }
    expect(c1!.signal?.aborted).toBe(true);

    // Late answer from u1 is ignored
    await act(async () => {
      c1!.resolve(ok(['u1-late']));
      await Promise.resolve();
    });
    await h.flushFrame();
    const cur = h.state();
    if (cur.status === 'open') {
      expect(cur.parts.get('c1')?.status).not.toBe('ready');
    }
  });

  it('drops parts in the same render and ignores late answers after a Context change', async () => {
    const h = mountChunks();
    const [c0, c1] = h.calls;
    await act(async () => {
      c0!.resolve(ok(['ctx-a']));
      await Promise.resolve();
    });
    await h.flushFrame();

    const beforeCommits = h.commits.length;
    h.changeLine('LINE-B');
    const firstCommitAfter = h.commits[beforeCommits]!;
    expect(firstCommitAfter.status).toBe('open');
    if (firstCommitAfter.status === 'open') {
      expect(firstCommitAfter.parts.get('c0')?.status).not.toBe('ready');
    }
    expect(c1!.signal?.aborted).toBe(true);

    // Late answer from old Context is ignored
    await act(async () => {
      c1!.resolve(ok(['ctx-a-late']));
      await Promise.resolve();
    });
    await h.flushFrame();
    const cur = h.state();
    if (cur.status === 'open') {
      expect(cur.parts.get('c1')?.status).not.toBe('ready');
    }
  });

  it('aborts and drops a chunk removed by a list change and ignores its late answer', async () => {
    const h = mountChunks({ chunks: fiveChunks.slice(0, 3) });
    expect(h.calls).toHaveLength(3);
    const removedCall = h.calls[1]!;

    act(() => {
      h.update({ chunks: [fiveChunks[0]!, fiveChunks[2]!] });
    });

    expect(removedCall.signal?.aborted).toBe(true);
    const st = h.state();
    expect(st.status).toBe('open');
    if (st.status === 'open') {
      expect(st.parts.has('c1')).toBe(false);
    }

    await act(async () => {
      removedCall.resolve(ok(['ghost']));
      await Promise.resolve();
    });
    await h.flushFrame();
    const stAfter = h.state();
    if (stAfter.status === 'open') {
      expect(stAfter.parts.has('c1')).toBe(false);
    }
  });

  it('does not abort three running reads when first changes, and picks the next waiting chunk by new first', async () => {
    const h = mountChunks({ first: ['2026-09-25T08:00:00', '2026-09-25T09:00:00'] });
    expect(h.calls.map(c => c.params.from)).toEqual([
      '2026-09-25T08:00:00',
      '2026-09-25T09:00:00',
      '2026-09-25T10:00:00',
    ]);

    act(() => {
      h.update({ first: ['2026-09-25T12:00:00', '2026-09-25T13:00:00'] });
    });
    expect(h.calls.every(c => !c.signal?.aborted)).toBe(true);
    expect(h.calls).toHaveLength(3);

    // Finish first read -> next read must be c4 (12:00-13:00), not c3
    await act(async () => {
      h.calls[0]!.resolve(ok(['r0']));
      await Promise.resolve();
    });
    expect(h.calls).toHaveLength(4);
    expect(h.calls[3]!.params.from).toBe('2026-09-25T12:00:00');
  });

  it('retries only the failed chunk of five, leaving ready and too_large chunks untouched', async () => {
    const h = mountChunks();
    // Resolve c0 ok, c1 error (retryable), c2 too_large (non-retryable)
    await act(async () => {
      h.calls[0]!.resolve(ok(['r0']));
      h.calls[1]!.resolve(errResp('transient'));
      h.calls[2]!.resolve(tooLarge);
      await Promise.resolve();
    });
    // Remaining two (c3, c4) start and succeed
    expect(h.calls).toHaveLength(5);
    await act(async () => {
      h.calls[3]!.resolve(ok(['r3']));
      h.calls[4]!.resolve(ok(['r4']));
      await Promise.resolve();
    });
    await h.flushFrame();

    const beforeRetry = h.calls.length;
    h.retry();
    // Only c1 is re-read (not c0/c3/c4 ready, not c2 too_large)
    expect(h.calls).toHaveLength(beforeRetry + 1);
    expect(h.calls[beforeRetry]!.params.from).toBe(fiveChunks[1]!.params.from);
  });

  it('marks outdated on chunk_version_changed, keeps other decoded objects, and reads only the updated chunk on new list', async () => {
    const h = mountChunks({ chunks: fiveChunks.slice(0, 3) });
    await act(async () => {
      h.calls[0]!.resolve(ok(['r0']));
      h.calls[1]!.resolve(versionChanged);
      h.calls[2]!.resolve(ok(['r2']));
      await Promise.resolve();
    });
    await h.flushFrame();

    const s1 = h.state();
    expect(s1.status).toBe('open');
    if (s1.status !== 'open') return;
    expect(s1.outdated).toBe(true);
    const p0 = s1.parts.get('c0');
    const p2 = s1.parts.get('c2');
    expect(p0?.status).toBe('ready');
    expect(p2?.status).toBe('ready');

    // retry() must not re-read chunk_version_changed
    h.retry();
    expect(h.calls).toHaveLength(3);

    // Replace c1 with v2 -> only c1(v2) is read, outdated clears, p0 & p2 keep exact decoded references
    const updatedChunks = [fiveChunks[0]!, makeChunk(1, 'v2'), fiveChunks[2]!];
    act(() => {
      h.update({ chunks: updatedChunks });
    });
    expect(h.calls).toHaveLength(4);
    expect(h.calls[3]!.params).toEqual(updatedChunks[1]!.params);

    const s2 = h.state();
    expect(s2.status).toBe('open');
    if (s2.status !== 'open') return;
    expect(s2.outdated).toBe(false);
    const p0After = s2.parts.get('c0');
    const p2After = s2.parts.get('c2');
    expect(p0?.status === 'ready' && p0After?.status === 'ready' && p0.data === p0After.data).toBe(true);
    expect(p2?.status === 'ready' && p2After?.status === 'ready' && p2.data === p2After.data).toBe(true);
  });

  it('handles 429 with Retry-After: pauses new reads, finishes in-flight, probes with 1, then resumes full concurrency', async () => {
    const h = mountChunks();
    expect(h.calls).toHaveLength(3);
    const [c0, c1, c2] = h.calls;

    // c0 gets 429 with 10s delay
    await act(async () => {
      c0!.resolve(rateLimited(10));
      await Promise.resolve();
    });
    // c1 and c2 are NOT aborted and no 4th read starts during pause
    expect(c1!.signal?.aborted).toBe(false);
    expect(c2!.signal?.aborted).toBe(false);
    expect(h.calls).toHaveLength(3);

    // In-flight c1 and c2 finish normally during pause
    await act(async () => {
      c1!.resolve(ok(['r1']));
      c2!.resolve(ok(['r2']));
      await Promise.resolve();
    });
    await h.flushFrame();
    expect(h.calls).toHaveLength(3);

    // Still paused at 9s
    await act(async () => { await vi.advanceTimersByTimeAsync(9_000); });
    expect(h.calls).toHaveLength(3);

    // At 10s, probe starts with ONLY 1 read (c0)
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(h.calls).toHaveLength(4);

    // Once probe answers, remaining 2 waiting chunks (c3, c4) start together
    await act(async () => {
      h.calls[3]!.resolve(ok(['r0']));
      await Promise.resolve();
    });
    expect(h.calls).toHaveLength(6);
  });

  it('handles 429 without Retry-After by waiting 60s, and handles 429 during pause + 2-min give-up + retry after end', async () => {
    const h = mountChunks({ chunks: fiveChunks.slice(0, 2) });
    expect(h.calls).toHaveLength(2);
    const [c0, c1] = h.calls;

    // c0 gets 429 with no Retry-After -> 60s default pause
    await act(async () => {
      c0!.resolve(rateLimited(undefined));
      await Promise.resolve();
    });

    // 10s into pause, c1 also gets 429 with 60s -> extends pause to t=70s, deadline stays t=120s
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    await act(async () => {
      c1!.resolve(rateLimited(undefined));
      await Promise.resolve();
    });

    // At t=60s (50s after second 429), still paused
    await act(async () => { await vi.advanceTimersByTimeAsync(50_000); });
    expect(h.calls).toHaveLength(2);

    // At t=70s, 1 probe starts
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(h.calls).toHaveLength(3);

    // Probe also gets 429 (60s -> would be t=130s, but deadline is t=120s)
    const last429 = rateLimited(undefined);
    await act(async () => {
      h.calls[2]!.resolve(last429);
      await Promise.resolve();
    });

    // Advance remaining 50s to t=120s (RATE_LIMIT_GIVE_UP_MS) -> waiting ends, chunks fail with 429 response
    await act(async () => { await vi.advanceTimersByTimeAsync(RATE_LIMIT_GIVE_UP_MS - 70_000 + 20); });
    const failedState = h.state();
    expect(failedState.status).toBe('open');
    if (failedState.status === 'open') {
      expect(failedState.parts.get('c0')).toEqual({ status: 'failed', response: last429 });
      expect(failedState.parts.get('c1')).toEqual({ status: 'failed', response: last429 });
    }
    expect(h.calls).toHaveLength(3);

    // retry() after give-up starts reading again
    h.retry();
    expect(h.calls).toHaveLength(5);
  });

  it('clears the 429 pause timer on unmount', async () => {
    const h = mountChunks({ chunks: fiveChunks.slice(0, 1) });
    await act(async () => {
      h.calls[0]!.resolve(rateLimited(10));
      await Promise.resolve();
    });
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    h.unmount();
    expect(vi.getTimerCount()).toBe(0);

    await act(async () => { await vi.advanceTimersByTimeAsync(RATE_LIMIT_DEFAULT_DELAY_MS * 3); });
    expect(h.calls).toHaveLength(1);
  });

  it('drops parts and aborts in-flight reads on write invalidation while reading', async () => {
    const h = mountChunks({ alsoInvalidatedBy: [extraWatchId] });
    const [c0, c1, c2] = h.calls;
    await act(async () => {
      c0!.resolve(ok(['before-write']));
      await Promise.resolve();
    });
    await h.flushFrame();

    const beforeCommits = h.commits.length;
    h.bump(extraWatchId);
    const firstAfter = h.commits[beforeCommits]!;
    expect(firstAfter.status).toBe('open');
    if (firstAfter.status === 'open') {
      expect(firstAfter.parts.get('c0')?.status).not.toBe('ready');
    }
    expect(c1!.signal?.aborted).toBe(true);
    expect(c2!.signal?.aborted).toBe(true);
    // Fresh reads started
    expect(h.calls.length).toBeGreaterThan(4);
  });

  it('sends nothing while offline before the first read and starts on reconnect', async () => {
    onlineManager.setOnline(false);
    const h = mountChunks({ chunks: fiveChunks.slice(0, 2) });
    expect(h.calls).toHaveLength(0);

    await act(async () => {
      onlineManager.setOnline(true);
      await Promise.resolve();
    });
    expect(h.calls).toHaveLength(2);
  });

  it('works cleanly under React StrictMode', async () => {
    const h = mountChunks({ chunks: fiveChunks.slice(0, 2), strictMode: true });
    // StrictMode mounts, cleans up (aborting first pair), and remounts (starting second pair)
    expect(h.calls).toHaveLength(4);
    expect(h.calls[0]!.signal?.aborted).toBe(true);
    expect(h.calls[1]!.signal?.aborted).toBe(true);
    expect(h.calls[2]!.signal?.aborted).toBe(false);
    expect(h.calls[3]!.signal?.aborted).toBe(false);

    await act(async () => {
      h.calls[2]!.resolve(ok(['s0']));
      h.calls[3]!.resolve(ok(['s1']));
      await Promise.resolve();
    });
    await h.flushFrame();
    const st = h.state();
    expect(st.status).toBe('open');
    if (st.status === 'open') {
      expect(st.parts.get('c0')).toMatchObject({ status: 'ready', data: { items: ['s0'] } });
      expect(st.parts.get('c1')).toMatchObject({ status: 'ready', data: { items: ['s1'] } });
    }
  });

  it('runs decode once per arrival and never freezes or recreates the decoded object', async () => {
    const decode = vi.fn((data: Raw, params: Params): Decoded => ({ items: [...data.rows], version: params.version }));
    const h = mountChunks({ chunks: fiveChunks.slice(0, 2), decode });

    await act(async () => {
      h.calls[0]!.resolve(ok(['a']));
      await Promise.resolve();
    });
    await h.flushFrame();
    expect(decode).toHaveBeenCalledTimes(1);

    const s1 = h.state();
    const firstObj = s1.status === 'open' && s1.parts.get('c0')?.status === 'ready'
      ? (s1.parts.get('c0') as { status: 'ready'; data: Decoded }).data
      : null;
    expect(firstObj).not.toBeNull();
    expect(Object.isFrozen(firstObj)).toBe(false);

    // Rerender with new first and complete second chunk
    act(() => {
      h.update({ first: ['2026-09-25T09:00:00', '2026-09-25T10:00:00'] });
    });
    await act(async () => {
      h.calls[1]!.resolve(ok(['b']));
      await Promise.resolve();
    });
    await h.flushFrame();

    expect(decode).toHaveBeenCalledTimes(2);
    const s2 = h.state();
    const afterObj = s2.status === 'open' && s2.parts.get('c0')?.status === 'ready'
      ? (s2.parts.get('c0') as { status: 'ready'; data: Decoded }).data
      : null;
    expect(afterObj).toBe(firstObj);
  });

  it('coalesces 10 answers arriving in one frame into a single React render', async () => {
    const h = mountChunks({ chunks: tenChunks });
    h.resetRenderCount();

    // Resolve all 10 chunks in rapid succession within one frame (before rAF fires)
    await act(async () => {
      for (let i = 0; i < 10; i += 1) {
        h.calls[i]!.resolve(ok([`r${i}`]));
        await Promise.resolve();
        await Promise.resolve();
      }
    });
    expect(h.calls).toHaveLength(10);
    // Before the frame fires, 0 renders happened for the 10 arrivals
    expect(h.renderCount()).toBe(0);

    await h.flushFrame();
    // Exactly 1 render for all 10 answers!
    expect(h.renderCount()).toBe(1);
    const st = h.state();
    expect(st.status).toBe('open');
    if (st.status === 'open') {
      for (let i = 0; i < 10; i += 1) {
        expect(st.parts.get(`c${i}`)?.status).toBe('ready');
      }
    }
  });

  it('publishes in a hidden tab when requestAnimationFrame does not fire', async () => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 1);

    const h = mountChunks({ chunks: fiveChunks.slice(0, 1) });
    await act(async () => {
      h.calls[0]!.resolve(ok(['hidden-ok']));
      await Promise.resolve();
    });
    await h.flushFrame();

    const st = h.state();
    expect(st.status).toBe('open');
    if (st.status === 'open') {
      expect(st.parts.get('c0')).toMatchObject({ status: 'ready', data: { items: ['hidden-ok'] } });
    }
  });

  it('aborts in-flight reads on Activity hide, keeps ready parts, and resumes waiting chunks on reveal', async () => {
    const h = mountChunks({ chunks: fiveChunks.slice(0, 2), activityMode: 'visible' });
    expect(h.calls).toHaveLength(2);
    await act(async () => {
      h.calls[0]!.resolve(ok(['kept-ready']));
      await Promise.resolve();
    });
    await h.flushFrame();

    // Hide Activity while c1 is still reading
    act(() => {
      h.update({ activityMode: 'hidden' });
    });
    expect(h.calls[1]!.signal?.aborted).toBe(true);

    // Reveal Activity -> c0 stays ready without re-reading, c1 starts reading again
    act(() => {
      h.update({ activityMode: 'visible' });
    });
    expect(h.calls).toHaveLength(3);
    expect(h.calls[2]!.params.from).toBe(fiveChunks[1]!.params.from);
    const st = h.state();
    expect(st.status).toBe('open');
    if (st.status === 'open') {
      expect(st.parts.get('c0')?.status).toBe('ready');
    }
  });

  it('returns idle with missing when required screen conditions are not met', () => {
    const h = mountChunks({ selectedRegistry: gateRegistry, url: BASE_URL });
    const st = h.state();
    expect(st.status).toBe('idle');
    if (st.status === 'idle') {
      expect(st.missing.length).toBeGreaterThan(0);
    }
    expect(h.calls).toHaveLength(0);
  });

  it('point 1: Activity hide longer than 2 minutes during a 429 pause does not fail waiting chunks on return', async () => {
    const h = mountChunks({ chunks: fiveChunks.slice(0, 2), activityMode: 'visible' });
    await act(async () => {
      h.calls[0]!.resolve(rateLimited(10));
      h.calls[1]!.resolve(rateLimited(10));
      await Promise.resolve();
    });

    // Hide during the 429 pause and stay hidden longer than RATE_LIMIT_GIVE_UP_MS
    act(() => { h.update({ activityMode: 'hidden' }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(RATE_LIMIT_GIVE_UP_MS + 60_000); });
    expect(h.calls).toHaveLength(2);

    // Reveal -> waiting chunks must NOT fail; 1 probe starts
    act(() => { h.update({ activityMode: 'visible' }); });
    expect(h.calls).toHaveLength(3);
    const st = h.state();
    expect(st.status).toBe('open');
    if (st.status === 'open') {
      expect(st.parts.get('c0')?.status).not.toBe('failed');
      expect(st.parts.get('c1')?.status).not.toBe('failed');
    }
  });

  it('point 2: a non-429 error during probing ends probing and restores 3 concurrent reads', async () => {
    const h = mountChunks();
    await act(async () => {
      h.calls[0]!.resolve(rateLimited(5));
      h.calls[1]!.resolve(rateLimited(5));
      h.calls[2]!.resolve(rateLimited(5));
      await Promise.resolve();
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(h.calls).toHaveLength(4);

    // Probe fails with a non-429 error -> probing ends and 3 remaining chunks start at once
    await act(async () => {
      h.calls[3]!.resolve(errResp('upstream_500'));
      await Promise.resolve();
    });
    expect(h.calls).toHaveLength(7);
  });

  it('point 3: a Retry-After of 0 waits at least 1 second before probing', async () => {
    const h = mountChunks({ chunks: fiveChunks.slice(0, 1) });
    await act(async () => {
      h.calls[0]!.resolve(rateLimited(0));
      await Promise.resolve();
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(999); });
    expect(h.calls).toHaveLength(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(h.calls).toHaveLength(2);
  });

  it('point 4: closing and reopening the gate drops ready and failed parts and reads again, while keeping a latched denial', async () => {
    const h = mountChunks({
      chunks: fiveChunks.slice(0, 2),
      selectedRegistry: gateRegistry,
      url: `${BASE_URL}&filter=alpha`,
    });
    expect(h.calls).toHaveLength(2);
    await act(async () => {
      h.calls[0]!.resolve(ok(['r0']));
      h.calls[1]!.resolve(errResp('boom'));
      await Promise.resolve();
    });
    await h.flushFrame();
    const open1 = h.state();
    expect(open1.status).toBe('open');
    if (open1.status === 'open') {
      expect(open1.parts.get('c0')?.status).toBe('ready');
      expect(open1.parts.get('c1')?.status).toBe('failed');
    }

    // Close gate by clearing required filter
    act(() => { h.platform().setPage({ filter: '' }); });
    expect(h.state().status).toBe('idle');

    // Reopen gate with the same filter -> previous ready and failed parts are dropped and read again
    act(() => { h.platform().setPage({ filter: 'alpha' }); });
    expect(h.calls).toHaveLength(4);
    const open2 = h.state();
    expect(open2.status).toBe('open');
    if (open2.status === 'open') {
      expect(open2.parts.get('c0')?.status).not.toBe('ready');
      expect(open2.parts.get('c1')?.status).not.toBe('failed');
    }

    // Now latch a denial, close and reopen the gate -> denial stays latched
    await act(async () => {
      h.calls[2]!.resolve(forbidden);
      await Promise.resolve();
    });
    expect(h.state().status).toBe('denied');
    act(() => { h.platform().setPage({ filter: '' }); });
    expect(h.state().status).toBe('idle');
    act(() => { h.platform().setPage({ filter: 'alpha' }); });
    expect(h.state().status).toBe('denied');
    expect(h.calls).toHaveLength(4);
  });

  it('point 5: going offline does not abort reads already sent, starts nothing new, and resumes on reconnect', async () => {
    const h = mountChunks();
    expect(h.calls).toHaveLength(3);
    const [c0, c1, c2] = h.calls;

    act(() => { onlineManager.setOnline(false); });
    expect(c0!.signal?.aborted).toBe(false);
    expect(c1!.signal?.aborted).toBe(false);
    expect(c2!.signal?.aborted).toBe(false);

    // Completing an in-flight read while offline keeps its result and starts no new read
    await act(async () => {
      c0!.resolve(ok(['in-flight-ok']));
      await Promise.resolve();
    });
    await h.flushFrame();
    expect(h.calls).toHaveLength(3);
    const stOffline = h.state();
    expect(stOffline.status).toBe('open');
    if (stOffline.status === 'open') {
      expect(stOffline.parts.get('c0')).toMatchObject({ status: 'ready', data: { items: ['in-flight-ok'] } });
    }

    // Reconnect starts the next waiting chunk (up to concurrency 3, with c1 and c2 still in flight)
    act(() => { onlineManager.setOnline(true); });
    expect(h.calls).toHaveLength(4);
  });

  it('point 1 (offline & closed gate): offline or closed gate longer than 2 minutes during a 429 pause does not fail waiting chunks on return', async () => {
    // Offline > 2 minutes during 429 pause
    const h1 = mountChunks({ chunks: fiveChunks.slice(0, 2) });
    await act(async () => {
      h1.calls[0]!.resolve(rateLimited(10));
      h1.calls[1]!.resolve(rateLimited(10));
      await Promise.resolve();
    });
    act(() => { onlineManager.setOnline(false); });
    await act(async () => { await vi.advanceTimersByTimeAsync(RATE_LIMIT_GIVE_UP_MS + 60_000); });
    expect(h1.calls).toHaveLength(2);
    act(() => { onlineManager.setOnline(true); });
    expect(h1.calls).toHaveLength(3);
    h1.unmount();

    // Closed gate > 2 minutes during 429 pause, then reopen
    const h2 = mountChunks({
      chunks: fiveChunks.slice(0, 2),
      selectedRegistry: gateRegistry,
      url: `${BASE_URL}&filter=alpha`,
    });
    await act(async () => {
      h2.calls[0]!.resolve(rateLimited(10));
      h2.calls[1]!.resolve(rateLimited(10));
      await Promise.resolve();
    });
    act(() => { h2.platform().setPage({ filter: '' }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(RATE_LIMIT_GIVE_UP_MS + 60_000); });
    expect(h2.calls).toHaveLength(2);
    act(() => { h2.platform().setPage({ filter: 'alpha' }); });
    expect(h2.calls).toHaveLength(3);
  });

  it('point 6: an http_404 chunk failure notifies screen-refusal once without flickering already-ready parts', async () => {
    const h = mountChunks({ chunks: fiveChunks.slice(0, 2), selectedRegistry: navTreeRegistry });
    await act(async () => {
      h.calls[0]!.resolve(ok(['ready-0']));
      await Promise.resolve();
    });
    await h.flushFrame();
    const beforeCommits = h.commits.length;

    await act(async () => {
      h.calls[1]!.resolve(errResp('http_404'));
      await Promise.resolve();
    });
    await h.flushFrame();

    expect(h.hierarchyEvents.filter(e => e.reason === 'screen-refusal')).toEqual([
      { reason: 'screen-refusal', menuId: 'home' },
    ]);
    // Every commit after c0 became ready stayed 'open' with c0 ready (no flicker to loading)
    for (const commit of h.commits.slice(beforeCommits)) {
      expect(commit.status).toBe('open');
      if (commit.status === 'open') {
        expect(commit.parts.get('c0')?.status).toBe('ready');
      }
    }
    const final = h.state();
    expect(final.status).toBe('open');
    if (final.status === 'open') {
      expect(final.parts.get('c1')).toEqual({ status: 'failed', response: errResp('http_404') });
    }
  });

  it('point 8: three chunks refused together make one wait and then exactly one probe read', async () => {
    const h = mountChunks();
    expect(h.calls).toHaveLength(3);

    // All three in-flight chunks receive 429 together
    await act(async () => {
      h.calls[0]!.resolve(rateLimited(10));
      h.calls[1]!.resolve(rateLimited(10));
      h.calls[2]!.resolve(rateLimited(10));
      await Promise.resolve();
    });

    // Nothing sent during the wait
    await act(async () => { await vi.advanceTimersByTimeAsync(9_999); });
    expect(h.calls).toHaveLength(3);

    // Exactly ONE probe read at the end of the wait (not a burst of 3)
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(h.calls).toHaveLength(4);
  });

  it('point 8: Context, user, Scope validation change or leaving the screen during a 429 pause stops the old wait with nothing of the old identity sent later', async () => {
    // 1. Context change during 429 pause
    const hCtx = mountChunks({ chunks: fiveChunks.slice(0, 1) });
    await act(async () => {
      hCtx.calls[0]!.resolve(rateLimited(10));
      await Promise.resolve();
    });
    hCtx.changeLine('LINE-B');
    // Immediate read for new Context LINE-B
    expect(hCtx.calls).toHaveLength(2);
    expect(hCtx.calls[1]!.request.context.lineNames).toEqual(['LINE-B']);
    // After old 10s delay passes, no read for old Context is sent
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(hCtx.calls).toHaveLength(2);
    hCtx.unmount();

    // 2. User change during 429 pause
    const hUser = mountChunks({ chunks: fiveChunks.slice(0, 1) });
    await act(async () => {
      hUser.calls[0]!.resolve(rateLimited(10));
      await Promise.resolve();
    });
    hUser.changeUser('u2');
    expect(hUser.calls).toHaveLength(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(hUser.calls).toHaveLength(2);
    hUser.unmount();

    // 3. Scope validation change during 429 pause
    type Validation = Awaited<ReturnType<PlatformAdapter['validateScope']>>;
    let resolveScope!: (v: Validation) => void;
    let scopePromise = new Promise<Validation>(r => { resolveScope = r; });
    resolveScope({ status: 'valid', grantedRooms: [] });
    const hScope = mountChunks({
      spec: scopedEndpoint,
      chunks: fiveChunks.slice(0, 1),
      url: `${BASE_URL}&scopeId=MEM`,
      validateScope: () => scopePromise,
    });
    await act(async () => { await Promise.resolve(); });
    expect(hScope.calls).toHaveLength(1);
    await act(async () => {
      hScope.calls[0]!.resolve(rateLimited(10));
      await Promise.resolve();
    });
    // Trigger Scope revalidation (keeps gate pending until resolved)
    scopePromise = new Promise<Validation>(r => { resolveScope = r; });
    await act(async () => { hScope.platform().retryScope(); });
    // Even after old 10s delay passes while revalidating, nothing of old validation is sent
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(hScope.calls).toHaveLength(1);
    // Resolve new Scope validation -> fresh read starts immediately (not blocked by old 429)
    await act(async () => {
      resolveScope({ status: 'valid', grantedRooms: [] });
      await Promise.resolve();
    });
    expect(hScope.calls).toHaveLength(2);
    hScope.unmount();
  });

  it('finding 1: real Suspense fallback aborts in-flight reads, blocks decode/dispatch while hidden, and resumes on reveal keeping ready parts', async () => {
    window.history.replaceState(null, '', BASE_URL);
    const calls: PendingCall[] = [];
    const decodeSpy = vi.fn((data: Raw, params: Params): Decoded => ({ items: data.rows, version: params.version }));
    const session = testSession(['platform:view'], { user: { id: 'u1', name: 'u1', title: { ko: 'u1', en: 'u1' } } });
    const adapter = testAdapter({
      menuQuery: (request: MenuQuery, signal?: AbortSignal) => new Promise<MenuQueryResponse<never>>((resolve, reject) => {
        calls.push({
          id: calls.length + 1,
          request,
          params: request.params as Params,
          signal,
          resolve: resp => resolve(resp as MenuQueryResponse<never>),
          reject,
        });
      }),
      session: () => session,
    });

    let suspendPromise: Promise<void> | null = null;
    let releaseSuspend!: () => void;
    let latest!: ProtectedChunks<Decoded, Raw>;

    function Suspender() {
      if (suspendPromise) throw suspendPromise;
      return null;
    }

    function Reader() {
      const state = useProtectedChunks(endpoint, {
        chunks: fiveChunks,
        first: ['2026-09-25T08:00:00', '2026-09-25T09:00:00'],
        decode: decodeSpy,
        empty: emptyData,
      });
      useLayoutEffect(() => { latest = state; });
      return <div data-testid="status">{state.status}</div>;
    }

    const renderTree = () => (
      <I18nProvider>
        <PlatformProvider adapter={adapter} registry={registry}>
          <Suspense fallback={<div data-testid="fallback">loading</div>}>
            <Reader />
            <Suspender />
          </Suspense>
        </PlatformProvider>
      </I18nProvider>
    );

    const view = render(renderTree());
    expect(calls).toHaveLength(3);

    // Complete c0 first so we have a ready part before Suspense hides the tree
    await act(async () => {
      calls[0]!.resolve(ok(['ready-before-suspense']));
      await Promise.resolve();
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(20); });
    expect(decodeSpy).toHaveBeenCalledTimes(1);
    expect(calls).toHaveLength(4); // c1, c2, c3 now in flight
    const readyPartBefore = latest.status === 'open' ? latest.parts.get('c0') : undefined;
    expect(readyPartBefore?.status).toBe('ready');

    // Commit a real Suspense fallback while 3 reads (c1, c2, c3) are in flight
    suspendPromise = new Promise<void>(r => { releaseSuspend = r; });
    view.rerender(renderTree());

    // All three in-flight signals must be aborted immediately by layout cleanup
    expect(calls[1]!.signal?.aborted).toBe(true);
    expect(calls[2]!.signal?.aborted).toBe(true);
    expect(calls[3]!.signal?.aborted).toBe(true);

    // Completing one of those reads during fallback must NOT invoke decode or dispatch a 5th request
    await act(async () => {
      calls[1]!.resolve(ok(['during-fallback']));
      await Promise.resolve();
    });
    expect(decodeSpy).toHaveBeenCalledTimes(1);
    expect(calls).toHaveLength(4);

    // Reveal the Suspense boundary -> waiting chunks resume in passive effect, ready part stays
    suspendPromise = null;
    await act(async () => {
      releaseSuspend();
      view.rerender(renderTree());
      await Promise.resolve();
    });
    expect(calls).toHaveLength(7); // 3 waiting reads resumed
    expect(latest.status).toBe('open');
    if (latest.status === 'open') {
      const readyPartAfter = latest.parts.get('c0');
      expect(readyPartAfter?.status === 'ready' && readyPartBefore?.status === 'ready' && readyPartAfter.data === readyPartBefore.data).toBe(true);
    }
    view.unmount();
  });

  it('finding 1: real Suspense fallback clears the 429 wait timer and resumes with kept resumeAt on reveal', async () => {
    window.history.replaceState(null, '', BASE_URL);
    const calls: PendingCall[] = [];
    const session = testSession(['platform:view'], { user: { id: 'u1', name: 'u1', title: { ko: 'u1', en: 'u1' } } });
    const adapter = testAdapter({
      menuQuery: (request: MenuQuery, signal?: AbortSignal) => new Promise<MenuQueryResponse<never>>((resolve, reject) => {
        calls.push({
          id: calls.length + 1,
          request,
          params: request.params as Params,
          signal,
          resolve: resp => resolve(resp as MenuQueryResponse<never>),
          reject,
        });
      }),
      session: () => session,
    });

    let suspendPromise: Promise<void> | null = null;
    let releaseSuspend!: () => void;

    function Suspender() {
      if (suspendPromise) throw suspendPromise;
      return null;
    }

    function Reader() {
      useProtectedChunks(endpoint, {
        chunks: fiveChunks.slice(0, 2),
        first: ['2026-09-25T08:00:00', '2026-09-25T09:00:00'],
        decode: (d, p) => ({ items: d.rows, version: p.version }),
        empty: emptyData,
      });
      return null;
    }

    const renderTree = () => (
      <I18nProvider>
        <PlatformProvider adapter={adapter} registry={registry}>
          <Suspense fallback={<div>loading</div>}>
            <Reader />
            <Suspender />
          </Suspense>
        </PlatformProvider>
      </I18nProvider>
    );

    const view = render(renderTree());
    expect(calls).toHaveLength(2);
    // Let any initial Provider startup timer settle first
    await act(async () => { await vi.advanceTimersByTimeAsync(20); });
    const baselineTimers = vi.getTimerCount();
    await act(async () => {
      calls[0]!.resolve(rateLimited(10));
      calls[1]!.resolve(rateLimited(10));
      await Promise.resolve();
    });
    // Flush the publish frame so only the owned 429 wait timer remains above baseline
    await act(async () => { await vi.advanceTimersByTimeAsync(20); });
    expect(vi.getTimerCount()).toBe(baselineTimers + 1);

    // Commit Suspense fallback -> owned 429 pause timer cleared immediately by layout cleanup
    suspendPromise = new Promise<void>(r => { releaseSuspend = r; });
    view.rerender(renderTree());
    expect(vi.getTimerCount()).toBe(baselineTimers);

    // Advancing past the 2-min deadline while hidden sends nothing
    await act(async () => { await vi.advanceTimersByTimeAsync(RATE_LIMIT_GIVE_UP_MS + 60_000); });
    expect(calls).toHaveLength(2);

    // Reveal -> starts 1 probe read (not failing waiting chunks)
    suspendPromise = null;
    await act(async () => {
      releaseSuspend();
      view.rerender(renderTree());
      await Promise.resolve();
    });
    expect(calls).toHaveLength(3);
    view.unmount();
  });

  it('finding 1 (deletion): a read resolving during layout teardown of unmount neither decodes nor dispatches a fourth request', async () => {
    window.history.replaceState(null, '', BASE_URL);
    const calls: PendingCall[] = [];
    const decodeSpy = vi.fn((data: Raw, params: Params): Decoded => ({ items: data.rows, version: params.version }));
    const session = testSession(['platform:view'], { user: { id: 'u1', name: 'u1', title: { ko: 'u1', en: 'u1' } } });
    const adapter = testAdapter({
      menuQuery: (request: MenuQuery, signal?: AbortSignal) => new Promise<MenuQueryResponse<never>>((resolve, reject) => {
        calls.push({
          id: calls.length + 1,
          request,
          params: request.params as Params,
          signal,
          resolve: resp => resolve(resp as MenuQueryResponse<never>),
          reject,
        });
      }),
      session: () => session,
    });

    let abortedDuringLayoutCleanup = false;
    function ResolveOnLayoutCleanup() {
      useLayoutEffect(() => () => {
        abortedDuringLayoutCleanup = calls[0]?.signal?.aborted === true;
        // Resolve the first in-flight read during layout teardown of a scheduled deletion
        calls[0]?.resolve(ok(['during-layout-cleanup']));
      }, []);
      return null;
    }

    function Reader() {
      useProtectedChunks(endpoint, {
        chunks: fiveChunks,
        first: ['2026-09-25T08:00:00', '2026-09-25T09:00:00'],
        decode: decodeSpy,
        empty: emptyData,
      });
      return null;
    }

    const view = render(
      <I18nProvider>
        <PlatformProvider adapter={adapter} registry={registry}>
          <Reader />
          <ResolveOnLayoutCleanup />
        </PlatformProvider>
      </I18nProvider>,
    );
    expect(calls).toHaveLength(3);

    await act(async () => {
      view.unmount();
      await Promise.resolve();
    });
    expect(abortedDuringLayoutCleanup).toBe(true);
    expect(decodeSpy).not.toHaveBeenCalled();
    expect(calls).toHaveLength(3);
  });

  it('finding 5: going offline before React commits stops a settling read from dispatching a fourth request', async () => {
    const h = mountChunks();
    expect(h.calls).toHaveLength(3);

    // Interleave completion with onlineManager going offline before React commits the offline state
    h.calls[0]!.resolve(ok(['done-before-offline']));
    onlineManager.setOnline(false);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    // No 4th request dispatched while offline
    expect(h.calls).toHaveLength(3);

    // Reconnecting starts the next waiting chunk
    await act(async () => {
      onlineManager.setOnline(true);
      await Promise.resolve();
    });
    expect(h.calls).toHaveLength(4);
  });

  it('finding 6: two 404 refusals in separate frames each reach the hierarchy bridge once and keep ready parts', async () => {
    const h = mountChunks({ chunks: fiveChunks.slice(0, 3), selectedRegistry: navTreeRegistry });
    await act(async () => {
      h.calls[0]!.resolve(ok(['ready-0']));
      await Promise.resolve();
    });
    await h.flushFrame();

    // Frame 1: first 404
    await act(async () => {
      h.calls[1]!.resolve(errResp('http_404'));
      await Promise.resolve();
    });
    await h.flushFrame();
    expect(h.hierarchyEvents.filter(e => e.reason === 'screen-refusal')).toHaveLength(1);

    // Frame 2: second distinct 404
    const beforeSecond = h.commits.length;
    await act(async () => {
      h.calls[2]!.resolve(errResp('http_404'));
      await Promise.resolve();
    });
    await h.flushFrame();

    expect(h.hierarchyEvents.filter(e => e.reason === 'screen-refusal')).toHaveLength(2);
    for (const commit of h.commits.slice(beforeSecond)) {
      expect(commit.status).toBe('open');
      if (commit.status === 'open') {
        expect(commit.parts.get('c0')?.status).toBe('ready');
      }
    }
    const final = h.state();
    expect(final.status).toBe('open');
    if (final.status === 'open') {
      expect(final.parts.get('c1')?.status).toBe('failed');
      expect(final.parts.get('c2')?.status).toBe('failed');
    }
  });

  it('finding 6: two 404 refusals arriving in one frame both reach the hierarchy bridge once and keep ready parts', async () => {
    const h = mountChunks({ chunks: fiveChunks.slice(0, 3), selectedRegistry: navTreeRegistry });
    await act(async () => {
      h.calls[0]!.resolve(ok(['ready-0']));
      await Promise.resolve();
    });
    await h.flushFrame();

    const beforeBatch = h.commits.length;
    await act(async () => {
      h.calls[1]!.resolve(errResp('http_404'));
      h.calls[2]!.resolve(errResp('http_404'));
      await Promise.resolve();
    });
    await h.flushFrame();

    expect(h.hierarchyEvents.filter(e => e.reason === 'screen-refusal')).toHaveLength(2);
    for (const commit of h.commits.slice(beforeBatch)) {
      expect(commit.status).toBe('open');
      if (commit.status === 'open') {
        expect(commit.parts.get('c0')?.status).toBe('ready');
      }
    }
    const final = h.state();
    expect(final.status).toBe('open');
    if (final.status === 'open') {
      expect(final.parts.get('c1')?.status).toBe('failed');
      expect(final.parts.get('c2')?.status).toBe('failed');
    }
  });

  it('finding 7: duplicate chunk key throws in render with the key and endpoint id before dispatching', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const duplicate = [
      makeChunk(0),
      { ...makeChunk(1), key: 'c0' },
    ];
    expect(() => mountChunks({ chunks: duplicate })).toThrow(/fixture\.chunks.*c0|c0.*fixture\.chunks/);
    consoleError.mockRestore();
  });
});
