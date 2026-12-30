import type { TaskDto, TaskRequestDto, TaskRequestStatus } from '@ap/feature-shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router';
import { render as renderWithTestingLibrary, screen, within } from '@testing-library/react';
import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { useDecision, useConversion, useLink, useFindingDetail } = vi.hoisted(() => ({
  useDecision: vi.fn(),
  useConversion: vi.fn(),
  useLink: vi.fn(),
  useFindingDetail: vi.fn(),
}));

vi.mock('../../../../findings/public', () => ({ useFindingDetail }));
vi.mock('../../../../findings/hooks/useFindingDetail', () => ({ useFindingDetail }));
vi.mock('../useTaskRequestDecision', () => ({ useTaskRequestDecision: useDecision }));
vi.mock('../useTaskRequestConversion', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../useTaskRequestConversion')>()),
  useTaskRequestConversion: useConversion,
}));
vi.mock('../useTaskRequestLink', () => ({ useTaskRequestLink: useLink }));
vi.mock('../useTaskRequestConvertedTaskLink', () => ({
  useTaskRequestConvertedTaskLink: () => ({ confirmed: undefined, shown: undefined }),
}));

import { TASK_REQUEST_STATUS_LABELS as STATUS_LABELS } from '../../../../../lib/copy/enum-labels';
import { TASK_REQUEST_NEXT_COPY } from '../../../../../lib/copy/task-requests';
import { TaskRequestPanel } from '../../../../../test/host-adapters/features/tasks/routes/task-requests/TaskRequestPanel';

const request: TaskRequestDto = {
  id: '10000000-0000-0000-0000-000000000001',
  workspace_id: '90000000-0000-0000-0000-000000000009',
  display_id: 'REQ-42',
  source_type: 'voc',
  source_id: '40000000-0000-0000-0000-000000000004',
  primary_managed_system_id: '30000000-0000-0000-0000-000000000003',
  evidence_summary: '로그인 흐름에서 오류가 발생합니다.',
  requested_outcome: '로그인 오류를 수정합니다.',
  requester_actor_id: '20000000-0000-0000-0000-000000000002',
  status: 'pending_review',
  assigned_reviewer_actor_id: null,
  assigned_reviewer_team_id: null,
  reviewer_actor_id: null,
  decision_reason: null,
  decided_at: null,
  created_at: '2026-07-10T00:00:00.000Z',
  updated_at: '2026-07-10T00:00:00.000Z',
};

const names = { actorsById: {}, managedSystemsById: {} };
const reviewerId = '20000000-0000-0000-0000-000000000003';
const decidedNames = {
  actorsById: { [reviewerId]: { id: reviewerId, display_name: '김지원' } },
  managedSystemsById: {},
};
const actions = ['승인', '근거 추가 요청', '반려', 'Task로 전환', '기존 Task 연결'];
const decidedAt = '2026-07-10T12:30:00.000Z';
const convertedTaskRead = vi.hoisted(() => vi.fn());
vi.mock('../useTaskRequestConvertedTaskLink', () => ({ useTaskRequestConvertedTaskLink: convertedTaskRead }));

const resultingTask: TaskDto = {
  id: '10000000-0000-0000-0000-000000000099',
  workspace_id: request.workspace_id,
  display_id: 'TASK-901',
  primary_managed_system_id: request.primary_managed_system_id,
  title: '로그인 오류 수정',
  status: 'backlog',
  priority: 'medium',
  assignee_actor_id: null,
  assignee_team_id: null,
  due_date: null,
  milestone_id: null,
  analytics_area_id: null,
  source_task_request_id: request.id,
  created_by: request.requester_actor_id,
  created_at: request.created_at,
  updated_at: request.updated_at,
};

function render(element: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderWithTestingLibrary(element, {
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
}

function renderInRouter(item: TaskRequestDto, panelProps: { titleInHeader?: boolean } = {}) {
  const root = createRootRoute();
  const route = createRoute({
    getParentRoute: () => root,
    path: '/tasks',
    component: () => (
      <TaskRequestPanel readReady
        item={item}
        names={names}
        currentActorId={request.requester_actor_id}
        currentRole="developer"
        onClose={vi.fn()}
        {...panelProps}
      />
    ),
  });
  const router = createRouter({
    routeTree: root.addChildren([route]),
    history: createMemoryHistory({ initialEntries: ['/tasks'] }),
  });
  return render(<RouterProvider router={router} />);
}

beforeEach(() => {
  convertedTaskRead.mockReturnValue({ data: null });
  useFindingDetail.mockReturnValue({ shown: undefined });
  useDecision.mockImplementation(({ item }: { item: TaskRequestDto }) => ({
    dialog: null,
    isSubmitting: false,
    isPending: false,
    isSelfApproval: false,
    canApprove: item.status === 'pending_review' || item.status === 'needs_more_evidence',
    canReject: item.status === 'pending_review' || item.status === 'needs_more_evidence',
    canRequestEvidence: item.status === 'pending_review',
    approve: vi.fn(),
    reject: vi.fn(),
    requestEvidence: vi.fn(),
    submitDecision: vi.fn(),
    changeValue: vi.fn(),
    close: vi.fn(),
  }));
  useConversion.mockImplementation(({ item }: { item: TaskRequestDto }) => ({
    analyticsAreaSelection: { kind: 'none' },
    analyticsAreaUnresolvedReason: null,
    open: false,
    canConvert: item.status === 'approved',
    result: null,
    setOpen: vi.fn(),
  }));
  useLink.mockImplementation(({ item }: { item: TaskRequestDto }) => ({
    open: false,
    canLinkExisting: item.status === 'approved',
    setOpen: vi.fn(),
    isTasksLoading: false,
    inScopeTasks: [],
    result: null,
    resultTaskRequestId: null,
    link: vi.fn(),
  }));
});

describe('TaskRequestPanel next actions', () => {
  it('uses the Task Request header chip and shared missing reviewer badge', () => {
    const { container } = render(
      <TaskRequestPanel readReady
        item={request}
        names={names}
        currentActorId={request.requester_actor_id}
        currentRole="developer"
        onClose={vi.fn()}
      />,
    );

    const header = container.querySelector('[data-kind="task_request"]');
    expect(header).toBeInTheDocument();
    expect(within(header as HTMLElement).getByText('Task 요청')).toBeInTheDocument();
    expect(within(header as HTMLElement).getByText('REQ-42')).toBeInTheDocument();
    expect(screen.getAllByText('이름 확인 불가')).toHaveLength(2);
    expect(screen.getByText('검토자 없음')).toBeInTheDocument();
  });

  it('uses the shared unassigned badge for linked Task candidates', () => {
    useLink.mockReturnValue({
      open: true,
      canLinkExisting: true,
      setOpen: vi.fn(),
      isTasksLoading: false,
      inScopeTasks: [resultingTask],
      result: null,
      resultTaskRequestId: null,
      link: vi.fn(),
    });

    render(
      <TaskRequestPanel readReady
        item={{ ...request, status: 'approved' }}
        names={names}
        currentActorId={request.requester_actor_id}
        currentRole="developer"
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByText('담당자 없음')).toBeInTheDocument();
  });

  it.each([
    ['pending', 'pending_review', ['승인', '근거 추가 요청', '반려']],
    ['approved', 'approved', ['Task로 전환', '기존 Task 연결']],
    ['converted', 'converted', []],
    ['rejected', 'rejected', []],
  ] as const)(
    'shows the current status and only valid next actions for %s requests',
    (_label, status: TaskRequestStatus, expectedActions) => {
      render(
        <TaskRequestPanel readReady
          item={{ ...request, status }}
          names={names}
          currentActorId={request.requester_actor_id}
          currentRole="developer"
          onClose={vi.fn()}
        />,
      );

      expect(screen.getAllByText(STATUS_LABELS[status])).toHaveLength(
        status === 'converted' || status === 'rejected' ? 2 : 1,
      );
      expect(
        actions.filter((action) => screen.queryByRole('button', { name: action }) !== null),
      ).toEqual(expectedActions);
    },
  );

  it('makes Convert the full-width primary action and Link existing secondary when approved', () => {
    render(
      <TaskRequestPanel readReady
        item={{ ...request, status: 'approved' }}
        names={names}
        currentActorId={request.requester_actor_id}
        currentRole="developer"
        onClose={vi.fn()}
      />,
    );

    const decisionSection = screen.getByRole('heading', { name: '검토 결정' }).closest('section');
    expect(decisionSection).not.toBeNull();
    const buttons = within(decisionSection as HTMLElement).getAllByRole('button');
    const convert = screen.getByRole('button', { name: 'Task로 전환' });
    const linkExisting = screen.getByRole('button', { name: '기존 Task 연결' });

    expect(buttons.map((button) => button.textContent?.trim())).toEqual([
      'Task로 전환',
      '기존 Task 연결',
    ]);
    expect(convert).toHaveClass('bg-accent-primary', 'w-full');
    expect(linkExisting).toHaveClass('w-full');
  });

  it('uses a unique visible reason for each disabled Next request action', () => {
    render(
      <>
        <TaskRequestPanel readReady
          item={{ ...request, status: 'approved' }}
          names={names}
          currentActorId={request.requester_actor_id}
          currentRole="developer"
          onClose={vi.fn()}
          recentlyApproved
          hasNextRequest={false}
          onNextRequest={vi.fn()}
        />
        <TaskRequestPanel readReady
          item={{ ...request, id: '10000000-0000-0000-0000-000000000002', status: 'approved' }}
          names={names}
          currentActorId={request.requester_actor_id}
          currentRole="developer"
          onClose={vi.fn()}
          recentlyApproved
          hasNextRequest={false}
          onNextRequest={vi.fn()}
        />
      </>,
    );

    const buttons = screen.getAllByRole('button', { name: TASK_REQUEST_NEXT_COPY.label });
    expect(buttons).toHaveLength(2);
    expect(buttons.every((button) => button.hasAttribute('disabled'))).toBe(true);
    const reasonIds = buttons.map((button) => button.getAttribute('aria-describedby'));
    expect(new Set(reasonIds).size).toBe(2);
    for (const id of reasonIds) {
      expect(document.getElementById(id as string)).toHaveTextContent(
        '이 목록에 다른 요청이 없습니다.',
      );
    }
  });

  it('keeps approval primary and opens the rejection reason dialog from the secondary action', async () => {
    const user = (await import('@testing-library/user-event')).default.setup();
    useDecision.mockImplementation(({ item }: { item: TaskRequestDto }) => {
      const [dialog, setDialog] = React.useState<{
        requestId: string;
        action: 'reject';
        value: string;
        error: string | null;
      } | null>(null);
      return {
        dialog,
        isSubmitting: false,
        isPending: false,
        isSelfApproval: false,
        canApprove: item.status === 'pending_review',
        canReject: item.status === 'pending_review',
        canRequestEvidence: item.status === 'pending_review',
        approve: vi.fn(),
        reject: () => setDialog({ requestId: item.id, action: 'reject', value: '', error: null }),
        requestEvidence: vi.fn(),
        submitDecision: vi.fn(),
        changeValue: vi.fn(),
        close: vi.fn(),
      };
    });

    render(
      <TaskRequestPanel readReady
        item={request}
        names={names}
        currentActorId={request.requester_actor_id}
        currentRole="developer"
        onClose={vi.fn()}
      />,
    );

    const decisionSection = screen
      .getByRole('heading', { name: '검토 결정' })
      .closest('section') as HTMLElement;
    const primaryGroup = within(decisionSection).getByRole('group', { name: '주요 결정' });
    const secondaryGroup = within(decisionSection).getByRole('group', { name: '보조 결정' });
    expect(within(primaryGroup).getAllByRole('button')).toHaveLength(1);
    const approve = within(primaryGroup).getByRole('button', { name: '승인' });
    expect(approve).toBeVisible();
    expect(approve).toHaveClass('bg-accent-primary', 'text-text-on-accent');
    const reject = within(secondaryGroup).getByRole('button', { name: '반려' });
    expect(reject).toBeVisible();
    expect(reject).toHaveClass('bg-transparent', 'border-accent-danger', 'text-accent-danger');
    expect(reject).not.toHaveClass('bg-accent-danger');
    expect(reject).not.toHaveClass('bg-accent-primary');
    const requestEvidence = within(secondaryGroup).getByRole('button', { name: '근거 추가 요청' });
    expect(requestEvidence).toBeVisible();
    expect(requestEvidence).not.toHaveClass('bg-accent-primary');

    await user.click(reject);
    expect(await screen.findByRole('dialog')).toHaveTextContent('반려 사유');
    expect(screen.getByRole('dialog')).toHaveTextContent('실행 후보를 반려하는 이유');
  });

  it('keeps only the form submit primary while the conversion form is open', () => {
    useConversion.mockReturnValue({
      analyticsAreaSelection: { kind: 'none' },
      analyticsAreaUnresolvedReason: null,
      open: true,
      canConvert: true,
      canSubmit: true,
      result: null,
      setOpen: vi.fn(),
      title: '로그인 오류를 수정합니다.',
      setTitle: vi.fn(),
      titleError: null,
      titleInputRef: { current: null },
      titleMaxLength: 200,
      priority: 'medium',
      setPriority: vi.fn(),
      assigneeId: '',
      setAssigneeId: vi.fn(),
      dueDate: '',
      setDueDate: vi.fn(),
      milestoneId: '',
      setMilestoneId: vi.fn(),
      milestones: [],
      milestonePickerError: null,
      milestoneSelectionUnavailable: false,
      setAnalyticsAreaId: vi.fn(),
      analyticsAreas: [],
      submit: vi.fn(),
      isPending: false,
    });

    render(
      <TaskRequestPanel readReady
        item={{ ...request, status: 'approved' }}
        names={names}
        currentActorId={request.requester_actor_id}
        currentRole="developer"
        onClose={vi.fn()}
      />,
    );

    const decisionSection = screen
      .getByRole('heading', { name: '검토 결정' })
      .closest('section') as HTMLElement;
    const submit = within(decisionSection).getByTestId('task-request-convert-submit');
    const primaryActions = within(decisionSection)
      .getAllByRole('button')
      .filter((button) => button.classList.contains('bg-accent-primary'));

    expect(primaryActions).toEqual([submit]);
  });

  it.each([
    ['제목', 'task-request-convert-title-input'],
    ['우선순위', 'task-request-convert-priority'],
    ['마감일', 'task-request-convert-due-date'],
    ['담당자', 'task-request-convert-assignee'],
    ['분석 영역', 'task-request-convert-analytics-area'],
    ['마일스톤', 'task-request-convert-milestone'],
  ] as const)('uses an associated FieldLabel for %s', (labelText, controlId) => {
    useConversion.mockReturnValue({
      analyticsAreaSelection: { kind: 'none' },
      analyticsAreaUnresolvedReason: null,
      open: true,
      canConvert: true,
      canSubmit: true,
      result: null,
      setOpen: vi.fn(),
      title: '로그인 오류를 수정합니다.',
      setTitle: vi.fn(),
      titleError: null,
      titleInputRef: { current: null },
      titleMaxLength: 200,
      priority: 'medium',
      setPriority: vi.fn(),
      assigneeId: '',
      setAssigneeId: vi.fn(),
      dueDate: '',
      setDueDate: vi.fn(),
      milestoneId: '',
      setMilestoneId: vi.fn(),
      milestones: [],
      milestonePickerError: null,
      milestoneSelectionUnavailable: false,
      setAnalyticsAreaId: vi.fn(),
      analyticsAreas: [],
      submit: vi.fn(),
      isPending: false,
    });

    render(
      <TaskRequestPanel readReady
        item={{ ...request, status: 'approved' }}
        names={names}
        currentActorId={request.requester_actor_id}
        currentRole="developer"
        onClose={vi.fn()}
      />,
    );

    const label = screen.getByText(labelText, { selector: 'label' });
    expect(label).toHaveAttribute('for', controlId);
    const control = document.getElementById(controlId);
    expect(control).not.toBeNull();
    expect((label as HTMLLabelElement).control).toBe(control);
  });

  it.each([
    ['converted', 'converted', null],
    ['rejected', 'rejected', '중복 요청입니다.'],
  ] as const)(
    'shows a decided summary with status, reviewer, date, and optional reason for %s requests',
    (_label, status, reason) => {
      render(
        <TaskRequestPanel readReady
          item={{
            ...request,
            status,
            assigned_reviewer_actor_id: null,
            assigned_reviewer_team_id: null,
            reviewer_actor_id: reviewerId,
            decision_reason: reason,
            decided_at: decidedAt,
          }}
          names={decidedNames}
          currentActorId={request.requester_actor_id}
          currentRole="developer"
          onClose={vi.fn()}
        />,
      );

      const summary = document.querySelector('[data-anchor="outcome"]');
      expect(summary).not.toBeNull();
      expect(summary).toHaveTextContent('결정 요약');
      expect(within(summary as HTMLElement).getByText(STATUS_LABELS[status])).toBeInTheDocument();
      expect(within(summary as HTMLElement).getByText('김지원')).toBeInTheDocument();
      expect(summary).toHaveTextContent(`summary:${decidedAt}`);
      expect(screen.getByRole('button', { name: '결정 요약' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: '검토 결정' })).not.toBeInTheDocument();
      expect(screen.queryByText('검토 결정')).not.toBeInTheDocument();

      if (reason) {
        expect(within(summary as HTMLElement).getByText(reason)).toBeInTheDocument();
      } else {
        expect(within(summary as HTMLElement).queryByText('사유')).not.toBeInTheDocument();
      }
    },
  );

  it.each(['conversion', 'existing Task link'] as const)(
    'draws a converted Task after its read answers following a %s',
    async (resultSource) => {
      if (resultSource === 'conversion') {
        useConversion.mockReturnValue({
          analyticsAreaSelection: { kind: 'none' },
          analyticsAreaUnresolvedReason: null,
          open: false,
          canConvert: false,
          result: resultingTask,
          setOpen: vi.fn(),
        });
      } else {
        useLink.mockReturnValue({
          open: false,
          canLinkExisting: false,
          setOpen: vi.fn(),
          isTasksLoading: false,
          inScopeTasks: [],
          result: { ...resultingTask, source_task_request_id: null },
          resultTaskRequestId: request.id,
          link: vi.fn(),
        });
      }

      convertedTaskRead.mockReturnValue({ data: null });
      const panel = renderInRouter({ ...request, status: 'converted' });
      expect(screen.queryByRole('link', { name: /TASK-901/ })).not.toBeInTheDocument();
      panel.unmount();
      convertedTaskRead.mockReturnValue({ data: resultingTask });
      renderInRouter({ ...request, status: 'converted' });

      const taskLink = await screen.findByRole('link', { name: /TASK-901/ });
      expect(taskLink).toHaveAttribute(
        'href',
        expect.stringContaining(`param=${resultingTask.id}`),
      );
      expect(screen.getByText('연결된 Task')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Task로 전환' })).not.toBeInTheDocument();
    },
  );

  it('keeps linked Task and Finding display IDs on one line', async () => {
    useFindingDetail.mockReturnValue({
      shown: { display_id: 'FIN-181', title: 'SSO session recovery', status: 'active' },
    });
    useConversion.mockReturnValue({
      analyticsAreaSelection: { kind: 'none' },
      analyticsAreaUnresolvedReason: null,
      open: false,
      canConvert: false,
      result: resultingTask,
      setOpen: vi.fn(),
    });

    convertedTaskRead.mockReturnValue({ data: resultingTask });
    renderInRouter({ ...request, source_type: 'finding', status: 'converted' });

    const taskDisplayId = await screen.findByText('TASK-901');
    const findingDisplayId = screen.getByText('FIN-181');
    expect(taskDisplayId).toHaveClass('whitespace-nowrap', 'shrink-0');
    expect(findingDisplayId).toHaveClass('whitespace-nowrap', 'shrink-0');
  });
});

// Regression for #1243: the panel itself must mount the source section for VOC /
// VOC Cluster origins; the old Finding-only guard hid these sources in the panel
// while section-level tests still passed.
describe('TaskRequestPanel source section mounting', () => {
  it.each(['voc', 'voc_cluster'] as const)(
    'mounts the payload source section for %s requests',
    async (sourceType) => {
      renderInRouter({ ...request, source_type: sourceType });

      const heading = await screen.findByRole('heading', {
        name: `출처 ${sourceType === 'voc' ? 'VOC' : '반복 VOC'}`,
      });
      expect(heading.closest('section')).toHaveAttribute('data-anchor', 'source');
    },
  );
});

// The slot title switch (#1168 C-1): the bridge drawer's header already shows
// `ID · requested_outcome`, so the body omits its own title block and keeps the
// status · requester · time badges.
describe('TaskRequestPanel slot title', () => {
  it('the standalone frame keeps the body title block (no switch)', async () => {
    renderInRouter(request);

    expect(
      await screen.findByRole('heading', { name: request.requested_outcome }),
    ).toBeInTheDocument();
    expect(screen.getAllByText('이름 확인 불가')).toHaveLength(2);
  });

  it('the slot body (titleInHeader) omits the title and keeps the badges row', async () => {
    renderInRouter(request, { titleInHeader: true });

    expect(await screen.findByText(STATUS_LABELS[request.status])).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: request.requested_outcome })).toBeNull();
    expect(screen.getAllByText('이름 확인 불가')).toHaveLength(2);
  });
});

it('insets the Task Request summary badges with space before the next section', async () => {
  renderInRouter(request, { titleInHeader: true });
  const status = await screen.findByText(STATUS_LABELS[request.status]);
  expect(status.closest('[data-anchor="overview"]')?.firstElementChild).toHaveClass('px-4', 'pb-3');
});
