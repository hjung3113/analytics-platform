import { type HostSeam, HostSeamProvider } from '../../../../lib/host/host-seam';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { vocClusterListKey } from '../../hooks/useVocClusterList';
import { ClusterListScreen } from '../ClusterListScreen';

const A = '11111111-1111-4111-8111-111111111111';

const apiRequest = vi.hoisted(() => vi.fn());
let shellRenders = 0;

vi.mock('../../../../lib/api/client', () => ({ apiRequest }));
vi.mock('../../../../lib/api/me', () => ({
  useMeBridge: () => ({ data: { actor: { role_level: 'viewer' } } }),
}));
vi.mock('../detail/VocClusterListShell', () => ({
  CLUSTER_LIST_CAPABILITY: 'voc.cluster.read',
  clusterListScopeKey: () => ['cluster-scope'],
  VocClusterListShell: () => {
    shellRenders += 1;
    return <div data-testid="shell" />;
  },
}));

const cachedResponse = {
  items: [{ id: A, title: 'Cluster A' }],
};

describe('ClusterListScreen warm-cache timing and render tracking (#5016 C2)', () => {
  beforeEach(() => {
    apiRequest.mockReset();
    shellRenders = 0;
  });

  it('selects the first cached row immediately on stale warm-cache mount and does not re-render on a structurally equal background refresh', async () => {
    let resolveFirstRefresh!: (value: { data: typeof cachedResponse }) => void;
    let resolveSecondRefresh!: (value: { data: typeof cachedResponse }) => void;
    apiRequest
      .mockImplementationOnce(
        () => new Promise<{ data: typeof cachedResponse }>((resolve) => { resolveFirstRefresh = resolve; }),
      )
      .mockImplementationOnce(
        () => new Promise<{ data: typeof cachedResponse }>((resolve) => { resolveSecondRefresh = resolve; }),
      );

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(vocClusterListKey(undefined), cachedResponse, {
      updatedAt: Date.now() - 60_000,
    });

    const navigate = vi.fn();
    const search: Record<string, string> = {};
    const host: HostSeam = {
      canLink: () => true,
      Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
      notifyError: vi.fn(),
      notifySuccess: vi.fn(),
      useNavigate: () => navigate,
      useSearch: () => search,
    };

    render(
      <QueryClientProvider client={client}>
        <HostSeamProvider value={host}>
          <ClusterListScreen onCreated={vi.fn()} />
        </HostSeamProvider>
      </QueryClientProvider>,
    );

    // Warm-cache mount with deferred stale refresh: default selection must run immediately, without waiting for the refresh.
    await waitFor(() => expect(apiRequest).toHaveBeenCalledTimes(1));
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith(`/voc-clusters?selected=${A}`, { replace: true });

    // Settle the initial background refresh with structurally equal data.
    await act(async () => {
      resolveFirstRefresh({ data: { items: [{ id: A, title: 'Cluster A' }] } });
    });
    await waitFor(() => expect(client.isFetching()).toBe(0));

    const settledRenders = shellRenders;

    // Trigger a second refresh that resolves with structurally equal data:
    // ClusterListScreen must not subscribe to isFetching, so render count stays flat.
    act(() => {
      void client.invalidateQueries({ queryKey: vocClusterListKey(undefined) });
    });
    await waitFor(() => expect(apiRequest).toHaveBeenCalledTimes(2));
    expect(shellRenders).toBe(settledRenders);

    await act(async () => {
      resolveSecondRefresh({ data: { items: [{ id: A, title: 'Cluster A' }] } });
    });
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(shellRenders).toBe(settledRenders);
  });
});
