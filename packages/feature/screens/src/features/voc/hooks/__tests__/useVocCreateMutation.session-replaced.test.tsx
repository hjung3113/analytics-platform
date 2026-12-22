import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { PropsWithChildren } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { apiClient, configureApiClient } from '../../../../lib/api/client';
import { fetchNavCounts } from '../../../../lib/api/nav';
import { NAV_COUNTS_QUERY_KEY } from '../../../../lib/query/navCounts';
import { jsonResponse } from '../../../../test/json-response';
import { useVocCreateMutation } from '../useVocCreateMutation';

afterEach(() => {
  configureApiClient({ basePath: '' });
  vi.unstubAllGlobals();
});

it('refetches the badge and VOC list a newer generation read before the create committed', async () => {
  let superseded = false;
  configureApiClient({ basePath: '', isSuperseded: () => superseded });
  let committed = 0;
  let answerCreate!: (response: Response) => void;
  vi.stubGlobal('fetch', vi.fn((input: string, init?: RequestInit) => {
    if (init?.method === 'POST') return new Promise<Response>(resolve => { answerCreate = resolve; });
    return Promise.resolve(jsonResponse(input.startsWith('/nav/counts') ? { counts: { 'voc.inbox': committed } } : { total: committed }));
  }));
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: PropsWithChildren) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;

  const form = renderHook(() => useVocCreateMutation({ idempotencyKey: 'synthetic-key' }), { wrapper });
  act(() => form.result.current.mutate({} as never));
  await waitFor(() => expect(answerCreate).toBeDefined());

  // The next generation: the old screen goes, the cache is cleared and the new shell reads before the create commits.
  superseded = true;
  configureApiClient({ basePath: '' });
  form.unmount();
  queryClient.clear();
  const shell = renderHook(() => ({
    badge: useQuery({ queryKey: NAV_COUNTS_QUERY_KEY, queryFn: ({ signal }) => fetchNavCounts({ signal }) }),
    list: useQuery({ queryKey: ['vocs', 'synthetic-inbox'], queryFn: async ({ signal }) => (await apiClient<{ total: number }>('GET', '/vocs', { signal })).data }),
  }), { wrapper });
  await waitFor(() => expect(shell.result.current.list.data).toEqual({ total: 0 }));
  await waitFor(() => expect(shell.result.current.badge.data).toEqual({ counts: { 'voc.inbox': 0 } }));

  committed = 1;
  await act(async () => answerCreate(jsonResponse({ id: 'synthetic-voc', display_id: 'VOC-0001' }, 201)));

  await waitFor(() => expect(shell.result.current.list.data).toEqual({ total: 1 }));
  await waitFor(() => expect(shell.result.current.badge.data).toEqual({ counts: { 'voc.inbox': 1 } }));
});
