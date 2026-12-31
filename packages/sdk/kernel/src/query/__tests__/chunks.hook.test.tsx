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
import { CHUNK_VERSION_CHANGED_MESSAGE, RATE_LIMIT_DEFAULT_DELAY_MS } from '../chunks-state';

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

const twoRouteRegistry = createRegistry({
  spaces: registry.spaces,
  groups: registry.groups,
  menus: [
    {
      ...homeMenu,
      navTree: { label, Source: () => null },
    },
    {
      ...homeMenu,
      id: 'other',
      primary: false,
      path: '/other',
    },
  ],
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

const makeMinuteChunks = (count: number): ProtectedChunkDescriptor<Params>[] => {
  const pad = (n: number) => String(n).padStart(2, '0');
  return Array.from({ length: count }, (_, i) => {
    const startMin = 8 * 60 + i;
    const endMin = startMin + 1;
    return {
      key: `m${i}`,
      params: {
        from: `2026-09-25T${pad(Math.floor(startMin / 60))}:${pad(startMin % 60)}:00`,
        to: `2026-09-25T${pad(Math.floor(endMin / 60))}:${pad(endMin % 60)}:00`,
        version: 'v1',
      },
    };
  });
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
const rateLimited = (retryAfterSeconds?: number, correlationId = 'err-429'): MenuQueryResponse<Raw> => errResp('http_429', {
  correlationId,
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
  const refusalsAtCommit: number[] = [];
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
      refusalsAtCommit.push(hierarchyEvents.filter(e => e.reason === 'screen-refusal').length);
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
    refusalsAtCommit,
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
    for (const commit of h.commits) {
      if (commit.status === 'denied') expect('parts' in commit).toBe(false);
    }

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
    const firstCommitAfter = h.commits[beforeCommits]!;
    expect(firstCommitAfter.status).toBe('open');
    if (firstCommitAfter.status === 'open') {
      expect(firstCommitAfter.parts.get('c0')?.status).not.toBe('ready');
    }
    expect(c1!.signal?.aborted).toBe(true);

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

    await act(async () => {
      h.calls[0]!.resolve(ok(['r0']));
      await Promise.resolve();
    });
    expect(h.calls).toHaveLength(4);
    expect(h.calls[3]!.params.from).toBe('2026-09-25T12:00:00');
  });

  it('lets consumers derive ready data once across changes to the read priority', async () => {
    const h = mountChunks({ chunks: fiveChunks.slice(0, 2) });
    await act(async () => {
      h.calls[0]!.resolve(ok(['first']));
      h.calls[1]!.resolve(ok(['second']));
    });
    await h.flushFrame();

    const start = h.commits.length - 1;
    const ready = h.state();
    expect(ready.status).toBe('open');
    if (ready.status !== 'open') throw new Error('Expected ready chunks');
    expect([...ready.parts.values()].map(part => part.status)).toEqual(['ready', 'ready']);
    act(() => { h.update({ first: ['2026-09-25T09:00:00', '2026-09-25T10:00:00'] }); });
    act(() => { h.update({ first: ['2026-09-25T08:30:00', '2026-09-25T09:30:00'] }); });

    // Each parts identity change makes a consumer rebuild its derived data.
    const parts = h.commits.slice(start).map(commit => {
      if (commit.status !== 'open') throw new Error('Expected ready chunks');
      return commit.parts;
    });
    const builds = parts.filter((part, index) => part !== parts[index - 1]);
    expect(builds).toHaveLength(1);

    act(() => { h.update({ chunks: fiveChunks.slice(0, 1) }); });
    const reduced = h.state();
    expect(reduced.status).toBe('open');
    if (reduced.status !== 'open') throw new Error('Expected remaining chunks');
    expect(reduced.parts).not.toBe(ready.parts);
    expect([...reduced.parts.keys()]).toEqual(['c0']);
  });

  it('retries only the failed chunk of five, leaving ready and too_large chunks untouched', async () => {
    const h = mountChunks();
    await act(async () => {
      h.calls[0]!.resolve(ok(['r0']));
      h.calls[1]!.resolve(errResp('transient'));
      h.calls[2]!.resolve(tooLarge);
      await Promise.resolve();
    });
    expect(h.calls).toHaveLength(5);
    await act(async () => {
      h.calls[3]!.resolve(ok(['r3']));
      h.calls[4]!.resolve(ok(['r4']));
      await Promise.resolve();
    });
    await h.flushFrame();

    const beforeRetry = h.calls.length;
    h.retry();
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

    h.retry();
    expect(h.calls).toHaveLength(3);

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

    await act(async () => {
      c0!.resolve(rateLimited(10));
      await Promise.resolve();
    });
    expect(c1!.signal?.aborted).toBe(false);
    expect(c2!.signal?.aborted).toBe(false);
    expect(h.calls).toHaveLength(3);

    await act(async () => {
      c1!.resolve(ok(['r1']));
      c2!.resolve(ok(['r2']));
      await Promise.resolve();
    });
    await h.flushFrame();
    expect(h.calls).toHaveLength(3);

    await act(async () => { await vi.advanceTimersByTimeAsync(9_000); });
    expect(h.calls).toHaveLength(3);

    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(h.calls).toHaveLength(4);

    await act(async () => {
      h.calls[3]!.resolve(ok(['r0']));
      await Promise.resolve();
    });
    expect(h.calls).toHaveLength(6);
  });

  it('handles three 429 refusals in a row and honors resumeAt when retry() is pressed early', async () => {
    const h = mountChunks({ chunks: fiveChunks.slice(0, 2) });
    expect(h.calls).toHaveLength(2);
    const [c0, c1] = h.calls;

    // 1st refusal (without Retry-After -> 60s default)
    await act(async () => {
      c0!.resolve(rateLimited(undefined, 'r429-1'));
      c1!.resolve(rateLimited(undefined, 'r429-1b'));
      await Promise.resolve();
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(59_999); });
    expect(h.calls).toHaveLength(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(h.calls).toHaveLength(3);

    // 2nd refusal (probe 1 gets 429 with 10s delay)
    await act(async () => {
      h.calls[2]!.resolve(rateLimited(10, 'r429-2'));
      await Promise.resolve();
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(h.calls).toHaveLength(4);

    // 3rd refusal (probe 2 gets 429 with 20s delay) -> both chunks fail with r3
    const r3 = rateLimited(20, 'r429-3');
    await act(async () => {
      h.calls[3]!.resolve(r3);
      await Promise.resolve();
    });
    await h.flushFrame();
    const failedState = h.state();
    expect(failedState.status).toBe('open');
    if (failedState.status === 'open') {
      expect(failedState.parts.get('c0')).toEqual({ status: 'failed', response: r3 });
      expect(failedState.parts.get('c1')).toEqual({ status: 'failed', response: { ...r3, correlationId: '' } });
    }
    expect(h.calls).toHaveLength(4);

    // Press retry() early (5s into the 20s delay) -> nothing sent until remaining 15s pass, then 1 probe
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    h.retry();
    expect(h.calls).toHaveLength(4);
    await act(async () => { await vi.advanceTimersByTimeAsync(14_979); });
    expect(h.calls).toHaveLength(4);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(h.calls).toHaveLength(5);

    // Probe answers ok -> second chunk starts
    await act(async () => {
      h.calls[4]!.resolve(ok(['recovered']));
      await Promise.resolve();
    });
    expect(h.calls).toHaveLength(6);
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

    await act(async () => {
      for (let i = 0; i < 10; i += 1) {
        h.calls[i]!.resolve(ok([`r${i}`]));
        await Promise.resolve();
        await Promise.resolve();
      }
    });
    expect(h.calls).toHaveLength(10);
    expect(h.renderCount()).toBe(0);

    await h.flushFrame();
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

    act(() => {
      h.update({ activityMode: 'hidden' });
    });
    expect(h.calls[1]!.signal?.aborted).toBe(true);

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

  it('a non-429 error during probing ends probing and restores 3 concurrent reads', async () => {
    const h = mountChunks();
    await act(async () => {
      h.calls[0]!.resolve(rateLimited(5));
      h.calls[1]!.resolve(rateLimited(5));
      h.calls[2]!.resolve(rateLimited(5));
      await Promise.resolve();
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(h.calls).toHaveLength(4);

    await act(async () => {
      h.calls[3]!.resolve(errResp('upstream_500'));
      await Promise.resolve();
    });
    expect(h.calls).toHaveLength(7);
  });

  it('a Retry-After of 0 waits at least 1 second before probing', async () => {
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

  it('closing and reopening the gate drops ready and failed parts and reads again, while keeping a latched denial', async () => {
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

    act(() => { h.platform().setPage({ filter: '' }); });
    expect(h.state().status).toBe('idle');

    act(() => { h.platform().setPage({ filter: 'alpha' }); });
    expect(h.calls).toHaveLength(4);
    const open2 = h.state();
    expect(open2.status).toBe('open');
    if (open2.status === 'open') {
      expect(open2.parts.get('c0')?.status).not.toBe('ready');
      expect(open2.parts.get('c1')?.status).not.toBe('failed');
    }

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

  it('going offline does not abort reads already sent, starts nothing new, and resumes on reconnect', async () => {
    const h = mountChunks();
    expect(h.calls).toHaveLength(3);
    const [c0, c1, c2] = h.calls;

    act(() => { onlineManager.setOnline(false); });
    expect(c0!.signal?.aborted).toBe(false);
    expect(c1!.signal?.aborted).toBe(false);
    expect(c2!.signal?.aborted).toBe(false);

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

    act(() => { onlineManager.setOnline(true); });
    expect(h.calls).toHaveLength(4);
  });

  it('changing first during a 429 wait and while a probe is out preserves the episode and refusal count', async () => {
    const h = mountChunks({ chunks: fiveChunks.slice(0, 2) });
    // Refusal 1 -> 10s wait
    await act(async () => {
      h.calls[0]!.resolve(rateLimited(10, 'r1'));
      h.calls[1]!.resolve(rateLimited(10, 'r1b'));
      await Promise.resolve();
    });
    // Change first during the wait -> still waits for full 10s
    act(() => { h.update({ first: ['2026-09-25T09:00:00', '2026-09-25T10:00:00'] }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(9_999); });
    expect(h.calls).toHaveLength(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(h.calls).toHaveLength(3);
    expect(h.calls[2]!.params.from).toBe(fiveChunks[1]!.params.from);

    // Refusal 2 (probe 1) -> 10s wait, then probe 2 starts
    await act(async () => {
      h.calls[2]!.resolve(rateLimited(10, 'r2'));
      await Promise.resolve();
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(h.calls).toHaveLength(4);

    // Change first WHILE probe 2 is in flight -> probe is NOT aborted and refusal count stays 2
    act(() => { h.update({ first: ['2026-09-25T08:00:00', '2026-09-25T09:00:00'] }); });
    expect(h.calls[3]!.signal?.aborted).toBe(false);

    // Probe 2 gets 429 (3rd refusal) -> fails both chunks immediately
    const r3 = rateLimited(10, 'r3');
    await act(async () => {
      h.calls[3]!.resolve(r3);
      await Promise.resolve();
    });
    await h.flushFrame();
    const st = h.state();
    expect(st.status).toBe('open');
    if (st.status === 'open') {
      expect(st.parts.get('c0')).toEqual({ status: 'failed', response: { ...r3, correlationId: '' } });
      expect(st.parts.get('c1')).toEqual({ status: 'failed', response: r3 });
    }
  });

  it('hiding (Activity) during a 429 wait and while a probe is out clears the probe/timer and keeps resumeAt and refused', async () => {
    const h = mountChunks({ chunks: fiveChunks.slice(0, 2), activityMode: 'visible' });
    // Refusal 1 (10s wait)
    await act(async () => {
      h.calls[0]!.resolve(rateLimited(10, 'r1'));
      h.calls[1]!.resolve(rateLimited(10, 'r1b'));
      await Promise.resolve();
    });

    // Hide during the wait (at 4s), reveal at 7s -> still waits remaining 3s before probing
    await act(async () => { await vi.advanceTimersByTimeAsync(4_000); });
    act(() => { h.update({ activityMode: 'hidden' }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
    expect(h.calls).toHaveLength(2);
    act(() => { h.update({ activityMode: 'visible' }); });
    expect(h.calls).toHaveLength(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(2_999); });
    expect(h.calls).toHaveLength(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(h.calls).toHaveLength(3);

    // Refusal 2 (probe 1) -> 10s wait -> probe 2 starts
    await act(async () => {
      h.calls[2]!.resolve(rateLimited(10, 'r2'));
      await Promise.resolve();
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(h.calls).toHaveLength(4);

    // Hide WHILE probe 2 is in flight -> probe 2 aborted; reveal -> new probe 2 starts and its 429 is the 3rd refusal
    act(() => { h.update({ activityMode: 'hidden' }); });
    expect(h.calls[3]!.signal?.aborted).toBe(true);
    act(() => { h.update({ activityMode: 'visible' }); });
    expect(h.calls).toHaveLength(5);

    const r3 = rateLimited(10, 'r3');
    await act(async () => {
      h.calls[4]!.resolve(r3);
      await Promise.resolve();
    });
    await h.flushFrame();
    const st = h.state();
    expect(st.status).toBe('open');
    if (st.status === 'open') {
      expect(st.parts.get('c0')).toEqual({ status: 'failed', response: r3 });
      expect(st.parts.get('c1')).toEqual({ status: 'failed', response: { ...r3, correlationId: '' } });
    }
  });

  it('closing the gate during a 429 wait and while a probe is out keeps resumeAt and refused', async () => {
    const h = mountChunks({
      chunks: fiveChunks.slice(0, 2),
      selectedRegistry: gateRegistry,
      url: `${BASE_URL}&filter=alpha`,
    });
    await act(async () => {
      h.calls[0]!.resolve(rateLimited(10, 'r1'));
      h.calls[1]!.resolve(rateLimited(10, 'r1b'));
      await Promise.resolve();
    });

    // Close gate during wait, reopen at 5s -> still honors remaining 5s
    act(() => { h.platform().setPage({ filter: '' }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    act(() => { h.platform().setPage({ filter: 'alpha' }); });
    expect(h.calls).toHaveLength(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(h.calls).toHaveLength(3);

    // Refusal 2 (probe 1) -> 10s wait -> probe 2 starts
    await act(async () => {
      h.calls[2]!.resolve(rateLimited(10, 'r2'));
      await Promise.resolve();
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(h.calls).toHaveLength(4);

    // Close gate WHILE probe 2 is in flight -> probe 2 aborted; reopen -> 1 probe starts and its 429 is the 3rd refusal
    act(() => { h.platform().setPage({ filter: '' }); });
    expect(h.calls[3]!.signal?.aborted).toBe(true);
    act(() => { h.platform().setPage({ filter: 'alpha' }); });
    expect(h.calls).toHaveLength(5);

    const r3 = rateLimited(10, 'r3');
    await act(async () => {
      h.calls[4]!.resolve(r3);
      await Promise.resolve();
    });
    await h.flushFrame();
    const st = h.state();
    expect(st.status).toBe('open');
    if (st.status === 'open') {
      expect(st.parts.get('c0')).toEqual({ status: 'failed', response: r3 });
      expect(st.parts.get('c1')).toEqual({ status: 'failed', response: { ...r3, correlationId: '' } });
    }
  });

  it('emptying the chunk list during a 429 wait and while a probe is out keeps resumeAt and refused', async () => {
    const h = mountChunks({ chunks: fiveChunks.slice(0, 2) });
    await act(async () => {
      h.calls[0]!.resolve(rateLimited(10, 'r1'));
      h.calls[1]!.resolve(rateLimited(10, 'r1b'));
      await Promise.resolve();
    });

    // Empty list during wait, restore at 5s -> honors remaining 5s
    act(() => { h.update({ chunks: [] }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    act(() => { h.update({ chunks: fiveChunks.slice(0, 2) }); });
    expect(h.calls).toHaveLength(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(h.calls).toHaveLength(3);

    // Refusal 2 (probe 1) -> 10s wait -> probe 2 starts
    await act(async () => {
      h.calls[2]!.resolve(rateLimited(10, 'r2'));
      await Promise.resolve();
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(h.calls).toHaveLength(4);

    // Empty list WHILE probe 2 is in flight -> probe 2 aborted; restore -> 1 probe starts and its 429 is the 3rd refusal
    act(() => { h.update({ chunks: [] }); });
    expect(h.calls[3]!.signal?.aborted).toBe(true);
    act(() => { h.update({ chunks: fiveChunks.slice(0, 2) }); });
    expect(h.calls).toHaveLength(5);

    const r3 = rateLimited(10, 'r3');
    await act(async () => {
      h.calls[4]!.resolve(r3);
      await Promise.resolve();
    });
    await h.flushFrame();
    const st = h.state();
    expect(st.status).toBe('open');
    if (st.status === 'open') {
      expect(st.parts.get('c0')).toEqual({ status: 'failed', response: r3 });
      expect(st.parts.get('c1')).toEqual({ status: 'failed', response: { ...r3, correlationId: '' } });
    }
  });

  it('an http_404 chunk failure notifies screen-refusal once without flickering already-ready parts', async () => {
    const h = mountChunks({ chunks: fiveChunks.slice(0, 2), selectedRegistry: navTreeRegistry });
    await act(async () => {
      h.calls[0]!.resolve(ok(['ready-0']));
      await Promise.resolve();
    });
    await h.flushFrame();
    const beforeCommits = h.commits.length;
    const readyPartBefore = h.state().status === 'open'
      ? (h.state() as Extract<ProtectedChunks<Decoded, Raw>, { status: 'open' }>).parts.get('c0')
      : undefined;

    await act(async () => {
      h.calls[1]!.resolve(errResp('http_404'));
      await Promise.resolve();
    });
    await h.flushFrame();

    expect(h.hierarchyEvents.filter(e => e.reason === 'screen-refusal')).toEqual([
      { reason: 'screen-refusal', menuId: 'home' },
    ]);
    for (const commit of h.commits.slice(beforeCommits)) {
      expect(commit.status).toBe('open');
      if (commit.status === 'open') {
        expect(commit.parts.get('c0')).toBe(readyPartBefore);
      }
    }
    const final = h.state();
    expect(final.status).toBe('open');
    if (final.status === 'open') {
      expect(final.parts.get('c1')).toEqual({ status: 'failed', response: errResp('http_404') });
    }
  });

  it('three chunks refused together make one wait and then exactly one probe read', async () => {
    const h = mountChunks();
    expect(h.calls).toHaveLength(3);

    await act(async () => {
      h.calls[0]!.resolve(rateLimited(10));
      h.calls[1]!.resolve(rateLimited(10));
      h.calls[2]!.resolve(rateLimited(10));
      await Promise.resolve();
    });

    await act(async () => { await vi.advanceTimersByTimeAsync(9_999); });
    expect(h.calls).toHaveLength(3);

    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(h.calls).toHaveLength(4);
  });

  it('Context, user, or Scope validation change during a 429 pause stops the old wait with nothing of the old identity sent later', async () => {
    const hCtx = mountChunks({ chunks: fiveChunks.slice(0, 1) });
    await act(async () => {
      hCtx.calls[0]!.resolve(rateLimited(10));
      await Promise.resolve();
    });
    hCtx.changeLine('LINE-B');
    expect(hCtx.calls).toHaveLength(2);
    expect(hCtx.calls[1]!.request.context.lineNames).toEqual(['LINE-B']);
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(hCtx.calls).toHaveLength(2);
    hCtx.unmount();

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
    scopePromise = new Promise<Validation>(r => { resolveScope = r; });
    await act(async () => { hScope.platform().retryScope(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(hScope.calls).toHaveLength(1);
    await act(async () => {
      resolveScope({ status: 'valid', grantedRooms: [] });
      await Promise.resolve();
    });
    expect(hScope.calls).toHaveLength(2);
    hScope.unmount();
  });

  it('real Suspense fallback aborts in-flight reads, blocks decode/dispatch while hidden, and resumes on reveal keeping ready parts', async () => {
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

    await act(async () => {
      calls[0]!.resolve(ok(['ready-before-suspense']));
      await Promise.resolve();
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(20); });
    expect(decodeSpy).toHaveBeenCalledTimes(1);
    expect(calls).toHaveLength(4);
    const readyPartBefore = latest.status === 'open' ? latest.parts.get('c0') : undefined;
    expect(readyPartBefore?.status).toBe('ready');

    suspendPromise = new Promise<void>(r => { releaseSuspend = r; });
    view.rerender(renderTree());

    expect(calls[1]!.signal?.aborted).toBe(true);
    expect(calls[2]!.signal?.aborted).toBe(true);
    expect(calls[3]!.signal?.aborted).toBe(true);

    await act(async () => {
      calls[1]!.resolve(ok(['during-fallback']));
      await Promise.resolve();
    });
    expect(decodeSpy).toHaveBeenCalledTimes(1);
    expect(calls).toHaveLength(4);

    suspendPromise = null;
    await act(async () => {
      releaseSuspend();
      view.rerender(renderTree());
      await Promise.resolve();
    });
    expect(calls).toHaveLength(7);
    expect(latest.status).toBe('open');
    if (latest.status === 'open') {
      const readyPartAfter = latest.parts.get('c0');
      expect(readyPartAfter?.status === 'ready' && readyPartBefore?.status === 'ready' && readyPartAfter.data === readyPartBefore.data).toBe(true);
    }
    view.unmount();
  });

  it('real Suspense fallback clears the 429 wait timer and resumes with kept resumeAt on reveal', async () => {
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
    await act(async () => { await vi.advanceTimersByTimeAsync(20); });
    const baselineTimers = vi.getTimerCount();
    await act(async () => {
      calls[0]!.resolve(rateLimited(10));
      calls[1]!.resolve(rateLimited(10));
      await Promise.resolve();
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(20); });
    expect(vi.getTimerCount()).toBe(baselineTimers + 1);

    suspendPromise = new Promise<void>(r => { releaseSuspend = r; });
    view.rerender(renderTree());
    expect(vi.getTimerCount()).toBe(baselineTimers);

    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(calls).toHaveLength(2);

    suspendPromise = null;
    await act(async () => {
      releaseSuspend();
      view.rerender(renderTree());
      await Promise.resolve();
    });
    expect(calls).toHaveLength(3);
    view.unmount();
  });

  it('deletion: a read resolving during layout teardown of unmount neither decodes nor dispatches a fourth request', async () => {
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

  it('going offline before React commits stops a settling read from dispatching a fourth request', async () => {
    const h = mountChunks();
    expect(h.calls).toHaveLength(3);

    h.calls[0]!.resolve(ok(['done-before-offline']));
    onlineManager.setOnline(false);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(h.calls).toHaveLength(3);

    await act(async () => {
      onlineManager.setOnline(true);
      await Promise.resolve();
    });
    expect(h.calls).toHaveLength(4);
  });

  it('two publications with 404 refusals make two invalidations and keep ready parts as the same objects', async () => {
    const h = mountChunks({ chunks: fiveChunks.slice(0, 3), selectedRegistry: navTreeRegistry });
    await act(async () => {
      h.calls[0]!.resolve(ok(['ready-0']));
      await Promise.resolve();
    });
    await h.flushFrame();
    const readyPartBefore = h.state().status === 'open'
      ? (h.state() as Extract<ProtectedChunks<Decoded, Raw>, { status: 'open' }>).parts.get('c0')
      : undefined;

    await act(async () => {
      h.calls[1]!.resolve(errResp('http_404'));
      await Promise.resolve();
    });
    await h.flushFrame();
    expect(h.hierarchyEvents.filter(e => e.reason === 'screen-refusal')).toHaveLength(1);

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
        expect(commit.parts.get('c0')).toBe(readyPartBefore);
      }
    }
    const final = h.state();
    expect(final.status).toBe('open');
    if (final.status === 'open') {
      expect(final.parts.get('c1')?.status).toBe('failed');
      expect(final.parts.get('c2')?.status).toBe('failed');
    }
  });

  it('48 refusals before one publication without an eligible sidebar owner complete cleanly and keep ready parts', async () => {
    const chunks = makeMinuteChunks(49);
    const h = mountChunks({ chunks, selectedRegistry: registry });
    await act(async () => {
      h.calls[0]!.resolve(ok(['ready-0']));
      await Promise.resolve();
    });
    await h.flushFrame();
    const readyPartBefore = h.state().status === 'open'
      ? (h.state() as Extract<ProtectedChunks<Decoded, Raw>, { status: 'open' }>).parts.get('m0')
      : undefined;

    // Resolve all 48 remaining chunks with 404 before one publication frame flushes
    await act(async () => {
      for (let i = 1; i < 49; i += 1) {
        h.calls[i]!.resolve(errResp('http_404'));
        await Promise.resolve();
        await Promise.resolve();
      }
    });
    await h.flushFrame();

    expect(h.hierarchyEvents.filter(e => e.reason === 'screen-refusal')).toHaveLength(0);
    const final = h.state();
    expect(final.status).toBe('open');
    if (final.status === 'open') {
      expect(final.parts.get('m0')).toBe(readyPartBefore);
      for (let i = 1; i < 49; i += 1) {
        expect(final.parts.get(`m${i}`)?.status).toBe('failed');
      }
    }
  });

  it('100 refusals before one publication with an eligible sidebar owner each notify before publication and keep ready parts', async () => {
    const chunks = makeMinuteChunks(101);
    const h = mountChunks({ chunks, selectedRegistry: navTreeRegistry });
    await act(async () => {
      h.calls[0]!.resolve(ok(['ready-0']));
      await Promise.resolve();
    });
    await h.flushFrame();
    const beforeBatch = h.commits.length;
    const readyPartBefore = h.state().status === 'open'
      ? (h.state() as Extract<ProtectedChunks<Decoded, Raw>, { status: 'open' }>).parts.get('m0')
      : undefined;

    await act(async () => {
      for (let i = 1; i < 101; i += 1) {
        h.calls[i]!.resolve(errResp('http_404'));
        await Promise.resolve();
        await Promise.resolve();
      }
    });
    await h.flushFrame();

    expect(h.hierarchyEvents.filter(e => e.reason === 'screen-refusal')).toHaveLength(100);
    expect(h.refusalsAtCommit[beforeBatch]).toBe(100);
    for (const commit of h.commits.slice(beforeBatch)) {
      expect(commit.status).toBe('open');
      if (commit.status === 'open') {
        expect(commit.parts.get('m0')).toBe(readyPartBefore);
      }
    }
    const final = h.state();
    expect(final.status).toBe('open');
    if (final.status === 'open') {
      expect(final.parts.get('m0')).toBe(readyPartBefore);
      for (let i = 1; i < 101; i += 1) {
        expect(final.parts.get(`m${i}`)?.status).toBe('failed');
      }
    }
  });

  it('notifies for both a 404 and the denial that publishes it', async () => {
    const h = mountChunks({ chunks: fiveChunks.slice(0, 3), selectedRegistry: navTreeRegistry });
    await act(async () => {
      h.calls[0]!.resolve(errResp('http_404'));
      await Promise.resolve();
      h.calls[1]!.resolve(forbidden);
      await Promise.resolve();
    });
    await h.flushFrame();

    expect(h.hierarchyEvents.filter(e => e.reason === 'screen-refusal')).toEqual([
      { reason: 'screen-refusal', menuId: 'home' },
      { reason: 'screen-refusal', menuId: 'home' },
    ]);
    expect(h.refusalsAtCommit[h.commits.findIndex(commit => commit.status === 'denied')]).toBe(2);
    expect(h.state()).toMatchObject({ status: 'denied', response: forbidden });
  });

  it('duplicate chunk key throws in render with the key and endpoint id before dispatching', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const duplicate = [
      makeChunk(0),
      { ...makeChunk(1), key: 'c0' },
    ];
    expect(() => mountChunks({ chunks: duplicate })).toThrow(/fixture\.chunks.*c0|c0.*fixture\.chunks/);
    consoleError.mockRestore();
  });

  it('finding H: changing first after an unpublished 404 still invalidates the sidebar before the first failed commit', async () => {
    const h = mountChunks({ chunks: fiveChunks.slice(0, 3), selectedRegistry: navTreeRegistry });
    await act(async () => {
      h.calls[0]!.resolve(errResp('http_404'));
      await Promise.resolve();
    });
    // Change `first` before the scheduled publication frame flushes
    act(() => {
      h.update({ first: ['2026-09-25T10:00:00', '2026-09-25T11:00:00'] });
    });
    await h.flushFrame();

    const firstFailedIndex = h.commits.findIndex(
      commit => commit.status === 'open' && commit.parts.get('c0')?.status === 'failed',
    );
    expect(firstFailedIndex).toBeGreaterThanOrEqual(0);
    expect(h.refusalsAtCommit[firstFailedIndex]).toBe(1);
    expect(h.hierarchyEvents.filter(e => e.reason === 'screen-refusal')).toHaveLength(1);
  });

  it('finding H (list & reveal): changing the chunk list or revealing after an unpublished 404 still invalidates the sidebar before the first failed commit', async () => {
    // 1. Chunk list change before frame flush
    const h1 = mountChunks({ chunks: fiveChunks.slice(0, 2), selectedRegistry: navTreeRegistry });
    await act(async () => {
      h1.calls[0]!.resolve(errResp('http_404'));
      await Promise.resolve();
    });
    act(() => {
      h1.update({ chunks: fiveChunks.slice(0, 3) });
    });
    await h1.flushFrame();
    const firstFailed1 = h1.commits.findIndex(
      commit => commit.status === 'open' && commit.parts.get('c0')?.status === 'failed',
    );
    expect(firstFailed1).toBeGreaterThanOrEqual(0);
    expect(h1.refusalsAtCommit[firstFailed1]).toBe(1);
    h1.unmount();

    // 2. Activity hide + reveal before frame flush
    const h2 = mountChunks({ chunks: fiveChunks.slice(0, 2), selectedRegistry: navTreeRegistry, activityMode: 'visible' });
    await act(async () => {
      h2.calls[0]!.resolve(errResp('http_404'));
      await Promise.resolve();
    });
    act(() => { h2.update({ activityMode: 'hidden' }); });
    act(() => { h2.update({ activityMode: 'visible' }); });
    await h2.flushFrame();
    const firstFailed2 = h2.commits.findIndex(
      commit => commit.status === 'open' && commit.parts.get('c0')?.status === 'failed',
    );
    expect(firstFailed2).toBeGreaterThanOrEqual(0);
    expect(h2.refusalsAtCommit[firstFailed2]).toBe(1);
  });

  it('finding J: a decoder throwing not_found or http_404 fails the part without emitting a sidebar refusal', async () => {
    const h = mountChunks({
      chunks: fiveChunks.slice(0, 3),
      selectedRegistry: navTreeRegistry,
      decode: (data, params) => {
        if (data.rows[0] === 'throw-not-found') throw 'not_found';
        if (data.rows[0] === 'throw-404') throw 'http_404';
        return { items: data.rows, version: params.version };
      },
    });
    await act(async () => {
      h.calls[0]!.resolve(ok(['throw-not-found']));
      h.calls[1]!.resolve(ok(['throw-404']));
      await Promise.resolve();
    });
    await h.flushFrame();

    expect(h.hierarchyEvents.filter(e => e.reason === 'screen-refusal')).toHaveLength(0);
    const st = h.state();
    expect(st.status).toBe('open');
    if (st.status === 'open') {
      expect(st.parts.get('c0')?.status).toBe('failed');
      expect(st.parts.get('c1')?.status).toBe('failed');
    }

    // A real server 404 still triggers the sidebar refusal
    await act(async () => {
      h.calls[2]!.resolve(errResp('http_404'));
      await Promise.resolve();
    });
    await h.flushFrame();
    expect(h.hierarchyEvents.filter(e => e.reason === 'screen-refusal')).toHaveLength(1);
  });

  it('finding K (404): tells the endpoint hierarchy at acceptance on another screen', async () => {
    const h = mountChunks({
      chunks: fiveChunks.slice(0, 1),
      selectedRegistry: twoRouteRegistry,
      url: '/other?v=1&from=2026-09-25T08:00:00&to=2026-09-25T20:00:00',
    });
    expect(h.calls).toHaveLength(1);
    await act(async () => {
      h.calls[0]!.resolve(errResp('http_404'));
      await Promise.resolve();
    });
    await h.flushFrame();
    expect(h.hierarchyEvents.filter(e => e.reason === 'screen-refusal')).toHaveLength(1);
    const atAccept = h.hierarchyEvents.length;
    expect(h.state().status).toBe('open');
    if (h.state().status === 'open') {
      expect((h.state() as Extract<ProtectedChunks<Decoded, Raw>, { status: 'open' }>).parts.get('c0')?.status).toBe('failed');
    }

    // Navigate to the endpoint's owning screen (`home`, with navTree) while retaining the reader
    expect(h.platform().route?.menu.id).toBe('other');
    act(() => {
      h.platform().navigate(BASE_URL);
    });
    await h.flushFrame();

    expect(h.platform().route?.menu.id).toBe('home');
    expect(h.calls).toHaveLength(1);
    expect(h.hierarchyEvents.slice(atAccept).filter(e => e.reason === 'screen-refusal')).toHaveLength(0);
    const st = h.state();
    expect(st.status).toBe('open');
    if (st.status === 'open') {
      expect(st.parts.get('c0')?.status).toBe('failed');
    }
  });

  it('finding K (denial): tells the endpoint hierarchy and keeps the latched denial on return', async () => {
    const h = mountChunks({
      chunks: fiveChunks.slice(0, 1),
      selectedRegistry: twoRouteRegistry,
      url: '/other?v=1&from=2026-09-25T08:00:00&to=2026-09-25T20:00:00',
    });
    await act(async () => {
      h.calls[0]!.resolve(forbidden);
      await Promise.resolve();
    });
    await h.flushFrame();
    expect(h.hierarchyEvents.filter(e => e.reason === 'screen-refusal')).toHaveLength(1);
    const atAccept = h.hierarchyEvents.length;
    expect(h.state()).toMatchObject({ status: 'denied', response: forbidden });

    expect(h.platform().route?.menu.id).toBe('other');
    act(() => {
      h.platform().navigate(BASE_URL);
    });
    await h.flushFrame();

    expect(h.platform().route?.menu.id).toBe('home');
    expect(h.calls).toHaveLength(1);
    expect(h.hierarchyEvents.slice(atAccept).filter(e => e.reason === 'screen-refusal')).toHaveLength(0);
    expect(h.state()).toMatchObject({ status: 'denied', response: forbidden });
  });

  it('finding L (forward): moving the wall clock forward does not bypass a Retry-After delay', async () => {
    const h = mountChunks({ chunks: fiveChunks.slice(0, 2) });
    await act(async () => {
      h.calls[0]!.resolve(rateLimited(60));
      h.calls[1]!.resolve(ok(['b']));
      await Promise.resolve();
    });
    await h.flushFrame();
    expect(h.calls).toHaveLength(2);

    vi.setSystemTime(Date.now() + 120_000);
    act(() => {
      h.update({ first: ['2026-09-25T10:00:00', '2026-09-25T11:00:00'] });
    });
    await h.flushFrame();
    expect(h.calls).toHaveLength(2);

    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(h.calls).toHaveLength(3);
  });

  it('finding L (backward): moving the wall clock backward does not extend a Retry-After delay', async () => {
    const h = mountChunks({ chunks: fiveChunks.slice(0, 2) });
    await act(async () => {
      h.calls[0]!.resolve(rateLimited(1));
      h.calls[1]!.resolve(ok(['b']));
      await Promise.resolve();
    });
    await h.flushFrame();
    expect(h.calls).toHaveLength(2);

    vi.setSystemTime(Date.now() - 120_000);
    await act(async () => { await vi.advanceTimersByTimeAsync(1_100); });
    expect(h.calls).toHaveLength(3);
  });

  it('finding M: disconnecting during a 429 wait lets the delay pass offline and sends one probe on reconnect', async () => {
    const h = mountChunks({ chunks: fiveChunks });
    expect(h.calls).toHaveLength(3);
    const [c0, c1, c2] = h.calls;

    await act(async () => {
      c0!.resolve(rateLimited(10));
      await Promise.resolve();
    });
    await h.flushFrame();

    act(() => { onlineManager.setOnline(false); });
    expect(c1!.signal?.aborted).toBe(false);
    expect(c2!.signal?.aborted).toBe(false);

    // Delay passes while offline -> nothing starts
    await act(async () => { await vi.advanceTimersByTimeAsync(11_000); });
    expect(h.calls).toHaveLength(3);

    // Reconnect -> exactly one probe starts
    act(() => { onlineManager.setOnline(true); });
    expect(h.calls).toHaveLength(4);

    // Probe succeeds -> remaining waiting chunk starts (concurrency restored)
    await act(async () => {
      h.calls[3]!.resolve(ok(['probed']));
      c1!.resolve(ok(['c1']));
      c2!.resolve(ok(['c2']));
      await Promise.resolve();
    });
    await h.flushFrame();
    expect(h.calls).toHaveLength(6);
  });

  it('finding O: decoder throwing chunk_version_changed, not_found, or http_404 stays non-outdated, non-refusal, and retryable; real server answers keep their semantics', async () => {
    const h = mountChunks({
      chunks: fiveChunks.slice(0, 3),
      selectedRegistry: navTreeRegistry,
      decode: (data, params) => {
        if (data.rows[0] === 'throw-version') throw 'chunk_version_changed';
        if (data.rows[0] === 'throw-not-found') throw 'not_found';
        if (data.rows[0] === 'throw-404') throw 'http_404';
        return { items: data.rows, version: params.version };
      },
    });
    await act(async () => {
      h.calls[0]!.resolve(ok(['throw-version']));
      h.calls[1]!.resolve(ok(['throw-not-found']));
      h.calls[2]!.resolve(ok(['throw-404']));
      await Promise.resolve();
    });
    await h.flushFrame();

    expect(h.hierarchyEvents.filter(e => e.reason === 'screen-refusal')).toHaveLength(0);
    const st1 = h.state();
    expect(st1.status).toBe('open');
    if (st1.status === 'open') {
      expect(st1.outdated).toBe(false);
      expect(st1.parts.get('c0')?.status).toBe('failed');
      expect(st1.parts.get('c1')?.status).toBe('failed');
      expect(st1.parts.get('c2')?.status).toBe('failed');
    }

    // Retry single key ('c0') and then remaining failed keys ('c1', 'c2')
    act(() => { h.state().retry('c0'); });
    expect(h.calls).toHaveLength(4);
    act(() => { h.state().retry(); });
    expect(h.calls).toHaveLength(6);

    // Same words as real server answers
    await act(async () => {
      h.calls[3]!.resolve(errResp('chunk_version_changed'));
      h.calls[4]!.resolve(errResp('not_found'));
      h.calls[5]!.resolve(errResp('http_404'));
      await Promise.resolve();
    });
    await h.flushFrame();

    expect(h.hierarchyEvents.filter(e => e.reason === 'screen-refusal')).toHaveLength(2);
    expect(h.refusalsAtCommit.at(-1)).toBe(2);
    const st2 = h.state();
    expect(st2.status).toBe('open');
    if (st2.status === 'open') {
      expect(st2.outdated).toBe(true);
      expect(st2.parts.get('c0')?.status).toBe('failed');
      expect(st2.parts.get('c1')?.status).toBe('failed');
      expect(st2.parts.get('c2')?.status).toBe('failed');
    }

    // Real server chunk_version_changed is not retryable; real server not_found/http_404 are retryable
    act(() => { h.state().retry('c0'); });
    expect(h.calls).toHaveLength(6);
    act(() => { h.state().retry(); });
    expect(h.calls).toHaveLength(8);
  });

  it('finding N (same screen): tells when the 404 is accepted before a batched retry and replacement', async () => {
    const h = mountChunks({ chunks: fiveChunks.slice(0, 2), selectedRegistry: navTreeRegistry });
    expect(h.calls).toHaveLength(2);

    // c1 fails normally and is published
    await act(async () => {
      h.calls[1]!.resolve(errResp('temporary_error'));
      await Promise.resolve();
    });
    await h.flushFrame();
    expect(h.hierarchyEvents.filter(e => e.reason === 'screen-refusal')).toHaveLength(0);

    // c0 returns 404 before frame flush
    await act(async () => {
      h.calls[0]!.resolve(errResp('http_404'));
      await Promise.resolve();
    });

    // In one batched interaction: retry c1 (which flushes pending 404) and replace c0 with v2
    const c0v2 = makeChunk(0, 'v2');
    act(() => {
      h.state().retry('c1');
      h.update({ chunks: [c0v2, fiveChunks[1]!] });
    });
    await h.flushFrame();

    expect(h.hierarchyEvents.filter(e => e.reason === 'screen-refusal')).toHaveLength(1);
    const st = h.state();
    expect(st.status).toBe('open');
    if (st.status === 'open') {
      expect(st.parts.get('c0')?.status).toBe('reading');
    }
  });

  it('finding N (across routes): tells at acceptance and keeps the replacement ready on return', async () => {
    const h = mountChunks({
      chunks: fiveChunks.slice(0, 1),
      selectedRegistry: twoRouteRegistry,
      url: BASE_URL,
    });
    expect(h.platform().route?.menu.id).toBe('home');
    expect(h.calls).toHaveLength(1);

    // Move to `other`, publish the old read's 404 there
    act(() => {
      h.platform().navigate('/other?v=1&from=2026-09-25T08:00:00&to=2026-09-25T20:00:00');
    });
    await act(async () => {
      h.calls[0]!.resolve(errResp('http_404'));
      await Promise.resolve();
    });
    await h.flushFrame();
    expect(h.hierarchyEvents.filter(e => e.reason === 'screen-refusal')).toHaveLength(1);
    const atAccept = h.hierarchyEvents.length;

    // Replace c0 on `other` and let the replacement become ready
    const c0v2 = makeChunk(0, 'v2');
    act(() => {
      h.update({ chunks: [c0v2] });
    });
    expect(h.calls).toHaveLength(2);
    await act(async () => {
      h.calls[1]!.resolve(ok(['v2-ready']));
      await Promise.resolve();
    });
    await h.flushFrame();
    expect(h.state()).toMatchObject({ status: 'open' });

    // Return to `home`: no new request, no obsolete sidebar refusal, and c0 stays ready without flickering to reading
    const commitsBeforeReturn = h.commits.length;
    act(() => {
      h.platform().navigate(BASE_URL);
    });
    await h.flushFrame();

    expect(h.platform().route?.menu.id).toBe('home');
    expect(h.calls).toHaveLength(2);
    expect(h.hierarchyEvents.slice(atAccept).filter(e => e.reason === 'screen-refusal')).toHaveLength(0);
    const commitsAfterReturn = h.commits.slice(commitsBeforeReturn);
    expect(commitsAfterReturn.length).toBeGreaterThan(0);
    for (const commit of commitsAfterReturn) {
      expect(commit.status).toBe('open');
      if (commit.status === 'open') {
        expect(commit.parts.get('c0')?.status).toBe('ready');
      }
    }
  });

  it('finding N (across routes, denial): tells at acceptance and keeps the denial on return', async () => {
    const h = mountChunks({
      chunks: fiveChunks.slice(0, 1),
      selectedRegistry: twoRouteRegistry,
      url: BASE_URL,
    });
    expect(h.platform().route?.menu.id).toBe('home');
    expect(h.calls).toHaveLength(1);

    // Move to `other`, publish the old read's forbidden denial there
    act(() => {
      h.platform().navigate('/other?v=1&from=2026-09-25T08:00:00&to=2026-09-25T20:00:00');
    });
    await act(async () => {
      h.calls[0]!.resolve(forbidden);
      await Promise.resolve();
    });
    await h.flushFrame();
    expect(h.hierarchyEvents.filter(e => e.reason === 'screen-refusal')).toHaveLength(1);
    const atAccept = h.hierarchyEvents.length;
    expect(h.state()).toMatchObject({ status: 'denied', response: forbidden });

    // Return to `home`: denial stays latched, no obsolete sidebar refusal
    act(() => {
      h.platform().navigate(BASE_URL);
    });
    await h.flushFrame();

    expect(h.platform().route?.menu.id).toBe('home');
    expect(h.calls).toHaveLength(1);
    expect(h.hierarchyEvents.slice(atAccept).filter(e => e.reason === 'screen-refusal')).toHaveLength(0);
    expect(h.state()).toMatchObject({ status: 'denied', response: forbidden });
  });

  it('finding N (across routes, unreplaced 404): tells at acceptance and keeps the failed part on return', async () => {
    const h = mountChunks({
      chunks: fiveChunks.slice(0, 1),
      selectedRegistry: twoRouteRegistry,
      url: BASE_URL,
    });
    expect(h.platform().route?.menu.id).toBe('home');
    expect(h.calls).toHaveLength(1);

    act(() => {
      h.platform().navigate('/other?v=1&from=2026-09-25T08:00:00&to=2026-09-25T20:00:00');
    });
    await act(async () => {
      h.calls[0]!.resolve(errResp('http_404'));
      await Promise.resolve();
    });
    await h.flushFrame();
    expect(h.hierarchyEvents.filter(e => e.reason === 'screen-refusal')).toHaveLength(1);
    const atAccept = h.hierarchyEvents.length;

    // Return to `home` without replacing c0: failed part stays, no obsolete refusal fires
    act(() => {
      h.platform().navigate(BASE_URL);
    });
    await h.flushFrame();

    expect(h.platform().route?.menu.id).toBe('home');
    expect(h.calls).toHaveLength(1);
    expect(h.hierarchyEvents.slice(atAccept).filter(e => e.reason === 'screen-refusal')).toHaveLength(0);
    const st = h.state();
    expect(st.status).toBe('open');
    if (st.status === 'open') {
      expect(st.parts.get('c0')?.status).toBe('failed');
    }
  });

  it.each([
    ['404', errResp('http_404')],
    ['denial', forbidden],
  ] as const)('tells the %s at acceptance before a batched retry and route change', async (kind, response) => {
    const h = mountChunks({ chunks: fiveChunks.slice(0, 3), selectedRegistry: twoRouteRegistry });
    await act(async () => { h.calls[1]!.resolve(errResp('failed')); });
    await h.flushFrame();
    const before = h.state();
    expect(before.status === 'open' && before.parts.get('c1')?.status).toBe('failed');

    const leave = () => {
      h.state().retry('c1');
      h.platform().navigate('/other' + BASE_URL.slice(1));
    };
    if (kind === 'denial') {
      // The denial publishes immediately. Its sibling abort puts navigation in that same batch.
      h.calls[2]!.signal!.addEventListener('abort', leave, { once: true });
      await act(async () => { h.calls[0]!.resolve(response); });
    } else {
      await act(async () => { h.calls[0]!.resolve(response); });
      act(leave);
    }
    expect(h.platform().route?.menu.id).toBe('other');
    expect(h.calls).toHaveLength(kind === '404' ? 4 : 3);
    await h.flushFrame();
    expect(h.hierarchyEvents.filter(e => e.reason === 'screen-refusal')).toHaveLength(1);
    const atAccept = h.hierarchyEvents.length;

    const beforeReturn = h.commits.length;
    act(() => { h.platform().navigate(BASE_URL); });
    await h.flushFrame();

    expect(h.platform().route?.menu.id).toBe('home');
    const returned = h.commits.slice(beforeReturn);
    expect(returned.length).toBeGreaterThan(0);
    const shown = returned.map(commit => commit.status === 'open' ? commit.parts.get('c0')?.status : commit.status);
    expect({
      refusals: h.hierarchyEvents.slice(atAccept).filter(e => e.reason === 'screen-refusal'),
      shown: [...new Set(shown)],
    }).toEqual({ refusals: [], shown: [kind === '404' ? 'failed' : 'denied'] });
    if (kind === 'denial') expect(h.state()).toMatchObject({ status: 'denied', response });
  });

  it('notifies once when a retained read answers 404 after leaving and returning to its route', async () => {
    const h = mountChunks({ chunks: fiveChunks.slice(0, 1), selectedRegistry: twoRouteRegistry });
    act(() => { h.platform().navigate('/other' + BASE_URL.slice(1)); });
    expect(h.platform().route?.menu.id).toBe('other');
    act(() => { h.platform().navigate(BASE_URL); });
    expect(h.platform().route?.menu.id).toBe('home');
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]!.signal?.aborted).toBe(false);

    await act(async () => { h.calls[0]!.resolve(errResp('http_404')); });
    await h.flushFrame();

    expect(h.hierarchyEvents.filter(e => e.reason === 'screen-refusal')).toEqual([
      { reason: 'screen-refusal', menuId: 'home' },
    ]);
    const state = h.state();
    expect(state.status === 'open' && state.parts.get('c0')?.status).toBe('failed');
  });

  it.each(['decoder', 'adapter'] as const)('frees the read slot and permits both retries after an unformattable %s error', async (source) => {
    const error = source === 'decoder' ? Object.create(null) : {
      toString() { throw new Error('Cannot format error'); },
    };
    const h = mountChunks({
      chunks: fiveChunks.slice(0, 4),
      decode: (data, params) => {
        if (source === 'decoder' && data.rows.includes('throw')) throw error;
        return { items: data.rows, version: params.version };
      },
    });
    const fail = (call: PendingCall) => act(async () => {
      if (source === 'decoder') call.resolve(ok(['throw']));
      else call.reject(error);
    });
    const expectFailure = () => {
      const state = h.state();
      expect(state.status === 'open' && state.parts.get('c0')).toMatchObject({
        status: 'failed', response: { outcome: 'error', message: 'Unknown error' },
      });
    };

    expect(h.calls).toHaveLength(3);
    await fail(h.calls[0]!);
    await h.flushFrame();
    expectFailure();
    expect(h.calls[3]?.params).toEqual(makeChunk(3).params);

    await act(async () => { h.calls[3]!.resolve(ok(['ready'])); });
    h.retry('c0');
    expect(h.calls[4]?.params).toEqual(makeChunk(0).params);
    await fail(h.calls[4]!);
    await h.flushFrame();
    expectFailure();
    h.retry();
    expect(h.calls[5]?.params).toEqual(makeChunk(0).params);
  });

  it('reaches ready for all replacements when a denial abort listener calls retry()', async () => {
    const h = mountChunks({ chunks: fiveChunks.slice(0, 3) });
    expect(h.calls).toHaveLength(3);

    h.calls[1]!.signal!.addEventListener('abort', () => { h.state().retry(); }, { once: true });

    await act(async () => {
      h.calls[0]!.resolve(forbidden);
      await Promise.resolve();
    });

    expect(h.calls[1]!.signal?.aborted).toBe(true);
    expect(h.calls[2]!.signal?.aborted).toBe(true);
    expect(h.calls).toHaveLength(6);

    await act(async () => {
      h.calls[3]!.resolve(ok(['r0']));
      h.calls[4]!.resolve(ok(['r1']));
      h.calls[5]!.resolve(ok(['r2']));
      await Promise.resolve();
    });
    await h.flushFrame();

    const st = h.state();
    expect(st.status).toBe('open');
    if (st.status === 'open') {
      expect(st.parts.get('c0')?.status).toBe('ready');
      expect(st.parts.get('c1')?.status).toBe('ready');
      expect(st.parts.get('c2')?.status).toBe('ready');
    }
  });

  it('reaches ready when removing an in-flight chunk triggers an abort listener that calls retry(key)', async () => {
    const h = mountChunks({ chunks: fiveChunks.slice(0, 3) });
    expect(h.calls).toHaveLength(3);

    await act(async () => {
      h.calls[2]!.resolve(errResp('boom'));
      await Promise.resolve();
    });
    await h.flushFrame();
    const before = h.state();
    expect(before.status === 'open' && before.parts.get('c2')?.status).toBe('failed');

    h.calls[0]!.signal!.addEventListener('abort', () => { h.state().retry('c2'); }, { once: true });

    act(() => {
      h.update({ chunks: [fiveChunks[1]!, fiveChunks[2]!] });
    });

    expect(h.calls[0]!.signal?.aborted).toBe(true);
    expect(h.calls).toHaveLength(4);

    await act(async () => {
      h.calls[3]!.resolve(ok(['c2-ok']));
      await Promise.resolve();
    });
    await h.flushFrame();

    const st = h.state();
    expect(st.status).toBe('open');
    if (st.status === 'open') {
      expect(st.parts.get('c2')?.status).toBe('ready');
    }
  });

  it('sends nothing while hidden when an Activity hide abort listener calls retry(), then reaches ready on reveal', async () => {
    const h = mountChunks({ chunks: fiveChunks.slice(0, 2), activityMode: 'visible' });
    expect(h.calls).toHaveLength(2);

    await act(async () => {
      h.calls[1]!.resolve(errResp('boom'));
      await Promise.resolve();
    });
    await h.flushFrame();
    const before = h.state();
    expect(before.status === 'open' && before.parts.get('c1')?.status).toBe('failed');

    h.calls[0]!.signal!.addEventListener('abort', () => { h.state().retry(); }, { once: true });

    act(() => {
      h.update({ activityMode: 'hidden' });
    });

    expect(h.calls[0]!.signal?.aborted).toBe(true);
    expect(h.calls).toHaveLength(2);

    act(() => {
      h.update({ activityMode: 'visible' });
    });

    expect(h.calls).toHaveLength(4);
    await act(async () => {
      h.calls[2]!.resolve(ok(['c0-ok']));
      h.calls[3]!.resolve(ok(['c1-ok']));
      await Promise.resolve();
    });
    await h.flushFrame();

    const st = h.state();
    expect(st.status).toBe('open');
    if (st.status === 'open') {
      expect(st.parts.get('c0')?.status).toBe('ready');
      expect(st.parts.get('c1')?.status).toBe('ready');
    }
  });
});
