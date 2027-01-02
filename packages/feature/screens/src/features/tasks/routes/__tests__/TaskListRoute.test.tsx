import { getTask, listTasks } from '../../../../lib/api';
import { getMilestone } from '../../../../lib/api/milestones';
import { fetchManagedSystems } from '../../../../lib/api/registry-reads';
import { ApiError } from '../../../../lib/api/types';
import { createFeatureQueryClient } from '../../../../lib/query/query-client';
import { TASK_PRIORITY_LABELS } from '../../../../lib/copy/enum-labels';
import { REPORTER_STATUS_LABELS } from '../../../../lib/copy/reporter-status-labels';
import { TaskDetailPanel } from '../../../../test/host-adapters/features/tasks/components/TaskDetailPanel';
import { TaskListRoute } from '../../../../test/screen-host/features/tasks/routes/TaskListRoute';
import { personStates } from '../../../../test/person-states';
import {
  type MilestoneDetailDto,
  type TaskDetailDto,
  type TaskDto,
  taskPrioritySchema,
} from '@ap/feature-shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@ap/ui', async () => {
  const actual = await vi.importActual<typeof import('@ap/ui')>('@ap/ui');
  return {
    ...actual,
    ListShell: ({
      notice,
      list,
      detailPanel,
    }: {
      notice?: React.ReactNode;
      list: React.ReactNode;
      detailPanel?: React.ReactNode;
    }) => (
      <div data-shell="list">
        <main>{notice}{list}</main>
        <aside>{detailPanel}</aside>
      </div>
    ),
  };
});

// Shared across renders so a test can assert where a trail node sends the actor.
const navigateMock = vi.hoisted(() => vi.fn());
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navigateMock,
  useRouter: () => ({ navigate: navigateMock }),
  // The blocked-state 내 VOC link (#1238 item 7), stubbed as in TaskBoardRoute.test.tsx.
  Link: ({
    to,
    search,
    children,
  }: { to: string; search: { view: string }; children: React.ReactNode }) => (
    <a href={`${to}?view=${search.view}`}>{children}</a>
  ),
}));

const { readActors } = vi.hoisted(() => ({
  readActors: vi.fn<() => { actors: { id: string; display_name: string; email?: string | undefined }[]; isPending?: boolean }>(() => ({
    actors: [{ id: '20000000-0000-0000-0000-000000000002', display_name: '담당자' }],
  })),
}));
vi.mock('../../../../lib/cross-system/useWorkspaceActors', () => ({ useWorkspaceActors: readActors }));

vi.mock('../../../../lib/api/registry-reads', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/registry-reads')>()),
  fetchManagedSystems: vi.fn(async () => ({
    items: [
      {
        id: '30000000-0000-0000-0000-000000000003',
        name: 'Billing Ops',
        archived_at: null,
      },
    ],
  })),
}));

vi.mock('../../../../lib/api', () => {
  const task = {
    id: '10000000-0000-0000-0000-000000000001',
    workspace_id: '90000000-0000-0000-0000-000000000009',
    display_id: 'TASK-1000',
    primary_managed_system_id: '30000000-0000-0000-0000-000000000003',
    title: '매출 리포트 쿼리 플랜 개선',
    status: 'backlog',
    priority: 'high',
    assignee_actor_id: '20000000-0000-0000-0000-000000000002',
    assignee_team_id: null,
    due_date: null,
    milestone_id: null,
    analytics_area_id: null,
    source_task_request_id: null,
    created_by: '20000000-0000-0000-0000-000000000002',
    created_at: '2026-07-10T00:00:00.000Z',
    updated_at: '2026-07-10T00:00:00.000Z',
  };
  return {
    listTasks: vi.fn(async () => ({ items: [task] })),
    getTask: vi.fn(async () => ({
      ...task,
      source: {
        finding: {
          id: '40000000-0000-0000-0000-000000000004',
          display_id: 'FIN-179',
          title: '리포트 속도 저하',
          summary: '쿼리 플랜 개선 필요',
          evidence_count: 3,
        },
      },
    })),
  };
});

// The panel imports the module path; forward at call time to the barrel fake above.
vi.mock('../../../../lib/api/tasks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/tasks')>()),
  listTasks: (...args: Parameters<typeof listTasks>) => listTasks(...args),
  getTask: (...args: Parameters<typeof getTask>) => getTask(...args),
}));

vi.mock('../../../../lib/api/milestones', () => ({
  getMilestone: vi.fn(),
}));

function renderWithClient(ui: React.ReactElement, queryClient?: QueryClient) {
  const client = queryClient ?? new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
  return client;
}

function priorityTask(priority: TaskDto['priority']): TaskDto {
  return {
    id: '10000000-0000-0000-0000-000000000001',
    workspace_id: '90000000-0000-0000-0000-000000000009',
    display_id: 'TASK-1000',
    primary_managed_system_id: '30000000-0000-0000-0000-000000000003',
    title: '매출 리포트 쿼리 플랜 개선',
    status: 'backlog',
    priority,
    assignee_actor_id: null,
    assignee_team_id: null,
    due_date: null,
    milestone_id: null,
    analytics_area_id: null,
    source_task_request_id: null,
    created_by: '20000000-0000-0000-0000-000000000002',
    created_at: '2026-07-10T00:00:00.000Z',
    updated_at: '2026-07-10T00:00:00.000Z',
  };
}

function priorityTaskDetail(priority: TaskDetailDto['priority']): TaskDetailDto {
  return { ...priorityTask(priority), source: null };
}

describe('TaskListRoute display ids', () => {
  it('keeps Task rows withdrawn after a refused reread followed by an outage and remount', async () => {
    const client = createFeatureQueryClient();
    client.setDefaultOptions({ queries: { retry: false } });
    const view = render(<QueryClientProvider client={client}><TaskListRoute /></QueryClientProvider>);
    await screen.findByText('TASK-1000');
    const getTasks = vi.mocked(listTasks).getMockImplementation();
    vi.mocked(listTasks).mockRejectedValueOnce(new ApiError(403, { code: 'permission.denied', message: 'denied' }));
    await act(() => client.refetchQueries({ queryKey: ['tasks'] }));
    vi.mocked(listTasks).mockRejectedValue(new ApiError(503, { code: 'internal.unexpected', message: 'unavailable' }));
    try {
      await act(() => client.refetchQueries({ queryKey: ['tasks'] }));
      view.unmount();
      render(<QueryClientProvider client={client}><TaskListRoute /></QueryClientProvider>);
      await waitFor(() => expect(client.isFetching({ queryKey: ['tasks'] })).toBe(0));
      expect(screen.queryByText('TASK-1000')).toBeNull();
      expect(client.getQueriesData({ queryKey: ['tasks'] }).every(([, data]) => data === undefined)).toBe(true);
    } finally {
      if (getTasks) vi.mocked(listTasks).mockImplementation(getTasks);
    }
  });
  it.each([
    ['backlog', 'login'],
    ['backlog', 'lookingUp'],
    ['my', 'name'],
    ['my', 'uuid'],
  ] as const)('renders the %s Task row assignee in the %s state', async (view, state) => {
    const { displayName, email, pending, label } = personStates[state];
    const task = { ...priorityTask('low'), assignee_actor_id: '60000000-0000-0000-0000-000000000006' };
    vi.mocked(listTasks).mockResolvedValueOnce({ items: [task] });
    const implementation = readActors.getMockImplementation();
    readActors.mockReturnValue({
      actors: displayName === undefined ? [] : [{ id: task.assignee_actor_id, display_name: displayName, email }],
      isPending: pending,
    });
    try {
      renderWithClient(<TaskListRoute view={view} />);
      const title = await within(screen.getByRole('main')).findByText(task.title);
      expect(title.closest('[data-list-row]')).toHaveTextContent(label);
    } finally {
      if (implementation) readActors.mockImplementation(implementation);
    }
  });

  it('renders Korean assignment fallbacks for unresolved and empty assignees', async () => {
    const unassigned = priorityTask('low');
    const unresolved = {
      ...priorityTask('high'),
      id: '10000000-0000-0000-0000-000000000002',
      display_id: 'TASK-1001',
      assignee_actor_id: '60000000-0000-0000-0000-000000000006',
      assignee_team_id: null,
    };
    vi.mocked(listTasks).mockResolvedValueOnce({ items: [unassigned, unresolved] });
    renderWithClient(<TaskListRoute />);

    await screen.findByText('TASK-1000');
    expect(screen.getByText('담당자 없음')).toBeInTheDocument();
    expect(await screen.findByText('이름 확인 불가')).toBeInTheDocument();
    expect(screen.queryByText('Unassigned')).not.toBeInTheDocument();
    expect(screen.queryByText('Assigned')).not.toBeInTheDocument();
  });

  it('shows team responsibility in the list without labeling it unassigned or choosing a member', async () => {
    const task = {
      ...priorityTask('high'),
      assignee_team_id: '60000000-0000-0000-0000-000000000006',
    };
    vi.mocked(listTasks).mockResolvedValueOnce({ items: [task] });
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({ actors: [], teams: [{ id: task.assignee_team_id, name: '운영팀' }] }),
            { status: 200 },
          ),
      ),
    );
    try {
      renderWithClient(<TaskListRoute />);
      expect(await screen.findByText(/팀 · 운영팀/)).toBeInTheDocument();
      expect(screen.queryByText('담당자 없음')).not.toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('uses the shared unassigned badge in Task detail properties', async () => {
    vi.mocked(getTask).mockResolvedValueOnce(priorityTaskDetail('high'));
    renderWithClient(
      <TaskDetailPanel
        taskId="10000000-0000-0000-0000-000000000001"
        actorNamesById={new Map()}
        managedSystemNamesById={new Map()}
        onClose={vi.fn()}
      />,
    );

    expect(await screen.findByText('담당자 없음')).toBeInTheDocument();
  });

  it('uses the glossary unknown-user label for an unresolved non-null Task assignee', async () => {
    vi.mocked(getTask).mockResolvedValueOnce({
      ...priorityTaskDetail('high'),
      assignee_actor_id: '60000000-0000-0000-0000-000000000006',
      assignee_team_id: null,
    });
    renderWithClient(
      <TaskDetailPanel
        taskId="10000000-0000-0000-0000-000000000001"
        actorNamesById={new Map()}
        managedSystemNamesById={new Map()}
        onClose={vi.fn()}
      />,
    );

    expect(await screen.findByText('이름 확인 불가')).toBeInTheDocument();
    expect(screen.queryByText('담당자 없음')).not.toBeInTheDocument();
  });

  it('uses Korean Task detail navigation labels that match section headings', async () => {
    renderWithClient(
      <TaskDetailPanel
        taskId="10000000-0000-0000-0000-000000000001"
        actorNamesById={new Map()}
        managedSystemNamesById={new Map()}
        onClose={vi.fn()}
      />,
    );

    for (const label of ['요약', '속성', '출처', '맥락', '진행 메모']) {
      expect(await screen.findByRole('button', { name: label })).toBeInTheDocument();
      expect(await screen.findByRole('heading', { name: label })).toBeInTheDocument();
    }
  });

  it.each(taskPrioritySchema.options)(
    'renders priority %s as a label in the task list',
    async (priority) => {
      vi.mocked(listTasks).mockResolvedValueOnce({ items: [priorityTask(priority)] });
      renderWithClient(<TaskListRoute />);

      await screen.findByText('TASK-1000');
      expect(screen.getAllByText(TASK_PRIORITY_LABELS[priority]).length).toBeGreaterThan(0);
      expect(screen.queryByText(priority, { exact: true })).not.toBeInTheDocument();
    },
  );

  it.each(taskPrioritySchema.options)(
    'renders priority %s as a label in Task detail',
    async (priority) => {
      vi.mocked(getTask).mockResolvedValueOnce(priorityTaskDetail(priority));
      renderWithClient(
        <TaskDetailPanel
          taskId="10000000-0000-0000-0000-000000000001"
          actorNamesById={new Map()}
          managedSystemNamesById={new Map()}
          onClose={vi.fn()}
        />,
      );

      await screen.findByRole('heading', { name: '속성' });
      expect(screen.getAllByText(TASK_PRIORITY_LABELS[priority], { exact: true })).toHaveLength(2);
      expect(screen.queryByText(priority, { exact: true })).not.toBeInTheDocument();
    },
  );

  it('renders task display_id in the list row, detail header, and link trail', async () => {
    renderWithClient(<TaskListRoute />);

    await waitFor(() => {
      expect(screen.getAllByText('TASK-1000').length).toBeGreaterThan(0);
    });
    expect(await screen.findByText('FIN-179')).toBeInTheDocument();
    expect(screen.queryByText(/10000000/)).not.toBeInTheDocument();
  });

  it('AC-395-5: passes managed_system_id to listTasks when managedSystem prop is set', async () => {
    vi.mocked(listTasks).mockClear();
    renderWithClient(<TaskListRoute managedSystem="30000000-0000-0000-0000-000000000003" />);

    await screen.findByText('TASK-1000');
    expect(vi.mocked(listTasks)).toHaveBeenCalledWith(
      expect.objectContaining({
        managed_system_id: '30000000-0000-0000-0000-000000000003',
      }),
    );
  });

  it('opens the source Finding from the linked-context trail', async () => {
    navigateMock.mockClear();
    renderWithClient(<TaskListRoute />);

    // The trail names the Finding twice over (Source evidence block and the
    // trail node); the navigable one is the button the trail renders.
    const findingNode = await screen.findByRole('button', { name: /리포트 속도 저하/ });
    await userEvent.click(findingNode);

    // Through the host seam: the router navigates to the screen path of the Finding.
    expect(navigateMock).toHaveBeenCalledWith({
      to: '/findings/40000000-0000-0000-0000-000000000004',
      search: {},
      replace: false,
    });
  });

  it('leaves the viewed Task itself unnavigable in the trail', async () => {
    renderWithClient(<TaskListRoute />);

    await screen.findByText('FIN-179');
    // Scoped to the Linked context section — the list row on the other side of
    // the shell is a button carrying the same title, and it is not the subject.
    const trail = document.querySelector('[data-anchor="context"]');
    expect(trail).not.toBeNull();
    const context = within(trail as HTMLElement);
    expect(context.getByRole('button', { name: /리포트 속도 저하/ })).toBeInTheDocument();
    expect(
      context.queryByRole('button', { name: /매출 리포트 쿼리 플랜 개선/ }),
    ).not.toBeInTheDocument();
  });

  it('shows the true-empty message without a filter-reset action', async () => {
    vi.mocked(listTasks).mockResolvedValueOnce({ items: [] });
    renderWithClient(<TaskListRoute />);

    expect(await screen.findByText('Task가 없습니다.')).toBeInTheDocument();
    expect(screen.getByText('생성된 Task가 여기에 표시됩니다.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '필터 초기화' })).not.toBeInTheDocument();
  });

  it('renders permission denied instead of the list unavailable copy for a 403', async () => {
    vi.mocked(listTasks).mockRejectedValueOnce(
      new ApiError(403, {
        code: 'permission.denied',
        message: 'finding.manage capability required',
      }),
    );
    renderWithClient(<TaskListRoute />);

    const panel = await screen.findByText('Task 목록');
    expect(panel.closest('[data-state]')).toHaveAttribute('data-state', 'denied');
    expect(
      screen.getByText(
        'Task 목록을 볼 권한이 없습니다.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText('finding.manage capability required')).not.toBeInTheDocument();
    expect(screen.queryByText('Task 목록을 불러오지 못했습니다')).not.toBeInTheDocument();
  });

  it('keeps the role card for a User on an archived System (#2768)', async () => {
    vi.mocked(fetchManagedSystems).mockResolvedValueOnce({
      items: [{ id: '30000000-0000-0000-0000-000000000003', name: 'Billing Ops', archived_at: '2026-01-01T00:00:00Z' }],
    } as Awaited<ReturnType<typeof fetchManagedSystems>>);
    vi.mocked(listTasks).mockRejectedValueOnce(
      new ApiError(403, {
        code: 'permission.denied',
        message: 'Developer role or higher is required to open the Task list',
        detail: { reason: 'role_required', minimum_role: 'developer' },
      }),
    );
    renderWithClient(<TaskListRoute managedSystem="30000000-0000-0000-0000-000000000003" />);

    expect(await screen.findByText('Developer 이상 역할이 필요합니다.')).toBeInTheDocument();
    expect(screen.queryByText('보관된 시스템이라 볼 수 없습니다.')).not.toBeInTheDocument();
  });

  it('keeps a non-permission list failure unavailable', async () => {
    vi.mocked(listTasks).mockRejectedValueOnce(
      new ApiError(500, { code: 'internal.unexpected', message: 'server failed' }),
    );
    renderWithClient(<TaskListRoute />);

    expect(await screen.findByText('Task 목록을 불러오지 못했습니다')).toBeInTheDocument();
    expect(screen.getByText('잠시 후 다시 시도하세요.')).toBeInTheDocument();
    expect(document.querySelector('[data-state="denied"]')).not.toBeInTheDocument();

    const attemptsBeforeRetry = vi.mocked(listTasks).mock.calls.length;
    await userEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    const taskList = await screen.findByRole('main', {}, { timeout: 5000 });
    expect(await within(taskList).findByText('TASK-1000')).toBeInTheDocument();
    expect(vi.mocked(listTasks).mock.calls.length).toBeGreaterThan(attemptsBeforeRetry);
  });

  it('renders permission denied instead of task detail unavailable for a 403', async () => {
    vi.mocked(getTask).mockRejectedValueOnce(
      new ApiError(403, {
        code: 'permission.denied',
        message: 'finding.manage capability required',
      }),
    );
    renderWithClient(
      <TaskDetailPanel
        taskId="10000000-0000-0000-0000-000000000001"
        actorNamesById={new Map()}
        managedSystemNamesById={new Map()}
        onClose={vi.fn()}
      />,
    );

    const panel = await screen.findByText('Task detail');
    expect(panel.closest('[data-state]')).toHaveAttribute('data-state', 'denied');
    expect(screen.getByText('이 Task를 볼 권한이 없습니다.')).toBeInTheDocument();
    expect(screen.queryByText('finding.manage capability required')).not.toBeInTheDocument();
    expect(screen.queryByText('Task 상세를 불러오지 못했습니다.')).not.toBeInTheDocument();
  });

  it('keeps a non-permission task detail failure unavailable', async () => {
    const failure = new ApiError(500, { code: 'internal.unexpected', message: 'server failed' });
    vi.mocked(getTask).mockRejectedValueOnce(failure).mockRejectedValueOnce(failure);
    renderWithClient(
      <TaskDetailPanel
        taskId="10000000-0000-0000-0000-000000000001"
        actorNamesById={new Map()}
        managedSystemNamesById={new Map()}
        onClose={vi.fn()}
      />,
    );

    expect(await screen.findByText('Task 상세를 불러오지 못했습니다.')).toBeInTheDocument();
    expect(document.querySelector('[data-state="denied"]')).not.toBeInTheDocument();
  });
});

const VOC_ID = '50000000-0000-0000-0000-000000000005';
const FINDING_ID = '40000000-0000-0000-0000-000000000004';
const VOC_TITLE = '로그인 지연 불만';

function taskDetailFixture(
  source: TaskDetailDto['source'],
  milestoneId: string | null = null,
): TaskDetailDto {
  return {
    id: '10000000-0000-0000-0000-000000000001',
    workspace_id: '90000000-0000-0000-0000-000000000009',
    display_id: 'TASK-1000',
    primary_managed_system_id: '30000000-0000-0000-0000-000000000003',
    title: '매출 리포트 쿼리 플랜 개선',
    status: 'backlog',
    priority: 'high',
    assignee_actor_id: '20000000-0000-0000-0000-000000000002',
    assignee_team_id: null,
    due_date: null,
    milestone_id: milestoneId,
    analytics_area_id: null,
    source_task_request_id: null,
    created_by: '20000000-0000-0000-0000-000000000002',
    created_at: '2026-07-10T00:00:00.000Z',
    updated_at: '2026-07-10T00:00:00.000Z',
    source,
  };
}

function renderTaskDetailPanel(queryClient?: QueryClient): void {
  renderWithClient(
    <TaskDetailPanel
      taskId="10000000-0000-0000-0000-000000000001"
      actorNamesById={new Map()}
      managedSystemNamesById={new Map()}
      onClose={vi.fn()}
    />,
    queryClient,
  );
}

describe('Task detail Linked context source VOC (#378)', () => {
  it('renders the allowed source VOC node first and navigates to the /vocs selection', async () => {
    navigateMock.mockClear();
    vi.mocked(getTask).mockResolvedValueOnce(
      taskDetailFixture({
        voc: {
          visibility_state: 'allowed',
          id: VOC_ID,
          display_id: 'V-204',
          title: VOC_TITLE,
          reporter_facing_status: 'progress',
        },
        finding: {
          id: FINDING_ID,
          display_id: 'FIN-179',
          title: '리포트 속도 저하',
          summary: '쿼리 플랜 개선 필요',
          evidence_count: 3,
        },
      }),
    );
    renderTaskDetailPanel();

    await screen.findByRole('button', { name: '맥락' });
    const trail = document.querySelector('[data-anchor="context"]') as HTMLElement;
    const vocBadge = trail.querySelector('[data-entity-type="voc"]');
    const findingBadge = trail.querySelector('[data-entity-type="finding"]');
    // Positive render first: the allowed VOC node exists with its identifiers.
    expect(vocBadge).not.toBeNull();
    expect(findingBadge).not.toBeNull();
    expect(within(trail).getByText(VOC_TITLE)).toBeInTheDocument();
    expect(within(trail).getByRole('button', { name: new RegExp(VOC_TITLE) })).toBeInTheDocument();
    // …and it leads the trail: the VOC badge precedes the Finding badge.
    const vocFirst =
      vocBadge && findingBadge
        ? vocBadge.compareDocumentPosition(findingBadge) & Node.DOCUMENT_POSITION_FOLLOWING
        : 0;
    expect(vocFirst).toBeTruthy();

    // The reporter-facing status is its own labelled fact, outside the VOC node's
    // button name, and never replaces the Task status (FO ADR-0005).
    expect(within(trail).getByText('공개 상태')).toBeInTheDocument();
    expect(within(trail).getByText(REPORTER_STATUS_LABELS.progress)).toBeInTheDocument();
    expect(
      within(trail).getByRole('button', { name: new RegExp(VOC_TITLE) }),
    ).not.toHaveTextContent(REPORTER_STATUS_LABELS.progress);

    // Clicking navigates exactly like every other VOC link: /vocs URL state.
    await userEvent.click(within(trail).getByRole('button', { name: new RegExp(VOC_TITLE) }));
    expect(navigateMock).toHaveBeenCalledWith({
      to: '/vocs',
      search: { view: 'inbox', selected: VOC_ID },
      replace: false,
    });

    // Finding and Task nodes are unchanged: Finding navigable, Task not.
    await userEvent.click(within(trail).getByRole('button', { name: /리포트 속도 저하/ }));
    expect(navigateMock).toHaveBeenLastCalledWith({
      to: `/findings/${FINDING_ID}`,
      search: {},
      replace: false,
    });
    expect(
      within(trail).queryByRole('button', { name: /매출 리포트 쿼리 플랜 개선/ }),
    ).not.toBeInTheDocument();
  });

  it('renders the summary_visible blocked panel with no identifiers and no VOC node', async () => {
    vi.mocked(getTask).mockResolvedValueOnce(
      taskDetailFixture({
        voc: { visibility_state: 'summary_visible' },
        finding: {
          id: FINDING_ID,
          display_id: 'FIN-179',
          title: '리포트 속도 저하',
          summary: '쿼리 플랜 개선 필요',
          evidence_count: 3,
        },
      }),
    );
    renderTaskDetailPanel();

    await screen.findByRole('button', { name: '맥락' });
    const trail = document.querySelector('[data-anchor="context"]') as HTMLElement;
    // Positive control for the negatives: the blocked panel really renders.
    expect(within(trail).getByText('출처 VOC').closest('[data-state]')).toHaveAttribute(
      'data-state',
      'summary_visible',
    );
    // No VOC node, no navigation affordance, no identifiers invented.
    expect(trail.querySelector('[data-entity-type="voc"]')).toBeNull();
    expect(
      within(trail).queryByRole('button', { name: new RegExp(VOC_TITLE) }),
    ).not.toBeInTheDocument();
    expect(within(trail).queryByText('V-204')).not.toBeInTheDocument();
    expect(within(trail).queryByText('공개 상태')).not.toBeInTheDocument();
    // Finding node unchanged.
    expect(within(trail).getByRole('button', { name: /리포트 속도 저하/ })).toBeInTheDocument();
  });

  it('renders the denied blocked panel with no identifiers and no VOC node', async () => {
    vi.mocked(getTask).mockResolvedValueOnce(
      taskDetailFixture({
        voc: { visibility_state: 'denied' },
        finding: {
          id: FINDING_ID,
          display_id: 'FIN-179',
          title: '리포트 속도 저하',
          summary: '쿼리 플랜 개선 필요',
          evidence_count: 3,
        },
      }),
    );
    renderTaskDetailPanel();

    await screen.findByRole('button', { name: '맥락' });
    const trail = document.querySelector('[data-anchor="context"]') as HTMLElement;
    expect(within(trail).getByText('출처 VOC').closest('[data-state]')).toHaveAttribute(
      'data-state',
      'denied',
    );
    expect(trail.querySelector('[data-entity-type="voc"]')).toBeNull();
    expect(
      within(trail).queryByRole('button', { name: new RegExp(VOC_TITLE) }),
    ).not.toBeInTheDocument();
    expect(within(trail).getByRole('button', { name: /리포트 속도 저하/ })).toBeInTheDocument();
  });

  it('renders no VOC node and no blocked panel when the backend omits voc', async () => {
    vi.mocked(getTask).mockResolvedValueOnce(
      taskDetailFixture({
        finding: {
          id: FINDING_ID,
          display_id: 'FIN-179',
          title: '리포트 속도 저하',
          summary: '쿼리 플랜 개선 필요',
          evidence_count: 3,
        },
      }),
    );
    renderTaskDetailPanel();

    await screen.findByRole('button', { name: '맥락' });
    const trail = document.querySelector('[data-anchor="context"]') as HTMLElement;
    expect(trail.querySelector('[data-state]')).toBeNull();
    expect(screen.queryByText('출처 VOC')).not.toBeInTheDocument();
    expect(trail.querySelector('[data-entity-type="voc"]')).toBeNull();
    // Positive control: the Finding node still renders as before.
    expect(within(trail).getByRole('button', { name: /리포트 속도 저하/ })).toBeInTheDocument();
  });
});

describe('Task detail Milestone row (#514 B3b)', () => {
  const MILESTONE_ID = '60000000-0000-0000-0000-000000000006';

  function milestoneFixture(): MilestoneDetailDto {
    return {
      id: MILESTONE_ID,
      workspace_id: '90000000-0000-0000-0000-000000000009',
      display_id: 'MLS-1000',
      primary_managed_system_id: '30000000-0000-0000-0000-000000000003',
      title: 'Q3 결제 지표 개선',
      why: '결제 전환율 개선',
      status: 'in_progress',
      owner_actor_id: '20000000-0000-0000-0000-000000000002',
      analytics_area_id: null,
      start_date: '2026-07-01',
      target_date: '2026-09-30',
      created_by: '20000000-0000-0000-0000-000000000002',
      created_at: '2026-07-01T00:00:00.000Z',
      updated_at: '2026-07-02T00:00:00.000Z',
      progress: { released_done: 0, in_flight: 2, queued: 1, total: 3, percent: 0 },
      source_finding: null,
    };
  }

  async function milestoneRow(): Promise<HTMLElement> {
    const row = (await screen.findByText('마일스톤')).parentElement;
    if (!(row instanceof HTMLElement)) throw new Error('Milestone row not found');
    return row;
  }

  it('shows the label Milestone and — when milestone_id is null', async () => {
    vi.mocked(getMilestone).mockClear();
    renderTaskDetailPanel();

    const row = await milestoneRow();
    expect(within(row).getByText('—')).toBeInTheDocument();
    // The row is a read: nothing to fetch without a linked milestone.
    expect(getMilestone).not.toHaveBeenCalled();
  });

  it('fetches the linked milestone via getMilestone and shows its display_id and title', async () => {
    vi.mocked(getTask).mockResolvedValueOnce(taskDetailFixture(null, MILESTONE_ID));
    vi.mocked(getMilestone).mockResolvedValueOnce(milestoneFixture());
    renderTaskDetailPanel();

    expect(await screen.findByText('MLS-1000 Q3 결제 지표 개선')).toBeInTheDocument();
    expect(getMilestone).toHaveBeenCalledWith(MILESTONE_ID, expect.anything());
  });

  it('shows — when the milestone fetch returns 404', async () => {
    vi.mocked(getTask).mockResolvedValueOnce(taskDetailFixture(null, MILESTONE_ID));
    let rejectRequest!: (reason: ApiError) => void;
    const request = new Promise<MilestoneDetailDto>((_resolve, reject) => {
      rejectRequest = reject;
    });
    const notFound = new ApiError(404, {
      code: 'not_found.record',
      message: 'milestone not found',
    });
    vi.mocked(getMilestone).mockReturnValueOnce(request);
    renderTaskDetailPanel();

    const row = await milestoneRow();
    await waitFor(() => {
      expect(getMilestone).toHaveBeenCalledWith(MILESTONE_ID, expect.anything());
    });
    await act(async () => {
      rejectRequest(notFound);
      await expect(request).rejects.toBe(notFound);
    });
    await waitFor(() => {
      expect(within(row).getByText('—')).toBeInTheDocument();
      expect(within(row).queryByText('MLS-1000')).not.toBeInTheDocument();
    });
  });

  it('shows — after a 404 refetch when the cached milestone was previously visible', async () => {
    vi.mocked(getTask).mockResolvedValueOnce(taskDetailFixture(null, MILESTONE_ID));
    let rejectRequest!: (reason: ApiError) => void;
    const request = new Promise<MilestoneDetailDto>((_resolve, reject) => {
      rejectRequest = reject;
    });
    const notFound = new ApiError(404, {
      code: 'not_found.record',
      message: 'milestone not found',
    });
    vi.mocked(getMilestone).mockReturnValueOnce(request);
    const queryClient = createFeatureQueryClient();
    queryClient.setDefaultOptions({ queries: { retry: false } });
    queryClient.setQueryData(['milestone', MILESTONE_ID], milestoneFixture(), { updatedAt: 0 });
    renderTaskDetailPanel(queryClient);

    const row = await milestoneRow();
    expect(within(row).getByText('MLS-1000 Q3 결제 지표 개선')).toBeInTheDocument();
    await waitFor(() => {
      expect(getMilestone).toHaveBeenCalledWith(MILESTONE_ID, expect.anything());
    });
    await act(async () => {
      rejectRequest(notFound);
      await expect(request).rejects.toBe(notFound);
    });
    await waitFor(() => {
      expect(within(row).getByText('—')).toBeInTheDocument();
      expect(within(row).queryByText('MLS-1000 Q3 결제 지표 개선')).not.toBeInTheDocument();
    });
  });

  it('hides cached milestone identity after a denied refetch', async () => {
    vi.mocked(getTask).mockResolvedValueOnce(taskDetailFixture(null, MILESTONE_ID));
    vi.mocked(getMilestone).mockClear();
    vi.mocked(getMilestone).mockResolvedValueOnce(milestoneFixture());
    const queryClient = createFeatureQueryClient();
    queryClient.setDefaultOptions({ queries: { retry: false } });
    renderTaskDetailPanel(queryClient);

    const row = await milestoneRow();
    const cachedIdentity = 'MLS-1000 Q3 결제 지표 개선';
    expect(await within(row).findByText(cachedIdentity)).toBeInTheDocument();
    await waitFor(() => {
      expect(getMilestone).toHaveBeenCalledTimes(1);
    });

    let rejectRequest!: (reason: ApiError) => void;
    const request = new Promise<MilestoneDetailDto>((_resolve, reject) => {
      rejectRequest = reject;
    });
    const denied = new ApiError(403, {
      code: 'permission.denied',
      message: 'milestone read denied',
    }, undefined, undefined, undefined, `/milestones/${MILESTONE_ID}`);
    vi.mocked(getMilestone).mockReturnValueOnce(request);
    let refetch!: Promise<void>;
    act(() => {
      refetch = queryClient.invalidateQueries({ queryKey: ['milestone', MILESTONE_ID] });
    });
    await waitFor(() => {
      expect(getMilestone).toHaveBeenCalledTimes(2);
    });

    await act(async () => {
      rejectRequest(denied);
      await expect(request).rejects.toBe(denied);
      await refetch;
    });
    expect(queryClient.getQueryData(['milestone', MILESTONE_ID])).toBeUndefined();
    await waitFor(() => {
      expect(within(row).getByText('—')).toBeInTheDocument();
      expect(within(row).queryByText(cachedIdentity)).not.toBeInTheDocument();
    });
  });

  it('renders no control that assigns a milestone (no POST /tasks/:id/milestone)', async () => {
    vi.mocked(getTask).mockResolvedValueOnce(taskDetailFixture(null, MILESTONE_ID));
    vi.mocked(getMilestone).mockResolvedValueOnce(milestoneFixture());
    renderTaskDetailPanel();

    expect(await screen.findByText('MLS-1000 Q3 결제 지표 개선')).toBeInTheDocument();
    // The row is a read: no picker and no action button live in it.
    const row = await milestoneRow();
    expect(within(row).queryByRole('combobox')).not.toBeInTheDocument();
    expect(within(row).queryByRole('button')).not.toBeInTheDocument();
  });
});
