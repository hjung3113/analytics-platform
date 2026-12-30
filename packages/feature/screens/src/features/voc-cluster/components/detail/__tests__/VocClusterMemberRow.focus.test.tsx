import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  members: [] as Array<{ voc_id: string; added_by: string; added_at: string; display_id: string; title: string }>,
  onMutate: (_vocId: string) => {},
}));

vi.mock('../../../hooks/useVocClusterDetail', () => ({
  useVocClusterDetail: () => {
    const data = {
      id: '10000000-0000-0000-0000-000000000001',
      workspace_id: '90000000-0000-0000-0000-000000000009',
      display_id: 'CLU-9',
      title: '매출 리포트 성능 문제',
      summary: null,
      rationale: null,
      status: 'draft',
      severity: 'high',
      confidence: 'high',
      owner_user_id: null,
      confirmed_by: null,
      confirmed_at: null,
      primary_managed_system_id: '40000000-0000-0000-0000-000000000004',
      member_count: state.members.length,
      members: state.members,
      linked_findings: [],
      created_by: '50000000-0000-0000-0000-000000000005',
      created_at: '2026-07-10T00:00:00.000Z',
      updated_at: '2026-07-10T00:00:00.000Z',
    };
    return { shown: data, confirmed: data, isPending: false, failed: false };
  },
}));
vi.mock('../../../hooks/useConfirmCluster', () => ({
  useConfirmCluster: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock('../../../hooks/useRemoveClusterMember', () => ({
  useRemoveClusterMember: () => ({
    mutate: ({ vocId }: { vocId: { value: string } }) => state.onMutate(vocId.value),
    isPending: false,
    variables: undefined,
  }),
}));
vi.mock('../../../hooks/useRequestTaskFromCluster', () => ({
  useRequestTaskFromCluster: () => ({ mutate: vi.fn(), reset: vi.fn(), isPending: false }),
}));
vi.mock('../../../../../lib/cross-system/useManagedSystem', () => ({ useManagedSystem: () => null }));
vi.mock('../../../../../lib/cross-system/useWorkspaceActors', () => ({
  useWorkspaceActors: () => ({ actors: [], isPending: false, isError: false }),
}));
vi.mock('../../../../../lib/api/me', () => ({
  useMeBridge: () => ({ data: { actor: { role_level: 'admin' } }, confirmed: { actor: { role_level: 'admin' } } }),
}));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, className }: { children: ReactNode; className?: string }) => <a href="/" className={className}>{children}</a>,
  useNavigate: () => vi.fn(),
  useRouter: () => ({ navigate: vi.fn() }),
  useRouterState: ({ select }: { select: (s: unknown) => unknown }) => select({ location: { pathname: '/', searchStr: '', hash: '' } }),
}));

import { VocClusterDetailPanel } from '../VocClusterDetailPanel';

afterEach(cleanup);

describe('VocClusterDetailPanel member row focus (#5063)', () => {
  it('moves focus to the next member, previous member, and add button when removing members', async () => {
    state.members = [
      { voc_id: 'v1', added_by: 'a1', added_at: '2026-07-10T00:00:00.000Z', display_id: 'VOC-1', title: '첫 번째' },
      { voc_id: 'v2', added_by: 'a1', added_at: '2026-07-10T00:00:00.000Z', display_id: 'VOC-2', title: '두 번째' },
      { voc_id: 'v3', added_by: 'a1', added_at: '2026-07-10T00:00:00.000Z', display_id: 'VOC-3', title: '세 번째' },
    ];
    const queryClient = new QueryClient();
    const view = render(
      <QueryClientProvider client={queryClient}>
        <VocClusterDetailPanel clusterId="10000000-0000-0000-0000-000000000001" onClose={vi.fn()} />
      </QueryClientProvider>,
    );
    const rerenderPanel = () => view.rerender(
      <QueryClientProvider client={queryClient}>
        <VocClusterDetailPanel clusterId="10000000-0000-0000-0000-000000000001" onClose={vi.fn()} />
      </QueryClientProvider>,
    );
    state.onMutate = (vocId: string) => {
      state.members = state.members.filter(m => m.voc_id !== vocId);
      rerenderPanel();
    };

    const mid = screen.getByTestId('cluster-member-remove-v2');
    mid.focus();
    await act(async () => { fireEvent.click(mid); });
    expect(document.activeElement).toBe(screen.getByTestId('cluster-member-remove-v3'));

    const last = screen.getByTestId('cluster-member-remove-v3');
    last.focus();
    await act(async () => { fireEvent.click(last); });
    expect(document.activeElement).toBe(screen.getByTestId('cluster-member-remove-v1'));

    const only = screen.getByTestId('cluster-member-remove-v1');
    only.focus();
    await act(async () => { fireEvent.click(only); });
    expect(document.activeElement).toBe(screen.getByTestId('cluster-add-voc-button'));
  });
});
