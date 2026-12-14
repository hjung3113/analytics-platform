import { act, cleanup, render } from '@testing-library/react';
import { Activity, StrictMode, useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { onlineManager, type QueryClient } from '@tanstack/react-query';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupId, spaceId, type ApiResponse, type MenuQuery, type PlatformAdapter, type Session } from '@ap/contracts';
import { I18nProvider } from '../../i18n';
import { PlatformProvider, useHostPlatform, useQueryEngine } from '../../platform/platform';
import { createRegistry } from '../../registry/registry';
import { noContext, settleQueries, testAdapter, testSession, testSpace } from '../../testing';
import { useProtectedPlatformQuery } from '../protected-query';
import type { QueryState } from '../query';

const meta = { description: { ko: '', en: '' }, icon: House, permission: 'platform:view' as const, requiresScope: false, pageType: 'analysis' as const, query: { mode: 'live' as const }, pageKeys: [] };
const features = { export: false, savedView: false, annotate: false, compare: false, board: true };
const group = { id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') };
const registry = createRegistry({ spaces: [testSpace()], groups: [group], menus: [{ ...meta, id: 'home', group: group.id, primary: true, label: { ko: '홈', en: 'Home' }, path: '/', context: noContext, features }] });

const flush = settleQueries;

type Call = {
  request: MenuQuery;
  signal: AbortSignal | undefined;
  resolve: (n: number) => void;
  forbid: () => void;
  reject: (error: unknown) => void;
};

type TaggedCall<T = { n: number; input: string }> = {
  id: number;
  input: string;
  signal: AbortSignal;
  settled: boolean;
  resolve: (data?: T) => void;
  resolveEmpty: () => void;
  forbid: () => void;
  reject: (error?: unknown) => void;
};

function harness(over: Partial<PlatformAdapter> = {}) {
  const calls: Call[] = [];
  const listeners = new Set<() => void>();
  const sessions = Object.fromEntries(['u1', 'u2'].map((id): [string, Session] => [id, testSession(['platform:view'], { user: { id, name: id, title: { ko: id, en: id } } })]));
  let current = sessions.u1!;
  const adapter = testAdapter({
    session: () => current,
    subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    menuQuery: vi.fn((request: MenuQuery, signal?: AbortSignal) => new Promise<ApiResponse<unknown>>((resolve, reject) => {
      calls.push({
        request,
        signal,
        reject,
        forbid: () => resolve({ outcome: 'forbidden', data: null, assessments: [], trust: null, correlationId: 'denied' }),
        resolve: n => resolve({ outcome: 'ok', data: { n }, assessments: [], trust: null, correlationId: `c${n}` }),
      });
    })) as never,
    ...over,
  });
  return {
    adapter,
    calls,
    switchUser: (id: 'u1' | 'u2') => act(() => { current = sessions[id]!; listeners.forEach(listener => listener()); }),
    bumpRevision: () => act(() => { listeners.forEach(listener => listener()); }),
  };
}

function taggedDeferredAdapter() {
  const calls: TaggedCall[] = [];
  const run = (signal: AbortSignal, input: string) => new Promise<ApiResponse<{ n: number; input: string }>>((resolve, reject) => {
    const id = calls.length + 1;
    const entry: TaggedCall = {
      id,
      input,
      signal,
      settled: false,
      resolve: data => {
        entry.settled = true;
        resolve({ outcome: 'ok', data: data ?? { n: id, input }, assessments: [], trust: null, correlationId: `call#${id}:${input}` });
      },
      resolveEmpty: () => {
        entry.settled = true;
        resolve({ outcome: 'empty', data: null, assessments: [], trust: null, correlationId: `call#${id}:${input}` });
      },
      forbid: () => {
        entry.settled = true;
        resolve({ outcome: 'forbidden', data: null, assessments: [], trust: null, correlationId: `call#${id}:${input}` });
      },
      reject: error => {
        entry.settled = true;
        reject(error ?? new Error(`call#${id}:${input}`));
      },
    };
    calls.push(entry);
  });
  return { calls, run };
}

function tree(adapter: PlatformAdapter, ui: ReactNode) {
  return <I18nProvider><PlatformProvider adapter={adapter} registry={registry}>{ui}</PlatformProvider></I18nProvider>;
}

type ProtectedSnapshot<T> = {
  status: QueryState<T>['status'];
  outcome: ApiResponse<T>['outcome'] | null;
  data: T | null;
  completedAt: number | null;
  previousResult: QueryState<T>['previousResult'];
  cancelled: QueryState<T>['cancelled'];
};

const snapshotOf = <T,>(state: QueryState<T>): ProtectedSnapshot<T> => ({
  status: state.status,
  outcome: state.response?.outcome ?? null,
  data: state.response?.data ?? null,
  completedAt: state.completedAt,
  previousResult: state.previousResult,
  cancelled: state.cancelled,
});

const loadingSnapshot: ProtectedSnapshot<never> = {
  status: 'loading',
  outcome: null,
  data: null,
  completedAt: null,
  previousResult: undefined,
  cancelled: undefined,
};

const cancelledSnapshot: ProtectedSnapshot<never> = {
  status: 'done',
  outcome: null,
  data: null,
  completedAt: null,
  previousResult: undefined,
  cancelled: true,
};

const expectAllLoading = <T,>(commits: readonly ProtectedSnapshot<T>[]) => {
  expect(commits.length).toBeGreaterThan(0);
  for (const commit of commits) expect(commit).toEqual(loadingSnapshot);
};

const expectTransitionTo = <T,>(commits: readonly ProtectedSnapshot<T>[], settled: ProtectedSnapshot<T>) => {
  expect(commits.length).toBeGreaterThanOrEqual(2);
  for (const commit of commits.slice(0, -1)) expect(commit).toEqual(loadingSnapshot);
  expect(commits.at(-1)).toEqual(settled);
};

const protectedEntries = (client: QueryClient) =>
  client.getQueryCache().findAll({ queryKey: ['platform-protected'] });

beforeEach(() => { window.history.replaceState(null, '', '/'); });
afterEach(cleanup);

describe('useProtectedPlatformQuery', () => {
  it('coalesces protected refreshes behind a running read and evicts its activation', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(1_000);
      const { adapter, calls } = harness();
      const commits: ProtectedSnapshot<{ n: number }>[] = [];
      let client!: QueryClient;
      let refetch!: () => void;
      let mounted = 0;
      function Probe({ epoch, enabled }: { epoch: number; enabled: boolean }) {
        const engine = useQueryEngine();
        const query = useProtectedPlatformQuery(signal => adapter.menuQuery({} as MenuQuery, signal) as Promise<ApiResponse<{ n: number }>>, {
          enabled, refreshEpoch: epoch,
        });
        useLayoutEffect(() => {
          client = engine.client;
          refetch = query.refetch;
          commits.push(snapshotOf(query));
        });
        useEffect(() => { mounted += 1; }, []);
        return null;
      }
      const ui = (epoch: number, enabled = true) => <StrictMode>{tree(adapter, <Probe epoch={epoch} enabled={enabled} />)}</StrictMode>;
      const view = render(ui(0));
      await flush();
      expect(calls.length).toBeGreaterThan(0);
      expect(mounted).toBe(2);
      expectAllLoading(commits);
      const initialCalls = calls.length;
      const previous = protectedEntries(client)[0]!;
      for (const epoch of [1, 2, 3]) {
        view.rerender(ui(epoch));
        await flush();
      }
      act(() => { refetch(); refetch(); });
      await flush();
      expect(calls).toHaveLength(initialCalls);
      for (const call of calls) call.resolve(1);
      await flush();
      expectAllLoading(commits);
      expect(calls).toHaveLength(initialCalls + 1);
      expect(client.getQueryCache().get(previous.queryHash)).toBeUndefined();
      expect(protectedEntries(client)).toHaveLength(1);

      commits.length = 0;
      vi.setSystemTime(2_000);
      calls.at(-1)!.resolve(2);
      await flush();
      expect(commits.at(-1)).toEqual({ status: 'done', outcome: 'ok', data: { n: 2 }, completedAt: 2_000, previousResult: undefined, cancelled: undefined });
      for (const commit of commits.slice(0, -1)) expect(commit).toEqual(loadingSnapshot);

      commits.length = 0;
      view.rerender(ui(3, false));
      expectAllLoading(commits);
      commits.length = 0;
      vi.setSystemTime(3_000);
      view.rerender(ui(3));
      await flush();
      expectAllLoading(commits);
      expect(calls).toHaveLength(initialCalls + 2);
      calls.at(-1)!.resolve(3);
      await flush();
      expectTransitionTo(commits, { status: 'done', outcome: 'ok', data: { n: 3 }, completedAt: 3_000, previousResult: undefined, cancelled: undefined });

      // A settled error after a successful read suppresses previousResult and records the error completion time.
      commits.length = 0;
      vi.setSystemTime(4_000);
      act(() => { refetch(); });
      await flush();
      expectAllLoading(commits);
      expect(calls).toHaveLength(initialCalls + 3);
      calls.at(-1)!.reject(new Error('boom'));
      await flush();
      expectTransitionTo(commits, { status: 'done', outcome: 'error', data: null, completedAt: 4_000, previousResult: undefined, cancelled: undefined });

      view.unmount();
      await flush();
      expect(protectedEntries(client)).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('returning to earlier pageInputs, bumping refreshEpoch, or refetching offline never replays a cached answer and settles on reconnect', async () => {
    const setOnline = (online: boolean) => {
      Object.defineProperty(window.navigator, 'onLine', { configurable: true, get: () => online });
      window.dispatchEvent(new Event(online ? 'online' : 'offline'));
    };
    vi.useFakeTimers({ toFake: ['Date'] });
    const { adapter } = harness();
    let seq = 0;
    let nextOutcome: 'ok' | 'forbidden' | 'error' = 'ok';
    const run = vi.fn(async (_signal: AbortSignal, filter: string): Promise<ApiResponse<string>> => {
      seq += 1;
      if (nextOutcome === 'error') throw new Error(`boom-${seq}`);
      return nextOutcome === 'forbidden'
        ? { outcome: 'forbidden', data: null, assessments: [], trust: null, correlationId: `c-${seq}` }
        : { outcome: 'ok', data: `${filter}#${seq}`, assessments: [], trust: null, correlationId: `c-${seq}` };
    });
    const commits: ProtectedSnapshot<string>[] = [];
    let current!: QueryState<string>;
    let client!: QueryClient;
    function Probe({ filter, epoch = 0, enabled = true }: { filter: string; epoch?: number; enabled?: boolean }) {
      const engine = useQueryEngine();
      const query = useProtectedPlatformQuery<string>(signal => run(signal, filter), {
        pageInputs: filter,
        identity: 'session',
        enabled,
        refreshEpoch: epoch,
      });
      useLayoutEffect(() => {
        client = engine.client;
        current = query;
        commits.push(snapshotOf(query));
      });
      return null;
    }

    try {
      setOnline(true);
      vi.setSystemTime(1_000);
      const view = render(tree(adapter, <Probe filter="A" />));
      await flush();
      expectTransitionTo(commits, { status: 'done', outcome: 'ok', data: 'A#1', completedAt: 1_000, previousResult: undefined, cancelled: undefined });

      // Move to B online
      commits.length = 0;
      vi.setSystemTime(2_000);
      view.rerender(tree(adapter, <Probe filter="B" />));
      await flush();
      expectTransitionTo(commits, { status: 'done', outcome: 'ok', data: 'B#2', completedAt: 2_000, previousResult: undefined, cancelled: undefined });

      // Go offline and return to earlier input A: must NOT replay cached A#1 while paused
      commits.length = 0;
      setOnline(false);
      view.rerender(tree(adapter, <Probe filter="A" />));
      await flush();
      expect(run).toHaveBeenCalledTimes(2);
      expectAllLoading(commits);

      // Reconnect: fresh fetch runs and answers A#3
      commits.length = 0;
      vi.setSystemTime(3_000);
      setOnline(true);
      await flush();
      expect(run).toHaveBeenCalledTimes(3);
      expect(commits.at(-1)).toEqual({ status: 'done', outcome: 'ok', data: 'A#3', completedAt: 3_000, previousResult: undefined, cancelled: undefined });
      for (const commit of commits.slice(0, -1)) expect(commit).toEqual(loadingSnapshot);

      // Unrelated re-render keeps the settled answer without refetching
      commits.length = 0;
      view.rerender(tree(adapter, <Probe filter="A" />));
      await flush();
      expect(run).toHaveBeenCalledTimes(3);
      expect(commits).toEqual([{ status: 'done', outcome: 'ok', data: 'A#3', completedAt: 3_000, previousResult: undefined, cancelled: undefined }]);

      // Offline refreshEpoch bump hides A#3 immediately and resolves to forbidden on reconnect
      commits.length = 0;
      setOnline(false);
      nextOutcome = 'forbidden';
      view.rerender(tree(adapter, <Probe filter="A" epoch={1} />));
      await flush();
      expectAllLoading(commits);

      commits.length = 0;
      vi.setSystemTime(4_000);
      setOnline(true);
      await flush();
      expect(run).toHaveBeenCalledTimes(4);
      expect(commits.at(-1)).toEqual({ status: 'done', outcome: 'forbidden', data: null, completedAt: 4_000, previousResult: undefined, cancelled: undefined });
      for (const commit of commits.slice(0, -1)) expect(commit).toEqual(loadingSnapshot);

      // Offline refetch() hides prior response immediately and settles fresh on reconnect
      commits.length = 0;
      nextOutcome = 'ok';
      setOnline(false);
      act(() => current.refetch());
      await flush();
      expectAllLoading(commits);

      commits.length = 0;
      vi.setSystemTime(5_000);
      setOnline(true);
      await flush();
      expect(run).toHaveBeenCalledTimes(5);
      expect(commits.at(-1)).toEqual({ status: 'done', outcome: 'ok', data: 'A#5', completedAt: 5_000, previousResult: undefined, cancelled: undefined });
      for (const commit of commits.slice(0, -1)) expect(commit).toEqual(loadingSnapshot);

      // Settled error after successful read A#5 must never expose previousResult
      commits.length = 0;
      nextOutcome = 'error';
      vi.setSystemTime(6_000);
      act(() => current.refetch());
      await flush();
      expect(run).toHaveBeenCalledTimes(6);
      expectTransitionTo(commits, { status: 'done', outcome: 'error', data: null, completedAt: 6_000, previousResult: undefined, cancelled: undefined });

      // Disabling hides immediately without keeping prior protected response
      commits.length = 0;
      view.rerender(tree(adapter, <Probe filter="A" epoch={1} enabled={false} />));
      await flush();
      expectAllLoading(commits);

      view.unmount();
      await flush();
      expect(protectedEntries(client)).toEqual([]);
    } finally {
      setOnline(true);
      vi.useRealTimers();
    }
  });

  it('cancel clears queued refreshes without starting them, and later refetch or refreshEpoch restarts', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(1_000);
      const { adapter, calls } = harness();
      const commits: ProtectedSnapshot<{ n: number }>[] = [];
      let current!: QueryState<{ n: number }>;
      let client!: QueryClient;
      function Probe({ epoch }: { epoch: number }) {
        const engine = useQueryEngine();
        const query = useProtectedPlatformQuery(signal => adapter.menuQuery({} as MenuQuery, signal) as Promise<ApiResponse<{ n: number }>>, {
          refreshEpoch: epoch,
        });
        useLayoutEffect(() => {
          client = engine.client;
          current = query;
          commits.push(snapshotOf(query));
        });
        return null;
      }

      const view = render(tree(adapter, <Probe epoch={0} />));
      await flush();
      expect(calls).toHaveLength(1);
      expect(current.cancel).toBeTypeOf('function');
      expectAllLoading(commits);

      // 1. Queue a refetch behind the running read, then cancel: queued work must not start and cancelled must stay true.
      commits.length = 0;
      act(() => { current.refetch(); });
      act(() => { current.cancel?.(); });
      await flush();
      expect(calls).toHaveLength(1);
      expect(calls[0]!.signal?.aborted).toBe(true);
      expect(commits.at(-1)).toEqual(cancelledSnapshot);
      expect(commits.every(c => c.data === null && c.completedAt === null && c.previousResult === undefined)).toBe(true);

      // 2. A later refetch() on the cancelled read restarts it and settles fresh.
      commits.length = 0;
      vi.setSystemTime(2_000);
      act(() => { current.refetch(); });
      await flush();
      expect(calls).toHaveLength(2);
      expectAllLoading(commits);
      calls[1]!.resolve(2);
      await flush();
      expectTransitionTo(commits, { status: 'done', outcome: 'ok', data: { n: 2 }, completedAt: 2_000, previousResult: undefined, cancelled: undefined });

      // 3. Queue a refreshEpoch bump behind an in-flight refetch, then cancel: queued epoch refresh must not start.
      commits.length = 0;
      act(() => { current.refetch(); });
      await flush();
      expect(calls).toHaveLength(3);
      view.rerender(tree(adapter, <Probe epoch={1} />));
      await flush();
      expect(calls).toHaveLength(3);
      act(() => { current.cancel?.(); });
      await flush();
      expect(calls).toHaveLength(3);
      expect(calls[2]!.signal?.aborted).toBe(true);
      expect(commits.at(-1)).toEqual(cancelledSnapshot);
      expect(commits.every(c => c.data === null && c.completedAt === null && c.previousResult === undefined)).toBe(true);

      // 4. A later refreshEpoch change restarts the cancelled read and settles fresh.
      commits.length = 0;
      vi.setSystemTime(3_000);
      view.rerender(tree(adapter, <Probe epoch={2} />));
      await flush();
      expect(calls).toHaveLength(4);
      expectAllLoading(commits);
      calls[3]!.resolve(3);
      await flush();
      expectTransitionTo(commits, { status: 'done', outcome: 'ok', data: { n: 3 }, completedAt: 3_000, previousResult: undefined, cancelled: undefined });

      view.unmount();
      await flush();
      expect(protectedEntries(client)).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('late cancel from an earlier input does not clear the current cancelled state or start a read', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(1_000);
      const { adapter, calls } = harness();
      const commits: ProtectedSnapshot<{ n: number }>[] = [];
      let current!: QueryState<{ n: number }>;
      let client!: QueryClient;
      function Probe({ filter }: { filter: string }) {
        const engine = useQueryEngine();
        const query = useProtectedPlatformQuery(signal => adapter.menuQuery({} as MenuQuery, signal) as Promise<ApiResponse<{ n: number }>>, {
          pageInputs: filter,
          identity: 'session',
        });
        useLayoutEffect(() => {
          client = engine.client;
          current = query;
          commits.push(snapshotOf(query));
        });
        return null;
      }

      const view = render(tree(adapter, <Probe filter="A" />));
      await flush();
      expect(calls).toHaveLength(1);
      expect(current.cancel).toBeTypeOf('function');
      const cancelA = current.cancel!;

      view.rerender(tree(adapter, <Probe filter="B" />));
      await flush();
      expect(calls).toHaveLength(2);
      expect(calls[0]!.signal?.aborted).toBe(true);
      expect(calls[1]!.signal?.aborted).toBe(false);

      commits.length = 0;
      act(() => { current.cancel?.(); });
      await flush();
      expect(calls).toHaveLength(2);
      expect(calls[1]!.signal?.aborted).toBe(true);
      expect(commits.at(-1)).toEqual(cancelledSnapshot);

      commits.length = 0;
      act(() => { cancelA(); });
      await flush();
      expect(calls).toHaveLength(2);
      expect(snapshotOf(current)).toEqual(cancelledSnapshot);
      expect(commits.every(c => c.status !== 'loading')).toBe(true);
      if (commits.length > 0) expect(commits.at(-1)).toEqual(cancelledSnapshot);

      commits.length = 0;
      calls[1]!.resolve(2);
      await flush();
      expect(calls).toHaveLength(2);
      expect(snapshotOf(current)).toEqual(cancelledSnapshot);
      expect(commits.every(c => c.status !== 'loading')).toBe(true);

      commits.length = 0;
      vi.setSystemTime(2_000);
      act(() => { current.refetch(); });
      await flush();
      expect(calls).toHaveLength(3);
      expectAllLoading(commits);
      calls[2]!.resolve(3);
      await flush();
      expectTransitionTo(commits, { status: 'done', outcome: 'ok', data: { n: 3 }, completedAt: 2_000, previousResult: undefined, cancelled: undefined });
      expect(protectedEntries(client)).toHaveLength(1);

      view.unmount();
      await flush();
      expect(protectedEntries(client)).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('late cancel from an earlier activation of the same input does not clear the current cancelled state', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(1_000);
      const { adapter, calls } = harness();
      const commits: ProtectedSnapshot<{ n: number }>[] = [];
      let current!: QueryState<{ n: number }>;
      let client!: QueryClient;
      function Probe() {
        const engine = useQueryEngine();
        const query = useProtectedPlatformQuery(signal => adapter.menuQuery({} as MenuQuery, signal) as Promise<ApiResponse<{ n: number }>>, {
          pageInputs: 'A',
          identity: 'session',
        });
        useLayoutEffect(() => {
          client = engine.client;
          current = query;
          commits.push(snapshotOf(query));
        });
        return null;
      }

      const view = render(tree(adapter, <Probe />));
      await flush();
      expect(calls).toHaveLength(1);
      const cancel1 = current.cancel!;
      calls[0]!.resolve(1);
      await flush();
      expect(snapshotOf(current)).toEqual({ status: 'done', outcome: 'ok', data: { n: 1 }, completedAt: 1_000, previousResult: undefined, cancelled: undefined });

      commits.length = 0;
      act(() => { current.refetch(); });
      await flush();
      expect(calls).toHaveLength(2);
      act(() => { current.cancel?.(); });
      await flush();
      expect(calls).toHaveLength(2);
      expect(calls[1]!.signal?.aborted).toBe(true);
      expect(commits.at(-1)).toEqual(cancelledSnapshot);

      commits.length = 0;
      act(() => { cancel1(); });
      await flush();
      expect(calls).toHaveLength(2);
      expect(snapshotOf(current)).toEqual(cancelledSnapshot);
      expect(commits.every(c => c.status !== 'loading')).toBe(true);
      if (commits.length > 0) expect(commits.at(-1)).toEqual(cancelledSnapshot);

      calls[1]!.resolve(2);
      await flush();
      expect(calls).toHaveLength(2);
      expect(snapshotOf(current)).toEqual(cancelledSnapshot);
      expect(protectedEntries(client)).toHaveLength(1);

      view.unmount();
      await flush();
      expect(protectedEntries(client)).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('late cancel from an earlier input does not clear the current queued refresh', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(1_000);
      const { adapter, calls } = harness();
      const commits: ProtectedSnapshot<{ n: number }>[] = [];
      let current!: QueryState<{ n: number }>;
      let client!: QueryClient;
      function Probe({ filter }: { filter: string }) {
        const engine = useQueryEngine();
        const query = useProtectedPlatformQuery(signal => adapter.menuQuery({} as MenuQuery, signal) as Promise<ApiResponse<{ n: number }>>, {
          pageInputs: filter,
          identity: 'session',
        });
        useLayoutEffect(() => {
          client = engine.client;
          current = query;
          commits.push(snapshotOf(query));
        });
        return null;
      }

      const view = render(tree(adapter, <Probe filter="A" />));
      await flush();
      expect(calls).toHaveLength(1);
      const cancelA = current.cancel!;

      view.rerender(tree(adapter, <Probe filter="B" />));
      await flush();
      expect(calls).toHaveLength(2);
      expect(calls[0]!.signal?.aborted).toBe(true);
      expect(calls[1]!.signal?.aborted).toBe(false);

      commits.length = 0;
      act(() => { current.refetch(); });
      await flush();
      expect(calls).toHaveLength(2);

      act(() => { cancelA(); });
      await flush();
      expect(calls).toHaveLength(2);
      expect(calls[1]!.signal?.aborted).toBe(false);
      expectAllLoading(commits);

      const commitsBeforeLateResolve = commits.length;
      calls[0]!.resolve(1);
      await flush();
      expect(commits).toHaveLength(commitsBeforeLateResolve);
      expect(calls).toHaveLength(2);

      vi.setSystemTime(2_000);
      calls[1]!.resolve(2);
      await flush();
      expectAllLoading(commits);
      expect(calls).toHaveLength(3);

      vi.setSystemTime(3_000);
      calls[2]!.resolve(3);
      await flush();
      expectTransitionTo(commits, { status: 'done', outcome: 'ok', data: { n: 3 }, completedAt: 3_000, previousResult: undefined, cancelled: undefined });
      expect(protectedEntries(client)).toHaveLength(1);

      view.unmount();
      await flush();
      expect(protectedEntries(client)).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('late cancel from an earlier activation of the same input does not clear a queued refresh', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(1_000);
      const { adapter, calls } = harness();
      const commits: ProtectedSnapshot<{ n: number }>[] = [];
      let current!: QueryState<{ n: number }>;
      let client!: QueryClient;
      function Probe() {
        const engine = useQueryEngine();
        const query = useProtectedPlatformQuery(signal => adapter.menuQuery({} as MenuQuery, signal) as Promise<ApiResponse<{ n: number }>>, {
          pageInputs: 'A',
          identity: 'session',
        });
        useLayoutEffect(() => {
          client = engine.client;
          current = query;
          commits.push(snapshotOf(query));
        });
        return null;
      }

      const view = render(tree(adapter, <Probe />));
      await flush();
      expect(calls).toHaveLength(1);
      const cancel1 = current.cancel!;
      calls[0]!.resolve(1);
      await flush();
      expect(snapshotOf(current)).toEqual({ status: 'done', outcome: 'ok', data: { n: 1 }, completedAt: 1_000, previousResult: undefined, cancelled: undefined });

      commits.length = 0;
      act(() => { current.refetch(); });
      await flush();
      expect(calls).toHaveLength(2);
      act(() => { current.refetch(); });
      await flush();
      expect(calls).toHaveLength(2);

      act(() => { cancel1(); });
      await flush();
      expect(calls).toHaveLength(2);
      expect(calls[1]!.signal?.aborted).toBe(false);
      expectAllLoading(commits);

      vi.setSystemTime(2_000);
      calls[1]!.resolve(2);
      await flush();
      expectAllLoading(commits);
      expect(calls).toHaveLength(3);

      vi.setSystemTime(3_000);
      calls[2]!.resolve(3);
      await flush();
      expectTransitionTo(commits, { status: 'done', outcome: 'ok', data: { n: 3 }, completedAt: 3_000, previousResult: undefined, cancelled: undefined });
      expect(protectedEntries(client)).toHaveLength(1);

      view.unmount();
      await flush();
      expect(protectedEntries(client)).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('retained refetch keeps the same reference across activations, only adds demand, and never strands a read', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(1_000);
      const { adapter, calls } = harness();
      const commits: ProtectedSnapshot<{ n: number }>[] = [];
      let current!: QueryState<{ n: number }>;
      let client!: QueryClient;
      function Probe({ filter, enabled = true }: { filter: string; enabled?: boolean }) {
        const engine = useQueryEngine();
        const query = useProtectedPlatformQuery(signal => adapter.menuQuery({} as MenuQuery, signal) as Promise<ApiResponse<{ n: number }>>, {
          pageInputs: filter,
          identity: 'session',
          enabled,
        });
        useLayoutEffect(() => {
          client = engine.client;
          current = query;
          commits.push(snapshotOf(query));
        });
        return null;
      }

      const view = render(tree(adapter, <Probe filter="A" />));
      await flush();
      expect(calls).toHaveLength(1);
      const refetchA = current.refetch;

      view.rerender(tree(adapter, <Probe filter="B" />));
      await flush();
      expect(calls).toHaveLength(2);
      expect(calls[0]!.signal?.aborted).toBe(true);
      expect(calls[1]!.signal?.aborted).toBe(false);
      expect(current.refetch).toBe(refetchA);

      // Late call through A's retained refetch queues behind B's running read without aborting or stranding it.
      commits.length = 0;
      act(() => { refetchA(); });
      await flush();
      expect(calls).toHaveLength(2);
      expect(calls[1]!.signal?.aborted).toBe(false);
      expectAllLoading(commits);

      calls[0]!.resolve(1);
      await flush();
      expect(calls).toHaveLength(2);
      expectAllLoading(commits);

      vi.setSystemTime(2_000);
      calls[1]!.resolve(2);
      await flush();
      expectAllLoading(commits);
      expect(calls).toHaveLength(3);

      vi.setSystemTime(3_000);
      calls[2]!.resolve(3);
      await flush();
      expectTransitionTo(commits, { status: 'done', outcome: 'ok', data: { n: 3 }, completedAt: 3_000, previousResult: undefined, cancelled: undefined });

      // Across a refetch-started activation, the reference stays identical and a late call resumes a cancelled read.
      const refetchBefore = current.refetch;
      expect(refetchBefore).toBe(refetchA);
      commits.length = 0;
      act(() => { current.refetch(); });
      await flush();
      expect(calls).toHaveLength(4);
      expect(current.refetch).toBe(refetchBefore);

      act(() => { current.cancel?.(); });
      await flush();
      expect(calls).toHaveLength(4);
      expect(calls[3]!.signal?.aborted).toBe(true);
      expect(commits.at(-1)).toEqual(cancelledSnapshot);

      commits.length = 0;
      vi.setSystemTime(4_000);
      act(() => { refetchBefore(); });
      await flush();
      expect(calls).toHaveLength(5);
      expectAllLoading(commits);

      calls[3]!.resolve(4);
      await flush();
      expect(calls).toHaveLength(5);
      expectAllLoading(commits);

      calls[4]!.resolve(5);
      await flush();
      expectTransitionTo(commits, { status: 'done', outcome: 'ok', data: { n: 5 }, completedAt: 4_000, previousResult: undefined, cancelled: undefined });

      // A closed gate ignores the retained refetch without starting a request.
      commits.length = 0;
      view.rerender(tree(adapter, <Probe filter="B" enabled={false} />));
      await flush();
      expectAllLoading(commits);
      act(() => { refetchA(); });
      await flush();
      expect(calls).toHaveLength(5);
      expectAllLoading(commits);
      expect(protectedEntries(client)).toHaveLength(1);

      view.unmount();
      await flush();
      expect(protectedEntries(client)).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('isolates instances, replaces on session generation changes, and scopes identity by context vs session', async () => {
    const { adapter, switchUser, bumpRevision } = harness();
    const { calls: callsA, run: runA } = taggedDeferredAdapter();
    const { calls: callsB, run: runB } = taggedDeferredAdapter();
    let stateA!: QueryState<{ n: number; input: string }>;
    let stateB!: QueryState<{ n: number; input: string }>;
    let setGlobal!: ReturnType<typeof useHostPlatform>['setGlobal'];
    let client!: QueryClient;

    function Probe() {
      const platform = useHostPlatform();
      const engine = useQueryEngine();
      const a = useProtectedPlatformQuery(signal => runA(signal, 'same'), { pageInputs: 'same', identity: 'context' });
      const b = useProtectedPlatformQuery(signal => runB(signal, 'same'), { pageInputs: 'same', identity: 'session' });
      useLayoutEffect(() => {
        setGlobal = platform.setGlobal;
        client = engine.client;
        stateA = a;
        stateB = b;
      });
      return null;
    }

    const view = render(tree(adapter, <Probe />));
    await flush();
    expect(callsA).toHaveLength(1);
    expect(callsB).toHaveLength(1);
    callsA[0]!.resolve({ n: 10, input: 'A' });
    callsB[0]!.resolve({ n: 20, input: 'B' });
    await flush();
    expect(stateA.response?.data).toEqual({ n: 10, input: 'A' });
    expect(stateB.response?.data).toEqual({ n: 20, input: 'B' });

    // Changing global Context replaces the context-scoped read and leaves the session-scoped read settled.
    act(() => setGlobal({ scopeId: 's2' }));
    await flush();
    expect(callsA).toHaveLength(2);
    expect(callsB).toHaveLength(1);
    expect(stateA.status).toBe('loading');
    expect(stateA.response).toBeNull();
    expect(stateB.response?.data).toEqual({ n: 20, input: 'B' });
    callsA[1]!.resolve({ n: 11, input: 'A2' });
    await flush();
    expect(stateA.response?.data).toEqual({ n: 11, input: 'A2' });

    // Session revision and user changes replace both hooks and drop older generation entries.
    bumpRevision();
    await flush();
    expect(callsA).toHaveLength(3);
    expect(callsB).toHaveLength(2);
    expect(stateA.status).toBe('loading');
    expect(stateB.status).toBe('loading');

    switchUser('u2');
    await flush();
    expect(callsA).toHaveLength(4);
    expect(callsB).toHaveLength(3);
    expect(callsA[2]!.signal.aborted).toBe(true);
    expect(callsB[1]!.signal.aborted).toBe(true);
    callsA[3]!.resolve({ n: 12, input: 'A3' });
    callsB[2]!.resolve({ n: 22, input: 'B3' });
    await flush();
    expect(stateA.response?.data).toEqual({ n: 12, input: 'A3' });
    expect(stateB.response?.data).toEqual({ n: 22, input: 'B3' });
    expect(protectedEntries(client)).toHaveLength(2);

    view.unmount();
    await flush();
    expect(protectedEntries(client)).toEqual([]);
  });

  describe('Activity reveal after activation moved while hidden', () => {
    it.each([
      ['input change while hidden', true],
      ['input change on the reveal render', false],
    ] as const)('never sends the pre-hide read on reveal (%s) and sweeps the rebuilt pre-hide entry', async (_label, changeWhileHidden) => {
      const { adapter } = harness();
      const { calls, run } = taggedDeferredAdapter();
      let current!: QueryState<{ n: number; input: string }>;
      let client!: QueryClient;

      function Probe({ filter }: { filter: string }) {
        const engine = useQueryEngine();
        const query = useProtectedPlatformQuery(signal => run(signal, filter), {
          pageInputs: filter,
          identity: 'session',
        });
        useLayoutEffect(() => {
          client = engine.client;
          current = query;
        });
        return null;
      }

      const ui = (mode: 'visible' | 'hidden', filter: string) => tree(adapter, <Activity mode={mode}><Probe filter={filter} /></Activity>);

      const view = render(ui('visible', 'A'));
      await flush();
      expect(calls.map(c => c.input)).toEqual(['A']);
      calls[0]!.resolve();
      await flush();
      expect(current.response?.data).toEqual({ n: 1, input: 'A' });

      view.rerender(ui('hidden', 'A'));
      await flush();
      if (changeWhileHidden) {
        view.rerender(ui('hidden', 'B'));
        await flush();
      }
      expect(calls.map(c => c.input)).toEqual(['A']);

      view.rerender(ui('visible', 'B'));
      await flush();
      expect(calls.map(c => c.input)).toEqual(['A', 'B']);
      expect(calls[1]!.signal.aborted).toBe(false);
      expect(current.status).toBe('loading');
      expect(current.response).toBeNull();

      calls[1]!.resolve();
      await flush();
      expect(current.status).toBe('done');
      expect(current.response?.data).toEqual({ n: 2, input: 'B' });
      expect(protectedEntries(client)).toHaveLength(1);

      view.unmount();
      await flush();
      expect(protectedEntries(client)).toEqual([]);
    });

    it('never sends the pre-hide read on reveal after an epoch-only bump while hidden', async () => {
      const { adapter } = harness();
      const { calls, run } = taggedDeferredAdapter();
      let current!: QueryState<{ n: number; input: string }>;
      let client!: QueryClient;

      function Probe({ epoch }: { epoch: number }) {
        const engine = useQueryEngine();
        const query = useProtectedPlatformQuery(signal => run(signal, `A@${epoch}`), {
          pageInputs: 'A',
          identity: 'session',
          refreshEpoch: epoch,
        });
        useLayoutEffect(() => {
          client = engine.client;
          current = query;
        });
        return null;
      }

      const ui = (mode: 'visible' | 'hidden', epoch: number) => tree(adapter, <Activity mode={mode}><Probe epoch={epoch} /></Activity>);

      const view = render(ui('visible', 0));
      await flush();
      expect(calls.map(c => c.input)).toEqual(['A@0']);
      calls[0]!.resolve();
      await flush();
      expect(current.response?.data).toEqual({ n: 1, input: 'A@0' });

      view.rerender(ui('hidden', 0));
      await flush();
      view.rerender(ui('hidden', 1));
      await flush();
      expect(calls.map(c => c.input)).toEqual(['A@0']);

      view.rerender(ui('visible', 1));
      await flush();
      expect(calls.map(c => c.input)).toEqual(['A@0', 'A@1']);
      expect(calls[1]!.signal.aborted).toBe(false);

      calls[1]!.resolve();
      await flush();
      expect(current.status).toBe('done');
      expect(current.response?.data).toEqual({ n: 2, input: 'A@1' });
      expect(protectedEntries(client)).toHaveLength(1);

      view.unmount();
      await flush();
      expect(protectedEntries(client)).toEqual([]);
    });

    it('never sends the pre-hide read on reveal when the gate closed while hidden', async () => {
      const { adapter } = harness();
      const { calls, run } = taggedDeferredAdapter();
      let current!: QueryState<{ n: number; input: string }>;
      let client!: QueryClient;

      function Probe({ enabled }: { enabled: boolean }) {
        const engine = useQueryEngine();
        const query = useProtectedPlatformQuery(signal => run(signal, 'A'), {
          pageInputs: 'A',
          identity: 'session',
          enabled,
        });
        useLayoutEffect(() => {
          client = engine.client;
          current = query;
        });
        return null;
      }

      const ui = (mode: 'visible' | 'hidden', enabled: boolean) => tree(adapter, <Activity mode={mode}><Probe enabled={enabled} /></Activity>);

      const view = render(ui('visible', true));
      await flush();
      calls[0]!.resolve();
      await flush();
      expect(current.response?.data).toEqual({ n: 1, input: 'A' });

      view.rerender(ui('hidden', true));
      await flush();
      view.rerender(ui('hidden', false));
      await flush();

      view.rerender(ui('visible', false));
      await flush();
      expect(calls).toHaveLength(1);
      expect(snapshotOf(current)).toEqual(loadingSnapshot);

      view.unmount();
      await flush();
      expect(protectedEntries(client)).toEqual([]);
    });
  });

  describe.each(['own', 'child'] as const)('layout-effect callbacks (%s layout effect)', placement => {
    function createLayoutHarness() {
      const { adapter } = harness();
      const { calls, run } = taggedDeferredAdapter();
      let current!: QueryState<{ n: number; input: string }>;
      let client!: QueryClient;
      let pendingAction: (() => void) | null = null;
      let fireCurrentCancelOnMount = false;

      function ChildEffect({ trigger, query }: { trigger: number; query: QueryState<{ n: number; input: string }> }) {
        const mountedRef = useRef(false);
        useLayoutEffect(() => {
          if (!mountedRef.current) {
            mountedRef.current = true;
            if (fireCurrentCancelOnMount) {
              fireCurrentCancelOnMount = false;
              query.cancel?.();
            }
          }
          const action = pendingAction;
          pendingAction = null;
          action?.();
        }, [trigger, query]);
        return null;
      }

      function Probe({ filter, enabled = true, epoch = 0, trigger = 0 }: { filter: string; enabled?: boolean; epoch?: number; trigger?: number }) {
        const engine = useQueryEngine();
        const query = useProtectedPlatformQuery(signal => run(signal, filter), {
          pageInputs: filter,
          identity: 'session',
          enabled,
          refreshEpoch: epoch,
        });
        const mountedRef = useRef(false);
        useLayoutEffect(() => {
          client = engine.client;
          current = query;
          if (placement === 'own') {
            if (!mountedRef.current) {
              mountedRef.current = true;
              if (fireCurrentCancelOnMount) {
                fireCurrentCancelOnMount = false;
                query.cancel?.();
              }
            }
            const action = pendingAction;
            pendingAction = null;
            action?.();
          }
        });
        return placement === 'child' ? <ChildEffect trigger={trigger} query={query} /> : null;
      }

      return {
        adapter,
        calls,
        Probe,
        get current() { return current; },
        get client() { return client; },
        scheduleOnNextCommit(fn: () => void) { pendingAction = fn; },
        cancelOnMount() { fireCurrentCancelOnMount = true; },
      };
    }

    it('input commit + retained refetch sends no retired input call and settles the live current call', async () => {
      const h = createLayoutHarness();
      const view = render(tree(h.adapter, <h.Probe filter="A" trigger={0} />));
      await flush();
      expect(h.calls).toHaveLength(1);
      const retainedRefetch = h.current.refetch;

      h.scheduleOnNextCommit(retainedRefetch);
      view.rerender(tree(h.adapter, <h.Probe filter="B" trigger={1} />));
      await flush();

      expect(h.calls.map(c => ({ input: c.input, aborted: c.signal.aborted }))).toEqual([
        { input: 'A', aborted: true },
        { input: 'B', aborted: true },
        { input: 'B', aborted: false },
      ]);

      h.calls[0]!.resolve();
      h.calls[1]!.resolve();
      await flush();
      expect(snapshotOf(h.current)).toEqual(loadingSnapshot);

      h.calls[2]!.resolve();
      await flush();
      expect(h.current.status).toBe('done');
      expect(h.current.response?.data).toEqual({ n: 3, input: 'B' });

      view.unmount();
      await flush();
      expect(protectedEntries(h.client)).toEqual([]);
    });

    it('input commit + retained cancel ignores the retired cancel and settles the new input', async () => {
      const h = createLayoutHarness();
      const view = render(tree(h.adapter, <h.Probe filter="A" trigger={0} />));
      await flush();
      const cancelA = h.current.cancel!;

      h.scheduleOnNextCommit(cancelA);
      view.rerender(tree(h.adapter, <h.Probe filter="B" trigger={1} />));
      await flush();

      expect(h.calls.map(c => ({ input: c.input, aborted: c.signal.aborted }))).toEqual([
        { input: 'A', aborted: true },
        { input: 'B', aborted: false },
      ]);
      expect(h.current.cancelled).toBeUndefined();

      h.calls[1]!.resolve();
      await flush();
      expect(h.current.status).toBe('done');
      expect(h.current.response?.data).toEqual({ n: 2, input: 'B' });

      view.unmount();
      await flush();
      expect(protectedEntries(h.client)).toEqual([]);
    });

    it('gate close commit + retained refetch sends no request and stays loading', async () => {
      const h = createLayoutHarness();
      const view = render(tree(h.adapter, <h.Probe filter="A" enabled trigger={0} />));
      await flush();
      h.calls[0]!.resolve();
      await flush();
      const retainedRefetch = h.current.refetch;
      const hashBeforeClose = protectedEntries(h.client)[0]!.queryHash;

      h.scheduleOnNextCommit(retainedRefetch);
      view.rerender(tree(h.adapter, <h.Probe filter="A" enabled={false} trigger={1} />));
      await flush();

      expect(h.calls).toHaveLength(1);
      expect(snapshotOf(h.current)).toEqual(loadingSnapshot);
      expect(protectedEntries(h.client).map(q => q.queryHash)).toEqual([hashBeforeClose]);

      view.unmount();
      await flush();
      expect(protectedEntries(h.client)).toEqual([]);
    });

    it('gate close commit + retained cancel aborts without starting a read and stays loading', async () => {
      const h = createLayoutHarness();
      const view = render(tree(h.adapter, <h.Probe filter="A" enabled trigger={0} />));
      await flush();
      const cancelA = h.current.cancel!;

      h.scheduleOnNextCommit(cancelA);
      view.rerender(tree(h.adapter, <h.Probe filter="A" enabled={false} trigger={1} />));
      await flush();

      expect(h.calls.map(c => ({ input: c.input, aborted: c.signal.aborted }))).toEqual([
        { input: 'A', aborted: true },
      ]);
      expect(snapshotOf(h.current)).toEqual(loadingSnapshot);

      view.rerender(tree(h.adapter, <h.Probe filter="A" enabled trigger={2} />));
      await flush();
      expect(h.calls).toHaveLength(2);
      h.calls[1]!.resolve();
      await flush();
      expect(h.current.response?.data).toEqual({ n: 2, input: 'A' });

      view.unmount();
      await flush();
      expect(protectedEntries(h.client)).toEqual([]);
    });

    it('gate reopen commit + retained refetch runs two reads for the current input with the first aborted and settles the second', async () => {
      const h = createLayoutHarness();
      const view = render(tree(h.adapter, <h.Probe filter="A" enabled trigger={0} />));
      await flush();
      const retainedRefetch = h.current.refetch;
      h.calls[0]!.resolve();
      await flush();

      view.rerender(tree(h.adapter, <h.Probe filter="A" enabled={false} trigger={1} />));
      await flush();

      h.scheduleOnNextCommit(retainedRefetch);
      view.rerender(tree(h.adapter, <h.Probe filter="A" enabled trigger={2} />));
      await flush();

      expect(h.calls.map(c => ({ input: c.input, aborted: c.signal.aborted }))).toEqual([
        { input: 'A', aborted: false },
        { input: 'A', aborted: true },
        { input: 'A', aborted: false },
      ]);

      h.calls[2]!.resolve();
      await flush();
      expect(h.current.status).toBe('done');
      expect(h.current.response?.data).toEqual({ n: 3, input: 'A' });

      view.unmount();
      await flush();
      expect(protectedEntries(h.client)).toEqual([]);
    });

    it('gate reopen commit + retained cancel ignores the pre-close cancel and settles the reopened read', async () => {
      const h = createLayoutHarness();
      const view = render(tree(h.adapter, <h.Probe filter="A" enabled trigger={0} />));
      await flush();
      const cancelBeforeClose = h.current.cancel!;

      view.rerender(tree(h.adapter, <h.Probe filter="A" enabled={false} trigger={1} />));
      await flush();

      h.scheduleOnNextCommit(cancelBeforeClose);
      view.rerender(tree(h.adapter, <h.Probe filter="A" enabled trigger={2} />));
      await flush();

      expect(h.calls.map(c => ({ input: c.input, aborted: c.signal.aborted }))).toEqual([
        { input: 'A', aborted: true },
        { input: 'A', aborted: false },
      ]);
      expect(h.current.cancelled).toBeUndefined();

      h.calls[1]!.resolve();
      await flush();
      expect(h.current.status).toBe('done');
      expect(h.current.response?.data).toEqual({ n: 2, input: 'A' });

      view.unmount();
      await flush();
      expect(protectedEntries(h.client)).toEqual([]);
    });

    it('epoch commit on a settled read + retained refetch produces A, A(aborted), A and settles the third', async () => {
      const h = createLayoutHarness();
      const view = render(tree(h.adapter, <h.Probe filter="A" epoch={0} trigger={0} />));
      await flush();
      const retainedRefetch = h.current.refetch;
      h.calls[0]!.resolve();
      await flush();

      h.scheduleOnNextCommit(retainedRefetch);
      view.rerender(tree(h.adapter, <h.Probe filter="A" epoch={1} trigger={1} />));
      await flush();

      expect(h.calls.map(c => ({ input: c.input, aborted: c.signal.aborted }))).toEqual([
        { input: 'A', aborted: false },
        { input: 'A', aborted: true },
        { input: 'A', aborted: false },
      ]);

      h.calls[2]!.resolve();
      await flush();
      expect(h.current.status).toBe('done');
      expect(h.current.response?.data).toEqual({ n: 3, input: 'A' });

      view.unmount();
      await flush();
      expect(protectedEntries(h.client)).toEqual([]);
    });

    it('epoch commit on a settled read + retained cancel is a no-op and settles the new read', async () => {
      const h = createLayoutHarness();
      const view = render(tree(h.adapter, <h.Probe filter="A" epoch={0} trigger={0} />));
      await flush();
      const cancel0 = h.current.cancel!;
      h.calls[0]!.resolve();
      await flush();

      h.scheduleOnNextCommit(cancel0);
      view.rerender(tree(h.adapter, <h.Probe filter="A" epoch={1} trigger={1} />));
      await flush();

      expect(h.calls.map(c => ({ input: c.input, aborted: c.signal.aborted }))).toEqual([
        { input: 'A', aborted: false },
        { input: 'A', aborted: false },
      ]);
      expect(h.current.cancelled).toBeUndefined();

      h.calls[1]!.resolve();
      await flush();
      expect(h.current.status).toBe('done');
      expect(h.current.response?.data).toEqual({ n: 2, input: 'A' });

      view.unmount();
      await flush();
      expect(protectedEntries(h.client)).toEqual([]);
    });

    it('epoch commit on a running read + retained refetch keeps the running read alive and runs one follow-up with neither aborted', async () => {
      const h = createLayoutHarness();
      const view = render(tree(h.adapter, <h.Probe filter="A" epoch={0} trigger={0} />));
      await flush();
      const retainedRefetch = h.current.refetch;

      h.scheduleOnNextCommit(retainedRefetch);
      view.rerender(tree(h.adapter, <h.Probe filter="A" epoch={1} trigger={1} />));
      await flush();

      expect(h.calls.map(c => ({ input: c.input, aborted: c.signal.aborted }))).toEqual([
        { input: 'A', aborted: false },
      ]);

      h.calls[0]!.resolve();
      await flush();
      expect(h.calls.map(c => ({ input: c.input, aborted: c.signal.aborted }))).toEqual([
        { input: 'A', aborted: false },
        { input: 'A', aborted: false },
      ]);
      expect(snapshotOf(h.current)).toEqual(loadingSnapshot);

      h.calls[1]!.resolve();
      await flush();
      expect(h.current.status).toBe('done');
      expect(h.current.response?.data).toEqual({ n: 2, input: 'A' });

      view.unmount();
      await flush();
      expect(protectedEntries(h.client)).toEqual([]);
    });

    it('epoch commit on a running read + retained cancel ends done + cancelled with one aborted call and no follow-up', async () => {
      const h = createLayoutHarness();
      const view = render(tree(h.adapter, <h.Probe filter="A" epoch={0} trigger={0} />));
      await flush();
      const cancel0 = h.current.cancel!;

      h.scheduleOnNextCommit(cancel0);
      view.rerender(tree(h.adapter, <h.Probe filter="A" epoch={1} trigger={1} />));
      await flush();

      expect(h.calls.map(c => ({ input: c.input, aborted: c.signal.aborted }))).toEqual([
        { input: 'A', aborted: true },
      ]);
      expect(snapshotOf(h.current)).toEqual(cancelledSnapshot);

      h.calls[0]!.resolve();
      await flush();
      expect(h.calls).toHaveLength(1);
      expect(snapshotOf(h.current)).toEqual(cancelledSnapshot);

      view.unmount();
      await flush();
      expect(protectedEntries(h.client)).toEqual([]);
    });

    it('mount commit + cancel from a layout effect ends cancelled with the initial call aborted', async () => {
      const h = createLayoutHarness();
      h.cancelOnMount();
      const view = render(tree(h.adapter, <h.Probe filter="A" trigger={0} />));
      await flush();

      expect(h.calls.map(c => ({ input: c.input, aborted: c.signal.aborted }))).toEqual([
        { input: 'A', aborted: true },
      ]);
      expect(snapshotOf(h.current)).toEqual(cancelledSnapshot);

      view.unmount();
      await flush();
      expect(protectedEntries(h.client)).toEqual([]);
    });
  });

  describe('offline pause and engine cancel rule', () => {
    it.each([
      ['disabled while paused', 'disable'],
      ['cancelled while paused', 'cancel'],
      ['unmounted while paused', 'unmount'],
    ] as const)('never sends a paused read on reconnect when %s', async (_label, action) => {
      onlineManager.setOnline(false);
      try {
        const { adapter } = harness();
        const { calls, run } = taggedDeferredAdapter();
        let current!: QueryState<{ n: number; input: string }>;
        function Probe({ enabled }: { enabled: boolean }) {
          current = useProtectedPlatformQuery(signal => run(signal, 'A'), {
            pageInputs: 'A',
            identity: 'session',
            enabled,
          });
          return null;
        }
        const view = render(tree(adapter, <Probe enabled />));
        await flush();
        expect(calls).toHaveLength(0);

        if (action === 'disable') {
          view.rerender(tree(adapter, <Probe enabled={false} />));
        } else if (action === 'cancel') {
          act(() => { current.cancel?.(); });
        } else {
          view.rerender(tree(adapter, null));
        }
        await flush();

        act(() => onlineManager.setOnline(true));
        await flush();
        expect(calls).toHaveLength(0);
        if (action === 'cancel') expect(snapshotOf(current)).toEqual(cancelledSnapshot);
        if (action === 'disable') expect(snapshotOf(current)).toEqual(loadingSnapshot);
      } finally {
        onlineManager.setOnline(true);
      }
    });

    it('offline input switch sends only the current input on reconnect', async () => {
      onlineManager.setOnline(false);
      try {
        const { adapter } = harness();
        const { calls, run } = taggedDeferredAdapter();
        let current!: QueryState<{ n: number; input: string }>;
        let client!: QueryClient;
        function Probe({ filter }: { filter: string }) {
          const engine = useQueryEngine();
          const query = useProtectedPlatformQuery(signal => run(signal, filter), {
            pageInputs: filter,
            identity: 'session',
          });
          useLayoutEffect(() => {
            client = engine.client;
            current = query;
          });
          return null;
        }
        const view = render(tree(adapter, <Probe filter="A" />));
        await flush();
        expect(calls).toHaveLength(0);
        const hashA = protectedEntries(client)[0]!.queryHash;

        view.rerender(tree(adapter, <Probe filter="B" />));
        await flush();
        expect(calls).toHaveLength(0);

        act(() => onlineManager.setOnline(true));
        await flush();
        expect(calls.map(c => c.input)).toEqual(['B']);
        expect(protectedEntries(client).map(q => q.queryHash)).not.toContain(hashA);
        calls[0]!.resolve();
        await flush();
        expect(current.response?.data).toEqual({ n: 1, input: 'B' });

        view.unmount();
        await flush();
        expect(protectedEntries(client)).toEqual([]);
      } finally {
        onlineManager.setOnline(true);
      }
    });

    it('uses the latest committed run when a read paused offline starts on reconnect', async () => {
      onlineManager.setOnline(false);
      try {
        const { adapter } = harness();
        const seenTags: string[] = [];
        let current!: QueryState<string>;
        function Probe({ tag }: { tag: string }) {
          current = useProtectedPlatformQuery<string>(async () => {
            seenTags.push(tag);
            return { outcome: 'ok', data: tag, assessments: [], trust: null, correlationId: tag };
          }, {
            pageInputs: 'same',
            identity: 'session',
          });
          return null;
        }
        const view = render(tree(adapter, <Probe tag="v1" />));
        await flush();
        expect(seenTags).toEqual([]);

        view.rerender(tree(adapter, <Probe tag="v2" />));
        await flush();
        expect(seenTags).toEqual([]);

        act(() => onlineManager.setOnline(true));
        await flush();
        expect(seenTags).toEqual(['v2']);
        expect(current.response?.data).toBe('v2');
      } finally {
        onlineManager.setOnline(true);
      }
    });
  });

  it('generated protected sequences preserve liveness, cancel stability, full-response isolation, follow-up attribution and cache eviction', async () => {
    const SEED = 0x4164_0004;
    const SEQUENCES = 36;
    const STEPS_PER_SEQUENCE = 20;
    let prng = SEED >>> 0;
    const nextInt = (max: number) => {
      prng = (prng + 0x6d2b79f5) >>> 0;
      let t = Math.imul(prng ^ (prng >>> 15), 1 | prng);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) % max;
    };

    type Payload = { callId: number; input: 'A' | 'B' };
    type SettleKind = 'ok' | 'empty' | 'forbidden' | 'error';
    type PendingCall = {
      id: number;
      input: 'A' | 'B';
      activation: number;
      signal: AbortSignal;
      settled: boolean;
      settle: (kind: SettleKind) => void;
    };
    type RetainedCancel = {
      fn: () => void;
      input: 'A' | 'B';
      activation: number;
      label: string;
    };

    const parseResponseIdentity = (response: ApiResponse<Payload>): { callId: number; input: 'A' | 'B' } | null => {
      const errorMatch = response.outcome === 'error' ? response.message?.match(/call#(\d+):([AB])/) : null;
      if (errorMatch) return { callId: Number(errorMatch[1]), input: errorMatch[2] as 'A' | 'B' };
      const idMatch = response.correlationId.match(/^call#(\d+):([AB])$/);
      if (idMatch) return { callId: Number(idMatch[1]), input: idMatch[2] as 'A' | 'B' };
      return null;
    };

    let livenessChecks = 0;
    let cancelStabilityChecks = 0;
    let emptyAnswers = 0;
    let errorAnswers = 0;
    let forbiddenAnswers = 0;
    let queuedFollowUps = 0;

    for (let seqIndex = 0; seqIndex < SEQUENCES; seqIndex++) {
      const steps: string[] = [];
      const calls: PendingCall[] = [];
      const retainedCancels: RetainedCancel[] = [];
      const { adapter } = harness();

      let filter: 'A' | 'B' = nextInt(2) === 0 ? 'A' : 'B';
      let epoch = 0;
      let enabled = true;

      let oracleActivation = 1;
      let oracleCancelled = false;
      let oracleQueued = false;
      let minProtectedCallId = 0;

      let current!: QueryState<Payload>;
      let client!: QueryClient;
      let activeRenderProps = { filter, enabled, minProtectedCallId };
      const commitViolations: string[] = [];

      const run = (signal: AbortSignal, callInput: 'A' | 'B') => new Promise<ApiResponse<Payload>>((resolve, reject) => {
        const id = calls.length + 1;
        const priorInActivation = calls.find(c => c.activation === oracleActivation);
        if (priorInActivation) {
          commitViolations.push(`call#${id} attributed to retired activation ${oracleActivation} (already used by call#${priorInActivation.id})`);
        }
        const entry: PendingCall = {
          id,
          input: callInput,
          activation: oracleActivation,
          signal,
          settled: false,
          settle: kind => {
            entry.settled = true;
            const tag = `call#${id}:${callInput}`;
            if (kind === 'error') {
              reject(new Error(tag));
            } else if (kind === 'empty') {
              resolve({ outcome: 'empty', data: null, assessments: [], trust: null, correlationId: tag });
            } else if (kind === 'forbidden') {
              resolve({ outcome: 'forbidden', data: null, assessments: [], trust: null, correlationId: tag });
            } else {
              resolve({ outcome: 'ok', data: { callId: id, input: callInput }, assessments: [], trust: null, correlationId: tag });
            }
          },
        };
        calls.push(entry);
      });

      function Probe({ input, refreshEpoch, isEnabled }: { input: 'A' | 'B'; refreshEpoch: number; isEnabled: boolean }) {
        const engine = useQueryEngine();
        const query = useProtectedPlatformQuery<Payload>(signal => run(signal, input), {
          pageInputs: input,
          identity: 'session',
          enabled: isEnabled,
          refreshEpoch,
        });
        useLayoutEffect(() => {
          client = engine.client;
          current = query;
          const response = query.response;
          if (response !== null) {
            const identity = parseResponseIdentity(response);
            if (!identity) {
              commitViolations.push(`shown response (${response.outcome}) had no tracked request identity`);
            } else {
              if (identity.input !== input) {
                commitViolations.push(`shown ${response.outcome} response from input ${identity.input} (call#${identity.callId}) while current input is ${input}`);
              }
              if (identity.callId <= activeRenderProps.minProtectedCallId) {
                commitViolations.push(`shown stale ${response.outcome} call#${identity.callId} <= cutoff ${activeRenderProps.minProtectedCallId}`);
              }
              if (!isEnabled) {
                commitViolations.push(`shown ${response.outcome} call#${identity.callId} while disabled`);
              }
            }
          }
          if (query.previousResult !== undefined) {
            commitViolations.push('protected hook exposed previousResult');
          }
        });
        return null;
      }

      const fail = (reason: string): never => {
        throw new Error(`Generated sequence failed (seed=0x${SEED.toString(16)}, seq=${seqIndex}): ${reason}\nSteps:\n${steps.map((s, i) => `  ${i + 1}. ${s}`).join('\n')}`);
      };

      const renderCurrent = () => {
        activeRenderProps = { filter, enabled, minProtectedCallId };
        return tree(adapter, <Probe input={filter} refreshEpoch={epoch} isEnabled={enabled} />);
      };

      const recordRetainedCancel = () => {
        if (!current.cancel) return;
        if (retainedCancels.some(item => item.fn === current.cancel)) return;
        retainedCancels.push({
          fn: current.cancel,
          input: filter,
          activation: oracleActivation,
          label: `cancel(in=${filter},act=${oracleActivation})`,
        });
      };

      const hasInFlightCurrent = () =>
        enabled && !oracleCancelled &&
        calls.some(c => !c.settled && !c.signal.aborted && c.activation === oracleActivation);

      const replaceActivation = () => {
        oracleActivation += 1;
        oracleQueued = false;
        oracleCancelled = false;
        minProtectedCallId = calls.length;
      };

      steps.push(`mount(in=${filter},enabled=${enabled})`);
      const view = render(renderCurrent());
      await flush();
      recordRetainedCancel();
      const retainedRefetch = current.refetch;

      try {
        for (let step = 0; step < STEPS_PER_SEQUENCE; step++) {
          const callsBefore = calls.length;
          const roll = nextInt(100);
          let stepStartedDemand = false;

          if (roll < 16) {
            filter = filter === 'A' ? 'B' : 'A';
            replaceActivation();
            stepStartedDemand = true;
            steps.push(`input(${filter})`);
            view.rerender(renderCurrent());
            await flush();
          } else if (roll < 30) {
            epoch += 1;
            if (enabled) {
              stepStartedDemand = true;
              if (hasInFlightCurrent()) {
                oracleQueued = true;
                minProtectedCallId = calls.length;
              } else {
                replaceActivation();
              }
            }
            steps.push(`epoch(${epoch})`);
            view.rerender(renderCurrent());
            await flush();
          } else if (roll < 42) {
            const wasEnabled = enabled;
            enabled = !enabled;
            if (enabled && !wasEnabled) {
              replaceActivation();
              stepStartedDemand = true;
            } else {
              oracleCancelled = false;
              oracleQueued = false;
            }
            steps.push(`gate(${enabled ? 'open' : 'close'})`);
            view.rerender(renderCurrent());
            await flush();
          } else if (roll < 56) {
            const useRetained = nextInt(2) === 0;
            if (enabled) {
              stepStartedDemand = true;
              if (hasInFlightCurrent()) {
                oracleQueued = true;
                minProtectedCallId = calls.length;
              } else {
                replaceActivation();
              }
            }
            steps.push(useRetained ? 'refetch(retained)' : 'refetch()');
            activeRenderProps = { filter, enabled, minProtectedCallId };
            act(() => { (useRetained ? retainedRefetch : current.refetch)(); });
            await flush();
          } else if (roll < 68) {
            if (current.cancel) {
              oracleCancelled = true;
              oracleQueued = false;
              steps.push(`cancelCurrent(in=${filter},act=${oracleActivation})`);
              act(() => { current.cancel?.(); });
              await flush();
            } else {
              steps.push('cancelCurrent(unavailable)');
            }
          } else if (roll < 80 && retainedCancels.length > 0) {
            const stale = retainedCancels.find(c => c.activation !== oracleActivation);
            const chosen = nextInt(2) === 0 && stale ? stale : retainedCancels[nextInt(retainedCancels.length)]!;
            steps.push(`cancelLate(${chosen.label})`);
            if (enabled && chosen.activation === oracleActivation) {
              oracleCancelled = true;
              oracleQueued = false;
            }
            act(() => { chosen.fn(); });
            await flush();
          } else {
            const unsettled = calls.filter(c => !c.settled);
            if (unsettled.length > 0) {
              const chosen = unsettled[nextInt(unsettled.length)]!;
              const settleKinds: readonly SettleKind[] = ['error', 'empty', 'forbidden', 'ok', 'ok', 'ok', 'ok', 'ok'];
              const kind = settleKinds[nextInt(settleKinds.length)]!;
              steps.push(`settle(${kind},call#${chosen.id},in=${chosen.input},act=${chosen.activation},aborted=${chosen.signal.aborted})`);
              const drainsQueue = enabled && !oracleCancelled && oracleQueued && chosen.activation === oracleActivation && !chosen.signal.aborted;
              if (drainsQueue) {
                // Advance the oracle activation before flushing so the follow-up call is attributed to the new activation.
                oracleActivation += 1;
                oracleQueued = false;
                queuedFollowUps += 1;
              }
              chosen.settle(kind);
              await flush();
              if (current.response) {
                if (current.response.outcome === 'empty') emptyAnswers += 1;
                if (current.response.outcome === 'error') errorAnswers += 1;
                if (current.response.outcome === 'forbidden') forbiddenAnswers += 1;
              }
            } else {
              steps.push('settle(none)');
            }
          }

          recordRetainedCancel();

          if (commitViolations.length > 0) {
            fail(commitViolations[0]!);
          }

          if (enabled && oracleCancelled && !stepStartedDemand) {
            if (calls.length !== callsBefore) {
              fail(`cancelled read started adapter call#${calls.length} without new demand (was ${callsBefore})`);
            }
            if (current.cancelled !== true) {
              fail(`expected cancelled=true while cancelled without new demand, got status=${current.status} cancelled=${String(current.cancelled)}`);
            }
          }

          if (enabled && !oracleCancelled && current.cancelled === true) {
            fail('unexpected cancelled=true when oracle expects active/uncancelled');
          }
        }

        if (enabled && oracleCancelled) {
          cancelStabilityChecks += 1;
          const countBeforeDrain = calls.length;
          for (const pending of calls.filter(c => !c.settled)) {
            steps.push(`drainCancelled(call#${pending.id})`);
            pending.settle('ok');
            await flush();
          }
          if (calls.length !== countBeforeDrain) {
            fail(`cancelled read started call after draining pending calls (${countBeforeDrain} -> ${calls.length})`);
          }
          if (current.cancelled !== true) {
            fail('cancelled state lost after draining pending calls');
          }
        } else if (enabled && !oracleCancelled) {
          livenessChecks += 1;
          for (let round = 0; round < 6; round++) {
            const pending = calls.filter(c => !c.settled);
            if (pending.length === 0) break;
            const draining = oracleQueued && pending.some(c => c.activation === oracleActivation && !c.signal.aborted);
            if (draining) {
              oracleActivation += 1;
              oracleQueued = false;
              queuedFollowUps += 1;
            }
            for (const item of pending) {
              steps.push(`drain(call#${item.id})`);
              item.settle('ok');
            }
            await flush();
          }
          if (current.status === 'loading') {
            fail(`stuck in loading while ready, online and uncancelled (calls=${calls.length})`);
          }
          if (current.cancelled !== undefined) {
            fail(`unexpected cancelled=${String(current.cancelled)} after drain while uncancelled`);
          }
          const response = current.response;
          if (response === null) {
            fail('response is null after drain while ready, online and uncancelled');
            return;
          }
          const identity = parseResponseIdentity(response);
          if (!identity) {
            fail(`final ${response.outcome} response had no tracked identity`);
            return;
          }
          if (identity.input !== filter) {
            fail(`shown ${response.outcome} answer for ${identity.input} instead of current input ${filter}`);
          }
          if (identity.callId <= minProtectedCallId) {
            fail(`shown stale ${response.outcome} call#${identity.callId} <= cutoff ${minProtectedCallId}`);
          }
        }

        if (commitViolations.length > 0) {
          fail(commitViolations[0]!);
        }

        view.unmount();
        await flush();
        const leftover = protectedEntries(client);
        if (leftover.length > 0) {
          fail(`unmount left ${leftover.length} protected cache entries behind`);
        }
      } finally {
        view.unmount();
      }
    }

    expect(livenessChecks).toBeGreaterThan(0);
    expect(cancelStabilityChecks).toBeGreaterThan(0);
    expect(emptyAnswers).toBeGreaterThan(0);
    expect(errorAnswers).toBeGreaterThan(0);
    expect(forbiddenAnswers).toBeGreaterThan(0);
    expect(queuedFollowUps).toBeGreaterThan(0);
  });
});
