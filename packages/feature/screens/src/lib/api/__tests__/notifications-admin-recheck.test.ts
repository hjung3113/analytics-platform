// #3407 — every notification read on the feature client feeds the workspace-admin recheck, whichever screen or badge
// issued it. The watcher lives on the client (createFeatureQueryClient), not in the fetcher.

import { QueryClientProvider, QueryObserver, type QueryClient } from '@tanstack/react-query';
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
      queryFn: ({ signal }) => fetchNotifications({ unread: true, signal }),
    })],
    ['an infinite list read', (client: QueryClient) => client.fetchInfiniteQuery({
      queryKey: [...notificationsQueryKey, 'list', 'all'],
      initialPageParam: undefined as string | undefined,
      queryFn: ({ signal }) => fetchNotifications({ signal }),
    })],
  ])('rechecks once per new permission notification from %s', async (_, read) => {
    const client = featureClient();
    await read(client);
    await vi.waitFor(() => expect(checks).toBe(1));
  });

  it('does not recheck again for a notification it has already seen, nor for a cache write', async () => {
    const client = featureClient();
    const key = [...notificationsQueryKey, 'home-todo'];
    const queryFn = () => fetchNotifications({ unread: true });
    await client.fetchQuery({ queryKey: key, queryFn });
    await vi.waitFor(() => expect(checks).toBe(1));

    notificationSeq -= 1; // the next read returns the same notification again
    await client.fetchQuery({ queryKey: key, queryFn, staleTime: 0 });
    client.setQueryData(key, { items: [revocation(900)], page: { has_more: false }, unread_count: 1 });
    await Promise.resolve();
    expect(checks).toBe(1);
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
