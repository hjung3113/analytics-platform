import { confirmedFixture } from '../../../../test/confirmed-fixture';
import { ApiPathError } from '../../../../lib/api/path';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useCreateFindingFromCluster } from '../useCreateFindingFromCluster';

const apiClient = vi.hoisted(() => vi.fn());

vi.mock('../../../../lib/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/client')>()),
  apiClient,
}));

describe('useCreateFindingFromCluster', () => {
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
    const { result } = renderHook(() => useCreateFindingFromCluster(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({
        cluster: confirmedFixture('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
        body: { title: 'Finding', summary: 'Created from a cluster', severity: 'medium' },
      });
    });

    expect(queryClient.getQueryState(findingsKey)?.isInvalidated).toBe(true);
  });
});

it('path values are validated', async () => {
  apiClient.mockClear();
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const { result } = renderHook(() => useCreateFindingFromCluster(), { wrapper });
  await act(async () => {
    await expect(result.current.mutateAsync({ cluster: confirmedFixture('invalid-id'), body: { title: 'Finding', summary: 'Summary', severity: 'medium' } })).rejects.toBeInstanceOf(ApiPathError);
  });
  expect(apiClient).not.toHaveBeenCalled();
});
