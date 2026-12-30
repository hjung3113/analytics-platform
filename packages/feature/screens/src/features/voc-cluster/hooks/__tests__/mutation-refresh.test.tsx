import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { confirmedFixture } from '../../../../test/confirmed-fixture';
import type { ReactNode } from 'react';
import { expect, it, vi } from 'vitest';
import { useFindingStatusMutation } from '../../../findings/hooks/useFindingStatusMutation';
import { useRequestTaskFromFinding } from '../../../findings/hooks/useRequestTaskFromFinding';
import { useCreateFindingFromCluster } from '../useCreateFindingFromCluster';
import { useAddClusterMember } from '../useAddClusterMember';
import { useRemoveClusterMember } from '../useRemoveClusterMember';

vi.mock('../../../../lib/api/client', async importOriginal => ({ ...(await importOriginal<typeof import('../../../../lib/api/client')>()), apiClient: vi.fn(async () => ({ data: { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' } })) }));
const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const other = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
function setup() {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return { client, wrapper };
}
it('refreshes status-generated Finding progress notes', async () => {
  const { client, wrapper } = setup();
  const key = ['progress-notes', 'finding', id];
  client.setQueryData(key, { pages: [] });
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ id, updated_at: '2026-11-15T00:00:00.000Z' }), { status: 200, headers: { 'content-type': 'application/json' } })));
  const { result } = renderHook(() => useFindingStatusMutation({ findingId: id, idempotencyKey: 'key' }), { wrapper });
  await act(async () => { await result.current.mutateAsync({ status: 'active' }); });
  vi.unstubAllGlobals();
  expect(client.getQueryState(key)?.isInvalidated).toBe(true);
});
it('refreshes the Task Request queue after requesting from a Finding', async () => {
  const { client, wrapper } = setup();
  client.setQueryData(['task-requests'], { items: [] });
  const { result } = renderHook(() => useRequestTaskFromFinding({ findingId: id, idempotencyKey: 'key' }), { wrapper });
  await act(async () => { await result.current.mutateAsync({ evidence_summary: 'Synthetic evidence', requested_outcome: 'Synthetic outcome' }); });
  expect(client.getQueryState(['task-requests'])?.isInvalidated).toBe(true);
});
it('refreshes cluster detail and filtered lists after creating a Finding', async () => {
  const { client, wrapper } = setup();
  const keys = [['voc-cluster', id], ['voc-clusters', { managedSystemId: other }]];
  for (const key of keys) client.setQueryData<unknown>(key, { items: [] });
  const { result } = renderHook(() => useCreateFindingFromCluster(), { wrapper });
  await act(async () => { await result.current.mutateAsync({ cluster: confirmedFixture(id), body: { title: 'Synthetic Finding', summary: 'Summary', severity: 'medium' } }); });
  for (const key of keys) expect(client.getQueryState(key)?.isInvalidated).toBe(true);
});
it.each([['add', useAddClusterMember], ['remove', useRemoveClusterMember]] as const)('refreshes cluster lists after member %s', async (_name, useMutation) => {
  const { client, wrapper } = setup();
  const key = ['voc-clusters', { managedSystemId: other }];
  client.setQueryData<unknown>(key, { items: [] });
  const { result } = renderHook(() => useMutation(), { wrapper });
  await act(async () => { await result.current.mutateAsync({ cluster: confirmedFixture(id), vocId: confirmedFixture(other) }); });
  expect(client.getQueryState(key)?.isInvalidated).toBe(true);
});

it.each([['add', useAddClusterMember], ['remove', useRemoveClusterMember]] as const)('finishes member %s at the write answer while the detail read is pending', async (_name, useMutation) => {
  const { client, wrapper } = setup();
  const key = ['voc-cluster', id];
  client.setQueryData(key, { id });
  let finishRead!: (value: { id: string }) => void;
  const { result } = renderHook(() => ({
    write: useMutation(),
    read: useQuery({
      queryKey: key,
      staleTime: Infinity,
      queryFn: () => new Promise<{ id: string }>((resolve) => { finishRead = resolve; }),
    }),
  }), { wrapper });
  try {
    act(() => result.current.write.mutate({ cluster: confirmedFixture(id), vocId: confirmedFixture(other) }));
    await waitFor(() => expect(result.current.read.isFetching).toBe(true));
    expect(result.current.write.isSuccess).toBe(true);
  } finally {
    await act(async () => finishRead({ id }));
  }
});
