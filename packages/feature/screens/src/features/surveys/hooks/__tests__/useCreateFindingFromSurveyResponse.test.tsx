import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useCreateFindingFromSurveyResponse } from '../useCreateFindingFromSurveyResponse';

const apiClient = vi.hoisted(() => vi.fn());

vi.mock('../../../../lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api')>()),
  apiClient,
}));
vi.mock('../../../../lib/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/client')>()),
  apiClient,
}));

describe('useCreateFindingFromSurveyResponse', () => {
  beforeEach(() => {
    apiClient.mockReset();
    apiClient.mockResolvedValue({
      data: { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' },
    });
  });

  it('invalidates the Findings list after successful creation', async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const findingsKey = ['findings', { managedSystemId: undefined, execution: undefined }];
    queryClient.setQueryData(findingsKey, { items: [] });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(
      () => useCreateFindingFromSurveyResponse('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'),
      { wrapper },
    );

    await act(async () => {
      await result.current.mutateAsync({
        responseId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        body: {
          severity: 'medium',
          approved_excerpt_ids: ['dddddddd-dddd-4ddd-8ddd-dddddddddddd'],
        },
      });
    });

    expect(queryClient.getQueryState(findingsKey)?.isInvalidated).toBe(true);
  });

  it('settles Finding creation while the Findings list rereads', async () => {
    const client = new QueryClient();
    const queryKey = ['findings'];
    const lastRead = { items: [] };
    client.setQueryData(queryKey, lastRead);
    let finishRead!: (answer: typeof lastRead) => void;
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(() => {
      const write = useCreateFindingFromSurveyResponse('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
      const { data, isFetching } = useQuery({
        queryKey,
        staleTime: Infinity,
        queryFn: () => new Promise<typeof lastRead>(resolve => { finishRead = resolve; }),
      });
      return { write, data, isFetching };
    }, { wrapper });

    act(() => result.current.write.mutate({
      responseId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      body: { severity: 'medium', approved_excerpt_ids: ['dddddddd-dddd-4ddd-8ddd-dddddddddddd'] },
    }));
    await waitFor(() => expect(result.current.isFetching).toBe(true));
    try {
      await waitFor(() => expect(client.isMutating()).toBe(0), { timeout: 1000 });
      expect(result.current.data).toBe(lastRead);
    } finally {
      await act(async () => finishRead(lastRead));
    }
  });
});
