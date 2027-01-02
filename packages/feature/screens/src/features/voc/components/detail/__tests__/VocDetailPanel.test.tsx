import type { EntityLinkDto, TaskDetailDto } from '@ap/feature-shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type * as React from 'react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const apiClientMock = vi.hoisted(() => vi.fn());
const fetchTaskRequestsMock = vi.hoisted(() => vi.fn(async () => ({ items: [] })));
const permissionStates = new Map<string, string>();

vi.mock('../../../../../lib/cross-system/useVocDetail', () => ({ useVocDetail: vi.fn() }));
vi.mock('../../../../../lib/cross-system/useWorkspaceActors', () => ({ useWorkspaceActors: vi.fn() }));
vi.mock('../../../../../lib/cross-system/getPermissionDecision', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../../lib/cross-system/getPermissionDecision')>();
  return { ...actual, getPermissionDecision: vi.fn() };
});
vi.mock('../../../../../lib/cross-system/useManagedSystem', () => ({ useManagedSystem: vi.fn() }));
vi.mock('../../../hooks/useVocConversation', () => ({ useVocConversation: vi.fn() }));
const navigate = vi.fn();
vi.mock('@tanstack/react-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-router')>();
  // #587: CreateFindingModal reads the router location to build its return link.
  return {
    ...actual,
    // CreateFindingModal reads its location through the host seam (tanstack-host `useRouterState`).
    useRouterState: ({ select }: { select: (state: unknown) => unknown }) =>
      select({ location: { pathname: '/vocs', searchStr: '?view=inbox', hash: '' } }),
  };
});
vi.mock('../../../../../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../../lib/api')>();
  return {
    ...actual,
    apiClient: apiClientMock,
    fetchTaskRequests: fetchTaskRequestsMock,
  };
});
vi.mock('../../../../../lib/api/tasks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../../lib/api/tasks')>()),
  getTask: vi.fn(),
}));
vi.mock('../../../../../lib/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../../lib/api/client')>()),
  apiClient: apiClientMock,
}));
vi.mock('../../../../../lib/api/task-requests', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../../lib/api/task-requests')>()),
  fetchTaskRequests: fetchTaskRequestsMock,
}));
vi.mock('../../../../../lib/api/registry-reads', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../../lib/api/registry-reads')>()),
  fetchAnalyticsAreas: vi.fn(),
}));

vi.mock('../../../../../lib/api/me', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../../lib/api/me')>()),
  useMeBridge: vi.fn(),
}));
vi.mock('../../../../../lib/cross-system/usePermissionCheckBridge', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  usePermissionCheckBridge: vi.fn(),
}));
vi.mock('@ap/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@ap/ui')>();
  return {
    ...actual,
    RichContentRenderer: () => <div data-testid="rce" />,
  };
});

// EditDescriptionModal uses QueryClient + mutation hooks — stub to isolate VocDetailPanel tests
vi.mock('../EditDescriptionModal', () => ({
  EditDescriptionModal: ({ open }: { open: boolean }) =>
    open ? <div data-testid="edit-description-modal" /> : null,
}));

// PublicUpdateComposer uses QueryClient — stub to isolate VocDetailPanel tests (C5.2)
vi.mock('../PublicUpdateComposer', () => ({
  PublicUpdateComposer: () => <div data-testid="public-update-composer-stub" />,
}));

// ComposerSection stub that can report dirty state via onDirtyChange callback.
// REV-1 #6: VocDetailPanel must intercept close when a composer draft is dirty.
vi.mock('../ComposerSection', () => ({
  ComposerSection: ({
    onDirtyChange,
  }: {
    onDirtyChange?: (dirty: boolean) => void;
  }) => (
    <div data-testid="composer-section-stub">
      <button
        type="button"
        data-testid="composer-dirty-trigger"
        onClick={() => onDirtyChange?.(true)}
      >
        make dirty
      </button>
    </div>
  ),
}));

import { useVocConversation } from '../../../hooks/useVocConversation';
import { fetchAnalyticsAreas } from '../../../../../lib/api/analytics-areas';
import { useMeBridge } from '../../../../../lib/api/me';
import { getTask } from '../../../../../lib/api/tasks';
import { getPermissionDecision } from '../../../../../lib/cross-system/getPermissionDecision';
import { useManagedSystem } from '../../../../../lib/cross-system/useManagedSystem';
import { usePermissionCheckBridge } from '../../../../../lib/cross-system/usePermissionCheckBridge';
import { useVocDetail } from '../../../../../lib/cross-system/useVocDetail';
import { useWorkspaceActors } from '../../../../../lib/cross-system/useWorkspaceActors';
import { type HostSeam, HostSeamProvider } from '../../../../../lib/host/host-seam';
import { registerAnchorLinkHost } from '../../../../../test/anchor-link-host';
import { VocDetailPanel } from '../../../../../test/host-adapters/features/voc/components/detail/VocDetailPanel';
import { tanstackHost } from '../../../../../test/host-adapters/lib/host/tanstack-host';

beforeAll(registerAnchorLinkHost);
import {
  DETAIL_ENVELOPE,
  ME_RESPONSE,
  OTHER_ACTOR_ID,
  makeConversationQuery,
  makeDetailQuery,
  makeMeQuery,
} from './_fixtures';

function createQueryClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

// The detail moves through its host: the spy stands in for the host's navigate and takes feature hrefs.
let hostSearch: Record<string, string> = {};
let hostCanLink: (to: string) => boolean = () => true;
let hostAbsoluteHref: (to: string) => string | null = (to) => `https://fo.example${to}`;
const testHost: HostSeam = {
  ...tanstackHost,
  Link: ({ to, children, ref, ...rest }) => (
    <a href={to} ref={ref as React.Ref<HTMLAnchorElement>} {...rest}>
      {children}
    </a>
  ),
  canLink: (to) => hostCanLink(to),
  useNavigate: () => navigate,
  useSearch: () => hostSearch,
  absoluteHref: (to) => hostAbsoluteHref(to),
};

function withHost(ui: React.ReactElement, queryClient: QueryClient) {
  return (
    <QueryClientProvider client={queryClient}>
      <HostSeamProvider value={testHost}>{ui}</HostSeamProvider>
    </QueryClientProvider>
  );
}

function renderWithClient(ui: React.ReactElement, queryClient = createQueryClient()) {
  return render(withHost(ui, queryClient));
}

beforeEach(() => {
  permissionStates.clear();
  navigate.mockReset();
  hostSearch = {};
  hostCanLink = () => true;
  hostAbsoluteHref = (to) => `https://fo.example${to}`;
  apiClientMock.mockReset();
  apiClientMock.mockImplementation(async (_method: string, path: string) =>
    path.endsWith('/request-task') ? { data: { id: 'task-request-1' } } : { data: { items: [] } },
  );
  vi.mocked(getTask).mockReset();
  vi.mocked(useManagedSystem).mockReturnValue(null);
  vi.mocked(getPermissionDecision).mockReturnValue(null);
  vi.mocked(useVocConversation).mockReturnValue(makeConversationQuery());
  vi.mocked(useWorkspaceActors).mockReturnValue({
    actors: [
      {
        id: DETAIL_ENVELOPE.reporter_id,
        display_name: ME_RESPONSE.actor.display_name,
        email: 'reporter@example.test',
        role_level: 'user' as const,
      },
      {
        id: '00000000-0000-0000-0000-000000000002',
        display_name: '박운영',
        email: 'park@example.test',
        role_level: 'admin' as const,
      },
    ],
  } as ReturnType<typeof useWorkspaceActors>);
  vi.mocked(fetchAnalyticsAreas).mockResolvedValue({ items: [], total: 0 });
  vi.mocked(useMeBridge).mockReturnValue(makeMeQuery());
  vi.mocked(usePermissionCheckBridge).mockImplementation(
    ({ capability }) =>
      ({
        data: { state: permissionStates.get(capability) ?? 'blocked_non_requestable' },
      }) as unknown as ReturnType<typeof usePermissionCheckBridge>,
  );
});

describe('<VocDetailPanel>', () => {
  const allowedTaskLink = {
    id: '11111111-1111-4111-8111-111111111179',
    source_type: 'voc' as const,
    source_id: DETAIL_ENVELOPE.id,
    target_type: 'task' as const,
    target_id: '33333333-3333-4333-8333-333333333179',
    relation_type: 'evidence_of' as const,
    visibility: 'internal_only' as const,
    status: 'active' as const,
    managed_system_id: DETAIL_ENVELOPE.primary_managed_system_id,
    created_by: OTHER_ACTOR_ID,
    created_at: '2026-07-18T09:00:00.000Z',
    updated_at: null,
    visibility_state: 'allowed' as const,
    target_summary: {
      type: 'task' as const,
      id: '33333333-3333-4333-8333-333333333179',
      display_id: 'TASK-SECRET',
      title: '내부 Task 제목',
      status: 'in_progress',
      priority: 'critical',
      primary_managed_system_id: DETAIL_ENVELOPE.primary_managed_system_id,
      assignee_actor_id: OTHER_ACTOR_ID,
      assignee_team_id: null,
      due_date: null,
    },
  };
  const cachedTask: TaskDetailDto = {
    id: allowedTaskLink.target_id,
    workspace_id: '11111111-1111-4111-8111-111111111111',
    display_id: 'TASK-CACHED-SECRET',
    primary_managed_system_id: DETAIL_ENVELOPE.primary_managed_system_id,
    title: '캐시된 내부 Task 제목',
    status: 'done',
    priority: 'urgent',
    assignee_actor_id: OTHER_ACTOR_ID,
    assignee_team_id: null,
    due_date: '2026-07-31',
    milestone_id: null,
    analytics_area_id: null,
    source_task_request_id: null,
    created_by: OTHER_ACTOR_ID,
    created_at: '2026-07-18T09:00:00.000Z',
    updated_at: '2026-07-18T09:00:00.000Z',
    source: null,
  };

  // #1174b U2-1 fixtures: Finding links on the VOC detail read model.
  const FINDING_TRAIL_ID = '66666666-6666-4666-8666-666666666666';

  function allowedFindingTrailLink(relationType: 'evidence_of' | 'created_finding'): EntityLinkDto {
    return {
      id: '11111111-1111-4111-8111-111111111180',
      source_type: 'voc',
      source_id: DETAIL_ENVELOPE.id,
      target_type: 'finding',
      target_id: FINDING_TRAIL_ID,
      relation_type: relationType,
      visibility: 'internal_only',
      status: 'active',
      managed_system_id: DETAIL_ENVELOPE.primary_managed_system_id,
      created_by: OTHER_ACTOR_ID,
      created_at: '2026-07-18T09:00:00.000Z',
      updated_at: null,
      visibility_state: 'allowed',
      target_summary: {
        type: 'finding',
        id: FINDING_TRAIL_ID,
        display_id: 'FIN-1200',
        title: '로그 유실 Finding',
        summary: '수집 파이프라인 오류',
        severity: 'high',
        confidence: null,
        status: 'active',
        primary_managed_system_id: DETAIL_ENVELOPE.primary_managed_system_id,
        evidence_count: 2,
      },
    };
  }

  const deniedFindingTrailLink: EntityLinkDto = {
    id: '11111111-1111-4111-8111-111111111181',
    source_type: 'voc',
    target_type: 'finding',
    relation_type: 'evidence_of',
    status: 'active',
    managed_system_id: DETAIL_ENVELOPE.primary_managed_system_id,
    created_by: OTHER_ACTOR_ID,
    created_at: '2026-07-18T09:00:00.000Z',
    updated_at: null,
    visibility_state: 'denied',
  };

  const hiddenFindingTrailLink: EntityLinkDto = {
    ...deniedFindingTrailLink,
    visibility_state: 'hidden',
  };

  function renderAsOperatorWithLinks(links: EntityLinkDto[]) {
    vi.mocked(useVocDetail).mockReturnValue(
      makeDetailQuery({ data: { ...DETAIL_ENVELOPE, links } }),
    );
    vi.mocked(useMeBridge).mockReturnValue(
      makeMeQuery({
        data: {
          ...ME_RESPONSE,
          actor: { ...ME_RESPONSE.actor, id: OTHER_ACTOR_ID, role_level: 'developer' },
        },
      }),
    );
    renderWithClient(<VocDetailPanel vocId={DETAIL_ENVELOPE.id} onClose={vi.fn()} />);
  }

  it.each(['draft', 'active', 'converted'] as const)(
    'keeps the Finding display ID in paired links and trails for %s status',
    (status) => {
      const base = allowedFindingTrailLink('evidence_of');
      if (base.visibility_state !== 'allowed' || base.target_summary?.type !== 'finding') {
        throw new Error('expected Finding fixture');
      }
      const link: EntityLinkDto = {
        ...base,
        target_summary: { ...base.target_summary, status },
      };
      vi.mocked(useVocDetail).mockReturnValue(
        makeDetailQuery({
          data: {
            ...DETAIL_ENVELOPE,
            links: [link],
            linked_execution: {
              findingRef: { type: 'finding', id: FINDING_TRAIL_ID },
              taskRef: null,
              trails: [{ origin: 'direct', links: [link] }],
            },
          },
        }),
      );
      vi.mocked(useMeBridge).mockReturnValue(
        makeMeQuery({
          data: {
            ...ME_RESPONSE,
            actor: { ...ME_RESPONSE.actor, id: OTHER_ACTOR_ID, role_level: 'developer' },
          },
        }),
      );
      renderWithClient(<VocDetailPanel vocId={DETAIL_ENVELOPE.id} onClose={vi.fn()} />);
      const row = screen.getByRole('button', { name: /로그 유실 Finding/ });
      expect(within(row).getByText('FIN-1200')).toBeInTheDocument();
      expect(screen.queryByText(/^(draft|active|converted)$/)).not.toBeInTheDocument();
    },
  );

  it('shows 반복 VOC-origin Finding provenance and selects the linked-state CTA', async () => {
    const clusterId = '77777777-7777-4777-8777-777777777777';
    const cluster = {
      type: 'voc_cluster' as const,
      id: clusterId,
      display_id: 'CLU-1225',
      title: '공통 장애 반복 VOC',
      summary: null,
      status: 'draft',
      primary_managed_system_id: DETAIL_ENVELOPE.primary_managed_system_id,
    };
    const direct = allowedFindingTrailLink('evidence_of');
    if (direct.visibility_state !== 'allowed') throw new Error('expected allowed fixture');
    const inherited: EntityLinkDto = {
      ...direct,
      source_type: 'voc_cluster',
      source_id: clusterId,
      source_summary: cluster,
    };
    vi.mocked(useVocDetail).mockReturnValue(
      makeDetailQuery({
        data: {
          ...DETAIL_ENVELOPE,
          links: [],
          linked_execution: {
            findingRef: { type: 'finding', id: FINDING_TRAIL_ID },
            taskRef: null,
            trails: [{ origin: 'cluster', cluster, links: [inherited] }],
          },
        },
      }),
    );
    vi.mocked(useMeBridge).mockReturnValue(
      makeMeQuery({
        data: {
          ...ME_RESPONSE,
          actor: { ...ME_RESPONSE.actor, id: OTHER_ACTOR_ID, role_level: 'developer' },
        },
      }),
    );
    renderWithClient(<VocDetailPanel vocId={DETAIL_ENVELOPE.id} onClose={vi.fn()} />);
    expect(screen.getByText('공통 장애 반복 VOC')).toBeInTheDocument();
    expect(screen.queryByText('연결된 실행 없음')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Finding 생성' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '연결된 실행 확인' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /로그 유실 Finding/ }));
    expect(navigate).toHaveBeenCalledWith(`/findings?selected=${FINDING_TRAIL_ID}`);
  });

  it.each(['allowed', 'hidden', 'denied'] as const)(
    'projects a Request-only %s trail into the section and CTA',
    async (state) => {
      const requestId = '88888888-8888-4888-8888-888888888888';
      const base = allowedFindingTrailLink('evidence_of');
      const link =
        state === 'allowed'
          ? {
              ...base,
              target_type: 'task_request' as const,
              target_id: requestId,
              relation_type: 'requested_task' as const,
              target_summary: {
                type: 'task_request' as const,
                id: requestId,
                display_id: 'REQ-1225',
                source_type: 'voc',
                source_id: DETAIL_ENVELOPE.id,
                evidence_summary: '증거',
                requested_outcome: 'Request만 있는 후속 조치',
                status: 'pending_review',
                primary_managed_system_id: DETAIL_ENVELOPE.primary_managed_system_id,
                requester_actor_id: OTHER_ACTOR_ID,
              },
            }
          : {
              id: base.id,
              source_type: 'voc' as const,
              target_type: 'task_request' as const,
              relation_type: 'requested_task' as const,
              status: 'active' as const,
              managed_system_id: base.managed_system_id,
              created_by: base.created_by,
              created_at: base.created_at,
              updated_at: null,
              visibility_state: state,
            };
      vi.mocked(useVocDetail).mockReturnValue(
        makeDetailQuery({
          data: {
            ...DETAIL_ENVELOPE,
            links: [],
            linked_execution: {
              findingRef: null,
              taskRef: null,
              trails: [{ origin: 'direct', links: [link] }],
            },
          },
        }),
      );
      vi.mocked(useMeBridge).mockReturnValue(
        makeMeQuery({
          data: {
            ...ME_RESPONSE,
            actor: { ...ME_RESPONSE.actor, id: OTHER_ACTOR_ID, role_level: 'developer' },
          },
        }),
      );
      renderWithClient(<VocDetailPanel vocId={DETAIL_ENVELOPE.id} onClose={vi.fn()} />);
      if (state === 'hidden') {
        expect(screen.getByText('연결된 실행 없음')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Finding 생성' })).toBeInTheDocument();
      } else {
        expect(screen.queryByText('연결된 실행 없음')).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: '연결된 실행 확인' })).toBeInTheDocument();
      }
      if (state === 'allowed') {
        await userEvent.click(screen.getByRole('button', { name: /Request만 있는 후속 조치/ }));
        expect(navigate).toHaveBeenCalledWith(`/tasks?view=requests&param=${requestId}`);
      } else {
        expect(screen.queryByText('Request만 있는 후속 조치')).not.toBeInTheDocument();
        expect(navigate).not.toHaveBeenCalled();
      }
    },
  );

  // rq17 Q66 review C2: the inherited summary allows any status string; an unknown one keeps the Task title and drops only the badge.
  it('keeps the inherited Task title in «연결된 실행» when its status is not a known Task status', () => {
    const inherited: EntityLinkDto = {
      ...allowedTaskLink,
      source_type: 'task_request',
      source_id: '88888888-8888-4888-8888-888888888888',
      relation_type: 'converted_to',
      target_summary: { ...allowedTaskLink.target_summary, status: 'retired' },
    };
    vi.mocked(useVocDetail).mockReturnValue(
      makeDetailQuery({
        data: {
          ...DETAIL_ENVELOPE,
          links: [],
          linked_execution: {
            findingRef: null,
            taskRef: { type: 'task', id: allowedTaskLink.target_id },
            trails: [{ origin: 'cluster', links: [inherited] }],
          },
        },
      }),
    );
    vi.mocked(useMeBridge).mockReturnValue(
      makeMeQuery({
        data: {
          ...ME_RESPONSE,
          actor: { ...ME_RESPONSE.actor, id: OTHER_ACTOR_ID, role_level: 'developer' },
        },
      }),
    );
    renderWithClient(<VocDetailPanel vocId={DETAIL_ENVELOPE.id} onClose={vi.fn()} />);
    const section = screen.getByText('연결된 실행').parentElement as HTMLElement;
    expect(within(section).getByText(/내부 Task 제목/)).toBeInTheDocument();
    expect(within(section).queryByText('retired')).not.toBeInTheDocument();
  });

  it('uses the inherited Task summary and opens its allowed node without a direct VOC Task', async () => {
    const inherited: EntityLinkDto = {
      ...allowedTaskLink,
      source_type: 'task_request',
      source_id: '88888888-8888-4888-8888-888888888888',
      relation_type: 'converted_to',
      target_summary: { ...allowedTaskLink.target_summary, status: 'doing' },
    };
    vi.mocked(useVocDetail).mockReturnValue(
      makeDetailQuery({
        data: {
          ...DETAIL_ENVELOPE,
          links: [],
          linked_execution: {
            findingRef: null,
            taskRef: { type: 'task', id: allowedTaskLink.target_id },
            trails: [{ origin: 'cluster', links: [inherited] }],
          },
        },
      }),
    );
    vi.mocked(useMeBridge).mockReturnValue(
      makeMeQuery({
        data: {
          ...ME_RESPONSE,
          actor: { ...ME_RESPONSE.actor, id: OTHER_ACTOR_ID, role_level: 'developer' },
        },
      }),
    );
    renderWithClient(<VocDetailPanel vocId={DETAIL_ENVELOPE.id} onClose={vi.fn()} />);
    expect(screen.queryByText('연결된 실행 없음')).not.toBeInTheDocument();
    const trail = within(screen.getByTestId('voc-follow-up-trail'));
    await userEvent.click(trail.getByRole('button', { name: /내부 Task 제목/ }));
    expect(navigate).toHaveBeenCalledWith(`/tasks?param=${allowedTaskLink.target_id}`);
    expect(getTask).not.toHaveBeenCalled();
  });

  // #1174b U2-1: the trail lists Finding links the actor may read; 연결된 실행 없음
  // is suppressed by a Task or a visible Finding link, never by a hidden one.
  it.each(['evidence_of', 'created_finding'] as const)(
    'lists and opens an allowed %s Finding link and drops 연결된 실행 없음',
    async (relationType) => {
      renderAsOperatorWithLinks([allowedFindingTrailLink(relationType)]);

      expect(screen.queryByText('연결된 실행 없음')).not.toBeInTheDocument();
      expect(screen.getByTestId('linked-finding-allowed')).toHaveTextContent('로그 유실 Finding');
      expect(screen.getByText('FIN-1200')).toBeInTheDocument();

      await userEvent.click(screen.getByRole('button', { name: /로그 유실 Finding/ }));
      expect(navigate).toHaveBeenCalledWith(`/findings?selected=${FINDING_TRAIL_ID}`);
    },
  );

  it('keeps 연결된 실행 없음 when the only Finding link is hidden', () => {
    renderAsOperatorWithLinks([hiddenFindingTrailLink]);

    expect(screen.getByText('연결된 실행 없음')).toBeInTheDocument();
    expect(screen.queryByText('로그 유실 Finding')).not.toBeInTheDocument();
    expect(screen.queryByText('관련 엔티티')).not.toBeInTheDocument();
  });

  it('suppresses 연결된 실행 없음 for a denied Finding link without naming it', () => {
    renderAsOperatorWithLinks([deniedFindingTrailLink]);

    expect(screen.queryByText('연결된 실행 없음')).not.toBeInTheDocument();
    expect(screen.getByTestId('linked-finding-denied')).toBeInTheDocument();
    expect(screen.queryByText('로그 유실 Finding')).not.toBeInTheDocument();
    expect(screen.queryByText('FIN-1200')).not.toBeInTheDocument();
  });

  // #1174b V2-6: the trail renders the shared Task status label, never the raw status.
  it('renders the trail Task status label for a backlog Task', () => {
    vi.mocked(getTask).mockResolvedValue({ ...cachedTask, status: 'backlog' });
    renderAsOperatorWithLinks([
      {
        ...allowedTaskLink,
        target_summary: { ...allowedTaskLink.target_summary, status: 'backlog' },
      },
    ]);

    expect(screen.getAllByText('대기').length).toBeGreaterThan(0);
    expect(screen.queryByText('backlog', { exact: true })).not.toBeInTheDocument();
  });

  it('uses the 50px toolbar height while the VOC detail is loading', () => {
    vi.mocked(useVocDetail).mockReturnValue(
      makeDetailQuery({
        data: undefined,
        isLoading: true,
        isPending: true,
        isSuccess: false,
        status: 'pending',
      }),
    );

    const { container } = renderWithClient(
      <VocDetailPanel vocId={DETAIL_ENVELOPE.id} onClose={vi.fn()} />,
    );

    expect(container.querySelector('.h-toolbar')).toBeInTheDocument();
  });

  it('fails closed while /me is unresolved: no Task fetch or allowed Task fields', () => {
    vi.mocked(useVocDetail).mockReturnValue(
      makeDetailQuery({ data: { ...DETAIL_ENVELOPE, links: [allowedTaskLink] } }),
    );
    vi.mocked(useMeBridge).mockReturnValue(
      makeMeQuery({
        data: undefined,
        isLoading: true,
        isPending: true,
        isSuccess: false,
        status: 'pending',
      }),
    );

    renderWithClient(<VocDetailPanel vocId={DETAIL_ENVELOPE.id} onClose={vi.fn()} />);

    expect(screen.queryByText('내부 Task 제목')).not.toBeInTheDocument();
    expect(screen.queryByText('TASK-SECRET')).not.toBeInTheDocument();
    expect(getTask).not.toHaveBeenCalled();
  });

  it('fails closed for a non-owner User: no Task fetch or allowed Task fields', () => {
    vi.mocked(useVocDetail).mockReturnValue(
      makeDetailQuery({ data: { ...DETAIL_ENVELOPE, links: [allowedTaskLink] } }),
    );
    vi.mocked(useMeBridge).mockReturnValue(
      makeMeQuery({
        data: {
          ...ME_RESPONSE,
          actor: { ...ME_RESPONSE.actor, id: OTHER_ACTOR_ID, role_level: 'user' },
        },
      }),
    );

    renderWithClient(<VocDetailPanel vocId={DETAIL_ENVELOPE.id} onClose={vi.fn()} />);

    expect(screen.queryByText('내부 Task 제목')).not.toBeInTheDocument();
    expect(screen.queryByText('TASK-SECRET')).not.toBeInTheDocument();
    expect(getTask).not.toHaveBeenCalled();
  });

  it('does not consume a cached Task while /me is unresolved', () => {
    vi.mocked(useVocDetail).mockReturnValue(
      makeDetailQuery({ data: { ...DETAIL_ENVELOPE, links: [allowedTaskLink] } }),
    );
    vi.mocked(useMeBridge).mockReturnValue(
      makeMeQuery({
        data: undefined,
        isLoading: true,
        isPending: true,
        isSuccess: false,
        status: 'pending',
      }),
    );
    const queryClient = createQueryClient();
    queryClient.setQueryData(['task', allowedTaskLink.target_id], cachedTask);

    renderWithClient(<VocDetailPanel vocId={DETAIL_ENVELOPE.id} onClose={vi.fn()} />, queryClient);

    expect(screen.queryByText('캐시된 내부 Task 제목')).not.toBeInTheDocument();
    expect(screen.queryByText('done')).not.toBeInTheDocument();
    expect(getTask).not.toHaveBeenCalled();
  });

  it('does not consume a cached Task for a User actor', () => {
    vi.mocked(useVocDetail).mockReturnValue(
      makeDetailQuery({ data: { ...DETAIL_ENVELOPE, links: [allowedTaskLink] } }),
    );
    vi.mocked(useMeBridge).mockReturnValue(
      makeMeQuery({
        data: {
          ...ME_RESPONSE,
          actor: { ...ME_RESPONSE.actor, id: OTHER_ACTOR_ID, role_level: 'user' },
        },
      }),
    );
    const queryClient = createQueryClient();
    queryClient.setQueryData(['task', allowedTaskLink.target_id], cachedTask);

    renderWithClient(<VocDetailPanel vocId={DETAIL_ENVELOPE.id} onClose={vi.fn()} />, queryClient);

    expect(screen.queryByText('캐시된 내부 Task 제목')).not.toBeInTheDocument();
    expect(screen.queryByText('done')).not.toBeInTheDocument();
    expect(getTask).not.toHaveBeenCalled();
  });

  it('renders a cached Task for an operator actor', () => {
    vi.mocked(useVocDetail).mockReturnValue(
      makeDetailQuery({ data: { ...DETAIL_ENVELOPE, links: [allowedTaskLink] } }),
    );
    vi.mocked(useMeBridge).mockReturnValue(
      makeMeQuery({
        data: { ...ME_RESPONSE, actor: { ...ME_RESPONSE.actor, role_level: 'admin' } },
      }),
    );
    const queryClient = createQueryClient();
    queryClient.setQueryData(['task', allowedTaskLink.target_id], cachedTask);

    renderWithClient(<VocDetailPanel vocId={DETAIL_ENVELOPE.id} onClose={vi.fn()} />, queryClient);

    expect(screen.getByText('캐시된 내부 Task 제목')).toBeInTheDocument();
    expect(screen.getByText('완료')).toBeInTheDocument();
    expect(getTask).not.toHaveBeenCalled();
  });

  it('happy path: renders the detail panel with title', () => {
    vi.mocked(useVocDetail).mockReturnValue(makeDetailQuery());
    renderWithClient(<VocDetailPanel vocId="00000000-0000-4000-8000-000000000011" onClose={vi.fn()} />);
    expect(screen.getByText('테스트 VOC 제목')).toBeInTheDocument();
  });

  it('hides the internal conversation tab when the reporter has no operator capability', () => {
    vi.mocked(useVocDetail).mockReturnValue(makeDetailQuery());
    vi.mocked(useMeBridge).mockReturnValue(
      makeMeQuery({
        data: {
          ...ME_RESPONSE,
          actor: { ...ME_RESPONSE.actor, role_level: 'user' },
        },
      }),
    );
    renderWithClient(<VocDetailPanel vocId={DETAIL_ENVELOPE.id} onClose={vi.fn()} />);
    expect(screen.queryByRole('tab', { name: '내부' })).not.toBeInTheDocument();
  });

  it('does not show the internal conversation tab for a viewer with voc.read only', () => {
    vi.mocked(useVocDetail).mockReturnValue(makeDetailQuery());
    permissionStates.set('voc.read', 'approved');
    vi.mocked(useMeBridge).mockReturnValue(
      makeMeQuery({
        data: {
          ...ME_RESPONSE,
          actor: { ...ME_RESPONSE.actor, id: OTHER_ACTOR_ID, role_level: 'user' },
        },
      }),
    );

    renderWithClient(<VocDetailPanel vocId={DETAIL_ENVELOPE.id} onClose={vi.fn()} />);

    expect(screen.queryByRole('tab', { name: '내부' })).not.toBeInTheDocument();
  });

  it('keeps the internal conversation tab for a viewer with approved voc.triage', () => {
    vi.mocked(useVocDetail).mockReturnValue(makeDetailQuery());
    permissionStates.set('voc.triage', 'approved');
    vi.mocked(useMeBridge).mockReturnValue(
      makeMeQuery({
        data: {
          ...ME_RESPONSE,
          actor: { ...ME_RESPONSE.actor, id: OTHER_ACTOR_ID, role_level: 'user' },
        },
      }),
    );

    renderWithClient(<VocDetailPanel vocId={DETAIL_ENVELOPE.id} onClose={vi.fn()} />);

    expect(screen.getByRole('tab', { name: '내부' })).toBeInTheDocument();
    expect(usePermissionCheckBridge).toHaveBeenCalledWith({
      capability: 'voc.triage',
      managedSystemId: DETAIL_ENVELOPE.primary_managed_system_id,
    });
  });

  it('closes a mounted detail when the 시스템 scope changes outside its envelope', async () => {
    vi.mocked(useVocDetail).mockReturnValue(makeDetailQuery());
    const onClose = vi.fn();
    const { rerender } = renderWithClient(
      <VocDetailPanel
        vocId={DETAIL_ENVELOPE.id}
        managedSystemId={DETAIL_ENVELOPE.primary_managed_system_id}
        onClose={onClose}
      />,
    );

    await screen.findByText('테스트 VOC 제목');
    rerender(
      withHost(
        <VocDetailPanel
          vocId={DETAIL_ENVELOPE.id}
          managedSystemId="another-managed-system"
          onClose={onClose}
        />,
        createQueryClient(),
      ),
    );

    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(screen.queryByText('테스트 VOC 제목')).not.toBeInTheDocument();
    expect(screen.queryByText('VOC를 찾을 수 없습니다.')).not.toBeInTheDocument();
  });

  it('keeps a selected detail open for all 시스템', async () => {
    vi.mocked(useVocDetail).mockReturnValue(makeDetailQuery());
    const onClose = vi.fn();
    renderWithClient(<VocDetailPanel vocId={DETAIL_ENVELOPE.id} onClose={onClose} />);

    await screen.findByText('테스트 VOC 제목');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('does not close while detail data is loading', async () => {
    vi.mocked(useVocDetail).mockReturnValue(
      makeDetailQuery({
        isLoading: true,
        isPending: true,
        isSuccess: false,
        status: 'pending',
      }),
    );
    const onClose = vi.fn();
    renderWithClient(
      <VocDetailPanel
        vocId={DETAIL_ENVELOPE.id}
        managedSystemId="another-managed-system"
        onClose={onClose}
      />,
    );

    await screen.findByLabelText('VOC 상세 불러오는 중');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('keeps a selected detail open when its 시스템 scope remains the same', async () => {
    vi.mocked(useVocDetail).mockReturnValue(makeDetailQuery());
    const onClose = vi.fn();
    const { rerender } = renderWithClient(
      <VocDetailPanel
        vocId={DETAIL_ENVELOPE.id}
        managedSystemId={DETAIL_ENVELOPE.primary_managed_system_id}
        onClose={onClose}
      />,
    );

    await screen.findByText('테스트 VOC 제목');
    rerender(
      <QueryClientProvider client={createQueryClient()}>
        <VocDetailPanel
          vocId={DETAIL_ENVELOPE.id}
          managedSystemId={DETAIL_ENVELOPE.primary_managed_system_id}
          onClose={onClose}
        />
      </QueryClientProvider>,
    );

    expect(screen.getByText('테스트 VOC 제목')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('loading state: renders skeletons instead of content', () => {
    vi.mocked(useVocDetail).mockReturnValue(
      makeDetailQuery({
        isLoading: true,
        isPending: true,
        isSuccess: false,
        status: 'pending',
        data: undefined,
      }),
    );
    const { container } = renderWithClient(
      <VocDetailPanel vocId="00000000-0000-4000-8000-000000000011" onClose={vi.fn()} />,
    );
    expect(container.querySelector('.animate-pulse')).not.toBeNull();
    expect(screen.queryByText('테스트 VOC 제목')).not.toBeInTheDocument();
  });

  it('404 state: renders DetailPanelNotFound', () => {
    vi.mocked(useVocDetail).mockReturnValue(
      makeDetailQuery({
        isError: true,
        isSuccess: false,
        isLoading: false,
        isPending: false,
        status: 'error',
        error: { code: 'not_found.record' } as unknown as Error,
        data: undefined,
      }),
    );
    renderWithClient(<VocDetailPanel vocId="00000000-0000-4000-8000-000000000011" onClose={vi.fn()} />);
    expect(screen.getByText('VOC를 찾을 수 없습니다.')).toBeInTheDocument();
  });

  it('summary envelope: renders PermissionBlockedPanel', () => {
    const summaryData = {
      id: '00000000-0000-4000-8000-000000000011',
      display_id: 'VOC-0001',
      primary_managed_system_id: 'ms-1',
      reporter_facing_status: 'received',
      created_at: '2026-05-01T00:00:00Z',
      permission_decisions: {
        _self: { state: 'blocked_not_requestable', reason: 'explicit_deny' },
      },
    };
    vi.mocked(useVocDetail).mockReturnValue(
      makeDetailQuery({ data: summaryData as unknown as typeof DETAIL_ENVELOPE }),
    );
    vi.mocked(useMeBridge).mockReturnValue(makeMeQuery());

    renderWithClient(<VocDetailPanel vocId="00000000-0000-4000-8000-000000000011" onClose={vi.fn()} />);
    // PermissionBlockedPanel renders; title should NOT be present
    expect(screen.queryByText('테스트 VOC 제목')).not.toBeInTheDocument();
  });

  it('summary envelope: live read-service _self renders request_access, not a scope line', () => {
    const managedSystemId = '01919b8c-0000-7000-8000-0000000000aa';
    // Exact object built by apps/platform-api/src/modules/voc/read-service.ts (summary path).
    // Adapter is the real getSummarySelfDecision — this file's mock only replaces
    // getPermissionDecision, which the summary view does not call.
    const summaryData = {
      id: '01919b8c-0000-7000-8000-0000000000bb',
      display_id: 'VOC-0001',
      primary_managed_system_id: managedSystemId,
      reporter_facing_status: 'received',
      created_at: '2026-05-01T00:00:00.000Z',
      permission_decisions: {
        _self: {
          state: 'request_access',
          requestable_permission: {
            permission: 'voc.read',
            managed_system_id: managedSystemId,
            reason_required: false,
          },
        },
      },
    };
    vi.mocked(useVocDetail).mockReturnValue(
      makeDetailQuery({ data: summaryData as unknown as typeof DETAIL_ENVELOPE }),
    );

    const { container } = renderWithClient(
      <VocDetailPanel vocId="01919b8c-0000-7000-8000-0000000000bb" onClose={vi.fn()} />,
    );

    expect(container.querySelector('[data-state="request_access"]')).not.toBeNull();
    expect(screen.getByText('이 항목에 접근하려면 권한 요청이 필요합니다.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '권한 요청하기' })).not.toBeInTheDocument();
    expect(screen.queryByText('voc.read')).not.toBeInTheDocument();
    expect(screen.queryByText('권한 결정 데이터를 해석할 수 없습니다.')).not.toBeInTheDocument();
    expect(screen.queryByText('테스트 VOC 제목')).not.toBeInTheDocument();
  });

  it('calls onClose when DetailPanelNotFound clear button is clicked', () => {
    const onClose = vi.fn();
    vi.mocked(useVocDetail).mockReturnValue(
      makeDetailQuery({
        isError: true,
        isSuccess: false,
        isLoading: false,
        isPending: false,
        status: 'error',
        error: { code: 'not_found.record' } as unknown as Error,
        data: undefined,
      }),
    );
    renderWithClient(<VocDetailPanel vocId="00000000-0000-4000-8000-000000000011" onClose={onClose} />);
    screen.getByRole('button', { name: '선택 해제' }).click();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('does not render an empty related-entity section in the happy path', () => {
    vi.mocked(useVocDetail).mockReturnValue(makeDetailQuery());
    renderWithClient(<VocDetailPanel vocId="00000000-0000-4000-8000-000000000011" onClose={vi.fn()} />);
    expect(screen.getByRole('heading', { name: '분류 (읽기 전용)' })).toBeInTheDocument();
    // #679 FIX2: the reference's relaxed 'BODY' variance is superseded by the
    // Korean-chrome policy; the label is 본문.
    expect(screen.getByText('본문')).toBeInTheDocument();
    expect(screen.getByText('연결된 실행')).toBeInTheDocument();
    expect(screen.queryByText('관련 엔티티')).not.toBeInTheDocument();
    expect(screen.getByText('대화')).toBeInTheDocument();
  });

  it('only renders the same-Managed-System section navigation entry and anchor when peers render', () => {
    vi.mocked(useVocDetail).mockReturnValue(makeDetailQuery());
    const { container, rerender } = renderWithClient(
      <VocDetailPanel vocId="00000000-0000-4000-8000-000000000011" onClose={vi.fn()} />,
    );

    expect(
      screen.queryByRole('button', { name: '같은 시스템의 VOC' }),
    ).not.toBeInTheDocument();
    expect(container.querySelector('[data-anchor="similar"]')).toBeNull();

    vi.mocked(useVocDetail).mockReturnValue(
      makeDetailQuery({
        data: {
          ...DETAIL_ENVELOPE,
          similar_count: 1,
          similar: {
            items: [
              {
                id: '00000000-0000-0000-0000-000000000002',
                display_id: 'VOC-0002',
                title: '유사 VOC 제목',
                reporter_facing_status: 'reviewing',
                severity: 'medium',
              },
            ],
          },
        },
      }),
    );
    rerender(
      <QueryClientProvider client={new QueryClient()}>
        <VocDetailPanel vocId="00000000-0000-4000-8000-000000000011" onClose={vi.fn()} />
      </QueryClientProvider>,
    );

    fireEvent.keyDown(screen.getByRole('button', { name: /더보기/ }), { key: 'Enter' });
    expect(screen.getByRole('menuitem', { name: '같은 시스템의 VOC' })).toBeInTheDocument();
    expect(screen.getByLabelText('같은 시스템의 VOC 1건')).toBeInTheDocument();
    expect(container.querySelector('[data-anchor="similar"]')).not.toBeNull();
  });

  it('puts 본문 and 대화 in overflow while keeping the dead Internal anchor absent', async () => {
    const { container } = renderWithClient(
      <VocDetailPanel vocId={DETAIL_ENVELOPE.id} onClose={vi.fn()} />,
    );

    expect(container.querySelector('[data-anchor="internal"]')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Description' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Conversation' })).toBeNull();
    // Radix's DropdownMenuTrigger opens on `pointerdown`, which jsdom cannot
    // synthesise convincingly — fireEvent.click leaves aria-expanded="false".
    // Driving it by keyboard matches this repo's established pattern (see
    // packages/feature/screens/src/lib/layout/__tests__/AppRail.test.tsx openAccountMenu).
    fireEvent.keyDown(screen.getByRole('button', { name: /더보기/ }), { key: 'Enter' });
    expect(screen.getByRole('menuitem', { name: '본문' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: '대화' })).toBeInTheDocument();
  });

  it('submits an inline Task Request draft from the footer button for an admin actor', async () => {
    vi.mocked(useMeBridge).mockReturnValue(
      makeMeQuery({
        data: { ...ME_RESPONSE, actor: { ...ME_RESPONSE.actor, role_level: 'admin' } },
      }),
    );
    const { container } = renderWithClient(
      <VocDetailPanel vocId={DETAIL_ENVELOPE.id} onClose={vi.fn()} />,
    );

    // Exactly one bottom action bar — the old design rendered NextActionFooter
    // and a second bordered CTA row as two separate stacked footers (#519).
    expect(container.querySelectorAll('.sticky.bottom-0')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Finding 생성' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Task 요청' }));
    const draft = await screen.findByRole('region', { name: 'Task 요청 초안' });
    expect(draft).toHaveTextContent('출처 VOC-0001 · VOC');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    fireEvent.change(screen.getByTestId('request-task-requested-outcome-input'), {
      target: { value: 'Reduce repeated support contacts' },
    });
    fireEvent.click(screen.getByTestId('request-task-submit'));
    await waitFor(() =>
      expect(apiClientMock).toHaveBeenCalledWith(
        'POST',
        `/vocs/${DETAIL_ENVELOPE.id}/request-task`,
        expect.objectContaining({
          body: {
            evidence_summary: `VOC ${DETAIL_ENVELOPE.display_id}: ${DETAIL_ENVELOPE.title}`,
            requested_outcome: 'Reduce repeated support contacts',
          },
          idempotencyKey: expect.any(String),
        }),
      ),
    );
    await waitFor(() => expect(screen.queryByTestId('request-task-draft')).not.toBeInTheDocument());
  });

  it('opens the Create Finding flow from the primary footer button for an admin actor', () => {
    vi.mocked(useMeBridge).mockReturnValue(
      makeMeQuery({
        data: { ...ME_RESPONSE, actor: { ...ME_RESPONSE.actor, role_level: 'admin' } },
      }),
    );
    renderWithClient(<VocDetailPanel vocId={DETAIL_ENVELOPE.id} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Finding 생성' }));
    expect(document.querySelector('[role="dialog"]')).toBeInTheDocument();
  });

  it('omits footer actions for a plain user actor', () => {
    vi.mocked(useMeBridge).mockReturnValue(
      makeMeQuery({
        data: { ...ME_RESPONSE, actor: { ...ME_RESPONSE.actor, role_level: 'user' } },
      }),
    );
    renderWithClient(<VocDetailPanel vocId={DETAIL_ENVELOPE.id} onClose={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Finding 생성' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Task 요청' })).not.toBeInTheDocument();
    expect(screen.queryByText('다음 액션 없음')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '추가 작업' })).toBeNull();
  });

  it('#337: reporter-arm envelope omits 분류, Similar, and their navigation entries', async () => {
    const {
      analytics_area_id: _analyticsAreaId,
      owner_user_id: _ownerUserId,
      owner_team_id: _ownerTeamId,
      similar_count: _similarCount,
      similar: _similar,
      ...reporterArmEnvelope
    } = DETAIL_ENVELOPE;
    vi.mocked(useVocDetail).mockReturnValue(makeDetailQuery({ data: reporterArmEnvelope }));

    renderWithClient(<VocDetailPanel vocId={DETAIL_ENVELOPE.id} onClose={vi.fn()} />);

    await screen.findByText('테스트 VOC 제목');
    expect(screen.queryByText('분류 (읽기 전용)')).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/같은 시스템의 VOC/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '분류' })).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: '같은 시스템의 VOC' }),
    ).not.toBeInTheDocument();
  });

  it('#337: treats a half-redacted envelope as the reporter arm', async () => {
    // The backend drops the peer fields together, so a partial envelope means a
    // contract has drifted. Fail closed rather than rendering internal triage
    // because one of the two keys happened to survive.
    const { similar_count: _similarCount, ...halfRedacted } = DETAIL_ENVELOPE;
    vi.mocked(useVocDetail).mockReturnValue(makeDetailQuery({ data: halfRedacted }));

    renderWithClient(<VocDetailPanel vocId={DETAIL_ENVELOPE.id} onClose={vi.fn()} />);

    await screen.findByText('테스트 VOC 제목');
    expect(screen.queryByText('분류 (읽기 전용)')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '분류' })).not.toBeInTheDocument();
  });

  it('#337: scoped envelope renders 분류 and Similar with their navigation entries', async () => {
    const user = userEvent.setup();
    vi.mocked(useVocDetail).mockReturnValue(
      makeDetailQuery({
        data: {
          ...DETAIL_ENVELOPE,
          similar_count: 1,
          similar: {
            items: [
              {
                id: '00000000-0000-0000-0000-000000000002',
                display_id: 'VOC-0002',
                title: '유사 VOC 제목',
                reporter_facing_status: 'reviewing',
                severity: 'medium',
              },
            ],
          },
        },
      }),
    );

    const { container } = renderWithClient(
      <VocDetailPanel vocId={DETAIL_ENVELOPE.id} onClose={vi.fn()} />,
    );

    await screen.findByText('테스트 VOC 제목');
    expect(screen.getByRole('heading', { name: '분류 (읽기 전용)' })).toBeInTheDocument();
    expect(screen.getByLabelText('같은 시스템의 VOC 1건')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '분류' })).toBeInTheDocument();
    for (const label of ['요약', '분류', '이력', '작성']) {
      expect(screen.getByRole('button', { name: label })).toBeInTheDocument();
    }
    expect(
      screen.queryByRole('button', { name: '같은 시스템의 VOC' }),
    ).not.toBeInTheDocument();
    const moreButton = screen.getByRole('button', { name: /더보기/ });
    expect(moreButton).toBeInTheDocument();
    const scrollContainer = container.querySelector<HTMLElement>(
      '[data-testid="voc-detail-panel"] .overflow-y-auto',
    );
    if (!scrollContainer) throw new Error('detail scroll container not found');
    const scrollTo = vi.fn();
    Object.defineProperty(scrollContainer, 'scrollTo', { configurable: true, value: scrollTo });

    fireEvent.keyDown(moreButton, { key: 'Enter' });
    const descriptionItem = screen.getByRole('menuitem', { name: '본문' });
    const similarItem = screen.getByRole('menuitem', { name: '같은 시스템의 VOC' });
    expect(descriptionItem).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(similarItem).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(scrollTo).toHaveBeenCalledOnce();
  });

  it('renders me.display_name when me matches reporter', () => {
    vi.mocked(useVocDetail).mockReturnValue(
      makeDetailQuery({ data: { ...DETAIL_ENVELOPE, reporter_id: ME_RESPONSE.actor.id } }),
    );
    renderWithClient(<VocDetailPanel vocId="00000000-0000-4000-8000-000000000011" onClose={vi.fn()} />);
    expect(screen.getAllByText('김개발').length).toBeGreaterThan(0);
  });

  it('navigates to a selected similar VOC while preserving list search state', () => {
    const peerId = '00000000-0000-0000-0000-000000000002';
    vi.mocked(useVocDetail).mockReturnValue(
      makeDetailQuery({
        data: {
          ...DETAIL_ENVELOPE,
          similar_count: 1,
          similar: {
            items: [
              {
                id: peerId,
                display_id: 'VOC-0002',
                title: '유사 VOC 제목',
                reporter_facing_status: 'reviewing',
                severity: 'medium',
              },
            ],
          },
        },
      }),
    );
    hostSearch = { view: 'inbox', tab: 'similar' };
    renderWithClient(<VocDetailPanel vocId="00000000-0000-4000-8000-000000000011" onClose={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: /VOC-0002 유사 VOC 제목/i }));

    expect(navigate).toHaveBeenCalledOnce();
    expect(navigate).toHaveBeenCalledWith(`/vocs?view=inbox&tab=similar&selected=${peerId}`);
  });

  describe('moves through the host seam', () => {
    const clusterId = '77777777-7777-4777-8777-777777777777';

    function renderClusterTrail() {
      const cluster = {
        type: 'voc_cluster' as const,
        id: clusterId,
        display_id: 'CLU-1225',
        title: '공통 장애 반복 VOC',
        summary: null,
        status: 'draft',
        primary_managed_system_id: DETAIL_ENVELOPE.primary_managed_system_id,
      };
      const direct = allowedFindingTrailLink('evidence_of');
      if (direct.visibility_state !== 'allowed') throw new Error('expected allowed fixture');
      const inherited: EntityLinkDto = {
        ...direct,
        source_type: 'voc_cluster',
        source_id: clusterId,
        source_summary: cluster,
      };
      vi.mocked(useVocDetail).mockReturnValue(
        makeDetailQuery({
          data: {
            ...DETAIL_ENVELOPE,
            links: [],
            linked_execution: {
              findingRef: { type: 'finding', id: FINDING_TRAIL_ID },
              taskRef: null,
              trails: [{ origin: 'cluster', cluster, links: [inherited] }],
            },
          },
        }),
      );
      vi.mocked(useMeBridge).mockReturnValue(
        makeMeQuery({
          data: {
            ...ME_RESPONSE,
            actor: { ...ME_RESPONSE.actor, id: OTHER_ACTOR_ID, role_level: 'developer' },
          },
        }),
      );
      renderWithClient(<VocDetailPanel vocId={DETAIL_ENVELOPE.id} onClose={vi.fn()} />);
    }

    it('opens the linked 반복 VOC as a path, not a search key', async () => {
      renderClusterTrail();

      await userEvent.click(screen.getByRole('button', { name: /공통 장애 반복 VOC/ }));

      expect(navigate).toHaveBeenCalledWith(`/voc-clusters/${clusterId}`);
    });

    it('opens the triage console keeping the current search and setting view and selected', async () => {
      permissionStates.set('voc.triage', 'approved');
      hostSearch = { view: 'inbox', tab: 'similar' };
      vi.mocked(useVocDetail).mockReturnValue(makeDetailQuery());
      renderWithClient(<VocDetailPanel vocId={DETAIL_ENVELOPE.id} onClose={vi.fn()} />);

      await userEvent.click(screen.getByTestId('triage-open-console'));

      expect(navigate).toHaveBeenCalledWith(
        `/vocs?view=triage&tab=similar&selected=${DETAIL_ENVELOPE.id}`,
      );
    });

    it('offers no control for a destination the host cannot link to', () => {
      permissionStates.set('voc.triage', 'approved');
      hostCanLink = (to) => to.startsWith('/vocs') && !to.includes('view=triage');
      renderClusterTrail();

      expect(screen.getByText('공통 장애 반복 VOC')).toBeInTheDocument();
      expect(screen.getByText('로그 유실 Finding')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /공통 장애 반복 VOC/ })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /로그 유실 Finding/ })).not.toBeInTheDocument();
      expect(screen.queryByTestId('triage-open-console')).not.toBeInTheDocument();
    });

    it.each([
      { linkable: 'task', taskButton: true, requestButton: false },
      { linkable: 'request', taskButton: false, requestButton: true },
    ])(
      'decides each trail node on its own destination: only $linkable is linkable',
      ({ linkable, taskButton, requestButton }) => {
        const requestId = '88888888-8888-4888-8888-888888888888';
        const base = allowedFindingTrailLink('evidence_of');
        const requestLink = {
          ...base,
          id: 'request-link-1',
          target_type: 'task_request' as const,
          target_id: requestId,
          relation_type: 'requested_task' as const,
          target_summary: {
            type: 'task_request' as const,
            id: requestId,
            display_id: 'REQ-1225',
            source_type: 'voc',
            source_id: DETAIL_ENVELOPE.id,
            evidence_summary: '증거',
            requested_outcome: 'Request만 있는 후속 조치',
            status: 'pending_review',
            primary_managed_system_id: DETAIL_ENVELOPE.primary_managed_system_id,
            requester_actor_id: OTHER_ACTOR_ID,
          },
        } as EntityLinkDto;
        const taskLink: EntityLinkDto = {
          ...allowedTaskLink,
          id: 'task-link-1',
          source_type: 'task_request',
          source_id: requestId,
          relation_type: 'converted_to',
          target_summary: { ...allowedTaskLink.target_summary, status: 'doing' },
        };
        hostCanLink = (to) =>
          linkable === 'task' ? to.startsWith('/tasks?param=') : to.includes('view=requests');
        vi.mocked(useVocDetail).mockReturnValue(
          makeDetailQuery({
            data: {
              ...DETAIL_ENVELOPE,
              links: [],
              linked_execution: {
                findingRef: null,
                taskRef: null,
                trails: [
                  { origin: 'direct', links: [requestLink] },
                  { origin: 'cluster', links: [taskLink] },
                ],
              },
            },
          }),
        );
        vi.mocked(useMeBridge).mockReturnValue(
          makeMeQuery({
            data: {
              ...ME_RESPONSE,
              actor: { ...ME_RESPONSE.actor, id: OTHER_ACTOR_ID, role_level: 'developer' },
            },
          }),
        );
        renderWithClient(<VocDetailPanel vocId={DETAIL_ENVELOPE.id} onClose={vi.fn()} />);

        expect(screen.getByText('Request만 있는 후속 조치')).toBeInTheDocument();
        const trails = screen.getAllByTestId('voc-follow-up-trail').map((el) => within(el));
        const buttons = (name: RegExp) =>
          trails.flatMap((trail) => trail.queryAllByRole('button', { name }));
        expect(buttons(/내부 Task 제목/).length > 0).toBe(taskButton);
        expect(buttons(/Request만 있는 후속 조치/).length > 0).toBe(requestButton);
        expect(trails.some((trail) => trail.queryAllByText('내부 Task 제목').length > 0)).toBe(
          true,
        );
      },
    );

    it('draws only the similar VOC rows the host can open as controls', () => {
      const other = '00000000-0000-0000-0000-000000000002';
      hostCanLink = (to) => to.includes(`selected=${other}`);
      const item = (id: string, displayId: string, title: string) => ({
        id,
        display_id: displayId,
        title,
        reporter_facing_status: 'reviewing' as const,
        severity: 'medium' as const,
      });
      vi.mocked(useVocDetail).mockReturnValue(
        makeDetailQuery({
          data: {
            ...DETAIL_ENVELOPE,
            similar_count: 2,
            similar: {
              items: [
                item(other, 'VOC-0002', '열리는 유사 VOC'),
                item('00000000-0000-0000-0000-000000000003', 'VOC-0003', '막힌 유사 VOC'),
              ],
            },
          },
        }),
      );
      renderWithClient(<VocDetailPanel vocId="00000000-0000-4000-8000-000000000011" onClose={vi.fn()} />);

      expect(screen.getByRole('button', { name: /VOC-0002 열리는 유사 VOC/ })).toBeInTheDocument();
      expect(screen.getByText('막힌 유사 VOC')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /막힌 유사 VOC/ })).not.toBeInTheDocument();
    });

    it('draws similar VOC rows as plain text when the host cannot open another VOC', () => {
      hostCanLink = () => false;
      vi.mocked(useVocDetail).mockReturnValue(
        makeDetailQuery({
          data: {
            ...DETAIL_ENVELOPE,
            similar_count: 1,
            similar: {
              items: [
                {
                  id: '00000000-0000-0000-0000-000000000002',
                  display_id: 'VOC-0002',
                  title: '유사 VOC 제목',
                  reporter_facing_status: 'reviewing',
                  severity: 'medium',
                },
              ],
            },
          },
        }),
      );
      renderWithClient(<VocDetailPanel vocId="00000000-0000-4000-8000-000000000011" onClose={vi.fn()} />);

      expect(screen.getByText('유사 VOC 제목')).toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: /VOC-0002 유사 VOC 제목/i }),
      ).not.toBeInTheDocument();
    });

    it('shows the copy-link action only when the host has an address for the VOC', () => {
      vi.mocked(useVocDetail).mockReturnValue(makeDetailQuery());
      const { unmount } = renderWithClient(
        <VocDetailPanel vocId={DETAIL_ENVELOPE.id} onClose={vi.fn()} />,
      );
      expect(screen.getByRole('button', { name: '링크 복사' })).toBeInTheDocument();
      unmount();

      hostAbsoluteHref = () => null;
      renderWithClient(<VocDetailPanel vocId={DETAIL_ENVELOPE.id} onClose={vi.fn()} />);
      expect(screen.queryByRole('button', { name: '링크 복사' })).not.toBeInTheDocument();
    });
  });

  // REV-1 #6: dirty composer close must show DirtyConfirmation, not call onClose immediately.
  it('#6 dirty composer close: shows DirtyConfirmation before closing panel', async () => {
    vi.mocked(useVocDetail).mockReturnValue(makeDetailQuery());
    const onClose = vi.fn();
    renderWithClient(<VocDetailPanel vocId="00000000-0000-4000-8000-000000000011" onClose={onClose} />);

    // Mark composer dirty via stub trigger
    fireEvent.click(screen.getByTestId('composer-dirty-trigger'));

    // Click the DetailHeader close button (aria-label "닫기" on the X icon button)
    const closeBtn = screen.getByRole('button', { name: /닫기|패널 닫기|close/i });
    fireEvent.click(closeBtn);

    // DirtyConfirmation should appear; onClose NOT called yet
    await waitFor(() => {
      expect(screen.getByText('변경사항이 저장되지 않았습니다')).toBeInTheDocument();
    });
    expect(onClose).not.toHaveBeenCalled();
  });
});
