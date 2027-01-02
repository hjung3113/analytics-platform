import { ApiError } from '../../../lib/api';
import { FINDING_STATUS_LABELS } from '../../../lib/copy/enum-labels';
import { type HostSeam, registerDefaultHost } from '../../../lib/host/host-seam';
import { findingStatusSchema } from '@ap/feature-shared';
import { fireEvent, render, screen } from '@testing-library/react';
import type * as React from 'react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const navigateMock = vi.fn();
const hostNavigateMock = vi.fn();
const hostNotifyError = vi.fn();
const hostNotifySuccess = vi.fn();
const addClusterMemberMutate = vi.hoisted(() => vi.fn());
const candidateData = vi.hoisted(() => ({
  pages: [
    {
      candidate_basis: 'same_managed_system_active_voc',
      candidates: [
        {
          voc_id: '44444444-4444-4444-4444-444444444444',
          display_id: 'VOC-444',
          title: '결제 재시도 안내 요청',
          severity: 'high',
          reporter_facing_status: 'received',
        },
      ],
      page: { has_more: false },
    },
  ],
}));
const removeMemberMutate = vi.hoisted(() => vi.fn());
const linkFindingMutate = vi.hoisted(() => vi.fn());
const requestTaskMutate = vi.hoisted(() => vi.fn());
const currentRole = vi.hoisted(() => ({ role_level: 'admin' as string }));
const listQueryState = vi.hoisted(() => ({
  status: 'success' as 'pending' | 'success',
}));
const detailQueryState = vi.hoisted(() => ({
  status: 'success' as 'loading' | 'success',
}));
let routeParams: Record<string, string> = {
  clusterId: '11111111-1111-1111-1111-111111111111',
};
// ?selected= / ?managedSystem= search state read by the route components.
const urlSearch = vi.hoisted(() => ({}) as Record<string, unknown>);

vi.mock('@tanstack/react-router', () => ({
  useParams: () => routeParams,
  Link: ({
    children,
    to,
    className,
    params,
  }: {
    children: React.ReactNode;
    to: string;
    className?: string;
    params?: Record<string, string>;
  }) => (
    <a
      href={
        params
          ? Object.entries(params).reduce(
              (path, [key, value]) => path.replace(`$${key}`, value),
              to,
            )
          : to
      }
      className={className}
    >
      {children}
    </a>
  ),
  useNavigate: () => navigateMock,
  useSearch: () => urlSearch,
}));

vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ removeQueries: vi.fn() }),
  useQuery: () => ({
    data: {
      items: [
        {
          id: '99999999-9999-9999-9999-999999999999',
          name: 'Billing Ops',
          archived_at: null,
        },
      ],
    },
    isLoading: false,
    isError: false,
  }),
}));

vi.mock('@ap/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@ap/ui')>();
  return {
    ...actual,
    cn: (...classes: Array<string | false | null | undefined>) => classes.filter(Boolean).join(' '),
    Button: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
      // eslint-disable-next-line react/button-has-type -- stand-in for the real Button: type arrives through the spread props
      <button {...props}>{children}</button>
    ),
    DetailPanelHeader: ({
      kind,
      id,
      title,
      onClose,
    }: {
      kind: string;
      id: string;
      title?: React.ReactNode;
      onClose: () => void;
    }) => (
      <header data-testid="detail-panel-header" data-kind={kind}>
        <span>{id}</span>
        {title != null && <h2>{title}</h2>}
        <button type="button" onClick={onClose}>
          닫기
        </button>
      </header>
    ),
    DetailPanelSectionNav: ({
      sections,
    }: {
      sections: Array<{ id: string; label: string }>;
    }) => (
      <nav>
        {sections.map((section) => (
          <span key={section.id}>{section.label}</span>
        ))}
      </nav>
    ),
    Dialog: ({
      children,
      open,
    }: {
      children: React.ReactNode;
      open?: boolean;
    }) => (open ? children : null),
    DialogContent: ({ children, ...props }: { children: React.ReactNode }) => (
      <div {...props}>{children}</div>
    ),
    DialogFooter: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    DialogHeader: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    DialogTitle: ({ children }: { children: React.ReactNode }) => <h2>{children}</h2>,
    FieldLabel: ({ children }: { children: React.ReactNode }) => <label>{children}</label>,
    FieldRow: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    Input: (props: React.InputHTMLAttributes<HTMLInputElement>) => <input {...props} />,
    Label: ({ children, ...props }: React.LabelHTMLAttributes<HTMLLabelElement>) => (
      <label {...props}>{children}</label>
    ),
    ListShell: ({
      toolbar,
      notice,
      list,
      detailPanel,
    }: {
      toolbar?: { title: string; subtitle?: string; actions?: React.ReactNode };
      notice?: React.ReactNode;
      list: React.ReactNode;
      detailPanel?: React.ReactNode;
    }) => (
      <div data-shell="list">
        {toolbar && (
          <header data-testid="list-shell-toolbar">
            <h1>{toolbar.title}</h1>
            {toolbar.subtitle && <p>{toolbar.subtitle}</p>}
            <div>{toolbar.actions}</div>
          </header>
        )}
        <main>{notice}{list}</main>
        <aside data-testid="list-shell-detail-slot">{detailPanel}</aside>
      </div>
    ),
    ObjectRow: ({
      id,
      title,
      badges,
      meta,
      selected,
      onClick,
    }: {
      id?: string;
      title: React.ReactNode;
      badges?: React.ReactNode;
      meta?: React.ReactNode;
      selected?: boolean;
      onClick?: React.MouseEventHandler<HTMLButtonElement>;
    }) => (
      <button
        type="button"
        data-testid={`cluster-row-${id}`}
        data-selected={selected ? 'true' : 'false'}
        onClick={onClick}
      >
        <span>{id}</span>
        <span>{title}</span>
        <span>{badges}</span>
        <span>{meta}</span>
      </button>
    ),
    PanelSectionTitle: ({ children }: { children: React.ReactNode }) => <h3>{children}</h3>,
    PageShell: ({ children }: { children: React.ReactNode }) => (
      <div data-shell="page">{children}</div>
    ),
    Skeleton: (props: React.HTMLAttributes<HTMLDivElement>) => <div {...props} />,
    Textarea: (props: React.TextareaHTMLAttributes<HTMLTextAreaElement>) => <textarea {...props} />,
  };
});
vi.mock('../../../ui/index', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../ui/index')>();
  return {
    ...actual,
    ManagedSystemPill: ({ name }: { name: string }) => (
      <span data-testid="managed-system-pill">{name}</span>
    ),
    OutlineBadge: ({ children, ...props }: { children: React.ReactNode }) => (
      <span {...props}>{children}</span>
    ),
    ReporterStatusBadge: ({ status }: { status: string }) => (
      <span data-testid={`reporter-status-${status}`}>{status}</span>
    ),
    SeverityBadge: ({ severity }: { severity: string }) => <span>{severity}</span>,
  };
});

type ClusterFixture = {
  id: string;
  workspace_id: string;
  display_id: string;
  title: string;
  summary: string | null;
  severity?: string | null;
  confidence?: string | null;
  rationale?: string | null;
  owner_user_id?: string | null;
  confirmed_by?: string | null;
  confirmed_at?: string | null;
  status: string;
  primary_managed_system_id: string;
  created_by: string;
  created_at: string;
  updated_at: string;
  members: Array<{
    voc_id: string;
    display_id: string;
    title: string;
    severity?: string | null;
    reporter_facing_status?: string;
    added_by: string;
    added_at: string;
  }>;
  linked_findings: Array<{
    id: string;
    display_id: string;
    status: string;
  }>;
};

const clusters: ClusterFixture[] = [
  {
    id: '11111111-1111-1111-1111-111111111111',
    workspace_id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
    display_id: 'CLU-31',
    title: '반복 결제 문의',
    summary: '결제 관련 VOC가 반복됩니다.',
    status: 'draft' as string,
    primary_managed_system_id: '99999999-9999-9999-9999-999999999999',
    created_by: '22222222-2222-2222-2222-222222222222',
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-02T00:00:00.000Z',
    members: [
      {
        voc_id: '33333333-3333-3333-3333-333333333333',
        display_id: 'VOC-333',
        title: '결제 실패 문의',
        added_by: '22222222-2222-2222-2222-222222222222',
        added_at: '2026-01-03T00:00:00.000Z',
      },
    ],
    linked_findings: [] as Array<{
      id: string;
      display_id: string;
      status: string;
    }>,
  },
];

function firstCluster(): ClusterFixture {
  const [cluster] = clusters;
  if (!cluster) throw new Error('cluster fixture list is empty');
  return cluster;
}

function firstClusterMember(): ClusterFixture['members'][number] {
  const [member] = firstCluster().members;
  if (!member) throw new Error('cluster fixture has no member');
  return member;
}

function linkExistingFindingForm(): HTMLElement {
  const form = document.getElementById('link-existing-finding-form');
  if (!form) throw new Error('link-existing-finding-form is not rendered');
  return form;
}

vi.mock('../../../features/voc-cluster/hooks/useVocClusterList', () => ({
  useVocClusterList: () => ({
    data: listQueryState.status === 'success' ? { items: clusters } : undefined,
    isPending: listQueryState.status === 'pending',
    isError: false,
    isSuccess: listQueryState.status === 'success',
  }),
}));

vi.mock('../../../features/voc-cluster/hooks/useVocClusterDetail', () => ({
  useVocClusterDetail: () => ({
    shown: detailQueryState.status === 'success' ? clusters[0] : undefined,
    confirmed: detailQueryState.status === 'success' ? clusters[0] : undefined,
    isPending: detailQueryState.status === 'loading',
    isFetching: detailQueryState.status === 'loading',
    failed: false,
    error: null,
  }),
}));

vi.mock('../../../features/voc-cluster/hooks/useCreateVocCluster', () => ({
  useCreateVocCluster: () => ({
    mutate: vi.fn(),
    reset: vi.fn(),
    isPending: false,
  }),
}));

vi.mock('../../../features/voc-cluster/hooks/useAddClusterMember', () => ({
  useAddClusterMember: () => ({
    mutateAsync: addClusterMemberMutate,
    isPending: false,
  }),
}));

vi.mock('../../../features/voc-cluster/hooks/useCandidatePeers', () => ({
  useCandidatePeers: () => ({
    shown: candidateData,
    confirmed: candidateData,
    isPending: false,
    isFetching: false,
    failed: false,
    rereadFailed: false,
    hasNextPage: false,
    isFetchingNextPage: false,
    isFetchNextPageError: false,
    fetchNextPage: vi.fn(),
  }),
}));

vi.mock('../../../features/voc-cluster/hooks/useConfirmCluster', () => ({
  useConfirmCluster: () => ({ mutate: vi.fn(), isPending: false }),
}));

vi.mock('../../../features/voc-cluster/hooks/useCreateFindingFromCluster', () => ({
  useCreateFindingFromCluster: () => ({
    mutate: vi.fn(),
    reset: vi.fn(),
    isPending: false,
  }),
}));

vi.mock('../../../features/voc-cluster/hooks/useLinkExistingFindingToVocCluster', () => ({
  useLinkExistingFindingToVocCluster: () => ({
    mutate: linkFindingMutate,
    reset: vi.fn(),
    isPending: false,
  }),
}));

vi.mock('../../../features/findings/hooks/useFindingsList', () => ({
  useFindingsList: () => ({
    data: {
      items: [
        {
          id: '55555555-5555-5555-5555-555555555555',
          display_id: 'FIN-555',
          title: '기존 결제 Finding',
        },
      ],
    },
    isSuccess: true,
    isLoading: false,
    isError: false,
  }),
}));

vi.mock('../../../features/voc-cluster/hooks/useRemoveClusterMember', () => ({
  useRemoveClusterMember: () => ({
    mutate: removeMemberMutate,
    isPending: false,
    variables: undefined,
  }),
}));

vi.mock('../../../features/voc-cluster/hooks/useRequestTaskFromCluster', () => ({
  useRequestTaskFromCluster: () => ({
    mutate: requestTaskMutate,
    reset: vi.fn(),
    isPending: false,
  }),
}));

vi.mock('../../../features/cross-system/request-task/TaskRequestDraftCard', () => ({
  TaskRequestDraftCard: ({
    sourceKind,
    sourceDisplayId,
    evidenceSummaryDefault,
    onSubmit,
  }: {
    sourceKind: string;
    sourceDisplayId: string;
    evidenceSummaryDefault: string;
    onSubmit: (values: { evidence_summary: string; requested_outcome: string }) => void;
  }) => {
    let requestedOutcome = '';
    return (
      <section aria-label="Task Request 초안" data-testid="request-task-draft">
        <p>
          출처 {sourceDisplayId} · {sourceKind}
        </p>
        <textarea
          data-testid="request-task-requested-outcome-input"
          onChange={(event) => {
            requestedOutcome = event.currentTarget.value;
          }}
        />
        <button
          type="button"
          data-testid="request-task-submit"
          onClick={() =>
            onSubmit({
              evidence_summary: evidenceSummaryDefault,
              requested_outcome: requestedOutcome,
            })
          }
        >
          요청 등록
        </button>
      </section>
    );
  },
}));

vi.mock('../../../lib/api/me', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../lib/api/me')>()),
  useMeBridge: () => ({ data: { actor: currentRole }, confirmed: { actor: currentRole } }),
}));

vi.mock('../../../lib/api/registry-reads', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../lib/api/registry-reads')>()),
  fetchManagedSystems: vi.fn(),
}));

vi.mock('../../../lib/api/useIdempotencyKey', () => ({
  useIdempotencyKey: () => ({ key: 'idem-key', markConsumed: vi.fn() }),
}));

// The screens reach navigation, links and notices through the host seam; this seam records them (the router mock
// above has no useRouter/useRouterState for tanstackHost).
const testHost: HostSeam = {
  canLink: () => true,
  Link: ({ to, children, ...rest }) => (
    <a href={to} {...(rest as object)}>
      {children}
    </a>
  ),
  notifyError: hostNotifyError,
  notifySuccess: hostNotifySuccess,
  useNavigate: () => hostNavigateMock,
  useSearch: () => urlSearch as Record<string, string>,
  useTitle: () => {},
  notify: () => 'notice',
  dismiss: () => {},
  useHere: () => '/voc-clusters',
};

vi.mock('react-hook-form', () => ({
  useForm: () => ({
    register: vi.fn(),
    handleSubmit: (fn: unknown) => fn,
    reset: vi.fn(),
    setValue: vi.fn(),
    watch: (names: string[]) => names.map(() => ''),
    formState: { errors: {} },
  }),
}));

vi.mock('@hookform/resolvers/zod', () => ({ zodResolver: vi.fn() }));

describe('VOC cluster route shells', () => {
  beforeAll(() => registerDefaultHost(testHost));

  beforeEach(() => {
    navigateMock.mockClear();
    hostNavigateMock.mockClear();
    addClusterMemberMutate.mockClear();
    removeMemberMutate.mockClear();
    linkFindingMutate.mockClear();
    listQueryState.status = 'success';
    detailQueryState.status = 'success';
    currentRole.role_level = 'admin';
    routeParams = { clusterId: '11111111-1111-1111-1111-111111111111' };
    for (const key of Object.keys(urlSearch)) delete urlSearch[key];
    clusters.splice(1);
    firstCluster().status = 'draft';
    firstCluster().linked_findings = [];
    firstCluster().summary = '결제 관련 VOC가 반복됩니다.';
    // eslint-disable-next-line no-restricted-syntax -- the fixture must lack the optional field entirely, not hold undefined
    delete firstCluster().severity;
    // eslint-disable-next-line no-restricted-syntax -- the fixture must lack the optional field entirely, not hold undefined
    delete firstCluster().confidence;
    // eslint-disable-next-line no-restricted-syntax -- the fixture must lack the optional field entirely, not hold undefined
    delete firstCluster().rationale;
    // eslint-disable-next-line no-restricted-syntax -- the fixture must lack the optional field entirely, not hold undefined
    delete firstCluster().owner_user_id;
    // eslint-disable-next-line no-restricted-syntax -- the fixture must lack the optional field entirely, not hold undefined
    delete firstCluster().confirmed_by;
    // eslint-disable-next-line no-restricted-syntax -- the fixture must lack the optional field entirely, not hold undefined
    delete firstCluster().confirmed_at;
    firstCluster().members = [
      {
        voc_id: '33333333-3333-3333-3333-333333333333',
        display_id: 'VOC-333',
        title: '결제 실패 문의',
        added_by: '22222222-2222-2222-2222-222222222222',
        added_at: '2026-01-03T00:00:00.000Z',
      },
    ];
  });

  it('renders the cluster index as a ListShell with the selected cluster detail panel', async () => {
    // Selection is URL state (?selected=:clusterId) — a deep-linked id renders
    // the detail panel directly from the loaded list.
    const { VocClusterListPage } = await import('../index');
    urlSearch.selected = '11111111-1111-1111-1111-111111111111';

    render(<VocClusterListPage />);

    expect(screen.getAllByText('반복 결제 문의').length).toBeGreaterThan(0);
    expect(screen.getByTestId('list-shell-toolbar')).toHaveTextContent('반복 VOC');
    expect(screen.getByTestId('list-shell-toolbar')).toHaveTextContent(
      'VOC를 유사 주제로 묶어 Finding으로 승격합니다.',
    );
    expect(screen.getByTestId('cluster-detail-panel')).toBeInTheDocument();
    expect(screen.getByTestId('list-shell-detail-slot')).toContainElement(
      screen.getByTestId('cluster-detail-panel'),
    );
    expect(document.querySelector('[data-shell="page"]')).not.toBeInTheDocument();
  });

  it('pushes a cluster row selection into the URL search from the list route', async () => {
    const { VocClusterListPage } = await import('../index');

    render(<VocClusterListPage />);

    expect(screen.getByTestId('cluster-row-CLU-31')).toBeInTheDocument();
    // The first-load default selection (replace navigate) already fired on
    // mount; only the row click's push is asserted below.
    hostNavigateMock.mockClear();

    fireEvent.click(screen.getByTestId('cluster-row-CLU-31'));

    expect(hostNavigateMock).toHaveBeenCalledTimes(1);
    expect(hostNavigateMock).toHaveBeenCalledWith(
      '/voc-clusters?selected=11111111-1111-1111-1111-111111111111',
    );
  });

  it('renders the detail route inside the same ListShell toolbar and detail framing', async () => {
    const { VocClusterDetailPage } = await import('../$clusterId');

    render(<VocClusterDetailPage />);

    expect(document.querySelector('[data-shell="list"]')).toBeInTheDocument();
    expect(screen.getByTestId('list-shell-toolbar')).toHaveTextContent('반복 VOC');
    expect(screen.getByTestId('list-shell-toolbar')).toHaveTextContent(
      'VOC를 유사 주제로 묶어 Finding으로 승격합니다.',
    );
    expect(screen.getByTestId('cluster-detail-panel')).toBeInTheDocument();
    expect(document.querySelector('[data-shell="page"]')).not.toBeInTheDocument();
    expect(document.querySelector('a[href="/voc-clusters"]')).not.toBeInTheDocument();
  });

  it('uses managed-system and VOC display labels instead of raw UUIDs in cluster detail', async () => {
    const { VocClusterDetailPanel } = await import(
      '../../../features/voc-cluster/components/detail/VocClusterDetailPanel'
    );

    render(
      <VocClusterDetailPanel clusterId="11111111-1111-1111-1111-111111111111" onClose={vi.fn()} />,
    );

    expect(await screen.findByTestId('managed-system-pill')).toHaveTextContent('Billing Ops');
    expect(screen.queryByText('99999999-9999-9999-9999-999999999999')).not.toBeInTheDocument();
    expect(screen.getByText(/VOC-333/)).toBeInTheDocument();
    expect(screen.getByText('결제 실패 문의')).toBeInTheDocument();
    expect(screen.queryByText(/VOC 33333333/)).not.toBeInTheDocument();
    expect(screen.getAllByText('CLU-31').length).toBeGreaterThan(0);
  });

  it('keeps hook order stable when detail data changes from loading to loaded', async () => {
    detailQueryState.status = 'loading';
    const { VocClusterDetailPanel } = await import(
      '../../../features/voc-cluster/components/detail/VocClusterDetailPanel'
    );
    const { rerender } = render(
      <VocClusterDetailPanel clusterId={firstCluster().id} onClose={vi.fn()} />,
    );

    expect(screen.getByTestId('cluster-detail-skeleton')).toBeInTheDocument();

    detailQueryState.status = 'success';
    expect(() =>
      rerender(<VocClusterDetailPanel clusterId={firstCluster().id} onClose={vi.fn()} />),
    ).not.toThrow();

    expect(screen.getByTestId('cluster-detail-title')).toHaveTextContent('반복 결제 문의');
  });

  it('filters list rows by All, Confirmed, and No finding without a backend filter', async () => {
    const baseCluster = firstCluster();
    clusters.push(
      {
        ...baseCluster,
        id: '55555555-5555-5555-5555-555555555555',
        display_id: 'CLU-32',
        title: '확정된 연결 없음',
        status: 'confirmed',
        linked_findings: [],
      },
      {
        ...baseCluster,
        id: '66666666-6666-6666-6666-666666666666',
        display_id: 'CLU-33',
        title: '연결된 Finding 있음',
        status: 'draft',
        linked_findings: [
          {
            id: '77777777-7777-7777-7777-777777777777',
            display_id: 'FIN-777',
            status: 'active',
          },
        ],
      },
    );
    const { VocClusterListShell } = await import(
      '../../../features/voc-cluster/components/detail/VocClusterListShell'
    );

    render(<VocClusterListShell selectedId={null} onSelect={vi.fn()} onCloseDetail={vi.fn()} />);

    expect(screen.getByText('반복 결제 문의')).toBeInTheDocument();
    expect(screen.getByText('확정된 연결 없음')).toBeInTheDocument();
    expect(screen.getByText('연결된 Finding 있음')).toBeInTheDocument();

    // Radix tab triggers select on mousedown (#673 shared ListTabs).
    fireEvent.mouseDown(screen.getByTestId('cluster-tab-confirmed'));
    expect(screen.getByText('확정된 연결 없음')).toBeInTheDocument();
    expect(screen.queryByText('반복 결제 문의')).not.toBeInTheDocument();
    expect(screen.queryByText('연결된 Finding 있음')).not.toBeInTheDocument();

    // Radix tab triggers select on mousedown (#673 shared ListTabs).
    fireEvent.mouseDown(screen.getByTestId('cluster-tab-no-finding'));
    expect(screen.getByText('반복 결제 문의')).toBeInTheDocument();
    expect(screen.getByText('확정된 연결 없음')).toBeInTheDocument();
    expect(screen.queryByText('연결된 Finding 있음')).not.toBeInTheDocument();

    // Radix tab triggers select on mousedown (#673 shared ListTabs).
    fireEvent.mouseDown(screen.getByTestId('cluster-tab-all'));
    expect(screen.getByText('반복 결제 문의')).toBeInTheDocument();
    expect(screen.getByText('확정된 연결 없음')).toBeInTheDocument();
    expect(screen.getByText('연결된 Finding 있음')).toBeInTheDocument();
  });

  it('clears an inline detail selection when its tab excludes the selected cluster without navigation', async () => {
    const baseCluster = firstCluster();
    clusters.push({
      ...baseCluster,
      id: '55555555-5555-5555-5555-555555555555',
      display_id: 'CLU-32',
      title: '확정된 연결 없음',
      status: 'confirmed',
    });
    const onSelect = vi.fn();
    const onCloseDetail = vi.fn();
    const { VocClusterListShell } = await import(
      '../../../features/voc-cluster/components/detail/VocClusterListShell'
    );

    render(
      <VocClusterListShell
        selectedId={baseCluster.id}
        onSelect={onSelect}
        onCloseDetail={onCloseDetail}
      />,
    );

    expect(screen.getByTestId('cluster-detail-panel')).toBeInTheDocument();

    fireEvent.mouseDown(screen.getByTestId('cluster-tab-confirmed'));

    expect(screen.queryByTestId('cluster-detail-panel')).not.toBeInTheDocument();
    expect(onCloseDetail).toHaveBeenCalledTimes(1);
    expect(onSelect).not.toHaveBeenCalled();
    expect(navigateMock).not.toHaveBeenCalled();
  });

  it('keeps a deeplinked detail selection open while the list query is pending', async () => {
    const selectedId = firstCluster().id;
    const onCloseDetail = vi.fn();
    const { VocClusterListShell } = await import(
      '../../../features/voc-cluster/components/detail/VocClusterListShell'
    );
    listQueryState.status = 'pending';

    const { rerender } = render(
      <VocClusterListShell
        selectedId={selectedId}
        onSelect={vi.fn()}
        onCloseDetail={onCloseDetail}
      />,
    );

    expect(screen.queryByTestId('cluster-detail-panel')).not.toBeInTheDocument();
    expect(onCloseDetail).not.toHaveBeenCalled();

    listQueryState.status = 'success';
    rerender(
      <VocClusterListShell
        selectedId={selectedId}
        onSelect={vi.fn()}
        onCloseDetail={onCloseDetail}
      />,
    );

    expect(screen.getByTestId('cluster-detail-panel')).toBeInTheDocument();
    expect(onCloseDetail).not.toHaveBeenCalled();
  });

  it('renders every linked Finding in Execution and exposes its finding route', async () => {
    firstCluster().linked_findings = [
      {
        id: '77777777-7777-7777-7777-777777777777',
        display_id: 'FIN-777',
        status: 'active',
      },
      {
        id: '88888888-8888-8888-8888-888888888888',
        display_id: 'FIN-888',
        status: 'draft',
      },
    ];
    const { VocClusterDetailPanel } = await import(
      '../../../features/voc-cluster/components/detail/VocClusterDetailPanel'
    );

    render(
      <VocClusterDetailPanel clusterId="11111111-1111-1111-1111-111111111111" onClose={vi.fn()} />,
    );

    expect(screen.getByTestId('cluster-linked-findings-list')).toBeInTheDocument();
    expect(screen.getByText('FIN-777')).toBeInTheDocument();
    expect(screen.getByText('진행 중')).toBeInTheDocument();
    expect(screen.getByText('FIN-888')).toBeInTheDocument();
    expect(screen.getByTestId('finding-status-badge-draft')).toHaveTextContent('초안');
    expect(screen.getAllByRole('link', { name: 'Finding 열기' })[0]).toHaveAttribute(
      'href',
      '/findings/77777777-7777-7777-7777-777777777777',
    );
    expect(screen.queryByTestId('cluster-execution-empty')).not.toBeInTheDocument();
  });

  it.each(findingStatusSchema.options)(
    'renders a display label for linked Finding status %s',
    async (status) => {
      firstCluster().linked_findings = [
        {
          id: '77777777-7777-7777-7777-777777777777',
          display_id: 'FIN-777',
          status,
        },
      ];
      const { VocClusterDetailPanel } = await import(
        '../../../features/voc-cluster/components/detail/VocClusterDetailPanel'
      );

      render(
        <VocClusterDetailPanel
          clusterId="11111111-1111-1111-1111-111111111111"
          onClose={vi.fn()}
        />,
      );

      const badge = screen.getByTestId(`finding-status-badge-${status}`);
      expect(badge).toHaveTextContent(FINDING_STATUS_LABELS[status]);
      expect(badge).not.toHaveTextContent(status);
      // rq17 Q66: the same lifecycle badge (tone dot) as the cluster status above it.
      expect(badge.querySelector(':scope > [data-token] > [aria-hidden="true"]')).not.toBeNull();
    },
  );

  it('shows Execution create and link CTAs when no Finding is linked', async () => {
    const { VocClusterDetailPanel } = await import(
      '../../../features/voc-cluster/components/detail/VocClusterDetailPanel'
    );

    render(
      <VocClusterDetailPanel clusterId="11111111-1111-1111-1111-111111111111" onClose={vi.fn()} />,
    );

    expect(screen.getByTestId('cluster-execution-empty')).toBeInTheDocument();
    expect(screen.getByTestId('cluster-execution-create-finding')).toBeInTheDocument();
    expect(screen.getByTestId('cluster-link-existing-finding-button')).toBeEnabled();
    expect(screen.queryByTestId('cluster-linked-findings-list')).not.toBeInTheDocument();
  });

  it('opens an inline Task Request draft and submits the two request fields', async () => {
    requestTaskMutate.mockClear();
    const { VocClusterDetailPanel } = await import(
      '../../../features/voc-cluster/components/detail/VocClusterDetailPanel'
    );

    render(
      <VocClusterDetailPanel clusterId="11111111-1111-1111-1111-111111111111" onClose={vi.fn()} />,
    );

    fireEvent.click(screen.getByTestId('cluster-request-task-button'));
    const draft = screen.getByTestId('request-task-draft');
    expect(draft).toHaveTextContent('출처 CLU-31 · 반복 VOC');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    fireEvent.change(screen.getByTestId('request-task-requested-outcome-input'), {
      target: { value: 'Reduce repeated payment failures' },
    });
    fireEvent.click(screen.getByTestId('request-task-submit'));

    expect(requestTaskMutate).toHaveBeenCalledWith(
      {
        cluster: { value: firstCluster().id },
        body: {
          evidence_summary: '결제 관련 VOC가 반복됩니다.',
          requested_outcome: 'Reduce repeated payment failures',
        },
      },
      expect.objectContaining({ onSuccess: expect.any(Function) }),
    );
  });

  it('disables the link-existing-Finding CTA for non-mutating roles', async () => {
    currentRole.role_level = 'user';
    const { VocClusterDetailPanel } = await import(
      '../../../features/voc-cluster/components/detail/VocClusterDetailPanel'
    );

    render(
      <VocClusterDetailPanel clusterId="11111111-1111-1111-1111-111111111111" onClose={vi.fn()} />,
    );

    expect(screen.getByTestId('cluster-link-existing-finding-button')).toBeDisabled();
  });

  it('truncates members to 4 by default and expands the rest with the 더보기 button to remove them', async () => {
    firstCluster().severity = 'high';
    firstCluster().confidence = 'medium';
    firstCluster().rationale = '같은 결제 실패 패턴입니다.';
    firstCluster().owner_user_id = 'owner-1';
    firstCluster().confirmed_by = 'confirmer-1';
    firstCluster().confirmed_at = '2026-01-03T00:00:00.000Z';
    firstCluster().members = Array.from({ length: 5 }, (_, index) => ({
      ...firstClusterMember(),
      voc_id: `33333333-3333-3333-3333-33333333333${index}`,
      reporter_facing_status: 'reviewing',
    }));
    const { VocClusterDetailPanel } = await import(
      '../../../features/voc-cluster/components/detail/VocClusterDetailPanel'
    );
    const { container } = render(
      <VocClusterDetailPanel clusterId={firstCluster().id} onClose={vi.fn()} />,
    );
    for (const anchor of ['overview', 'why', 'execution', 'members', 'properties'])
      expect(container.querySelector(`[data-anchor="${anchor}"]`)).toBeInTheDocument();
    expect(screen.getByTestId('cluster-detail-rationale')).toHaveTextContent(
      '같은 결제 실패 패턴입니다.',
    );
    expect(screen.getByTestId('cluster-detail-severity')).toHaveTextContent('높음');
    expect(screen.getByTestId('cluster-detail-owner')).toHaveTextContent('이름 확인 불가');
    expect(screen.getByTestId('cluster-detail-owner')).not.toHaveTextContent('owner-1');
    expect(screen.getAllByTestId('reporter-status-reviewing')).toHaveLength(4);
    expect(
      screen.queryByTestId('cluster-member-row-33333333-3333-3333-3333-333333333334'),
    ).not.toBeInTheDocument();

    const more = screen.getByTestId('cluster-members-more');
    expect(more).toHaveTextContent('+1 더보기');
    expect(more).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(more);

    expect(screen.getAllByTestId('reporter-status-reviewing')).toHaveLength(5);
    expect(
      screen.getByTestId('cluster-member-row-33333333-3333-3333-3333-333333333334'),
    ).toBeInTheDocument();
    fireEvent.click(
      screen.getByTestId('cluster-member-remove-33333333-3333-3333-3333-333333333334'),
    );
    expect(removeMemberMutate).toHaveBeenCalledWith(
      { cluster: { value: firstCluster().id }, vocId: { value: '33333333-3333-3333-3333-333333333334' } },
      expect.any(Object),
    );

    expect(screen.getByTestId('cluster-members-more')).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByTestId('cluster-members-more')).toHaveTextContent('접기');
    fireEvent.click(screen.getByTestId('cluster-members-more'));
    expect(screen.getAllByTestId('reporter-status-reviewing')).toHaveLength(4);
  });

  it('renders graceful empty values for nullable cluster fields', async () => {
    firstCluster().summary = null;
    firstCluster().severity = null;
    firstCluster().confidence = null;
    firstCluster().rationale = null;
    firstCluster().owner_user_id = null;
    firstCluster().confirmed_by = null;
    firstCluster().confirmed_at = null;
    const { VocClusterDetailPanel } = await import(
      '../../../features/voc-cluster/components/detail/VocClusterDetailPanel'
    );
    render(<VocClusterDetailPanel clusterId={firstCluster().id} onClose={vi.fn()} />);
    expect(screen.getByTestId('cluster-detail-summary-empty')).toHaveTextContent(
      '요약이 없습니다.',
    );
    expect(screen.getByTestId('cluster-detail-rationale-empty')).toHaveTextContent(
      '그룹화 이유가 없습니다.',
    );
    expect(screen.getByTestId('cluster-detail-severity')).toHaveTextContent('미지정');
    expect(screen.getByTestId('cluster-detail-owner')).toHaveTextContent('담당자 없음');
    expect(screen.getByTestId('cluster-detail-confirmed-by')).toHaveTextContent('대기 중');
  });

  it('submits a selected existing Finding and closes the picker on success', async () => {
    const { VocClusterDetailPanel } = await import(
      '../../../features/voc-cluster/components/detail/VocClusterDetailPanel'
    );
    linkFindingMutate.mockImplementation(
      (_variables: unknown, callbacks: { onSuccess: () => void }) => callbacks.onSuccess(),
    );
    render(<VocClusterDetailPanel clusterId={firstCluster().id} onClose={vi.fn()} />);
    fireEvent.click(screen.getByTestId('cluster-link-existing-finding-button'));
    fireEvent.click(screen.getByTestId('link-existing-finding-picker'));
    fireEvent.click(await screen.findByRole('option', { name: 'FIN-555 · 기존 결제 Finding' }));
    fireEvent.submit(linkExistingFindingForm());
    expect(linkFindingMutate).toHaveBeenCalledWith(
      {
        cluster: { value: firstCluster().id },
        findingId: '55555555-5555-5555-5555-555555555555',
      },
      expect.any(Object),
    );
    expect(screen.queryByTestId('link-existing-finding-modal')).not.toBeInTheDocument();
  });

  it('allows the Finding picker to return to its original empty option', async () => {
    const { VocClusterDetailPanel } = await import(
      '../../../features/voc-cluster/components/detail/VocClusterDetailPanel'
    );
    const cluster = clusters[0];
    if (!cluster) throw new Error('Expected the cluster fixture to exist.');
    render(<VocClusterDetailPanel clusterId={cluster.id} onClose={vi.fn()} />);
    fireEvent.click(screen.getByTestId('cluster-link-existing-finding-button'));
    const picker = screen.getByTestId('link-existing-finding-picker');

    expect(picker).toHaveTextContent('연결할 Finding을 선택하세요.');
    fireEvent.click(picker);
    fireEvent.click(await screen.findByRole('option', { name: 'FIN-555 · 기존 결제 Finding' }));
    fireEvent.click(picker);
    fireEvent.click(await screen.findByRole('option', { name: '연결할 Finding을 선택하세요.' }));

    expect(picker).toHaveTextContent('연결할 Finding을 선택하세요.');
    expect(screen.getByTestId('link-existing-finding-submit')).toBeDisabled();
    expect(linkFindingMutate).not.toHaveBeenCalled();
  });

  it.each([
    [403, 'permission.scope_required', '해당 시스템에 대한 권한이 없습니다.'],
    [404, 'not_found.record', '존재하지 않거나 접근할 수 없는 항목입니다.'],
  ] as const)(
    'surfaces the $1 / $2 non-disclosing link error',
    async (status, code, expectedMessage) => {
      const { VocClusterDetailPanel } = await import(
        '../../../features/voc-cluster/components/detail/VocClusterDetailPanel'
      );
      const error = new ApiError(status, { code, message: 'backend detail' });
      expect(error.status).toBe(status);
      expect(error.envelope.code).toBe(code);
      linkFindingMutate.mockImplementation(
        (_variables: unknown, callbacks: { onError: (error: unknown) => void }) =>
          callbacks.onError(error),
      );
      render(<VocClusterDetailPanel clusterId={firstCluster().id} onClose={vi.fn()} />);
      fireEvent.click(screen.getByTestId('cluster-link-existing-finding-button'));
      fireEvent.click(screen.getByTestId('link-existing-finding-picker'));
      fireEvent.click(await screen.findByRole('option', { name: 'FIN-555 · 기존 결제 Finding' }));
      fireEvent.submit(linkExistingFindingForm());
      expect(linkFindingMutate).toHaveBeenCalledWith(
        {
          cluster: { value: firstCluster().id },
          findingId: '55555555-5555-5555-5555-555555555555',
        },
        expect.any(Object),
      );
      expect(screen.getByTestId('link-existing-finding-error')).toHaveTextContent(expectedMessage);
    },
  );

  it('AC-E10a keeps current members out of the picker and in the 반복 VOC detail', async () => {
    const { VocClusterDetailPanel } = await import(
      '../../../features/voc-cluster/components/detail/VocClusterDetailPanel'
    );

    render(
      <VocClusterDetailPanel clusterId="11111111-1111-1111-1111-111111111111" onClose={vi.fn()} />,
    );

    expect(screen.getByText('VOC-333')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('cluster-add-voc-button'));
    expect(
      screen.queryByTestId('add-voc-candidate-33333333-3333-3333-3333-333333333333'),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId('add-voc-modal')).not.toHaveTextContent('VOC-333');
    expect(screen.getAllByText(/VOC-333/).length).toBeGreaterThan(0);
  });

  it('AC-E10b adds a nonmember with its own 추가 action and keeps the dialog open', async () => {
    const { VocClusterDetailPanel } = await import(
      '../../../features/voc-cluster/components/detail/VocClusterDetailPanel'
    );

    render(
      <VocClusterDetailPanel clusterId="11111111-1111-1111-1111-111111111111" onClose={vi.fn()} />,
    );

    fireEvent.click(screen.getByTestId('cluster-add-voc-button'));

    const add = screen.getByRole('button', { name: 'VOC-444 추가' });
    expect(add).toBeEnabled();
    fireEvent.click(add);

    expect(addClusterMemberMutate).toHaveBeenCalledTimes(1);
    expect(addClusterMemberMutate).toHaveBeenCalledWith({
      cluster: { value: '11111111-1111-1111-1111-111111111111' },
      vocId: { value: '44444444-4444-4444-4444-444444444444' },
    });
    expect(await screen.findByRole('button', { name: 'VOC-444 추가됨' })).toBeDisabled();
    expect(screen.getByTestId('add-voc-modal')).toBeInTheDocument();
  });
});
