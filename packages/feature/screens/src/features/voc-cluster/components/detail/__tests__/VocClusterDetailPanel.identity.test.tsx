import {
  type FindingConfidence,
  type FindingSeverity,
  type LinkedFindingDto,
  type VocClusterDto,
  findingConfidenceSchema,
  findingSeveritySchema,
} from '@ap/feature-shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const clusterState = vi.hoisted(() => ({
  data: {
    id: '10000000-0000-0000-0000-000000000001',
    workspace_id: '90000000-0000-0000-0000-000000000009',
    display_id: 'CLU-9',
    title: '매출 리포트 성능 문제',
    summary: null,
    rationale: null,
    status: 'confirmed',
    severity: 'high',
    confidence: 'high',
    owner_user_id: '20000000-0000-0000-0000-000000000002' as string | null,
    confirmed_by: '30000000-0000-0000-0000-000000000003',
    confirmed_at: '2026-07-10T00:00:00.000Z',
    primary_managed_system_id: '40000000-0000-0000-0000-000000000004',
    member_count: 0,
    members: [],
    linked_findings: [] as LinkedFindingDto[],
    created_by: '50000000-0000-0000-0000-000000000005',
    created_at: '2026-07-10T00:00:00.000Z',
    updated_at: '2026-07-10T00:00:00.000Z',
  },
  actors: [
    {
      id: '20000000-0000-0000-0000-000000000002',
      display_name: '이서준',
      email: 'owner@example.test',
      role_level: 'developer',
    },
    {
      id: '30000000-0000-0000-0000-000000000003',
      display_name: '박지우',
      email: 'confirmer@example.test',
      role_level: 'admin',
    },
  ],
  roleLevel: 'user' as 'user' | 'admin' | 'developer',
  actorsPending: false,
  actorsError: false,
}));

vi.mock('../../../hooks/useVocClusterDetail', () => ({
  useVocClusterDetail: () => ({ shown: clusterState.data, confirmed: clusterState.data, isPending: false, failed: false }),
}));
vi.mock('../../../hooks/useConfirmCluster', () => ({
  useConfirmCluster: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock('../../../hooks/useRemoveClusterMember', () => ({
  useRemoveClusterMember: () => ({ mutate: vi.fn(), isPending: false, variables: undefined }),
}));
vi.mock('../../../hooks/useRequestTaskFromCluster', () => ({
  useRequestTaskFromCluster: () => ({ mutate: vi.fn(), reset: vi.fn(), isPending: false }),
}));
vi.mock('../../../../../lib/cross-system/useManagedSystem', () => ({ useManagedSystem: () => null }));
vi.mock('../../../../../lib/cross-system/useWorkspaceActors', () => ({
  useWorkspaceActors: () => ({
    actors: clusterState.actors,
    isPending: clusterState.actorsPending,
    isError: clusterState.actorsError,
  }),
}));
vi.mock('../../../../../lib/api/me', () => ({
  useMeBridge: () => ({ data: { actor: { role_level: clusterState.roleLevel } } }),
}));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, className }: { children: ReactNode; className?: string }) => (
    <a href="/" className={className}>
      {children}
    </a>
  ),
  useNavigate: () => vi.fn(),
  // tanstackHost (the default host) reads these.
  useRouter: () => ({ navigate: vi.fn() }),
  useRouterState: ({ select }: { select: (state: unknown) => unknown }) =>
    select({ location: { pathname: '/', searchStr: '', hash: '' } }),
}));

import { VocClusterDetailPanel } from '../VocClusterDetailPanel';

const cluster = clusterState.data as unknown as VocClusterDto;

const severityLabels: Record<FindingSeverity, string> = {
  low: '낮음',
  medium: '중간',
  high: '높음',
  critical: '심각',
};

const confidenceLabels: Record<FindingConfidence, string> = {
  low: '낮음',
  medium: '중간',
  high: '높음',
};

describe('VocClusterDetailPanel identity', () => {
  beforeEach(() => {
    clusterState.roleLevel = 'user';
    clusterState.actorsPending = false;
    clusterState.actorsError = false;
    clusterState.data.owner_user_id = '20000000-0000-0000-0000-000000000002';
    clusterState.data.confirmed_by = '30000000-0000-0000-0000-000000000003';
    clusterState.data.linked_findings = [];
    clusterState.actors = [
      {
        id: '20000000-0000-0000-0000-000000000002',
        display_name: '이서준',
        email: 'owner@example.test',
        role_level: 'developer',
      },
      {
        id: '30000000-0000-0000-0000-000000000003',
        display_name: '박지우',
        email: 'confirmer@example.test',
        role_level: 'admin',
      },
    ];
  });

  it('shows owner and confirmer names instead of UUID fragments', () => {
    render(<VocClusterDetailPanel clusterId={cluster.id} />);

    expect(screen.getByTestId('cluster-detail-owner')).toHaveTextContent('이서준');
    expect(screen.getByTestId('cluster-detail-confirmed-by')).toHaveTextContent('박지우');
    const confirmation = within(screen.getByTestId('cluster-detail-confirmed-at')).getByText(
      `summary:${clusterState.data.confirmed_at}`,
      { selector: 'time' },
    );
    expect(confirmation).toHaveAttribute('datetime', clusterState.data.confirmed_at);
    expect(screen.queryByText('20000000')).not.toBeInTheDocument();
    expect(screen.queryByText('30000000')).not.toBeInTheDocument();
  });

  it('uses Korean properties navigation and field labels', () => {
    render(<VocClusterDetailPanel clusterId={cluster.id} />);

    expect(screen.getByRole('heading', { name: '속성' })).toBeInTheDocument();
    for (const label of ['심각도', '신뢰도', '담당자']) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
  });

  it('renders a linked Finding id once', () => {
    const findingId = '60000000-0000-0000-0000-000000000006';
    clusterState.data.linked_findings = [
      { id: findingId, display_id: 'FIN-1240', status: 'active' },
    ];

    render(<VocClusterDetailPanel clusterId={cluster.id} />);

    const findingCard = screen.getByTestId(`cluster-linked-finding-${findingId}`);
    expect(within(findingCard).getAllByText('FIN-1240')).toHaveLength(1);
    const overview = screen
      .getByTestId('cluster-detail-summary-empty')
      .closest<HTMLElement>('[data-anchor="overview"]');
    if (!overview) throw new Error('Expected the Cluster overview section');
    expect(within(overview).queryByText('VOC Cluster', { exact: true })).not.toBeInTheDocument();
    const sectionNav = screen.getByTestId('detail-panel-section-nav-strip');
    expect(within(sectionNav).getByRole('button', { name: '멤버' })).toBeInTheDocument();
    expect(within(sectionNav).queryByRole('button', { name: /멤버\s*0/ })).not.toBeInTheDocument();
  });

  it('uses Finding 열기 as the primary footer action and Finding 생성 as secondary when linked', () => {
    const findingId = '60000000-0000-0000-0000-000000000006';
    clusterState.roleLevel = 'admin';
    clusterState.data.linked_findings = [
      { id: findingId, display_id: 'FIN-1240', status: 'active' },
    ];

    render(
      <QueryClientProvider client={new QueryClient()}>
        <VocClusterDetailPanel clusterId={cluster.id} />
      </QueryClientProvider>,
    );

    const footer = within(screen.getByTestId('cluster-cta-footer'));
    expect(footer.getByRole('link', { name: 'Finding 열기' })).toHaveClass('bg-accent-primary');
    expect(footer.getByRole('button', { name: 'Finding 생성' })).toBeInTheDocument();
    expect(footer.getAllByRole('link', { name: 'Finding 열기' })).toHaveLength(1);
  });

  it('uses safe labels when owner and confirmer actor names are unavailable', () => {
    clusterState.actors = [];

    render(<VocClusterDetailPanel clusterId={cluster.id} />);

    expect(screen.getByTestId('cluster-detail-owner')).toHaveTextContent('이름 확인 불가');
    expect(screen.getByTestId('cluster-detail-confirmed-by')).toHaveTextContent('이름 확인 불가');
    expect(screen.queryByText('20000000')).not.toBeInTheDocument();
    expect(screen.queryByText('30000000')).not.toBeInTheDocument();
  });

  it('falls back to login ID for owner and confirmer when display_name is blank and email is available', () => {
    clusterState.actors = [
      {
        id: '20000000-0000-0000-0000-000000000002',
        display_name: '',
        email: 'owner.login@example.test',
        role_level: 'developer',
      },
      {
        id: '30000000-0000-0000-0000-000000000003',
        display_name: '',
        email: 'confirmer.login@example.test',
        role_level: 'admin',
      },
    ];

    render(<VocClusterDetailPanel clusterId={cluster.id} />);

    expect(screen.getByTestId('cluster-detail-owner')).toHaveTextContent('owner.login');
    expect(screen.getByTestId('cluster-detail-confirmed-by')).toHaveTextContent('confirmer.login');
    expect(screen.queryByText('20000000')).not.toBeInTheDocument();
    expect(screen.queryByText('30000000')).not.toBeInTheDocument();
  });

  it('shows «…» while workspace actors are pending and drops cached login IDs on failed or refused reads', () => {
    clusterState.actors = [];
    clusterState.actorsPending = true;

    const view = render(<VocClusterDetailPanel clusterId={cluster.id} />);
    expect(screen.getByTestId('cluster-detail-owner')).toHaveTextContent('…');
    expect(screen.getByTestId('cluster-detail-confirmed-by')).toHaveTextContent('…');
    expect(screen.queryByText('이름 확인 불가')).not.toBeInTheDocument();

    clusterState.actorsPending = false;
    clusterState.actorsError = true;
    clusterState.actors = [
      {
        id: '20000000-0000-0000-0000-000000000002',
        display_name: '',
        email: 'stale.owner@example.test',
        role_level: 'developer',
      },
      {
        id: '30000000-0000-0000-0000-000000000003',
        display_name: '',
        email: 'stale.confirmer@example.test',
        role_level: 'admin',
      },
    ];
    view.rerender(<VocClusterDetailPanel clusterId={cluster.id} />);
    expect(screen.getByTestId('cluster-detail-owner')).toHaveTextContent('이름 확인 불가');
    expect(screen.getByTestId('cluster-detail-confirmed-by')).toHaveTextContent('이름 확인 불가');
    expect(screen.queryByText('stale.owner')).not.toBeInTheDocument();
    expect(screen.queryByText('stale.confirmer')).not.toBeInTheDocument();
  });

  it('uses the shared unassigned badge when the cluster has no owner', () => {
    clusterState.data.owner_user_id = null;

    render(<VocClusterDetailPanel clusterId={cluster.id} />);

    expect(screen.getByText('담당자 없음')).toBeInTheDocument();
  });

  it.each(findingSeveritySchema.options)('renders the %s severity label', (severity) => {
    clusterState.data.severity = severity;

    render(<VocClusterDetailPanel clusterId={cluster.id} />);

    const value = screen.getByTestId('cluster-detail-severity');
    expect(value).toHaveTextContent(severityLabels[severity]);
    expect(value).not.toHaveTextContent(severity);
  });

  it.each(findingConfidenceSchema.options)('renders the %s confidence label', (confidence) => {
    clusterState.data.confidence = confidence;

    render(<VocClusterDetailPanel clusterId={cluster.id} />);

    const value = screen.getByTestId('cluster-detail-confidence');
    expect(value).toHaveTextContent(confidenceLabels[confidence]);
    expect(value).not.toHaveTextContent(confidence);
    expect(screen.getByTestId('cluster-detail-confidence-badge')).toHaveTextContent(
      `신뢰도 · ${confidenceLabels[confidence]}`,
    );
  });
});
