import type { ActorListItem, TaskDto, TaskRequestDto } from '@ap/feature-shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import type * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiMocks = vi.hoisted(() => ({
  resolveActors: vi.fn(),
  convertTaskRequest: vi.fn(),
  listTaskAssigneeCandidates: vi.fn(),
  workspaceActors: [] as ActorListItem[],
  notify: vi.fn(),
  notifyError: vi.fn(),
}));

vi.mock('../../../../../lib/api/actors', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../../lib/api/actors')>()),
  resolveActors: (...args: unknown[]) => apiMocks.resolveActors(...args),
  listTaskAssigneeCandidates: (...args: unknown[]) => apiMocks.listTaskAssigneeCandidates(...args),
}));
vi.mock('../../../../../lib/api/tasks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../../lib/api/tasks')>()),
  convertTaskRequest: (...args: unknown[]) => apiMocks.convertTaskRequest(...args),
  listTasks: vi.fn(async () => ({ items: [] })),
}));
vi.mock('../../../../../lib/api/task-requests', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../../lib/api/task-requests')>()),
  fetchTaskRequests: vi.fn(async () => ({
    items: [BASE_REQUEST],
    next_cursor: null,
    summary: { all: 1, pending_review: 0, needs_more_evidence: 0, approved: 0, rejected: 0, converted: 1 },
  })),
  getTaskRequest: vi.fn(),
}));
vi.mock('../../../../../lib/api/registry-reads', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../../lib/api/registry-reads')>()),
  fetchAnalyticsAreas: vi.fn(async () => ({ items: [] })),
  fetchManagedSystems: vi.fn(async () => ({ items: [] })),
}));
vi.mock('../../../../../lib/api/milestones', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../../lib/api/milestones')>()),
  listMilestones: vi.fn(async () => ({ items: [] })),
}));
vi.mock('../../../../../lib/cross-system/useWorkspaceActors', () => ({
  useWorkspaceActors: () => ({ actors: apiMocks.workspaceActors, isPending: false, isError: false }),
}));
vi.mock('../../../../../lib/host/host-seam', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../../lib/host/host-seam')>()),
  useHostSeam: () => ({
    navigate: vi.fn(),
    canLink: () => false,
    notifySuccess: vi.fn(),
    notifyError: apiMocks.notifyError,
    hostOwnsTitle: false,
  }),
  useHostNotice: () => ({ notify: apiMocks.notify }),
  useHostTitle: () => undefined,
}));
vi.mock('../../../../findings/hooks/useFindingDetail', () => ({
  useFindingDetail: () => ({ data: null }),
}));
vi.mock('../useTaskRequestPanelController', () => ({
  useTaskRequestPanelController: () => ({
    sourceFindingQuery: { data: undefined },
    conversion: {
      open: false,
      setOpen: vi.fn(),
      canConvert: false,
      canAssign: undefined,
      assigneeCandidates: { kind: 'ready', actors: [] },
      assigneeId: '',
      setAssigneeId: vi.fn(),
      assigneeSelectionUnavailable: false,
      titleInputRef: { current: null },
      analyticsAreaSelection: { kind: 'none' },
      analyticsAreaUnresolvedReason: null,
      teamId: '',
    },
    link: {
      open: true,
      setOpen: vi.fn(),
      canLinkExisting: true,
      isTasksLoading: false,
      inScopeTasks: [],
      link: vi.fn(),
    },
    resultingTask: null,
    taskForOutcome: null,
  }),
}));

import { TaskRequestConversionForm } from '../TaskRequestConversionForm';
import { TaskRequestDecisionSection } from '../TaskRequestDecisionSection';
import { TaskRequestPanelBody } from '../TaskRequestPanelParts';
import { TaskRequestPropertiesSection } from '../TaskRequestPropertiesSection';
import { type NameMaps, TaskRequestRow } from '../TaskRequestRow';
import { useTaskRequestConversion } from '../useTaskRequestConversion';
import { TaskRequestsScreen } from '../../TaskRequestsScreen';

const REQUESTER_ID = '20000000-0000-4000-8000-000000000002';
const ASSIGNED_ID = '60000000-0000-4000-8000-000000000006';
const DECIDER_ID = '70000000-0000-4000-8000-000000000007';
const ASSIGNEE_ID = '80000000-0000-4000-8000-000000000008';
const BARE_UUID = '99999999-9999-4999-8999-999999999999';

const BASE_REQUEST: TaskRequestDto = {
  id: '10000000-0000-4000-8000-000000000001',
  workspace_id: '90000000-0000-4000-8000-000000000009',
  display_id: 'REQ-42',
  source_type: 'finding',
  source_id: '40000000-0000-4000-8000-000000000004',
  primary_managed_system_id: '30000000-0000-4000-8000-000000000003',
  evidence_summary: '쿼리 플랜 개선 필요',
  requested_outcome: 'Task 전환 검토',
  requester_actor_id: REQUESTER_ID,
  status: 'converted',
  assigned_reviewer_actor_id: ASSIGNED_ID,
  assigned_reviewer_team_id: null,
  reviewer_actor_id: DECIDER_ID,
  decision_reason: '전환 승인',
  decided_at: '2026-07-11T00:00:00.000Z',
  created_at: '2026-07-10T00:00:00.000Z',
  updated_at: '2026-07-11T00:00:00.000Z',
};

const INVALID_NAMES = [
  ['blank', ''],
  ['whitespace-only', '   '],
  ['bare UUID', BARE_UUID],
] as const;

function withClient(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{ui}</QueryClientProvider>;
}

beforeEach(() => {
  apiMocks.resolveActors.mockReset();
  apiMocks.convertTaskRequest.mockReset();
  apiMocks.listTaskAssigneeCandidates.mockReset();
  apiMocks.notify.mockReset();
  apiMocks.notifyError.mockReset();
  apiMocks.workspaceActors = [];
});

describe('TaskRequestRow unchecked person labels sweep', () => {
  it.each(INVALID_NAMES)(
    'validates assigned reviewer and decider when display_name is %s (with and without email)',
    (_kind, rawName) => {
      const { rerender } = render(
        <TaskRequestRow
          item={BASE_REQUEST}
          selected={false}
          names={{
            actorsById: {
              [REQUESTER_ID]: { id: REQUESTER_ID, display_name: rawName },
              [ASSIGNED_ID]: { id: ASSIGNED_ID, display_name: rawName, email: 'assigned.kim@example.test' },
              [DECIDER_ID]: { id: DECIDER_ID, display_name: rawName },
            },
            managedSystemsById: {},
          }}
          onSelect={() => undefined}
        />,
      );

      expect(screen.getByText(/검토 담당 assigned\.kim/)).toBeInTheDocument();
      expect(screen.getByText(/결정 · 이름 확인 불가/)).toBeInTheDocument();
      expect(document.body.textContent).not.toContain(BARE_UUID);

      rerender(
        <TaskRequestRow
          item={BASE_REQUEST}
          selected={false}
          names={{
            actorsById: {
              [REQUESTER_ID]: { id: REQUESTER_ID, display_name: rawName },
              [ASSIGNED_ID]: { id: ASSIGNED_ID, display_name: rawName },
              [DECIDER_ID]: { id: DECIDER_ID, display_name: rawName, email: 'decider.lee@example.test' },
            },
            managedSystemsById: {},
          }}
          onSelect={() => undefined}
        />,
      );

      expect(screen.getByText(/검토 담당 이름 확인 불가/)).toBeInTheDocument();
      expect(screen.getByText(/결정 · decider\.lee/)).toBeInTheDocument();
      expect(document.body.textContent).not.toContain(BARE_UUID);
    },
  );

  it('shows «…» for assigned reviewer and decider while pending and updates on late response', () => {
    const view = render(
      <TaskRequestRow
        item={BASE_REQUEST}
        selected={false}
        names={{ actorsById: {}, managedSystemsById: {}, actorsPending: true }}
        onSelect={() => undefined}
      />,
    );

    expect(screen.getByText(/검토 담당 …/)).toBeInTheDocument();
    expect(screen.getByText(/결정 · …/)).toBeInTheDocument();
    expect(screen.queryByText('이름 확인 불가')).not.toBeInTheDocument();

    view.rerender(
      <TaskRequestRow
        item={BASE_REQUEST}
        selected={false}
        names={{
          actorsById: {
            [REQUESTER_ID]: { id: REQUESTER_ID, display_name: '김요청' },
            [ASSIGNED_ID]: { id: ASSIGNED_ID, display_name: '박배정' },
            [DECIDER_ID]: { id: DECIDER_ID, display_name: '이결정' },
          },
          managedSystemsById: {},
          actorsPending: false,
        }}
        onSelect={() => undefined}
      />,
    );

    expect(screen.getByText(/검토 담당 박배정/)).toBeInTheDocument();
    expect(screen.getByText(/결정 · 이결정/)).toBeInTheDocument();
  });
});

describe('TaskRequestPanelBody, Outcome, and Properties unchecked person labels sweep', () => {
  it.each(INVALID_NAMES)(
    'validates requester, decider, and assigned reviewer in panel, outcome, properties, and audit for %s names',
    (_kind, rawName) => {
      const names: NameMaps = {
        actorsById: {
          [REQUESTER_ID]: { id: REQUESTER_ID, display_name: rawName, email: 'req.user@example.test' },
          [ASSIGNED_ID]: { id: ASSIGNED_ID, display_name: rawName },
          [DECIDER_ID]: { id: DECIDER_ID, display_name: rawName },
        },
        managedSystemsById: {},
      };
      render(
        withClient(
          <TaskRequestPanelBody readReady
            item={BASE_REQUEST}
            names={names}
            currentActorId={null}
            currentRole="admin"
            onClose={() => undefined}
          />,
        ),
      );

      expect(screen.getAllByText('req.user').length).toBeGreaterThanOrEqual(2);
      expect(screen.getAllByText('이름 확인 불가').length).toBeGreaterThanOrEqual(4);
      expect(document.body.textContent).not.toContain(BARE_UUID);
      expect(document.body.textContent).not.toContain('알 수 없는 사용자');
    },
  );

  it('shows «…» while pending in panel and properties and updates when actors arrive late', () => {
    const view = render(
      withClient(
        <TaskRequestPanelBody readReady
          item={BASE_REQUEST}
          names={{ actorsById: {}, managedSystemsById: {}, actorsPending: true }}
          currentActorId={null}
          currentRole="admin"
          onClose={() => undefined}
        />,
      ),
    );

    expect(screen.getAllByText('…').length).toBeGreaterThanOrEqual(4);
    expect(screen.queryByText('이름 확인 불가')).not.toBeInTheDocument();

    view.rerender(
      withClient(
        <TaskRequestPanelBody readReady
          item={BASE_REQUEST}
          names={{
            actorsById: {
              [REQUESTER_ID]: { id: REQUESTER_ID, display_name: '김요청' },
              [ASSIGNED_ID]: { id: ASSIGNED_ID, display_name: '박배정' },
              [DECIDER_ID]: { id: DECIDER_ID, display_name: '이결정', email: 'decider@example.test' },
            },
            managedSystemsById: {},
            actorsPending: false,
          }}
          currentActorId={null}
          currentRole="admin"
          onClose={() => undefined}
        />,
      ),
    );

    expect(screen.getAllByText('김요청').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText('박배정')).toBeInTheDocument();
    expect(screen.getAllByText('이결정').length).toBeGreaterThanOrEqual(3);
  });

  it.each(INVALID_NAMES)(
    'validates decider UserChip in TaskRequestPropertiesSection when display_name is %s',
    (_kind, rawName) => {
      render(
        withClient(
        <TaskRequestPropertiesSection assign={undefined}
          item={BASE_REQUEST}
          names={{ actorsById: {}, managedSystemsById: {} }}
          reviewer={{ id: DECIDER_ID, display_name: rawName, email: 'chip.decider@example.test' }}
        />),
      );

      expect(screen.getByText('chip.decider')).toBeInTheDocument();
      expect(document.body.textContent).not.toContain(BARE_UUID);
    },
  );
});

describe('TaskRequestDecisionSection and TaskRequestConversionForm unchecked person labels sweep', () => {
  const inScopeTask = {
    id: '50000000-0000-4000-8000-000000000005',
    display_id: 'TASK-7',
    title: '기존 작업',
    status: 'backlog',
    priority: 'medium',
    assignee_actor_id: ASSIGNEE_ID,
  } as unknown as TaskDto;

  it.each(INVALID_NAMES)(
    'validates existing-task link assignee in TaskRequestDecisionSection when display_name is %s',
    (_kind, rawName) => {
      render(
        <TaskRequestDecisionSection
          names={{
            actorsById: {
              [ASSIGNEE_ID]: { id: ASSIGNEE_ID, display_name: rawName },
            },
            managedSystemsById: {},
          }}
          resultingTask={null}
          decision={{
            canApprove: false,
            canReject: false,
            canRequestEvidence: false,
            isPending: false,
            approve: vi.fn(),
            reject: vi.fn(),
            requestEvidence: vi.fn(),
            dialog: null,
            result: null,
            isSelfApproval: false,
            isSubmitting: false,
            changeValue: vi.fn(),
            close: vi.fn(),
            submitDecision: vi.fn(),
          } as never}
          conversion={{ open: false, setOpen: vi.fn(), canConvert: false } as never}
          link={{
            open: true,
            setOpen: vi.fn(),
            canLinkExisting: true,
            isTasksLoading: false,
            inScopeTasks: [inScopeTask],
            link: vi.fn(),
          } as never}
          teamCandidates={[]}
        />,
      );

      expect(screen.getByText('이름 확인 불가')).toBeInTheDocument();
      expect(document.body.textContent).not.toContain(BARE_UUID);
    },
  );

  it('shows «…» for existing-task assignee while pending and updates when actors arrive late', () => {
    const props = {
      resultingTask: null,
      decision: {
        canApprove: false,
        canReject: false,
        canRequestEvidence: false,
        isPending: false,
        approve: vi.fn(),
        reject: vi.fn(),
        requestEvidence: vi.fn(),
      } as never,
      conversion: { open: false, setOpen: vi.fn(), canConvert: false } as never,
      link: {
        open: true,
        setOpen: vi.fn(),
        canLinkExisting: true,
        isTasksLoading: false,
        inScopeTasks: [inScopeTask],
        link: vi.fn(),
      } as never,
      teamCandidates: [],
    };
    const view = render(
      <TaskRequestDecisionSection
        {...props}
        names={{ actorsById: {}, managedSystemsById: {}, actorsPending: true }}
      />,
    );

    expect(screen.getByText('…')).toBeInTheDocument();

    view.rerender(
      <TaskRequestDecisionSection
        {...props}
        names={{
          actorsById: { [ASSIGNEE_ID]: { id: ASSIGNEE_ID, display_name: '김담당' } },
          managedSystemsById: {},
          actorsPending: false,
        }}
      />,
    );

    expect(screen.getByText('김담당')).toBeInTheDocument();
  });

  it.each(INVALID_NAMES)(
    'validates assignee candidate options in TaskRequestConversionForm when display_name is %s',
    async (_kind, rawName) => {
      const makeConversion = (ready: boolean) =>
        ({
          title: '제목',
          setTitle: vi.fn(),
          priority: 'medium',
          setPriority: vi.fn(),
          dueDate: '',
          setDueDate: vi.fn(),
          responsibilityMode: 'actor',
          setResponsibilityMode: vi.fn(),
          assigneeId: '',
          setAssigneeId: vi.fn(),
          teamId: '',
          setTeamId: vi.fn(),
          milestoneId: '',
          setMilestoneId: vi.fn(),
          milestones: [],
          milestonesLoading: false,
          milestonesError: false,
          milestonePickerError: null,
          milestoneSelectionUnavailable: false,
          retryMilestones: vi.fn(),
          analyticsAreaSelection: { kind: 'none' },
          analyticsAreaUnresolvedReason: null,
          analyticsAreaOptions: [],
          selectAnalyticsArea: vi.fn(),
          assigneeCandidates: ready
            ? {
                kind: 'ready' as const,
                actors: [
                  {
                    id: ASSIGNEE_ID,
                    display_name: rawName,
                    email: '',
                    role_level: 'developer' as const,
                    actor_type: 'internal_member' as const,
                  },
                ],
                hasCachedResult: false,
                retry: vi.fn(),
              }
            : { kind: 'loading' as const, actors: [], hasCachedResult: false, retry: vi.fn() },
          assigneeSelectionUnavailable: false,
          assigneeError: null,
          titleInputRef: { current: null },
          isPending: false,
          canSubmit: true,
          submit: vi.fn(),
          setOpen: vi.fn(),
        }) as never;

      const view = render(
        withClient(
          <TaskRequestConversionForm
            conversion={makeConversion(false)}
            names={{ actorsById: {}, managedSystemsById: {} }}
            teamCandidates={[]}
          />,
        ),
      );
      expect(screen.getByRole('status')).toHaveTextContent(/불러오는 중/);

      view.rerender(
        withClient(
          <TaskRequestConversionForm
            conversion={makeConversion(true)}
            names={{ actorsById: {}, managedSystemsById: {} }}
            teamCandidates={[]}
          />,
        ),
      );

      fireEvent.click(screen.getByRole('combobox', { name: '담당 사용자' }));
      expect(await screen.findByRole('option', { name: '이름 확인 불가' })).toBeInTheDocument();
      expect(document.body.textContent).not.toContain(BARE_UUID);
    },
  );
});

describe('TaskRequestsScreen reviewer filter unchecked person labels sweep', () => {
  it.each(INVALID_NAMES)(
    'validates eligible and ineligible reviewer filter options when display_name is %s',
    async (_kind, rawName) => {
      let resolveFilterActors!: (value: { actors: Array<{ id: string; display_name: string; email: string }>; teams: [] }) => void;
      apiMocks.resolveActors.mockImplementation(
        () => new Promise((resolve) => { resolveFilterActors = resolve; }),
      );
      apiMocks.workspaceActors = [
        {
          id: ASSIGNED_ID,
          display_name: rawName,
          email: 'eligible.dev@example.test',
          role_level: 'developer',
          actor_type: 'internal_member',
        },
      ];

      const rootRoute = createRootRoute();
      const tasksRoute = createRoute({
        getParentRoute: () => rootRoute,
        path: '/tasks',
        component: () => (
          <TaskRequestsScreen
            autoSelect={false}
            renderDetail={() => null}
          />
        ),
      });
      const router = createRouter({
        routeTree: rootRoute.addChildren([tasksRoute]),
        history: createMemoryHistory({ initialEntries: [`/tasks?view=requests&reviewer=${DECIDER_ID}`] }),
      });

      render(withClient(<RouterProvider router={router} />));

      await waitFor(() => expect(resolveFilterActors).toBeDefined());
      fireEvent.click(await screen.findByRole('combobox', { name: '검토자 필터' }));
      expect(await screen.findByRole('option', { name: 'eligible.dev' })).toBeInTheDocument();
      expect(screen.getByRole('option', { name: /… · 지정할 수 없음/ })).toBeInTheDocument();

      await act(async () => {
        resolveFilterActors({
          actors: [{ id: DECIDER_ID, display_name: rawName, email: '' }],
          teams: [],
        });
      });

      await waitFor(() =>
        expect(screen.getByRole('option', { name: /이름 확인 불가 · 지정할 수 없음/ })).toBeInTheDocument(),
      );
      expect(document.body.textContent).not.toContain(BARE_UUID);
    },
  );
});

describe('useTaskRequestConversion toast unchecked person labels sweep', () => {
  it.each(INVALID_NAMES)(
    'validates assignee label in conversion toast when /actors/resolve returns %s display_name (late response)',
    async (_kind, rawName) => {
      let resolveIdentity!: (value: { actors: Array<{ id: string; display_name: string; email: string }>; teams: [] }) => void;
      apiMocks.resolveActors.mockImplementation(
        () => new Promise((resolve) => { resolveIdentity = resolve; }),
      );
      apiMocks.convertTaskRequest.mockResolvedValue({
        id: '50000000-0000-4000-8000-000000000005',
        display_id: 'TASK-99',
        assignee_actor_id: ASSIGNEE_ID,
        assignee_team_id: null,
      });

      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const wrapper = ({ children }: { children: React.ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      );
      const { result } = renderHook(
        () => useTaskRequestConversion({ readReady: true, item: { ...BASE_REQUEST, status: 'approved' }, currentRole: 'admin' }),
        { wrapper },
      );

      act(() => result.current.setOpen(true));
      act(() => {
        result.current.setTitle('전환된 작업');
      });
      await waitFor(() => expect(result.current.canSubmit).toBe(true));
      act(() => {
        result.current.submit({ preventDefault: () => undefined } as React.FormEvent<HTMLFormElement>);
      });

      await waitFor(() => expect(apiMocks.resolveActors).toHaveBeenCalledTimes(1));
      expect(apiMocks.notify).not.toHaveBeenCalled();

      await act(async () => {
        resolveIdentity({
          actors: [{ id: ASSIGNEE_ID, display_name: rawName, email: '' }],
          teams: [],
        });
      });

      await waitFor(() => expect(apiMocks.notify).toHaveBeenCalledTimes(1));
      const message = apiMocks.notify.mock.calls[0]?.[0]?.message as string;
      expect(message).toContain('이름 확인 불가');
      expect(message).not.toContain(BARE_UUID);
      expect(message).not.toContain('알 수 없는 사용자');
    },
  );
});
