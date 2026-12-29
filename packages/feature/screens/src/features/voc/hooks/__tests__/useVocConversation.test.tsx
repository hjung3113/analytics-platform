import { QueryClientProvider } from '@tanstack/react-query';
import { ApiPathError } from '../../../../lib/api/path';
import { act, renderHook, waitFor } from '@testing-library/react';
import * as React from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { createFeatureQueryClient, shouldRetryQuery } from '../../../../lib/query/query-client';
import { useVocConversation } from '../useVocConversation';
import { jsonResponse } from '../../../../test/json-response';
import { makeQueryWrapper } from '../../../../test/query-wrapper';

const ENTRY = {
  id: '11111111-1111-4111-8111-111111111111',
  kind: 'public_update',
  actor_id: '22222222-2222-4222-8222-222222222222',
  body_rich_content: null,
  created_at: '2026-05-01T00:00:00Z',
  visibility: 'public',
  attachments: [],
};
const ENTRY_2 = { ...ENTRY, id: '33333333-3333-4333-8333-333333333333' };

describe('useVocConversation', () => {
  test('path values are validated', async () => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock;
    const { result } = renderHook(() => useVocConversation({ vocId: 'invalid-id' }), { wrapper: makeQueryWrapper() });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error).toBeInstanceOf(ApiPathError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  const originalFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  test('fetches first page of conversation', async () => {
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      expect(url).toContain('/vocs/10000000-0000-4000-8000-000000000001/conversation');
      return jsonResponse({ items: [ENTRY], page: { has_more: false } });
    }) as typeof globalThis.fetch;

    const { result } = renderHook(
      () => useVocConversation({ vocId: '10000000-0000-4000-8000-000000000001' }),
      { wrapper: makeQueryWrapper() },
    );
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data?.pages[0]?.items).toHaveLength(1);
    expect(result.current.data?.pages[0]?.items[0]?.id).toBe(ENTRY.id);
  });

  test('includes kind filter in URL when specified', async () => {
    let capturedUrl = '';
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      capturedUrl = typeof input === 'string' ? input : input.toString();
      return jsonResponse({ items: [], page: { has_more: false } });
    }) as typeof globalThis.fetch;

    const { result } = renderHook(
      () => useVocConversation({ vocId: '10000000-0000-4000-8000-000000000001', kind: 'internal_comment' }),
      { wrapper: makeQueryWrapper() },
    );
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(capturedUrl).toContain('kind=internal_comment');
  });

  test('getNextPageParam returns undefined when has_more=false (no more pages)', async () => {
    globalThis.fetch = vi.fn(async () =>
      jsonResponse({ items: [ENTRY], page: { cursor: 'cursor-abc', has_more: false } }),
    ) as typeof globalThis.fetch;

    const { result } = renderHook(
      () => useVocConversation({ vocId: '10000000-0000-4000-8000-000000000001' }),
      { wrapper: makeQueryWrapper() },
    );
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    // hasNextPage should be false when has_more=false
    expect(result.current.hasNextPage).toBe(false);
  });

  test('hasNextPage is true when has_more=true', async () => {
    globalThis.fetch = vi.fn(async () =>
      jsonResponse({ items: [ENTRY], page: { cursor: 'cursor-abc', has_more: true } }),
    ) as typeof globalThis.fetch;

    const { result } = renderHook(
      () => useVocConversation({ vocId: '10000000-0000-4000-8000-000000000001' }),
      { wrapper: makeQueryWrapper() },
    );
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.hasNextPage).toBe(true);
  });

  test('fetchNextPage sends the server cursor and appends the second page', async () => {
    const urls: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      urls.push(url);
      return url.includes('cursor=cursor-abc')
        ? jsonResponse({ items: [ENTRY_2], page: { has_more: false } })
        : jsonResponse({ items: [ENTRY], page: { cursor: 'cursor-abc', has_more: true } });
    }) as typeof globalThis.fetch;

    const { result } = renderHook(
      () => useVocConversation({ vocId: '10000000-0000-4000-8000-000000000001' }),
      { wrapper: makeQueryWrapper() },
    );
    await waitFor(() => expect(result.current.hasNextPage).toBe(true));
    await act(async () => {
      await result.current.fetchNextPage();
    });
    await waitFor(() => expect(result.current.data?.pages).toHaveLength(2));
    expect(urls[1]).toContain('cursor=cursor-abc');
    expect(result.current.data?.pages[1]?.items[0]?.id).toBe(ENTRY_2.id);
    expect(result.current.hasNextPage).toBe(false);
  });

  test('retrying fetchNextPage after a next-page error preserves page 1 and resends the same cursor', async () => {
    const urls: string[] = [];
    let failSecondPage = true;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      urls.push(url);
      if (!url.includes('cursor=')) {
        return jsonResponse({ items: [ENTRY], page: { cursor: 'cursor-abc', has_more: true } });
      }
      if (failSecondPage) {
        failSecondPage = false;
        return jsonResponse({ error: { code: 'internal_error', message: 'boom' } }, 500);
      }
      return jsonResponse({ items: [ENTRY_2], page: { has_more: false } });
    }) as typeof globalThis.fetch;

    const { result } = renderHook(
      () => useVocConversation({ vocId: '10000000-0000-4000-8000-000000000001' }),
      { wrapper: makeQueryWrapper() },
    );
    await waitFor(() => expect(result.current.hasNextPage).toBe(true));
    expect(result.current.isError).toBe(false);
    expect(result.current.isFetchNextPageError).toBe(false);

    await act(async () => {
      await result.current.fetchNextPage();
    });
    await waitFor(() => expect(result.current.isFetchNextPageError).toBe(true));
    expect(result.current.isError).toBe(true);
    expect(result.current.data?.pages).toHaveLength(1);
    expect(result.current.hasNextPage).toBe(true);

    await act(async () => {
      await result.current.fetchNextPage();
    });
    await waitFor(() => expect(result.current.data?.pages).toHaveLength(2));
    expect(urls).toHaveLength(3);
    expect(urls[1]).toContain('cursor=cursor-abc');
    expect(urls[2]).toContain('cursor=cursor-abc');
    expect(result.current.isError).toBe(false);
    expect(result.current.isFetchNextPageError).toBe(false);
    expect(result.current.data?.pages[0]?.items[0]?.id).toBe(ENTRY.id);
    expect(result.current.data?.pages[1]?.items[0]?.id).toBe(ENTRY_2.id);
    expect(result.current.hasNextPage).toBe(false);
  });

  test('inherits the feature client retry budget on 503 and stops after one request on 404', async () => {
    const featureClient = createFeatureQueryClient();
    featureClient.setDefaultOptions({ queries: { retry: shouldRetryQuery, retryDelay: 1 } });
    const featureWrapper = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={featureClient}>{children}</QueryClientProvider>
    );

    let count503 = 0;
    globalThis.fetch = vi.fn(async () => {
      count503 += 1;
      return jsonResponse({ error: { code: 'service_unavailable', message: 'busy' } }, 503);
    }) as typeof globalThis.fetch;

    const first = renderHook(
      () => useVocConversation({ vocId: '10000000-0000-4000-8000-000000000001' }),
      { wrapper: featureWrapper },
    );
    await waitFor(() => expect(first.result.current.isError).toBe(true));
    // Initial attempt + 3 retries from createFeatureQueryClient's shouldRetryQuery
    expect(count503).toBe(4);
    first.unmount();

    let count404 = 0;
    globalThis.fetch = vi.fn(async () => {
      count404 += 1;
      return jsonResponse({ error: { code: 'not_found.record', message: 'gone' } }, 404);
    }) as typeof globalThis.fetch;

    const second = renderHook(
      () => useVocConversation({ vocId: '10000000-0000-4000-8000-000000000002' }),
      { wrapper: featureWrapper },
    );
    // On 404 the hook resets the conversation query (pending, never retrying) after 1 request.
    await waitFor(() => expect(count404).toBe(1));
    expect(second.result.current.isPending).toBe(true);
    expect(count404).toBe(1);
    second.unmount();
    featureClient.clear();
  });
});
