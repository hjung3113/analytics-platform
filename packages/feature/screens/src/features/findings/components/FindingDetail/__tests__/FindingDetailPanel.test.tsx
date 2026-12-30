import { ApiError } from '../../../../../lib/api/types';
import * as api from '../../../../../lib/api';
import { TASK_REQUEST_STATUS_LABELS } from '../../../../../lib/copy/enum-labels';
import { FindingDetailPanel } from '../../../../../test/host-adapters/features/findings/components/FindingDetail/FindingDetailPanel';
import { type FindingDto, listEntityLinksQuerySchema } from '@ap/feature-shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FullFindingDetail } from '../FullFindingDetail';

const apiClientMock = vi.hoisted(() => vi.fn());
const fetchTaskRequestsMock = vi.hoisted(() => vi.fn(async () => ({ items: [] })));
const readActorsError = vi.hoisted(() => vi.fn<() => Error | undefined>());
const workspaceActors = vi.hoisted(() => ({
  actors: [] as Array<{ id: string; display_name: string }>,
  isPending: false,
}));
const findingSourceType = vi.hoisted(() => ({
  value: 'manual' as 'voc' | 'voc_cluster' | 'survey' | 'survey_response' | 'manual',
}));
const findingLinkedTask = vi.hoisted(() => ({
  id: '20000000-0000-0000-0000-000000000002' as string | null,
}));
const navigate = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('sonner', () => ({ toast }));
const ORIGINAL_FETCH = globalThis.fetch;

vi.mock('@tanstack/react-router', () => ({
  Link: ({
    children,
    to,
    search,
    className,
  }: {
    children: React.ReactNode;
    to: string;
    search?: Record<string, string>;
    className?: string;
  }) => (
    <a
      href={`${to}${search ? `?${new URLSearchParams(search).toString()}` : ''}`}
      className={className}
    >
      {children}
    </a>
  ),
  useRouter: () => ({ navigate }),
  useNavigate: () => navigate,
}));

let permissionState = 'approved';
vi.mock('../../../../../lib/cross-system/usePermissionCheck', () => ({
  usePermissionCheck: () => ({ data: { state: permissionState } }),
}));
vi.mock('../../../../../lib/cross-system/usePermissionCheckBridge', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../../lib/cross-system/usePermissionCheckBridge')>()),
  usePermissionCheckBridge: () => ({ data: { state: permissionState } }),
}));

vi.mock('../../../hooks/useEvidenceHighlights', () => ({
  useEvidenceHighlights: () => ({ data: [], isLoading: false, isError: false }),
}));

vi.mock('../../../hooks/useFindingDetail', () => ({
  useFindingDetail: (findingId: string) => ({
    data: {
      id: findingId,
      workspace_id: '90000000-0000-0000-0000-000000000009',
      display_id: findingId.endsWith('2') ? 'FIN-180' : 'FIN-179',
      primary_managed_system_id: '30000000-0000-0000-0000-000000000003',
      title: '리포트 속도 저하',
      summary: '쿼리 플랜 개선 필요',
      source_type: findingSourceType.value,
      source_id: null,
      owner_actor_id: null,
      owner_team_id: null,
      evidence_count: 0,
      severity: 'high',
      confidence: 'medium',
      status: 'active',
      analytics_area_id: null,
      linked_task_id: findingLinkedTask.id,
      linked_milestone_id: null,
      created_by: '40000000-0000-0000-0000-000000000004',
      created_at: '2026-07-10T00:00:00.000Z',
      updated_at: '2026-07-10T00:00:00.000Z',
      source: null,
    },
    isLoading: false,
    isSuccess: true,
    isError: false,
    error: null,
  }),
}));

vi.mock('../../../hooks/useFindingStatusMutation', () => ({
  useFindingStatusMutation: () => ({ mutate: vi.fn(), isPending: false }),
}));

vi.mock('../../../../../lib/cross-system/useVocDetail', () => ({
  useVocDetail: () => ({ data: null }),
}));

const useVocClusterDetailMock = vi.hoisted(() => vi.fn());

vi.mock('../../../../voc-cluster/hooks/useVocClusterDetail', () => ({
  useVocClusterDetail: useVocClusterDetailMock,
}));

vi.mock('../../../../../lib/cross-system/useWorkspaceActors', () => ({
  useWorkspaceActors: () => ({ ...workspaceActors, error: readActorsError() }),
}));

vi.mock('../../../../../lib/api/registry-reads', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../../lib/api/registry-reads')>()),
  fetchAnalyticsAreas: vi.fn(async () => ({ items: [] })),
  fetchManagedSystems: vi.fn(async () => ({
    items: [{ id: '30000000-0000-0000-0000-000000000003', name: 'Billing Ops' }],
  })),
}));

let roleLevel = 'admin';
vi.mock('../../../../../lib/auth/useMe', () => ({
  useMe: () => ({ data: { actor: { role_level: roleLevel } } }),
}));
vi.mock('../../../../../lib/api/me', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../../lib/api/me')>()),
  useMeBridge: () => ({ data: { actor: { role_level: roleLevel } }, confirmed: { actor: { role_level: roleLevel } } }),
}));

vi.mock('../../../../../lib/api', () => ({
  apiClient: apiClientMock,
  errorMapper: () => ({ message: 'mapped error' }),
  fetchTaskRequests: fetchTaskRequestsMock,
  getTask: vi.fn(async () => ({
    id: '20000000-0000-0000-0000-000000000002',
    display_id: 'TASK-901',
    title: '매출 리포트 쿼리 플랜 개선',
  })),
  linkTaskToFinding: vi.fn(),
  listTasks: vi.fn(async () => ({ items: [] })),
  useIdempotencyKey: () => ({ key: 'idem-key', markConsumed: vi.fn() }),
}));
vi.mock('../../../../../lib/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../../lib/api/client')>()),
  apiClient: apiClientMock,
}));
vi.mock('../../../../../lib/api/tasks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../../lib/api/tasks')>()),
  getTask: (...args: Parameters<typeof api.getTask>) => api.getTask(...args),
  listTasks: (...args: Parameters<typeof api.listTasks>) => api.listTasks(...args),
  linkTaskToFinding: (...args: Parameters<typeof api.linkTaskToFinding>) =>
    api.linkTaskToFinding(...args),
}));
vi.mock('../../../../../lib/api/errorMapper', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../../lib/api/errorMapper')>()),
  errorMapper: () => ({ message: 'mapped error' }),
}));
vi.mock('../../../../../lib/api/useIdempotencyKey', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../../lib/api/useIdempotencyKey')>()),
  useIdempotencyKey: () => ({ key: 'idem-key', markConsumed: vi.fn() }),
}));
vi.mock('../../../../../lib/api/task-requests', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../../lib/api/task-requests')>()),
  fetchTaskRequests: fetchTaskRequestsMock,
}));

function renderWithClient(ui: React.ReactElement) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>);
}

const mediumFinding: FindingDto = {
  id: '10000000-0000-0000-0000-000000000001',
  workspace_id: '90000000-0000-0000-0000-000000000009',
  display_id: 'FIN-179',
  primary_managed_system_id: '30000000-0000-0000-0000-000000000003',
  title: '리포트 속도 저하',
  summary: '쿼리 플랜 개선 필요',
  source_type: 'manual',
  source_id: null,
  owner_actor_id: null,
  owner_team_id: null,
  evidence_count: 0,
  severity: 'medium',
  confidence: 'medium',
  status: 'active',
  analytics_area_id: null,
  linked_task_id: null,
  linked_milestone_id: null,
  created_by: '40000000-0000-0000-0000-000000000004',
  created_at: '2026-07-10T00:00:00.000Z',
  updated_at: '2026-07-10T00:00:00.000Z',
  source: null,
};

function getCreatorRow(): HTMLElement {
  const row = screen.getByText('생성자', { selector: 'dt' }).parentElement;
  if (!row) throw new Error('Finding creator row is missing');
  return row;
}

describe('FindingDetailPanel', () => {
  it.each([
    {
      owner_actor_id: '40000000-0000-0000-0000-000000000004',
      owner_team_id: null,
      label: '분석가',
    },
    {
      owner_actor_id: null,
      owner_team_id: '50000000-0000-0000-0000-000000000005',
      label: '팀 · 50000000',
    },
    { owner_actor_id: null, owner_team_id: null, label: '미배정' },
  ])('shows persisted responsibility separately from the creator: $label', async (assignment) => {
    renderWithClient(<FullFindingDetail finding={{ ...mediumFinding, ...assignment }} />);
    const row = screen.getByTestId('finding-owner-field');
    await waitFor(() => expect(within(row).getByText(assignment.label)).toBeInTheDocument());
  });

  beforeEach(() => {
    useVocClusterDetailMock.mockReset();
    useVocClusterDetailMock.mockReturnValue({ data: undefined });
    findingSourceType.value = 'manual';
    findingLinkedTask.id = '20000000-0000-0000-0000-000000000002';
    workspaceActors.actors = [
      { id: '40000000-0000-0000-0000-000000000004', display_name: '분석가' },
    ];
    globalThis.fetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ items: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    ) as typeof globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = ORIGINAL_FETCH;
    workspaceActors.isPending = false;
    vi.restoreAllMocks();
  });

  it('renders medium Finding severity as "중간" in the detail panel', () => {
    renderWithClient(<FullFindingDetail finding={mediumFinding} />);

    const panel = screen.getByTestId('finding-detail-panel');
    expect(panel.querySelector('[data-token="--severity-medium"]')).toHaveTextContent('중간');
  });

  // #679 FIX2: an unresolvable creator is unknown, not absent — the fallback must
  // not imply the Finding has no creator.
  it('falls back to 이름 확인 불가 when the creator is missing from actorsById', () => {
    workspaceActors.actors = [];
    renderWithClient(<FullFindingDetail finding={mediumFinding} />);

    expect(screen.getByText('이름 확인 불가')).toBeInTheDocument();
  });

  it('shows the rate-limit wait when the Finding assignee lookup returns 429', () => {
    readActorsError.mockReturnValueOnce(new ApiError(429, {
      code: 'rate_limited.actor', message: 'slow down', detail: { retry_after_seconds: 7 },
    }));
    renderWithClient(<FullFindingDetail finding={{ ...mediumFinding, owner_actor_id: 'unresolved-actor' }} />);
    expect(screen.getByTestId('finding-owner-field')).toHaveTextContent('요청이 너무 많습니다. 7초 후 다시 시도해 주세요.');
  });

  it('shows the rate-limit wait in the Finding creator chip when the lookup returns 429', () => {
    readActorsError.mockReturnValueOnce(new ApiError(429, {
      code: 'rate_limited.actor', message: 'slow down', detail: { retry_after_seconds: 7 },
    }));
    const creatorId = '40000000-0000-0000-0000-000000000099';
    renderWithClient(<FullFindingDetail finding={{
      ...mediumFinding,
      owner_actor_id: mediumFinding.created_by,
      created_by: creatorId,
    }} />);

    const creatorRow = getCreatorRow();
    const retryMessage = '요청이 너무 많습니다. 7초 후 다시 시도해 주세요.';
    expect(within(creatorRow).getByText(retryMessage, { exact: true })).toBeVisible();
    expect(creatorRow.querySelector('[aria-hidden="true"].border-dashed')).toBeInTheDocument();
    expect(creatorRow).not.toHaveTextContent(creatorId.slice(0, 8));
    const owner = within(screen.getByTestId('finding-owner-field'));
    expect(owner.getByText('분석가', { exact: true })).toBeVisible();
    expect(owner.queryByText(retryMessage, { exact: true })).not.toBeInTheDocument();
  });

  it('keeps the resolved Finding creator name when the directory returns 429', () => {
    readActorsError.mockReturnValueOnce(new ApiError(429, {
      code: 'rate_limited.actor', message: 'slow down', detail: { retry_after_seconds: 7 },
    }));
    renderWithClient(<FullFindingDetail finding={mediumFinding} />);

    const creator = within(getCreatorRow());
    expect(creator.getByText('분석가', { exact: true })).toBeVisible();
    expect(creator.queryByText('요청이 너무 많습니다. 7초 후 다시 시도해 주세요.', { exact: true }))
      .not.toBeInTheDocument();
  });

  it.each([
    { state: 'pending', isPending: true, error: undefined, label: '…' },
    { state: 'an ordinary error', isPending: false, error: new Error('directory unavailable'), label: '이름 확인 불가' },
  ])(
    'keeps the unresolved Finding assignee and creator labels with $state',
    ({ isPending, error, label }) => {
      workspaceActors.actors = [];
      workspaceActors.isPending = isPending;
      readActorsError.mockReturnValueOnce(error);
      renderWithClient(<FullFindingDetail finding={{
        ...mediumFinding,
        owner_actor_id: mediumFinding.created_by,
      }} />);

      for (const row of [getCreatorRow(), screen.getByTestId('finding-owner-field')]) {
        expect(within(row).getByText(label, { exact: true })).toBeVisible();
        expect(row).not.toHaveTextContent(mediumFinding.created_by.slice(0, 8));
        expect(row).not.toHaveTextContent('directory unavailable');
      }
    },
  );

  it.each([
    ['voc', 'VOC'],
    ['voc_cluster', '반복 VOC'],
    ['survey', '설문'],
    ['survey_response', '설문 응답'],
    ['manual', '수동'],
  ] as const)('renders source type %s as %s without raw enum values', (sourceType, label) => {
    findingSourceType.value = sourceType;
    renderWithClient(<FindingDetailPanel findingId="10000000-0000-0000-0000-000000000001" />);

    expect(screen.getByText(label)).toBeInTheDocument();
    expect(screen.queryByText(sourceType, { exact: true })).not.toBeInTheDocument();
    expect(screen.getByText('중간')).toBeInTheDocument();
    expect(screen.queryByText('medium', { exact: true })).not.toBeInTheDocument();
  });

  it('renders the Finding title without duplicate horizontal padding', () => {
    const { container } = renderWithClient(
      <FindingDetailPanel findingId="10000000-0000-0000-0000-000000000001" />,
    );

    const header = container.querySelector('[data-kind="finding"]');
    expect(header).toBeInTheDocument();
    expect(within(header as HTMLElement).getByText('FIN-179')).toBeInTheDocument();
    const findingTitle = screen.getByRole('heading', { name: '리포트 속도 저하' });
    expect(findingTitle).toBeInTheDocument();
    expect(screen.getByText('FIN-179')).toBeInTheDocument();
    expect(screen.queryByText(/10000000/)).not.toBeInTheDocument();
  });

  it('puts execution before 근거 and makes the linked Task the single primary action', async () => {
    const linkedFinding = {
      ...mediumFinding,
      linked_task_id: '20000000-0000-0000-0000-000000000002',
    };
    renderWithClient(<FullFindingDetail finding={linkedFinding} />);

    const detail = screen.getByTestId('finding-detail-panel');
    const anchors = [...detail.querySelectorAll<HTMLElement>('[data-anchor]')].map((anchor) =>
      anchor.getAttribute('data-anchor'),
    );
    expect(anchors.indexOf('execution')).toBeLessThan(anchors.indexOf('evidence'));
    for (const repeatedHeading of [
      '소스 / 심각도 / 신뢰도',
      '주요 시스템',
      '영향 분석 영역',
    ]) {
      expect(screen.queryByRole('heading', { name: repeatedHeading })).not.toBeInTheDocument();
    }

    const primaryGroup = await screen.findByRole('group', { name: '주요 실행' });
    const taskLink = within(primaryGroup).getByRole('link', { name: 'Task 열기' });
    expect(taskLink).toHaveClass('bg-accent-primary');
    expect(within(primaryGroup).getAllByRole('link')).toHaveLength(1);
    expect(
      within(primaryGroup).queryByRole('button', { name: 'Task 요청' }),
    ).not.toBeInTheDocument();
    const requestTask = within(screen.getByRole('group', { name: '보조 작업' })).getByRole(
      'button',
      { name: 'Task 요청' },
    );
    expect(requestTask).toHaveAttribute('data-testid', 'request-task-btn');
    expect(requestTask).toBeEnabled();
    expect(requestTask).not.toHaveClass('bg-accent-primary');
    const footer = detail.querySelector('.sticky.bottom-0');
    expect(footer?.querySelectorAll('.bg-accent-primary')).toHaveLength(1);
  });

  it('disables the secondary Task 요청 button when the permission check denies it', async () => {
    permissionState = 'denied';
    roleLevel = 'developer';
    try {
      renderWithClient(
        <FullFindingDetail
          finding={{ ...mediumFinding, linked_task_id: '20000000-0000-0000-0000-000000000002' }}
        />,
      );

      const primaryGroup = await screen.findByRole('group', { name: '주요 실행' });
      expect(within(primaryGroup).getByRole('link', { name: 'Task 열기' })).toBeVisible();
      expect(screen.getByTestId('request-task-btn')).toBeDisabled();
    } finally {
      permissionState = 'approved';
      roleLevel = 'admin';
    }
  });

  it('keeps linked Task identity accessible and its move affordance on one line', async () => {
    renderWithClient(<FindingDetailPanel findingId="10000000-0000-0000-0000-000000000001" />);

    await waitFor(() => {
      const taskId = screen.getByText('TASK-901');
      expect(taskId).toHaveClass('whitespace-nowrap', 'shrink-0');
      const taskLink = screen.getByRole('link', {
        name: /매출 리포트 쿼리 플랜 개선.*TASK-901/,
      });
      expect(taskLink).toContainElement(taskId);
      expect(within(taskLink).getByText('이동')).toHaveClass('whitespace-nowrap', 'shrink-0');
    });
  });

  // #1174b U2-2: a Cluster-sourced Finding names its source Cluster when the actor
  // may read it, and falls back to the safe placeholder when the read is denied/missing.
  it('links a cluster-sourced Finding to its readable source 반복 VOC', () => {
    const clusterId = '70000000-0000-7000-8000-000000000007';
    useVocClusterDetailMock.mockReturnValue({
      // #1174 FIX1: the controller projects identity only from a successful
      // read, so the fixture models the query state it represents.
      data: { id: clusterId, display_id: 'CLU-9001', title: '결제 실패 클러스터' },
      isSuccess: true,
    });
    renderWithClient(
      <FullFindingDetail
        finding={{ ...mediumFinding, source_type: 'voc_cluster', source_id: clusterId }}
      />,
    );

    expect(screen.getByText('연결된 반복 VOC')).toBeInTheDocument();
    const clusterLink = screen.getByRole('link', { name: /결제 실패 클러스터/ });
    expect(clusterLink.getAttribute('href')).toContain('/voc-clusters');
    expect(clusterLink).toHaveTextContent('CLU-9001');
  });

  it('renders the safe placeholder when the source 반복 VOC read is denied or missing', () => {
    const clusterId = '70000000-0000-7000-8000-000000000007';
    useVocClusterDetailMock.mockReturnValue({ data: undefined, isError: true });
    renderWithClient(
      <FullFindingDetail
        finding={{ ...mediumFinding, source_type: 'voc_cluster', source_id: clusterId }}
      />,
    );

    expect(screen.getByText('연결된 반복 VOC')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /결제 실패 클러스터/ })).not.toBeInTheDocument();
    expect(screen.queryByText('CLU-9001')).not.toBeInTheDocument();
  });

  it('AC-681-2 shows an active pending Task Request and makes it the primary footer action', async () => {
    const taskRequestId = '10000000-0000-4000-8000-000000000077';
    const entityLinksPayload = {
      items: [
        {
          id: '50000000-0000-4000-8000-000000000077',
          source_type: 'finding',
          source_id: mediumFinding.id,
          target_type: 'task_request',
          target_id: taskRequestId,
          relation_type: 'requested_task',
          visibility: 'internal_only',
          status: 'active',
          managed_system_id: mediumFinding.primary_managed_system_id,
          created_by: '40000000-0000-0000-0000-000000000004',
          created_at: '2026-07-10T00:00:00.000Z',
          updated_at: null,
          visibility_state: 'allowed',
          target_summary: {
            type: 'task_request',
            id: taskRequestId,
            display_id: 'REQ-681',
            source_type: 'finding',
            source_id: mediumFinding.id,
            evidence_summary: '쿼리 플랜 개선 필요',
            requested_outcome: '쿼리 플랜을 검토합니다.',
            status: 'pending_review',
            primary_managed_system_id: mediumFinding.primary_managed_system_id,
            requester_actor_id: '40000000-0000-0000-0000-000000000004',
          },
        },
      ],
    };
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const path = new URL(String(input), 'http://localhost').pathname;
      return new Response(
        JSON.stringify(path === '/entity-links' ? entityLinksPayload : { items: [] }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      );
    });
    globalThis.fetch = fetchMock;

    renderWithClient(<FullFindingDetail finding={mediumFinding} />);

    const requestLink = await screen.findByRole('link', { name: /REQ-681/ });
    expect(requestLink).toHaveTextContent(TASK_REQUEST_STATUS_LABELS.pending_review);
    expect(requestLink).toHaveAttribute('href', `/tasks?view=requests&param=${taskRequestId}`);

    const primaryGroup = screen.getByRole('group', { name: '주요 실행' });
    expect(within(primaryGroup).getByRole('link', { name: 'Task 요청 보기' })).toHaveAttribute(
      'href',
      `/tasks?view=requests&param=${taskRequestId}`,
    );
    expect(
      within(primaryGroup).queryByRole('button', { name: 'Task 요청' }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('group', { name: '보조 작업' })).toHaveTextContent('Task 요청');

    const entityLinksUrl = fetchMock.mock.calls
      .map(([input]) => String(input))
      .find((input) => new URL(input, 'http://localhost').pathname === '/entity-links');
    expect(entityLinksUrl).toBeDefined();
    if (entityLinksUrl === undefined) throw new Error('Expected the entity-links read.');
    const url = new URL(entityLinksUrl, 'http://localhost');
    expect(url.pathname).toBe('/entity-links');
    expect(url.searchParams.get('source_type')).toBe('finding');
    expect(url.searchParams.get('source_id')).toBe(mediumFinding.id);
    expect(url.searchParams.has('relation_type')).toBe(false);
    expect(listEntityLinksQuerySchema.safeParse(Object.fromEntries(url.searchParams)).success).toBe(
      true,
    );
  });

  it.each(['stays on retry', 'moves to another control'] as const)(
    'AC-681-2 shows an unknown state after a failed read and retries to the existing pending request when focus %s',
    async (focusBehavior) => {
      const taskRequestId = '10000000-0000-4000-8000-000000000078';
      const pendingPayload = {
        items: [
          {
            id: '50000000-0000-4000-8000-000000000078',
            source_type: 'finding',
            source_id: mediumFinding.id,
            target_type: 'task_request',
            target_id: taskRequestId,
            relation_type: 'requested_task',
            visibility: 'internal_only',
            status: 'active',
            managed_system_id: mediumFinding.primary_managed_system_id,
            created_by: '40000000-0000-0000-0000-000000000004',
            created_at: '2026-07-10T00:00:00.000Z',
            updated_at: null,
            visibility_state: 'allowed',
            target_summary: {
              type: 'task_request',
              id: taskRequestId,
              display_id: 'REQ-682',
              source_type: 'finding',
              source_id: mediumFinding.id,
              evidence_summary: '쿼리 플랜 개선 필요',
              requested_outcome: '쿼리 플랜을 검토합니다.',
              status: 'pending_review',
              primary_managed_system_id: mediumFinding.primary_managed_system_id,
              requester_actor_id: '40000000-0000-0000-0000-000000000004',
            },
          },
        ],
      };
      let settleFailedRead: (response: Response) => void = () => undefined;
      const failedRead = new Promise<Response>((resolve) => {
        settleFailedRead = resolve;
      });
      let settleRetryRead: (response: Response) => void = () => undefined;
      const retryRead = new Promise<Response>((resolve) => {
        settleRetryRead = resolve;
      });
      let entityLinkReads = 0;
      globalThis.fetch = vi.fn<typeof fetch>(async (input) => {
        const url = new URL(String(input), 'http://localhost');
        if (url.pathname === '/entity-links' && url.searchParams.get('source_type') === 'finding') {
          entityLinkReads += 1;
          if (entityLinkReads === 1) return failedRead;
          return retryRead;
        }
        return new Response(JSON.stringify({ items: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      });

      renderWithClient(<FullFindingDetail finding={mediumFinding} />);

      const initialCheckingMessage = await screen.findByText('확인 중…');
      expect(initialCheckingMessage).toHaveClass('text-text-muted');
      settleFailedRead(
        new Response(JSON.stringify({ message: 'Entity links unavailable.' }), {
          status: 500,
          headers: { 'content-type': 'application/json' },
        }),
      );
      const failureMessage = await screen.findByRole('alert');
      expect(failureMessage).toHaveTextContent('Task 요청을 확인하지 못했습니다.');
      expect(failureMessage).toHaveClass('text-text-danger');
      expect(screen.getByRole('button', { name: '다시 시도' })).toBeInTheDocument();
      expect(screen.queryByRole('group', { name: '주요 실행' })).not.toBeInTheDocument();
      expect(screen.queryByTestId('request-task-btn')).not.toBeInTheDocument();

      const user = userEvent.setup();
      const retryButton = screen.getByRole('button', { name: '다시 시도' });
      retryButton.focus();
      expect(document.activeElement).toBe(retryButton);
      await user.keyboard('{Enter}');

      expect(retryButton).toBeInTheDocument();
      expect(retryButton).toHaveAttribute('aria-disabled', 'true');
      expect(retryButton).toHaveAttribute('aria-busy', 'true');
      expect(document.activeElement).toBe(retryButton);
      const movedControl = screen.getByTestId('add-evidence-btn');
      if (focusBehavior === 'moves to another control') {
        await user.tab();
        expect(movedControl).toHaveFocus();
      }
      settleRetryRead(
        new Response(JSON.stringify(pendingPayload), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );

      const requestLink = await screen.findByRole('link', { name: /REQ-682/ });
      if (focusBehavior === 'stays on retry') {
        await waitFor(() => expect(document.activeElement).toBe(requestLink));
      } else {
        expect(movedControl).toHaveFocus();
      }
      expect(requestLink).toHaveTextContent(TASK_REQUEST_STATUS_LABELS.pending_review);
      expect(
        within(screen.getByRole('group', { name: '주요 실행' })).getByRole('link', {
          name: 'Task 요청 보기',
        }),
      ).toHaveAttribute('href', `/tasks?view=requests&param=${taskRequestId}`);
    },
  );

  it('keeps one primary execution action and groups the remaining actions as secondary', async () => {
    renderWithClient(<FullFindingDetail finding={mediumFinding} />);

    await screen.findByTestId('request-task-btn');
    const primaryGroup = screen.getByRole('group', { name: '주요 실행' });
    const secondaryGroup = screen.getByRole('group', { name: '보조 작업' });
    expect(within(primaryGroup).getAllByRole('button')).toHaveLength(1);
    const taskRequest = within(primaryGroup).getByRole('button', { name: 'Task 요청' });
    expect(taskRequest).toBeVisible();
    expect(taskRequest).toHaveClass('bg-accent-primary', 'text-text-on-accent');

    const secondaryActions = [
      within(secondaryGroup).getByRole('button', { name: '근거 추가' }),
      within(secondaryGroup).getByRole('button', { name: '기존 근거 연결' }),
      within(secondaryGroup).getByRole('button', { name: '조치 불필요 표시' }),
    ];
    for (const action of secondaryActions) {
      expect(action).toBeVisible();
      expect(action).toHaveClass('bg-transparent');
      expect(action).not.toHaveClass('bg-accent-primary');
    }
  });

  it('submits a Task Request from the inline draft card with the Finding contract fields', async () => {
    const user = userEvent.setup();
    findingLinkedTask.id = null;
    apiClientMock.mockReset();
    apiClientMock.mockResolvedValue({ data: { id: 'task-request-1' } });
    renderWithClient(<FindingDetailPanel findingId="10000000-0000-0000-0000-000000000001" />);

    await user.click(await screen.findByTestId('request-task-btn'));
    const draft = await screen.findByRole('region', { name: 'Task 요청 초안' });
    expect(draft).toHaveTextContent('출처 FIN-179 · Finding');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await user.type(
      screen.getByTestId('request-task-requested-outcome-input'),
      'Improve the report query plan',
    );
    await user.click(screen.getByTestId('request-task-submit'));

    await waitFor(() =>
      expect(apiClientMock).toHaveBeenCalledWith(
        'POST',
        '/findings/10000000-0000-0000-0000-000000000001/request-task',
        expect.objectContaining({
          body: {
            evidence_summary: '쿼리 플랜 개선 필요',
            requested_outcome: 'Improve the report query plan',
          },
          idempotencyKey: 'idem-key',
        }),
      ),
    );
    await waitFor(() => expect(screen.queryByTestId('request-task-draft')).not.toBeInTheDocument());
    const options = toast.success.mock.calls.at(-1)?.[1];
    expect(options.duration).toBe(Number.POSITIVE_INFINITY);
    expect(options.action.label).toEqual('Task 요청 열기');
    options.action.onClick();
    expect(navigate).toHaveBeenCalledWith({
      to: '/tasks',
      search: { view: 'requests', param: 'task-request-1' },
      replace: false,
    });
  });

  it('drops an open draft when the selection moves to another Finding', async () => {
    const user = userEvent.setup();
    findingLinkedTask.id = null;
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const panel = (findingId: string) => (
      <QueryClientProvider client={queryClient}>
        <FindingDetailPanel findingId={findingId} />
      </QueryClientProvider>
    );
    const { rerender } = render(panel('10000000-0000-0000-0000-000000000001'));

    await user.click(await screen.findByTestId('request-task-btn'));
    await user.type(screen.getByTestId('request-task-requested-outcome-input'), 'A only');
    rerender(panel('10000000-0000-0000-0000-000000000002'));

    expect(screen.getByText('FIN-180')).toBeInTheDocument();
    expect(screen.queryByTestId('request-task-draft')).not.toBeInTheDocument();
  });

  // #927 UX-2: the modals are controlled (no DialogTrigger), so Radix cannot return focus on its own.
  it.each([
    ['add-evidence-btn', 'add-evidence-modal'],
    ['link-evidence-btn', 'link-evidence-modal'],
  ])('returns focus to %s after Esc closes its modal', async (buttonId, modalId) => {
    const user = userEvent.setup();
    renderWithClient(<FullFindingDetail finding={mediumFinding} />);
    const button = screen.getByTestId(buttonId);

    await user.click(button);
    expect(await screen.findByTestId(modalId)).toBeInTheDocument();
    await user.keyboard('{Escape}');

    await waitFor(() => expect(screen.queryByTestId(modalId)).not.toBeInTheDocument());
    await waitFor(() => expect(document.activeElement).toBe(button));
  });

  it.each([
    ['add-evidence-btn', 'add-evidence-modal'],
    ['link-evidence-btn', 'link-evidence-modal'],
  ])(
    'keeps focus the user moved elsewhere after %s closes its modal',
    async (buttonId, modalId) => {
      const user = userEvent.setup();
      renderWithClient(<FullFindingDetail finding={mediumFinding} />);
      const other = screen.getByTestId(
        buttonId === 'add-evidence-btn' ? 'link-evidence-btn' : 'add-evidence-btn',
      );

      await user.click(screen.getByTestId(buttonId));
      const modal = await screen.findByTestId(modalId);
      // Radix runs close autofocus from a queued timeout; move focus before it fires.
      fireEvent.keyDown(modal, { key: 'Escape' });
      act(() => other.focus());

      await waitFor(() => expect(screen.queryByTestId(modalId)).not.toBeInTheDocument());
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(document.activeElement).toBe(other);
    },
  );
});
