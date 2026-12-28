import { type QueryClient, QueryClientProvider, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { act, cleanup, render, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { carryReturnedGrant, permissionGrantsListQuery } from '../../../features/admin/permissions/useRevokePermission';
import { useInboxReadState } from '../../../features/home/inboxReadState';
import { surveyResultsReadDenialKeys } from '../../../features/surveys/policy/resultsReadDenial';
import { recordTaskRequestDenial, useTaskRequestReadStates } from '../../../features/tasks/routes/task-requests/taskRequestReadState';
import { adminDataBoundary, isCurrentAdminData } from '../../api/admin-read-denial';
import { ME_QUERY_KEY } from '../../api/me';
import { ApiError } from '../../api/types';
import { permissionCheckQueryOptions } from '../../cross-system/usePermissionCheckBridge';
import { createFeatureQueryClient } from '../query-client';

const A = '10000000-0000-4000-8000-000000000001';
const B = '10000000-0000-4000-8000-000000000002';

const approved = { state: 'approved', decision: { allow: true } };
const denied = { state: 'request_access', decision: { allow: false } };
const scopeAll = { scope: { kind: 'all' as const } };
const scopeA = { scope: { kind: 'scoped' as const, managed_system_ids: [A] } };
const scopeB = { scope: { kind: 'scoped' as const, managed_system_ids: [B] } };

const pointKey = (capability: string, system: string) => ['permission-check', capability, system] as const;
const scopeKey = (capability: string) => ['permission-scope', capability] as const;

let client: QueryClient;

beforeEach(() => {
  client = createFeatureQueryClient();
});

afterEach(() => {
  cleanup();
  client.clear();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function mount(
  queryKey: readonly unknown[],
  queryFn: (ctx: { signal: AbortSignal }) => Promise<unknown>,
  options: { enabled?: boolean; retry?: number | boolean } = {},
) {
  function Reader() {
    useQuery({
      queryKey,
      queryFn,
      staleTime: Infinity,
      retry: options.retry ?? false,
      enabled: options.enabled ?? true,
    });
    return null;
  }
  return render(
    <QueryClientProvider client={client}>
      <Reader />
    </QueryClientProvider>,
  );
}

describe('permission answers watcher', () => {
  it.each([403, 404] as const)(
    'removes a value on its follow-up refusal (%i) after a running read finishes, and restores on gain',
    async (status) => {
      const key = ['record', 'r1'] as const;
      const value = { id: 'r1', title: 'Record' };
      const lateOld = deferred<typeof value>();
      const refusedRead = deferred<typeof value>();
      let calls = 0;

      mount(key, async () => {
        calls += 1;
        if (calls === 1) return value;
        if (calls === 2) return lateOld.promise;
        if (calls === 3) return refusedRead.promise;
        return { ...value, title: 'Restored' };
      });

      await waitFor(() => expect(client.getQueryData(key)).toEqual(value));
      client.setQueryData(pointKey('finding.read', A), approved);

      act(() => {
        void client.invalidateQueries({ queryKey: key, exact: true });
      });
      await waitFor(() => expect(calls).toBe(2));

      act(() => {
        client.setQueryData(pointKey('finding.read', A), denied);
      });
      expect(calls).toBe(2);
      expect(client.getQueryData(key)).toEqual(value);

      await act(async () => {
        lateOld.resolve(value);
        await Promise.resolve();
      });
      await waitFor(() => expect(calls).toBe(3));

      await act(async () => {
        refusedRead.reject(
          new ApiError(status, {
            code: status === 403 ? 'permission.denied' : 'not_found.record',
            message: 'refused',
          }),
        );
        await Promise.resolve();
      });
      await waitFor(() => expect(client.getQueryData(key)).toBeUndefined());

      act(() => {
        client.setQueryData(pointKey('finding.read', A), approved);
      });
      await waitFor(() => expect(client.getQueryData(key)).toEqual({ ...value, title: 'Restored' }));
      expect(calls).toBe(4);
    },
  );

  it('follows up on a first read in flight after it finishes when a permission answer changes', async () => {
    const key = ['record', 'in-flight'] as const;
    const first = deferred<{ id: string }>();
    let firstAborted = false;
    let calls = 0;

    client.setQueryData(scopeKey('finding.read'), scopeAll);
    mount(key, async ({ signal }) => {
      calls += 1;
      if (calls === 1) {
        signal.addEventListener('abort', () => {
          firstAborted = true;
        });
        return first.promise;
      }
      return { id: 'fresh' };
    });

    await waitFor(() => expect(calls).toBe(1));
    act(() => {
      client.setQueryData(scopeKey('finding.read'), scopeA);
    });

    expect(calls).toBe(1);
    expect(firstAborted).toBe(false);
    await act(async () => {
      first.resolve({ id: 'stale' });
      await Promise.resolve();
    });
    await waitFor(() => expect(calls).toBe(2));
    await waitFor(() => expect(client.getQueryData(key)).toEqual({ id: 'fresh' }));
    expect(client.getQueryData(key)).toEqual({ id: 'fresh' });
  });

  it('re-reads two loaded infinite pages in place without dropping the second page', async () => {
    const key = ['paged', 'list'] as const;
    let generation = 1;
    let pageCalls = 0;
    let fetchNext!: () => Promise<unknown>;

    function PagedReader() {
      const query = useInfiniteQuery({
        queryKey: key,
        initialPageParam: 1,
        getNextPageParam: (last: { next?: number | undefined }) => last.next,
        queryFn: async ({ pageParam }) => {
          pageCalls += 1;
          return {
            items: [`g${generation}-p${pageParam}`],
            next: pageParam === 1 ? 2 : undefined,
          };
        },
        staleTime: Infinity,
      });
      fetchNext = query.fetchNextPage;
      return null;
    }

    client.setQueryData(scopeKey('finding.read'), scopeAll);
    render(
      <QueryClientProvider client={client}>
        <PagedReader />
      </QueryClientProvider>,
    );

    await waitFor(() => expect(pageCalls).toBe(1));
    await act(async () => {
      await fetchNext();
    });
    await waitFor(() => expect(pageCalls).toBe(2));

    generation = 2;
    act(() => {
      client.setQueryData(scopeKey('finding.read'), scopeA);
    });

    await waitFor(() => expect(pageCalls).toBe(4));
    expect(client.getQueryData(key)).toEqual({
      pages: [
        { items: ['g2-p1'], next: 2 },
        { items: ['g2-p2'], next: undefined },
      ],
      pageParams: [1, 2],
    });
  });

  it('drops unobserved values, re-reads observed disabled values, and preserves /me, permission reads, and local markers', async () => {
    const unobserved = ['record', 'hidden'] as const;
    const disabled = ['record', 'disabled'] as const;
    const marker = surveyResultsReadDenialKeys.bySurvey('s1');
    const me = { actor: { id: 'u1', role_level: 'developer' }, workspace_id: 'w1' };
    const otherCheck = pointKey('voc.read', B);

    client.setQueryData(ME_QUERY_KEY, me);
    client.setQueryData(marker, { at: 1, blocked: true });
    client.setQueryData(otherCheck, approved);
    client.setQueryData(unobserved, { secret: true });
    client.setQueryData(disabled, { secret: true });
    mount(disabled, async () => ({ secret: false }), { enabled: false });

    client.setQueryData(scopeKey('finding.read'), scopeAll);
    act(() => {
      client.setQueryData(scopeKey('finding.read'), scopeA);
    });

    expect(client.getQueryData(unobserved)).toBeUndefined();
    await waitFor(() => expect(client.getQueryData(disabled)).toEqual({ secret: false }));
    expect(client.getQueryData(ME_QUERY_KEY)).toEqual(me);
    expect(client.getQueryData(marker)).toEqual({ at: 1, blocked: true });
    expect(client.getQueryData(otherCheck)).toEqual(approved);
  });

  it('re-reads a running manual disabled query and leaves a never-requested disabled query idle', async () => {
    const runningKey = ['preview', 'running'] as const;
    const idleKey = ['preview', 'idle'] as const;
    const first = deferred<{ value: string }>();
    let runningCalls = 0;
    let firstAborted = false;
    let idleCalls = 0;
    let triggerRefetch!: () => Promise<unknown>;

    function PreviewReader() {
      const running = useQuery({
        queryKey: runningKey,
        queryFn: async ({ signal }) => {
          runningCalls += 1;
          if (runningCalls === 1) {
            signal.addEventListener('abort', () => {
              firstAborted = true;
            });
            return first.promise;
          }
          return { value: 'fresh-preview' };
        },
        enabled: false,
        retry: false,
      });
      useQuery({
        queryKey: idleKey,
        queryFn: async () => {
          idleCalls += 1;
          return { value: 'never' };
        },
        enabled: false,
        retry: false,
      });
      triggerRefetch = running.refetch;
      return null;
    }

    client.setQueryData(scopeKey('finding.read'), scopeAll);
    render(
      <QueryClientProvider client={client}>
        <PreviewReader />
      </QueryClientProvider>,
    );

    act(() => {
      void triggerRefetch();
    });
    await waitFor(() => expect(runningCalls).toBe(1));

    act(() => {
      client.setQueryData(scopeKey('finding.read'), scopeA);
    });

    expect(runningCalls).toBe(1);
    expect(firstAborted).toBe(false);
    first.resolve({ value: 'old' });
    await waitFor(() => expect(runningCalls).toBe(2));
    await waitFor(() => expect(client.getQueryData(runningKey)).toEqual({ value: 'fresh-preview' }));
    expect(idleCalls).toBe(0);
    expect(client.getQueryData(idleKey)).toBeUndefined();
  });

  it('lets an awaited read without an observer finish first, then drops it when still unobserved', async () => {
    const key = ['awaited', 'unobserved'] as const;
    const pending = deferred<{ id: string }>();
    let calls = 0;

    client.setQueryData(scopeKey('finding.read'), scopeAll);
    const awaited = client.fetchQuery({
      queryKey: key,
      queryFn: async () => {
        calls += 1;
        return pending.promise;
      },
      retry: false,
    });
    await waitFor(() => expect(calls).toBe(1));

    act(() => {
      client.setQueryData(scopeKey('finding.read'), scopeA);
    });

    pending.resolve({ id: 'column-1' });
    await expect(awaited).resolves.toEqual({ id: 'column-1' });
    await waitFor(() => expect(client.getQueryData(key)).toBeUndefined());
    expect(calls).toBe(1);
  });

  it('asks again when an observer joins an awaited read that was in flight during a permission change', async () => {
    const key = ['awaited', 'joined'] as const;
    const first = deferred<{ id: string }>();
    let calls = 0;
    const queryFn = async () => {
      calls += 1;
      if (calls === 1) return first.promise;
      return { id: 'fresh-after-join' };
    };

    client.setQueryData(scopeKey('finding.read'), scopeAll);
    const awaited = client.fetchQuery({ queryKey: key, queryFn, retry: false });
    await waitFor(() => expect(calls).toBe(1));

    act(() => {
      client.setQueryData(scopeKey('finding.read'), scopeA);
    });

    mount(key, queryFn);
    first.resolve({ id: 'initial' });
    await expect(awaited).resolves.toEqual({ id: 'initial' });
    await waitFor(() => expect(calls).toBe(2));
    await waitFor(() => expect(client.getQueryData(key)).toEqual({ id: 'fresh-after-join' }));
  });

  it('preserves declared local-state entries across a permission change', async () => {
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const adminKey = permissionCheckQueryOptions({ capability: 'workspace.admin' }).queryKey;
    client.setQueryData(adminKey, approved);
    client.setQueryData(scopeKey('finding.read'), scopeAll);

    // workspace-admin-session & permission-grants-returned
    const boundary = adminDataBoundary(client);
    const grant = {
      id: 'grant-1',
      actor_id: 'u1',
      capability: 'finding.read',
      scope_type: 'workspace',
      managed_system_id: null,
      expires_at: null,
      granted_by_actor_id: 'u0',
      granted_at: '2026-07-01T00:00:00.000Z',
    } as Parameters<typeof carryReturnedGrant>[1];
    carryReturnedGrant(client, grant);

    // inbox-read-state (active bulk read held on unread snapshot)
    const unreadPage = deferred<Response>();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.includes('/notifications')) return unreadPage.promise;
      throw new Error(`unexpected fetch: ${url}`);
    });
    const inbox = renderHook(() => useInboxReadState(), { wrapper });
    act(() => {
      void inbox.result.current.startBulkRead();
    });
    await waitFor(() => expect(inbox.result.current.active).toBe(true));

    // task-request-read-denial
    const taskReq = renderHook(() => useTaskRequestReadStates(), { wrapper });
    act(() => {
      recordTaskRequestDenial(client, 'req-1');
    });
    await waitFor(() => expect(taskReq.result.current?.['req-1']?.denied).toBe(true));

    // Trigger permission change
    act(() => {
      client.setQueryData(scopeKey('finding.read'), scopeA);
    });

    expect(isCurrentAdminData(client, boundary)).toBe(true);
    expect(client.getQueryData(['permission-grants-returned'])).toMatchObject({
      boundary,
      items: [grant],
    });
    expect(inbox.result.current.active).toBe(true);
    expect(taskReq.result.current?.['req-1']?.denied).toBe(true);
    expect(permissionGrantsListQuery(client).queryKey).toBeDefined();

    inbox.unmount();
    vi.restoreAllMocks();
  });

  it.each([403, 404] as const)(
    'settles a first terminal refusal (%i) even when a query configures retry',
    async (status) => {
      const key = ['record', `retry-${status}`] as const;
      let calls = 0;

      client.setQueryData(scopeKey('finding.read'), scopeAll);
      mount(
        key,
        async () => {
          calls += 1;
          if (calls === 1) return { id: 'ok' };
          throw new ApiError(status, {
            code: status === 403 ? 'permission.denied' : 'not_found.record',
            message: 'refused',
          });
        },
        { retry: 1 },
      );

      await waitFor(() => expect(client.getQueryData(key)).toEqual({ id: 'ok' }));

      act(() => {
        client.setQueryData(scopeKey('finding.read'), scopeB);
      });

      await waitFor(() => expect(calls).toBe(2));
      await waitFor(() => expect(client.getQueryData(key)).toBeUndefined());
      expect(calls).toBe(2);
    },
  );

  it('does not re-read on first arrival, identical answers, or transient permission errors', async () => {
    const key = ['record', 'steady'] as const;
    let calls = 0;

    mount(key, async () => {
      calls += 1;
      return { id: 'steady' };
    });
    await waitFor(() => expect(calls).toBe(1));

    act(() => {
      client.setQueryData(scopeKey('finding.read'), scopeA);
      client.setQueryData(scopeKey('finding.read'), scopeA);
      client.setQueryData(pointKey('finding.read', A), denied);
      client.setQueryData(pointKey('finding.read', A), denied);
    });

    await act(async () => {
      await client
        .fetchQuery({
          queryKey: pointKey('finding.read', A),
          queryFn: async () => {
            throw new ApiError(503, { code: 'internal.unexpected', message: 'down' });
          },
          retry: false,
        })
        .catch(() => undefined);
    });

    expect(calls).toBe(1);
    expect(client.getQueryData(key)).toEqual({ id: 'steady' });
  });
});
