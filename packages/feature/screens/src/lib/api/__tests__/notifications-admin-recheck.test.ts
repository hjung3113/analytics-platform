// #3407 — every notification read on the feature client feeds the workspace-admin recheck, whichever screen or badge
// issued it. The watcher lives on the client (createFeatureQueryClient), not in the fetcher.

import { InfiniteQueryObserver, QueryClientProvider, QueryObserver, type QueryClient, type QueryMeta } from '@tanstack/react-query';
import { renderHook } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { unreadNotificationCountQueryOptions, useUnreadNotificationCount } from '../../cross-system/useUnreadNotificationCount';
import { createFeatureQueryClient } from '../../query/query-client';
import { WORKSPACE_ADMIN_CHECK_KEY } from '../../../test/workspace-admin';
import { configureApiClient } from '../client';
import { fetchNotifications, notificationsQueryKey } from '../notifications';

const uuid = (n: number) => `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`;
const revocation = (n: number) => ({
  id: uuid(n),
  event_type: 'permission_grant.revoked',
  subject_type: 'permission_grant',
  subject_id: uuid(500 + n),
  summary: '권한이 회수되었습니다.',
  detail: {},
  created_at: '2026-12-01T00:00:00.000Z',
  read_at: null,
  archived_at: null,
});
const approved = { state: 'approved', decision: { allow: true } };
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

let checks = 0;
let notificationSeq = 0;
const originalFetch = globalThis.fetch;
const clients: QueryClient[] = [];

beforeEach(() => {
  checks = 0;
  configureApiClient({ basePath: '/api/features' });
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const path = new URL(String(input), 'http://x').pathname;
    if (path === '/api/features/me/permissions/check') {
      checks += 1;
      return json(approved);
    }
    if (path === '/api/features/notifications') {
      notificationSeq += 1;
      return json({ items: [revocation(notificationSeq)], page: { has_more: false }, unread_count: 1 });
    }
    return new Response('not mocked', { status: 500 });
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const client of clients.splice(0)) client.clear();
});

function featureClient() {
  const client = createFeatureQueryClient();
  clients.push(client);
  client.setQueryData(WORKSPACE_ADMIN_CHECK_KEY, approved);
  return client;
}

describe('notification reads feed the workspace-admin recheck (#3407)', () => {
  it('rechecks when only the unread badge hook is mounted', async () => {
    const client = featureClient();
    const wrapper = ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client }, children);
    const { result, unmount } = renderHook(() => useUnreadNotificationCount(), { wrapper });
    try {
      await vi.waitFor(() => expect(result.current.data).toBe(1));
      await vi.waitFor(() => expect(checks).toBe(1));
    } finally {
      unmount();
    }
  });

  it.each([
    ['the unread badge count', (client: QueryClient) => client.fetchQuery(unreadNotificationCountQueryOptions)],
    ['a plain list read', (client: QueryClient) => client.fetchQuery({
      queryKey: [...notificationsQueryKey, 'home-todo'],
      queryFn: ({ signal, meta }) => fetchNotifications({ unread: true, signal, meta }),
    })],
    ['an infinite list read', (client: QueryClient) => client.fetchInfiniteQuery({
      queryKey: [...notificationsQueryKey, 'list', 'all'],
      initialPageParam: undefined as string | undefined,
      queryFn: ({ signal, meta }) => fetchNotifications({ signal, meta }),
    })],
  ])('rechecks once per new permission notification from %s', async (_, read) => {
    const client = featureClient();
    await read(client);
    await vi.waitFor(() => expect(checks).toBe(1));
  });

  it('does not recheck again for a notification it has already seen, nor for a cache write', async () => {
    const client = featureClient();
    const key = [...notificationsQueryKey, 'home-todo'];
    const queryFn = ({ meta }: { meta?: QueryMeta | undefined }) => fetchNotifications({ unread: true, meta });
    await client.fetchQuery({ queryKey: key, queryFn });
    await vi.waitFor(() => expect(checks).toBe(1));

    notificationSeq -= 1; // the next read returns the same notification again
    await client.fetchQuery({ queryKey: key, queryFn, staleTime: 0 });
    client.setQueryData(key, { items: [revocation(900)], page: { has_more: false }, unread_count: 1 });
    await Promise.resolve();
    expect(checks).toBe(1);
  });

  it('rechecks from a page that succeeded even when a later page of the same refetch fails', async () => {
    const client = featureClient();
    const key = [...notificationsQueryKey, 'list', 'all'];
    const page = (n: number, cursor?: string) => ({ items: [revocation(n)].slice(0, n === 0 ? 0 : 1), page: { has_more: cursor !== undefined, ...(cursor ? { cursor } : {}) }, unread_count: 0 });
    let failSecond = false;
    let firstPageItem = 0;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://x');
      if (url.pathname === '/api/features/me/permissions/check') {
        checks += 1;
        return json(approved);
      }
      if (url.searchParams.has('cursor')) return failSecond ? new Response('{}', { status: 500 }) : json(page(0));
      return json(page(firstPageItem, 'next'));
    }) as typeof fetch;
    const observer = new InfiniteQueryObserver(client, {
      queryKey: key,
      initialPageParam: undefined as string | undefined,
      queryFn: ({ pageParam, signal, meta }) => fetchNotifications({ ...(pageParam ? { cursor: pageParam } : {}), signal, meta }),
      getNextPageParam: (last) => (last.page.has_more ? last.page.cursor : undefined),
      retry: false,
    });
    const unsubscribe = observer.subscribe(() => undefined);
    try {
      await vi.waitFor(() => expect(observer.getCurrentResult().isSuccess).toBe(true));
      await observer.fetchNextPage();
      expect(observer.getCurrentResult().data?.pages).toHaveLength(2);
      expect(checks).toBe(0);

      // The refetch reads page 1 (now carrying a revocation), then page 2 fails: the cache keeps the old pages.
      firstPageItem = 700;
      failSecond = true;
      await observer.refetch();
      expect(observer.getCurrentResult().isError).toBe(true);
      await vi.waitFor(() => expect(checks).toBe(1));
    } finally {
      unsubscribe();
    }
  });

  it('ignores a response that arrives after its read was cancelled', async () => {
    const client = featureClient();
    let deliver!: () => void;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), 'http://x').pathname;
      if (path === '/api/features/me/permissions/check') {
        checks += 1;
        return json(approved);
      }
      // A transport that ignores the abort and answers late.
      return new Promise<Response>((resolve) => {
        deliver = () => resolve(json({ items: [revocation(800)], page: { has_more: false }, unread_count: 1 }));
      });
    }) as typeof fetch;
    const key = [...notificationsQueryKey, 'home-todo'];
    const read = client.fetchQuery({ queryKey: key, queryFn: ({ signal, meta }) => fetchNotifications({ unread: true, signal, meta }) });
    await vi.waitFor(() => expect(deliver).toBeTypeOf('function'));
    await client.cancelQueries({ queryKey: key });
    await expect(read).rejects.toBeDefined();
    deliver();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(checks).toBe(0);
  });

  it('keeps the badge observer on the unread count alone', async () => {
    const client = featureClient();
    const observer = new QueryObserver(client, unreadNotificationCountQueryOptions);
    const unsubscribe = observer.subscribe(() => undefined);
    try {
      await vi.waitFor(() => expect(observer.getCurrentResult().data).toBe(1));
    } finally {
      unsubscribe();
    }
  });
});
