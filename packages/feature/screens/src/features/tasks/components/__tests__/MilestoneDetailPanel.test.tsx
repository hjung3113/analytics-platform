import { getMilestone, updateMilestone } from '../../../../lib/api/milestones';
import { listTasks } from '../../../../lib/api/tasks';
import { ApiError } from '../../../../lib/api/types';
import { registerDefaultHost } from '../../../../lib/host/host-seam';
import { MilestoneDetailPanel } from '../../../../test/host-adapters/features/tasks/components/MilestoneDetailPanel';
import type { MilestoneDetailDto, MilestoneDto, TaskDto } from '@ap/feature-shared';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../../lib/api/milestones', () => ({
  getMilestone: vi.fn(),
  updateMilestone: vi.fn(),
}));

vi.mock('../../../../lib/api/tasks', () => ({
  listTasks: vi.fn(),
}));

// The panel owns the only router usage in this tree; the hoisted mock mirrors
// TaskListRoute.test.tsx so navigation targets are assertable.
const navigateMock = vi.hoisted(() => vi.fn());
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navigateMock,
}));

// The detail content renders at the slot provider, outside the route's seam: it navigates through the default host,
// which these router-less tests route to `navigateMock` as the call objects the route wrote.
beforeAll(async () => {
  const { tanstackHost } = await import('../../../../test/host-adapters/lib/host/tanstack-host');
  registerDefaultHost({
    ...tanstackHost,
    useNavigate: () => (to, options) => {
      const location = new URL(to, 'http://platform.local');
      navigateMock({
        to: location.pathname,
        search: Object.fromEntries(location.searchParams),
        ...(options?.replace === true ? { replace: true } : {}),
      });
    },
  });
});

const MANAGED_SYSTEM_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccc00c1';
const AREA_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddd00a1';
const OWNER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0002';
const ASSIGNEE_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0005';
const MILESTONE_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbb1021';
const OTHER_MILESTONE_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbb1022';
const FINDING_ID = 'ffffffff-ffff-4fff-8fff-ffffffff0181';

// Child Task rows for the B2d-tasks section (listTasks with milestone_id).
const childTask: TaskDto = {
  id: '33333333-3333-4333-8333-333333330902',
  workspace_id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeee0001',
  display_id: 'TASK-902',
  primary_managed_system_id: MANAGED_SYSTEM_ID,
  title: 'Power BI 임베디드 SSO 재인증 핸들러 구현',
  status: 'doing',
  priority: 'urgent',
  assignee_actor_id: ASSIGNEE_ID,
  assignee_team_id: null,
  due_date: '2026-06-15',
  milestone_id: MILESTONE_ID,
  analytics_area_id: AREA_ID,
  source_task_request_id: null,
  created_by: OWNER_ID,
  created_at: '2026-07-20T01:00:00.000Z',
  updated_at: '2026-07-21T08:10:00.000Z',
};

const linkedDetail: MilestoneDetailDto = {
  id: MILESTONE_ID,
  workspace_id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeee0001',
  display_id: 'MLS-1021',
  primary_managed_system_id: MANAGED_SYSTEM_ID,
  title: 'SSO Stabilization',
  why: 'SSO 세션 만료 후 재인증 흐름이 없습니다.',
  status: 'in_progress',
  owner_actor_id: OWNER_ID,
  analytics_area_id: AREA_ID,
  start_date: '2026-05-10',
  target_date: '2026-06-15',
  created_by: OWNER_ID,
  created_at: '2026-07-21T01:00:00.000Z',
  updated_at: '2026-07-21T08:30:00.000Z',
  progress: { released_done: 0, in_flight: 1, queued: 0, total: 1, percent: 0 },
  source_finding: {
    id: FINDING_ID,
    display_id: 'FIN-181',
    title: 'Power BI 임베디드 보고서의 SSO 세션 재인증 흐름 누락',
    summary: '여러 팀에서 401 응답 후 빈 화면을 겪고 있습니다.',
    evidence_count: 7,
  },
};

const standaloneDetail: MilestoneDetailDto = {
  ...linkedDetail,
  analytics_area_id: null,
  source_finding: null,
};

const ACTOR_NAMES = new Map([
  [OWNER_ID, '박서연'],
  [ASSIGNEE_ID, '정하늘'],
]);
const MANAGED_SYSTEM_NAMES = new Map([[MANAGED_SYSTEM_ID, 'Power BI']]);
const AREA_NAMES = new Map([[AREA_ID, 'Product Usage']]);

function renderPanel(
  detail: MilestoneDetailDto | Promise<MilestoneDetailDto> | ApiError,
  options: { onClose?: () => void } = {},
): void {
  vi.mocked(getMilestone).mockReturnValue(
    detail instanceof ApiError ? Promise.reject(detail) : Promise.resolve(detail),
  );
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <MilestoneDetailPanel
        milestoneId={MILESTONE_ID}
        onClose={options.onClose ?? (() => {})}
        actorNamesById={ACTOR_NAMES}
        managedSystemNamesById={MANAGED_SYSTEM_NAMES}
        analyticsAreaNamesById={AREA_NAMES}
      />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.mocked(getMilestone).mockReset();
  vi.mocked(listTasks).mockReset();
  // Default: the selected milestone has no child Task rows; task-specific
  // tests override with their own fixtures.
  vi.mocked(listTasks).mockResolvedValue({ items: [] });
  navigateMock.mockReset();
});

describe('MilestoneDetailPanel (#514 B2d)', () => {
  it('renders a single progress fact and keeps identity chips in the header', async () => {
    renderPanel(linkedDetail);

    expect(await screen.findByRole('heading', { name: 'SSO Stabilization' })).toBeInTheDocument();
    expect(screen.getByText('이 마일스톤의 목적')).toBeInTheDocument();
    expect(screen.getByText('배포됨 0/1')).toBeInTheDocument();
    expect(screen.queryByText('Task 1개 중 0개 배포됨')).not.toBeInTheDocument();
    expect(screen.queryByText('배포됨/완료')).not.toBeInTheDocument();
    expect(screen.queryByText('대기 중')).not.toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: '상태' })).toBeInTheDocument();
    expect(screen.queryByText('시스템', { exact: true })).not.toBeInTheDocument();
    expect(screen.queryByText('분석 영역', { exact: true })).not.toBeInTheDocument();
    expect(screen.getAllByText('Power BI', { exact: true })).toHaveLength(1);
    expect(screen.getAllByText('Product Usage', { exact: true })).toHaveLength(1);
    expect(screen.getByRole('heading', { name: 'Task' })).toBeInTheDocument();
    for (const label of ['상태', '담당자', '시작일', '목표일', '생성일']) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
    expect(screen.getByText('2026. 5. 10.')).toBeInTheDocument();
    expect(screen.getByText('2026. 6. 15.')).toBeInTheDocument();
    // Existing linked source Finding keeps its display card (approved contract).
    expect(screen.getByText('Finding에서')).toBeInTheDocument();
    expect(screen.getByText('FIN-181')).toBeInTheDocument();
    expect(screen.getByText('근거 · 7')).toBeInTheDocument();

    // #514 CP-pixel finding 4 — Owner renders the shared UserChip
    // (avatar initial + display name), not bare text.
    expect(screen.getByText('박서연')).toBeInTheDocument();
    expect(screen.getByText('박')).toBeInTheDocument();
  });

  it('renders an unavailable Milestone owner when the actor is missing from the directory', async () => {
    renderPanel({ ...linkedDetail, owner_actor_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa9999' });

    await screen.findByRole('heading', { name: 'SSO Stabilization' });
    expect(screen.getByText('이름 확인 불가')).toBeInTheDocument();
    expect(screen.queryByText('박서연')).not.toBeInTheDocument();
  });

  it('renders the standalone source copy and no Link source finding control when source_finding is null', async () => {
    renderPanel(standaloneDetail);

    await screen.findByRole('heading', { name: 'SSO Stabilization' });
    expect(
      screen.getByText('근거 Finding이 연결되어 있지 않습니다. 단독 마일스톤으로 운영 중입니다.'),
    ).toBeInTheDocument();
    // The Finding → Milestone writer is out of scope (#514); no control may
    // pretend one exists.
    expect(screen.queryByRole('button', { name: 'Link source finding' })).not.toBeInTheDocument();
  });

  it('renders empty 근거 and history copy without outcome-survey controls', async () => {
    renderPanel(linkedDetail);

    await screen.findByRole('heading', { name: 'SSO Stabilization' });
    expect(screen.getByText('연결된 근거 하이라이트가 없습니다.')).toBeInTheDocument();
    expect(screen.getByText('활동 기록이 없습니다.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '이력' })).toBeInTheDocument();
    // FOP-OUT-014: no Milestone → Outcome Survey validation in MVP.
    expect(screen.queryByText(/Outcome survey/)).not.toBeInTheDocument();
  });

  it('has exactly the approved section labels in the section nav — no Timeline', async () => {
    renderPanel(linkedDetail);

    await screen.findByRole('heading', { name: 'SSO Stabilization' });
    const nav = screen.getByRole('button', { name: '요약' }).closest('div');
    if (!nav) throw new Error('section nav not found');
    // The child list is fetched page by page, so the count pill lands a tick after the heading.
    await within(nav).findByRole('button', { name: /^Task\s*0$/ });
    const labels = within(nav)
      .getAllByRole('button')
      .map((button) => button.textContent);
    // 'Task0' = the label plus the count pill (DetailPanelSectionNav renders
    // the count as a child span once the child read resolves).
    expect(labels).toEqual(['요약', 'Task0', '근거', '이력']);
    expect(screen.queryByRole('button', { name: 'Timeline' })).not.toBeInTheDocument();
  });

  it('renders the header 시스템 as read-only text, not an input', async () => {
    renderPanel(linkedDetail);

    await screen.findByRole('heading', { name: 'SSO Stabilization' });
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.getAllByText('Power BI').length).toBeGreaterThan(0);
  });

  // B2d fixup finding 1 — the prototype nests the real Why text in
  // NestedTextBlock (screen-milestones.jsx:331-335); no bare paragraph.
  it('renders the real why text inside the NestedTextBlock hierarchy', async () => {
    renderPanel(linkedDetail);

    expect(await screen.findByText('SSO 세션 만료 후 재인증 흐름이 없습니다.')).toBeInTheDocument();
  });

  // B2d fixup finding 2 — the shared header chrome and close action stay
  // mounted independently of the detail query result; pending/denied/missing
  // states stay dismissible and never expose unavailable record data.
  it('keeps the panel header and close action mounted while the detail read is pending', async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();
    renderPanel(new Promise<MilestoneDetailDto>(() => {}), { onClose });

    expect(screen.getByText('마일스톤을 불러오는 중…')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '패널 닫기' })).toBeInTheDocument();
    // No record data may leak before the read resolves.
    expect(screen.queryByText('SSO Stabilization')).not.toBeInTheDocument();
    expect(screen.queryByText('MLS-1021')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '패널 닫기' }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('keeps the panel dismissible on a permission-denied detail read', async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();
    renderPanel(
      new ApiError(403, { code: 'permission.denied', message: 'finding.manage required' }),
      {
        onClose,
      },
    );

    expect(await screen.findByRole('heading', { name: '마일스톤 상세' })).toBeInTheDocument();
    expect(screen.getByText('이 마일스톤을 볼 권한이 없습니다.')).toBeInTheDocument();
    expect(screen.queryByText('finding.manage required')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '패널 닫기' })).toBeInTheDocument();
    expect(screen.queryByText('SSO 세션 만료 후 재인증 흐름이 없습니다.')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '패널 닫기' }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('keeps the panel dismissible when the selected detail is missing', async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();
    renderPanel(new ApiError(404, { code: 'not_found.record', message: 'record not found' }), {
      onClose,
    });

    expect(await screen.findByText('마일스톤 상세를 불러오지 못했습니다.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '패널 닫기' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '패널 닫기' }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  // R2-1 — React Query keeps the successful record when a later read fails.
  // The same client and ['milestone', id] key must drop cached identity,
  // body, and record actions once that refetch is terminal.
  it.each([
    {
      failure: '403 permission.denied',
      error: new ApiError(403, {
        code: 'permission.denied',
        message: 'finding.manage required',
      }),
      blocked: true,
    },
    {
      failure: '404 not_found.record',
      error: new ApiError(404, { code: 'not_found.record', message: 'record not found' }),
      blocked: false,
    },
  ])(
    'hides the cached milestone after a successful read then a $failure refetch',
    async ({ error, blocked }) => {
      const onClose = vi.fn();
      const user = userEvent.setup();
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      vi.mocked(getMilestone).mockResolvedValueOnce(linkedDetail);

      render(
        <QueryClientProvider client={queryClient}>
          <MilestoneDetailPanel
            milestoneId={MILESTONE_ID}
            onClose={onClose}
            actorNamesById={ACTOR_NAMES}
            managedSystemNamesById={MANAGED_SYSTEM_NAMES}
            analyticsAreaNamesById={AREA_NAMES}
          />
        </QueryClientProvider>,
      );

      expect(await screen.findByRole('heading', { name: 'SSO Stabilization' })).toBeInTheDocument();
      expect(screen.getByText('MLS-1021')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Finding 열기' })).toBeInTheDocument();

      vi.mocked(getMilestone).mockRejectedValueOnce(error);
      await queryClient.invalidateQueries({ queryKey: ['milestone', MILESTONE_ID] });

      if (blocked) {
        expect(await screen.findByRole('heading', { name: '마일스톤 상세' })).toBeInTheDocument();
        expect(screen.getByText('이 마일스톤을 볼 권한이 없습니다.')).toBeInTheDocument();
        expect(screen.queryByText('finding.manage required')).not.toBeInTheDocument();
        expect(screen.queryByText(/^(?:Milestone|마일스톤) 상세를 불러오지 못했습니다\.$/)).not.toBeInTheDocument();
      } else {
        expect(
          await screen.findByText('마일스톤 상세를 불러오지 못했습니다.'),
        ).toBeInTheDocument();
        expect(screen.queryByRole('heading', { name: /^(?:Milestone|마일스톤) 상세$/ })).not.toBeInTheDocument();
      }

      expect(screen.queryByRole('heading', { name: 'SSO Stabilization' })).not.toBeInTheDocument();
      expect(screen.queryByText('MLS-1021')).not.toBeInTheDocument();
      expect(
        screen.queryByText('SSO 세션 만료 후 재인증 흐름이 없습니다.'),
      ).not.toBeInTheDocument();
      expect(screen.queryByText('Finding에서')).not.toBeInTheDocument();
      expect(screen.queryByText('FIN-181')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Finding 열기' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: '링크 복사' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: '더 보기' })).not.toBeInTheDocument();

      expect(screen.getByText('Milestone')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: '패널 닫기' })).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: '패널 닫기' }));
      expect(onClose).toHaveBeenCalledOnce();
    },
  );

  // B2d fixup finding 3 — a linked source Finding opens its own detail route
  // (prototype Finding 열기, screen-milestones.jsx:337-343; routes-and-layout
  // linked-context rule). No writer is implied: source_finding is read-only.
  it('opens the linked source Finding detail route from the Source section', async () => {
    const user = userEvent.setup();
    renderPanel(linkedDetail);

    await user.click(await screen.findByRole('button', { name: 'Finding 열기' }));
    expect(navigateMock).toHaveBeenCalledWith({
      to: `/findings/${FINDING_ID}`,
      search: {},
    });
  });

  it('renders no Finding 열기 control when the milestone is standalone', async () => {
    renderPanel(standaloneDetail);

    await screen.findByRole('heading', { name: 'SSO Stabilization' });
    expect(screen.queryByRole('button', { name: 'Finding 열기' })).not.toBeInTheDocument();
  });

  // B2e fixup S1/P1 — editor state is isolated to the selected record. With
  // both details cached, a draft typed on A must not survive selecting B: the
  // keyed remount closes the editor, so A's draft cannot be PATCHed against
  // B's id and If-Match token.
  it('drops the title draft when switching between two cached records', async () => {
    const user = userEvent.setup();
    const rowA: MilestoneDetailDto = { ...standaloneDetail, title: 'Alpha milestone' };
    const rowB: MilestoneDetailDto = {
      ...standaloneDetail,
      id: OTHER_MILESTONE_ID,
      display_id: 'MLS-1022',
      title: 'Beta milestone',
    };
    vi.mocked(getMilestone).mockImplementation((id) =>
      Promise.resolve(id === MILESTONE_ID ? rowA : rowB),
    );
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(
      <QueryClientProvider client={queryClient}>
        <MilestoneDetailPanel
          milestoneId={MILESTONE_ID}
          onClose={() => {}}
          actorNamesById={ACTOR_NAMES}
          managedSystemNamesById={MANAGED_SYSTEM_NAMES}
          analyticsAreaNamesById={AREA_NAMES}
        />
      </QueryClientProvider>,
    );

    await screen.findByRole('heading', { name: 'Alpha milestone' });
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <MilestoneDetailPanel
          milestoneId={OTHER_MILESTONE_ID}
          onClose={() => {}}
          actorNamesById={ACTOR_NAMES}
          managedSystemNamesById={MANAGED_SYSTEM_NAMES}
          analyticsAreaNamesById={AREA_NAMES}
        />
      </QueryClientProvider>,
    );
    await screen.findByRole('heading', { name: 'Beta milestone' });
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <MilestoneDetailPanel
          milestoneId={MILESTONE_ID}
          onClose={() => {}}
          actorNamesById={ACTOR_NAMES}
          managedSystemNamesById={MANAGED_SYSTEM_NAMES}
          analyticsAreaNamesById={AREA_NAMES}
        />
      </QueryClientProvider>,
    );
    await screen.findByRole('heading', { name: 'Alpha milestone' });

    await user.click(screen.getByRole('button', { name: '제목 편집' }));
    await user.type(screen.getByRole('textbox', { name: '제목' }), ' typed on A');

    view.rerender(
      <QueryClientProvider client={queryClient}>
        <MilestoneDetailPanel
          milestoneId={OTHER_MILESTONE_ID}
          onClose={() => {}}
          actorNamesById={ACTOR_NAMES}
          managedSystemNamesById={MANAGED_SYSTEM_NAMES}
          analyticsAreaNamesById={AREA_NAMES}
        />
      </QueryClientProvider>,
    );
    await screen.findByRole('heading', { name: 'Beta milestone' });

    // B renders with no editor, no Save control, and no trace of A's draft:
    // the wrong-record submit path cannot even be reached.
    expect(screen.queryByRole('textbox', { name: '제목' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '저장' })).not.toBeInTheDocument();
    expect(screen.queryByText(/typed on A/)).not.toBeInTheDocument();
    expect(vi.mocked(updateMilestone)).not.toHaveBeenCalled();
  });

  // #514 B2d-tasks — Task section (screen-milestones.jsx:402-416), fed by
  // GET /tasks?milestone_id= through the existing tasks client.
  it('reads the child list with milestone_id through listTasks', async () => {
    vi.mocked(listTasks).mockResolvedValue({ items: [childTask] });
    renderPanel(linkedDetail);

    await screen.findByRole('heading', { name: 'Task' });
    expect(vi.mocked(listTasks)).toHaveBeenCalledWith({
      milestone_id: MILESTONE_ID,
      limit: 100,
      signal: expect.any(AbortSignal),
    });
  });

  it('renders a count-free Task heading and empty copy when no child rows exist', async () => {
    renderPanel(linkedDetail);

    expect(await screen.findByRole('heading', { name: 'Task' })).toBeInTheDocument();
    expect(screen.queryByText('Task · 0')).not.toBeInTheDocument();
    expect(await screen.findByText('아직 연결된 Task 가 없습니다.')).toBeInTheDocument();
  });

  it('renders a child row with priority, display id, title, internal status, and assignee', async () => {
    vi.mocked(listTasks).mockResolvedValue({ items: [childTask] });
    renderPanel(linkedDetail);

    const section = await screen.findByRole('heading', { name: 'Task' });
    const row = section.closest('[data-anchor="tasks"]');
    if (!row) throw new Error('tasks section not found');
    // SeverityIndicator driven by task.priority (urgent → critical).
    expect(await within(row as HTMLElement).findByLabelText('우선순위 긴급')).toBeInTheDocument();
    expect(within(row as HTMLElement).getByText('TASK-902')).toBeInTheDocument();
    expect(
      within(row as HTMLElement).getByText('Power BI 임베디드 SSO 재인증 핸들러 구현'),
    ).toBeInTheDocument();
    // Internal task status — distinct from reporter-facing status.
    expect(within(row as HTMLElement).getByText('진행 중')).toBeInTheDocument();
    // UserAvatar renders the assignee's Hangul initial only.
    expect(within(row as HTMLElement).getByText('정')).toBeInTheDocument();
  });

  it('renders the shared unassigned badge when a child row has no assignee', async () => {
    vi.mocked(listTasks).mockResolvedValue({ items: [{ ...childTask, assignee_actor_id: null }] });
    renderPanel(linkedDetail);

    expect(await screen.findByText('담당자 없음')).toBeInTheDocument();
  });

  // B2d fixup F2 — a non-null assignee id missing from the actor directory
  // (lookup pending or failed) still shows an explicit assigned indication:
  // the Task list/detail fallback '알 수 없는 사용자' (TaskListRoute), never a
  // bare row. Resolving the map replaces the fallback with the avatar.
  it('uses the localized fallback while the actor name is unresolved, then the avatar once resolved', async () => {
    vi.mocked(getMilestone).mockResolvedValue(linkedDetail);
    vi.mocked(listTasks).mockResolvedValue({ items: [childTask] });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(
      <QueryClientProvider client={queryClient}>
        <MilestoneDetailPanel
          milestoneId={MILESTONE_ID}
          onClose={() => {}}
          actorNamesById={new Map()}
          managedSystemNamesById={MANAGED_SYSTEM_NAMES}
          analyticsAreaNamesById={AREA_NAMES}
        />
      </QueryClientProvider>,
    );

    const row = (await screen.findByRole('heading', { name: 'Task' })).closest(
      '[data-anchor="tasks"]',
    );
    if (!row) throw new Error('tasks section not found');
    expect(await within(row as HTMLElement).findByText('이름 확인 불가')).toBeInTheDocument();
    expect(within(row as HTMLElement).queryByText('담당자 없음')).not.toBeInTheDocument();

    view.rerender(
      <QueryClientProvider client={queryClient}>
        <MilestoneDetailPanel
          milestoneId={MILESTONE_ID}
          onClose={() => {}}
          actorNamesById={ACTOR_NAMES}
          managedSystemNamesById={MANAGED_SYSTEM_NAMES}
          analyticsAreaNamesById={AREA_NAMES}
        />
      </QueryClientProvider>,
    );
    expect(within(row as HTMLElement).getByText('정')).toBeInTheDocument();
    expect(within(row as HTMLElement).queryByText('담')).not.toBeInTheDocument();
  });

  // G-columns (FO ADR-0050, choice a): the slot where the prototype shows
  // estimate (design §7 item 12) renders the Task due_date; no estimate
  // field is added to the Task contract.
  it('shows the task due date in the estimate slot and never the word estimate', async () => {
    vi.mocked(listTasks).mockResolvedValue({ items: [childTask] });
    renderPanel(linkedDetail);

    const row = (await screen.findByRole('heading', { name: 'Task' })).closest(
      '[data-anchor="tasks"]',
    );
    await waitFor(() => expect(row).toHaveTextContent('2026. 6. 15.'));
    expect(row).not.toHaveTextContent('estimate');
  });

  it('keeps the updated stamp on the child row', async () => {
    vi.mocked(listTasks).mockResolvedValue({ items: [childTask] });
    renderPanel(linkedDetail);

    const row = (await screen.findByRole('heading', { name: 'Task' })).closest(
      '[data-anchor="tasks"]',
    );
    await waitFor(() => expect(row).toHaveTextContent('업데이트 list:2026-07-21T08:10:00.000Z'));
  });

  it('renders no Add task control in the Task section', async () => {
    vi.mocked(listTasks).mockResolvedValue({ items: [childTask] });
    renderPanel(linkedDetail);

    await screen.findByRole('heading', { name: 'Task' });
    expect(screen.queryByRole('button', { name: 'Add task' })).not.toBeInTheDocument();
  });

  // B2d fixup F1 — a denied child-list read is a permission-limited state,
  // not a general outage (frontend AGENTS: distinct permission-limited
  // states): the same ApiError(403) classification as TaskListRoute drives
  // the approved PermissionBlockedPanel inside the section.
  it('renders the permission blocked panel when the child read is denied', async () => {
    vi.mocked(listTasks).mockRejectedValue(
      new ApiError(403, { code: 'permission.denied', message: 'finding.manage required' }),
    );
    renderPanel(linkedDetail);

    expect(await screen.findByRole('heading', { name: 'Task 목록' })).toBeInTheDocument();
    expect(screen.getByText('이 마일스톤의 Task를 볼 권한이 없습니다.')).toBeInTheDocument();
    expect(screen.queryByText('finding.manage required')).not.toBeInTheDocument();
    // The generic outage copy never explains a 403.
    expect(screen.queryByText('Task 목록을 표시할 수 없습니다.')).not.toBeInTheDocument();
    // The milestone itself stays readable.
    expect(screen.getByRole('heading', { name: 'SSO Stabilization' })).toBeInTheDocument();
  });

  // B2d fixup F1 — the milestone and child reads have separate lifetimes:
  // after a successful child read, a denied refetch must clear the retained
  // count from the nav (same terminal-error contract as
  // the milestone read, R2-1) before showing the blocked panel.
  it('clears the retained count when a successful child read is denied on refetch', async () => {
    vi.mocked(getMilestone).mockResolvedValue(linkedDetail);
    vi.mocked(listTasks).mockResolvedValueOnce({ items: [childTask] });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MilestoneDetailPanel
          milestoneId={MILESTONE_ID}
          onClose={() => {}}
          actorNamesById={ACTOR_NAMES}
          managedSystemNamesById={MANAGED_SYSTEM_NAMES}
          analyticsAreaNamesById={AREA_NAMES}
        />
      </QueryClientProvider>,
    );

    expect(await screen.findByRole('heading', { name: 'Task' })).toBeInTheDocument();

    vi.mocked(listTasks).mockRejectedValue(
      new ApiError(403, { code: 'permission.denied', message: 'finding.manage required' }),
    );
    await queryClient.refetchQueries({ queryKey: ['tasks', { milestone_id: MILESTONE_ID }] });

    expect(await screen.findByRole('heading', { name: 'Task 목록' })).toBeInTheDocument();
    expect(screen.getByText('이 마일스톤의 Task를 볼 권한이 없습니다.')).toBeInTheDocument();
    expect(screen.queryByText('finding.manage required')).not.toBeInTheDocument();
    // Retained success data no longer feeds the nav count; the section heading stays quiet.
    expect(screen.queryByText('Task · 1')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Task' })).toBeInTheDocument();
    const nav = screen.getByRole('button', { name: '요약' }).closest('div');
    if (!nav) throw new Error('section nav not found');
    const labels = within(nav)
      .getAllByRole('button')
      .map((button) => button.textContent);
    expect(labels).toEqual(['요약', 'Task', '근거', '이력']);
    // Rows and empty copy stay hidden: a denied read is not an empty success.
    expect(screen.queryByText('TASK-902')).not.toBeInTheDocument();
    expect(screen.queryByText('아직 연결된 Task 가 없습니다.')).not.toBeInTheDocument();
    expect(screen.queryByText('Task 목록을 표시할 수 없습니다.')).not.toBeInTheDocument();
  });
});

// Astra finding 2 — the title editor pins the row's concurrency token when
// editing starts. A background refetch delivering a newer version must not
// rebase the unsaved draft onto it: Save submits the captured token, so the
// server can still reject the stale draft as conflict.stale_write instead of
// silently overwriting the other actor's change.
describe('MilestoneDetailPanel title edit concurrency (Astra finding 2)', () => {
  it('submits the version captured at edit start, not a newer refetched one', async () => {
    const user = userEvent.setup();
    vi.mocked(getMilestone).mockResolvedValue(linkedDetail);
    vi.mocked(updateMilestone).mockResolvedValue(linkedDetail);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MilestoneDetailPanel
          milestoneId={MILESTONE_ID}
          onClose={() => {}}
          actorNamesById={ACTOR_NAMES}
          managedSystemNamesById={MANAGED_SYSTEM_NAMES}
          analyticsAreaNamesById={AREA_NAMES}
        />
      </QueryClientProvider>,
    );

    await screen.findByRole('heading', { name: 'SSO Stabilization' });
    await user.click(screen.getByRole('button', { name: '제목 편집' }));
    await user.type(screen.getByRole('textbox', { name: '제목' }), ' v2');

    // Another actor's change lands through a background refetch while the
    // draft is open. The draft itself survives — but it stays bound to the
    // version it was composed against.
    const REMOTE_UPDATED_AT = '2026-07-21T09:45:00.000Z';
    vi.mocked(getMilestone).mockResolvedValue({
      ...linkedDetail,
      title: 'Renamed elsewhere',
      updated_at: REMOTE_UPDATED_AT,
    });
    await queryClient.refetchQueries({ queryKey: ['milestone', MILESTONE_ID], exact: true });
    expect(screen.getByRole('textbox', { name: '제목' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '저장' }));

    await waitFor(() => expect(vi.mocked(updateMilestone)).toHaveBeenCalledTimes(1));
    const patchCall = vi.mocked(updateMilestone).mock.calls[0];
    if (!patchCall) throw new Error('updateMilestone call missing');
    const [, body, options] = patchCall;
    expect(body).toEqual({ title: 'SSO Stabilization v2' });
    // The V1 token from edit start — not the refetched V2 token, which would
    // let the stale draft overwrite the other actor's title without a 409.
    expect(options.ifMatch).toBe('2026-07-21T08:30:00.000Z');
    expect(options.ifMatch).not.toBe(REMOTE_UPDATED_AT);
  });
});

// R4 (Astra P2-1) — the title input stayed editable while the save was in
// flight: typing B after submitting A got silently dropped when success
// closed the editor. The input locks for the in-flight window, and a
// successful save still ends cleanly.
describe('MilestoneDetailPanel title save lock (R4)', () => {
  it('locks the title input while a save is pending and ends cleanly on success', async () => {
    const user = userEvent.setup();
    let resolveTitle!: (value: MilestoneDto) => void;
    vi.mocked(getMilestone)
      .mockResolvedValueOnce(linkedDetail)
      .mockResolvedValue({ ...linkedDetail, title: 'SSO Stabilization v2' });
    vi.mocked(updateMilestone).mockImplementationOnce(
      () =>
        new Promise<MilestoneDto>((resolve) => {
          resolveTitle = resolve;
        }),
    );
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MilestoneDetailPanel
          milestoneId={MILESTONE_ID}
          onClose={() => {}}
          actorNamesById={ACTOR_NAMES}
          managedSystemNamesById={MANAGED_SYSTEM_NAMES}
          analyticsAreaNamesById={AREA_NAMES}
        />
      </QueryClientProvider>,
    );

    await screen.findByRole('heading', { name: 'SSO Stabilization' });
    await user.click(screen.getByRole('button', { name: '제목 편집' }));
    const input = screen.getByRole('textbox', { name: '제목' });
    await user.type(input, ' v2');
    // Mock call history accumulates across tests in this file; assert deltas.
    const callsBeforeSave = vi.mocked(updateMilestone).mock.calls.length;
    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() =>
      expect(vi.mocked(updateMilestone).mock.calls.length).toBe(callsBeforeSave + 1),
    );

    // The in-flight window: typing B is impossible, so it cannot be silently
    // dropped by the success path.
    expect(input).toBeDisabled();
    await user.type(input, 'B');
    expect(input).toHaveValue('SSO Stabilization v2');
    expect(vi.mocked(updateMilestone).mock.calls.length).toBe(callsBeforeSave + 1);

    resolveTitle({ ...linkedDetail, title: 'SSO Stabilization v2' });
    expect(
      await screen.findByRole('heading', { name: 'SSO Stabilization v2' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: '제목' })).not.toBeInTheDocument();
  });
});

// R4 (Astra P2-3) — Open finding left the panel without consulting the
// unsaved-title confirmation used for close and record switching. Decline
// keeps the draft without navigating; confirm discards and navigates to the
// linked Finding. A clean panel navigates immediately (covered by the
// existing Open finding test).
describe('MilestoneDetailPanel open finding guard (R4)', () => {
  it('confirms the dirty title before Finding 열기 navigates', async () => {
    const user = userEvent.setup();
    renderPanel(linkedDetail);

    await screen.findByRole('heading', { name: 'SSO Stabilization' });
    await user.click(screen.getByRole('button', { name: '제목 편집' }));
    await user.type(screen.getByRole('textbox', { name: '제목' }), ' with unsaved work');

    await user.click(screen.getByRole('button', { name: 'Finding 열기' }));
    expect(await screen.findByText('변경사항이 저장되지 않았습니다')).toBeInTheDocument();
    expect(navigateMock).not.toHaveBeenCalled();

    // Decline: the draft and the editor stay, no navigation.
    await user.click(screen.getByRole('button', { name: '계속 작성' }));
    expect(screen.queryByText('변경사항이 저장되지 않았습니다')).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: '제목' })).toHaveValue(
      'SSO Stabilization with unsaved work',
    );
    expect(navigateMock).not.toHaveBeenCalled();

    // Confirm: the draft is discarded and the Finding route is opened.
    await user.click(screen.getByRole('button', { name: 'Finding 열기' }));
    await user.click(await screen.findByRole('button', { name: '이동' }));
    expect(navigateMock).toHaveBeenCalledWith({
      to: `/findings/${FINDING_ID}`,
      search: {},
    });
    expect(screen.queryByRole('textbox', { name: '제목' })).not.toBeInTheDocument();
  });
});

// R4 followup — titleMutation AND statusMutation both stay pending through
// the post-save invalidateQueries await, and each onSuccess closes the title
// editor (title path) or advances only an already-open draft (status path)
// before the refetch settles. In that window the Edit title button
// re-enabled and startTitleEdit reopened the editor against the STALE cached
// row: the reopened draft captured the old version, and its next save 409'd
// — dropping the user's own new draft. Edit title stays locked (button +
// handler guard) while EITHER mutation is pending; once the refetch settles
// the reopened edit captures the new version and saves with the new If-Match.
// Status is NOT disabled while merely editing — the existing pending
// serialization is the only status guard.
describe('MilestoneDetailPanel title reopen window (R4 followup)', () => {
  const NEW_UPDATED_AT = '2026-07-22T09:00:00.000Z';

  it('settles the title save while the point and list reads are pending', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const saved = { ...linkedDetail, title: 'Saved title', updated_at: NEW_UPDATED_AT };
    const read = { ...saved, title: 'Read title' };
    let finishDetail!: (answer: MilestoneDetailDto) => void;
    let finishList!: (answer: { items: MilestoneDto[] }) => void;
    vi.mocked(getMilestone)
      .mockResolvedValueOnce(linkedDetail)
      .mockImplementationOnce(() => new Promise(resolve => { finishDetail = resolve; }));
    vi.mocked(updateMilestone).mockResolvedValueOnce(saved);
    client.setQueryData(['milestones'], { items: [linkedDetail] });
    function OpenList() {
      useQuery({
        queryKey: ['milestones'],
        staleTime: Infinity,
        queryFn: () => new Promise<{ items: MilestoneDto[] }>(resolve => { finishList = resolve; }),
      });
      return null;
    }
    render(
      <QueryClientProvider client={client}>
        <OpenList />
        <MilestoneDetailPanel
          milestoneId={MILESTONE_ID}
          onClose={() => {}}
          actorNamesById={ACTOR_NAMES}
          managedSystemNamesById={MANAGED_SYSTEM_NAMES}
          analyticsAreaNamesById={AREA_NAMES}
        />
      </QueryClientProvider>,
    );

    await screen.findByRole('heading', { name: 'SSO Stabilization' });
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: '제목 편집' }));
    await user.clear(screen.getByRole('textbox', { name: '제목' }));
    await user.type(screen.getByRole('textbox', { name: '제목' }), saved.title);
    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(finishDetail).toBeDefined());
    try {
      await waitFor(() => expect(client.isMutating()).toBe(0));
      expect(finishList).toBeDefined();
      expect(screen.getByRole('heading', { name: 'SSO Stabilization' })).toBeInTheDocument();
      expect(screen.queryByRole('textbox', { name: '제목' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: '제목 편집' })).toBeDisabled();
      await act(async () => finishDetail(read));
      expect(await screen.findByRole('heading', { name: read.title })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: '제목 편집' })).toBeEnabled();
    } finally {
      await act(async () => {
        finishDetail(read);
      });
      await waitFor(() => expect(finishList).toBeDefined());
      await act(async () => finishList({ items: [read] }));
    }
  });

  it.each([
    {
      label: 'after a title save',
      viaTitleSave: true,
      storedTitle: 'SSO Stabilization v2',
      editedTitle: 'SSO Stabilization v2B',
    },
    {
      label: 'after a status save',
      viaTitleSave: false,
      storedTitle: 'SSO Stabilization',
      editedTitle: 'SSO StabilizationB',
    },
  ])(
    'keeps Edit title locked until the refetch settles $label, and the reopened edit captures the new version',
    async ({ viaTitleSave, storedTitle, editedTitle }) => {
      const user = userEvent.setup();
      let resolveMutation!: (value: MilestoneDto) => void;
      let resolveRefetch!: (value: MilestoneDetailDto) => void;
      const v2Detail: MilestoneDetailDto = viaTitleSave
        ? { ...linkedDetail, title: storedTitle, updated_at: NEW_UPDATED_AT }
        : { ...linkedDetail, status: 'released', updated_at: NEW_UPDATED_AT };
      vi.mocked(getMilestone)
        .mockResolvedValueOnce(linkedDetail)
        .mockImplementation(
          () =>
            new Promise<MilestoneDetailDto>((resolve) => {
              resolveRefetch = resolve;
            }),
        );
      vi.mocked(updateMilestone).mockImplementationOnce(
        () =>
          new Promise<MilestoneDto>((resolve) => {
            resolveMutation = resolve;
          }),
      );
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(
        <QueryClientProvider client={queryClient}>
          <MilestoneDetailPanel
            milestoneId={MILESTONE_ID}
            onClose={() => {}}
            actorNamesById={ACTOR_NAMES}
            managedSystemNamesById={MANAGED_SYSTEM_NAMES}
            analyticsAreaNamesById={AREA_NAMES}
          />
        </QueryClientProvider>,
      );

      await screen.findByRole('heading', { name: 'SSO Stabilization' });
      const callsBefore = vi.mocked(updateMilestone).mock.calls.length;
      if (viaTitleSave) {
        await user.click(screen.getByRole('button', { name: '제목 편집' }));
        await user.type(screen.getByRole('textbox', { name: '제목' }), ' v2');
        await user.click(screen.getByRole('button', { name: '저장' }));
      } else {
        fireEvent.click(screen.getByRole('combobox', { name: '상태' }));
        fireEvent.click(await screen.findByRole('option', { name: '릴리스됨' }));
      }
      await waitFor(() =>
        expect(vi.mocked(updateMilestone).mock.calls.length).toBe(callsBefore + 1),
      );

      // The mutation resolves; the title editor closes (title path) and the
      // post-save refetch has not settled — the stale cached row is still
      // the rendered record.
      resolveMutation(v2Detail);
      await waitFor(() => expect(resolveRefetch).toBeDefined());
      if (viaTitleSave) {
        await waitFor(() =>
          expect(screen.queryByRole('textbox', { name: '제목' })).not.toBeInTheDocument(),
        );
      }

      // The reopen window: Edit title stays locked, and a click cannot reopen
      // the editor against the stale row.
      const editButton = screen.getByRole('button', { name: '제목 편집' });
      expect(editButton).toBeDisabled();
      await user.click(editButton);
      expect(screen.queryByRole('textbox', { name: '제목' })).not.toBeInTheDocument();

      // The refetch settles with the new version: the lock lifts, the
      // reopened editor holds the NEW row's title, and its save uses the NEW
      // If-Match.
      resolveRefetch(v2Detail);
      await waitFor(() => expect(editButton).toBeEnabled());
      await user.click(editButton);
      const reopened = screen.getByRole('textbox', { name: '제목' });
      expect(reopened).toHaveValue(storedTitle);
      await user.type(reopened, 'B');
      await user.click(screen.getByRole('button', { name: '저장' }));

      await waitFor(() =>
        expect(vi.mocked(updateMilestone).mock.calls.length).toBe(callsBefore + 2),
      );
      const reopenedCall = vi.mocked(updateMilestone).mock.calls[callsBefore + 1];
      if (!reopenedCall) throw new Error('reopened updateMilestone call missing');
      const [, body, options] = reopenedCall;
      expect(body).toEqual({ title: editedTitle });
      expect(options.ifMatch).toBe(NEW_UPDATED_AT);
    },
  );
});
