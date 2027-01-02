import { fetchTaskRequests, resolveActors } from '../../../../lib/api';
import * as barrel from '../../../../lib/api';
import { ApiError } from '../../../../lib/api/types';
import { useMe } from '../../../../lib/auth/useMe';
import { TaskRequestsRoute } from '../../../../test/screen-host/features/tasks/routes/TaskRequestsRoute';
import { taskRequestPage } from '../../../../test/task-request-pages';
import type { ListTaskRequestsQuery } from '@ap/feature-shared';
import type { TaskRequestDto } from '@ap/feature-shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type * as React from 'react';
import { useLayoutEffect, useSyncExternalStore } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const slot = vi.hoisted(() => {
  let node: unknown;
  const listeners = new Set<() => void>();
  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    get: () => node,
    set: (next: unknown) => {
      node = next;
      for (const listener of listeners) listener();
    },
  };
});
function SlotContent() {
  return useSyncExternalStore(slot.subscribe, slot.get, slot.get) as import('react').ReactNode;
}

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
        <aside>
          {detailPanel}
          <SlotContent />
        </aside>
      </div>
    ),
  };
});
vi.mock('../../../../ui/index', async () => {
  const actual = await vi.importActual<typeof import('../../../../ui/index')>('../../../../ui/index');
  return {
    ...actual,
    useDetailPanelSlot: (node: import('react').ReactNode) => {
      useLayoutEffect(() => {
        slot.set(node);
        return () => slot.set(undefined);
      }, [node]);
    },
  };
});

vi.mock('../../../findings/public', () => ({
  useFindingDetail: () => ({
    data: {
      id: '40000000-0000-0000-0000-000000000004',
      display_id: 'FIN-179',
      title: '리포트 속도 저하',
      status: 'active',
    },
  }),
}));
vi.mock('../../../findings/hooks/useFindingDetail', () => ({
  useFindingDetail: () => ({
    shown: {
      id: '40000000-0000-0000-0000-000000000004',
      display_id: 'FIN-179',
      title: '리포트 속도 저하',
      status: 'active',
    },
  }),
}));

vi.mock('../../../../lib/cross-system/useWorkspaceActors', () => ({
  useWorkspaceActors: () => ({ actors: [] }),
}));

vi.mock('../../../../lib/api/registry-reads', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/registry-reads')>()),
  fetchAnalyticsAreas: vi.fn(async () => ({ items: [] })),
  fetchManagedSystems: vi.fn(async () => ({
    items: [{ id: '30000000-0000-0000-0000-000000000003', name: 'Billing Ops' }],
  })),
}));

const { taskRequest } = vi.hoisted(() => ({
  taskRequest: {
    id: '10000000-0000-0000-0000-000000000001',
    workspace_id: '90000000-0000-0000-0000-000000000009',
    display_id: 'REQ-42',
    source_type: 'finding',
    source_id: '40000000-0000-0000-0000-000000000004',
    primary_managed_system_id: '30000000-0000-0000-0000-000000000003',
    evidence_summary: '쿼리 플랜 개선 필요',
    requested_outcome: 'Task 전환 검토',
    requester_actor_id: '20000000-0000-0000-0000-000000000002',
    status: 'pending_review',
    assigned_reviewer_actor_id: null,
    assigned_reviewer_team_id: null,
    reviewer_actor_id: null,
    decision_reason: null,
    decided_at: null,
    created_at: '2026-07-10T00:00:00.000Z',
    updated_at: '2026-07-10T00:00:00.000Z',
    source: {
      type: 'finding',
      id: '40000000-0000-0000-0000-000000000004',
      display_id: 'FIN-179',
      relation_type: 'requested_task',
      link_id: '70000000-0000-0000-0000-000000000007',
    },
  } as TaskRequestDto,
}));

vi.mock('../../../../lib/api', () => ({
  approveTaskRequest: vi.fn(),
  convertTaskRequest: vi.fn(),
  fetchMe: vi.fn(async () => ({
    actor: {
      id: '60000000-0000-0000-0000-000000000006',
      role_level: 'admin',
    },
  })),
  fetchPermissionCheck: vi.fn(async () => ({ state: 'approved' })),
  fetchTaskRequests: vi.fn(async (options: ListTaskRequestsQuery) =>
    taskRequestPage([taskRequest], options),
  ),
  getTaskRequest: vi.fn(async () => taskRequest),
  linkExistingTask: vi.fn(),
  listTasks: vi.fn(async () => ({ items: [] })),
  rejectTaskRequest: vi.fn(),
  requestMoreEvidenceForTaskRequest: vi.fn(),
  resolveActors: vi.fn(async () => ({
    actors: [
      {
        id: '20000000-0000-0000-0000-000000000002',
        display_name: '요청자',
        email: 'requester@example.test',
      },
    ],
    teams: [],
  })),
}));
// The hooks import the module paths; forward at call time so the barrel fakes above still apply.
vi.mock('../../../../lib/api/task-requests', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/task-requests')>()),
  fetchTaskRequests: (...args: Parameters<typeof barrel.fetchTaskRequests>) =>
    barrel.fetchTaskRequests(...args),
  getTaskRequest: (...args: Parameters<typeof barrel.getTaskRequest>) =>
    barrel.getTaskRequest(...args),
  approveTaskRequest: (...args: Parameters<typeof barrel.approveTaskRequest>) =>
    barrel.approveTaskRequest(...args),
  rejectTaskRequest: (...args: Parameters<typeof barrel.rejectTaskRequest>) =>
    barrel.rejectTaskRequest(...args),
  requestMoreEvidenceForTaskRequest: (
    ...args: Parameters<typeof barrel.requestMoreEvidenceForTaskRequest>
  ) => barrel.requestMoreEvidenceForTaskRequest(...args),
}));
vi.mock('../../../../lib/api/tasks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/tasks')>()),
  convertTaskRequest: (...args: Parameters<typeof barrel.convertTaskRequest>) =>
    barrel.convertTaskRequest(...args),
  linkExistingTask: (...args: Parameters<typeof barrel.linkExistingTask>) =>
    barrel.linkExistingTask(...args),
  listTasks: (...args: Parameters<typeof barrel.listTasks>) => barrel.listTasks(...args),
}));
vi.mock('../../../../lib/api/actors', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/actors')>()),
  resolveActors: (...args: Parameters<typeof barrel.resolveActors>) =>
    barrel.resolveActors(...args),
}));
vi.mock('../../../../lib/api/permission-reads', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/permission-reads')>()),
  fetchPermissionCheckViaClient: (...args: Parameters<typeof barrel.fetchPermissionCheck>) =>
    barrel.fetchPermissionCheck(...args),
}));
vi.mock('../../../../lib/api/me', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/me')>()),
  useMeBridge: () => {
    const me = useMe();
    return { ...me, confirmed: me.isSuccess ? me.data : undefined };
  },
}));

function renderWithClient(ui: React.ReactElement) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>);
}

describe('TaskRequestsRoute display ids', () => {
  beforeEach(() => {
    vi.mocked(fetchTaskRequests)
      .mockReset()
      .mockImplementation(async (options) => taskRequestPage([taskRequest], options));
  });
  it('uses Korean Task Request statuses on the queue tabs', async () => {
    renderWithClient(<TaskRequestsRoute />);

    await screen.findByRole('button', { name: /REQ-42/ });
    for (const label of ['검토 중', '근거 추가 필요', '승인됨', '반려됨']) {
      expect(screen.getByRole('tab', { name: new RegExp(label) })).toBeInTheDocument();
    }
    expect(
      screen.queryByRole('tab', { name: /Pending|Needs evidence|Approved|Rejected/ }),
    ).not.toBeInTheDocument();
  });

  it('renders task request display_id in the row and detail header, and finding display_id in the source card', async () => {
    renderWithClient(<TaskRequestsRoute />);

    await waitFor(() => {
      expect(screen.getAllByText('REQ-42').length).toBeGreaterThan(0);
    });
    expect(screen.getByText('FIN-179')).toBeInTheDocument();
    expect(screen.queryByText(/10000000/)).not.toBeInTheDocument();
  });

  it('does not render a severity stripe derived from Task Request status', async () => {
    renderWithClient(<TaskRequestsRoute />);

    const row = await screen.findByRole('button', { name: /REQ-42/ });
    expect(row.querySelector('[data-token^="--severity-"]')).not.toBeInTheDocument();
  });

  it('omits the unsupported Impact property from Task Request detail', async () => {
    renderWithClient(<TaskRequestsRoute />);

    await screen.findByText('본인 승인');
    expect(screen.queryByText('Impact')).not.toBeInTheDocument();
  });

  it('shows the default empty queue without a filter-reset action', async () => {
    vi.mocked(fetchTaskRequests).mockImplementation(async (options) =>
      taskRequestPage([], options),
    );
    renderWithClient(<TaskRequestsRoute />);

    expect(await screen.findByText('Task 요청이 없습니다.')).toBeInTheDocument();
    expect(screen.getByText('검토 요청이 접수되면 이 목록에 표시됩니다.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '필터 초기화' })).not.toBeInTheDocument();
  });

  it('keeps the global empty state when the reviewer-filtered scope is also empty', async () => {
    vi.mocked(fetchTaskRequests).mockImplementation(async (options) =>
      taskRequestPage([], options),
    );
    renderWithClient(<TaskRequestsRoute />);

    await screen.findByText('Task 요청이 없습니다.');
    fireEvent.click(screen.getByRole('combobox', { name: '검토자 필터' }));
    fireEvent.click(await screen.findByRole('option', { name: '내 검토 요청' }));
    await waitFor(() =>
      expect(
        vi.mocked(fetchTaskRequests).mock.calls.some(([options]) => options?.reviewer === 'me'),
      ).toBe(true),
    );

    expect(screen.getByText('Task 요청이 없습니다.')).toBeInTheDocument();
    expect(screen.queryByText('현재 조건에 맞는 Task 요청이 없습니다')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '필터 초기화' })).not.toBeInTheDocument();
  });

  it('shows pending-specific copy when only other statuses have requests', async () => {
    vi.mocked(fetchTaskRequests).mockImplementation(async (options) =>
      taskRequestPage(
        [
          { ...taskRequest, status: 'approved' },
          {
            ...taskRequest,
            id: '10000000-0000-0000-0000-000000000002',
            display_id: 'REQ-43',
            status: 'rejected',
          },
        ],
        options,
      ),
    );
    renderWithClient(<TaskRequestsRoute />);

    expect(await screen.findByText('검토 중인 Task 요청이 없습니다')).toBeInTheDocument();
    expect(screen.getByText('다른 상태의 Task 요청이 있습니다.')).toBeInTheDocument();
    expect(screen.queryByText('Task 요청이 없습니다.')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '필터 초기화' })).not.toBeInTheDocument();
  });

  it('resets an empty non-default status tab to the default Pending tab', async () => {
    renderWithClient(<TaskRequestsRoute />);

    await screen.findByRole('button', { name: /REQ-42/ });
    // The tab's accessible name now includes its count (#673).
    await userEvent.click(screen.getByRole('tab', { name: /^승인됨/ }));

    expect(await screen.findByText('현재 조건에 맞는 Task 요청이 없습니다')).toBeInTheDocument();
    expect(screen.getByText('선택한 상태: 승인됨')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '필터 초기화' }));

    expect(screen.getByRole('tab', { name: /^검토 중/ })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(await screen.findByRole('button', { name: /REQ-42/ })).toBeInTheDocument();
    expect(screen.queryByText('현재 조건에 맞는 Task 요청이 없습니다')).not.toBeInTheDocument();
  });

  it('moves focus to the reviewer filter when pressing 필터 초기화 (#4819)', async () => {
    renderWithClient(<TaskRequestsRoute />);

    await screen.findByRole('button', { name: /REQ-42/ });
    await userEvent.click(screen.getByRole('tab', { name: /^승인됨/ }));
    const reset = await screen.findByRole('button', { name: '필터 초기화' });
    const reviewerFilter = screen.getByRole('combobox', { name: '검토자 필터' });
    reset.focus();
    await userEvent.keyboard('{Enter}');

    expect(document.activeElement).toBe(reviewerFilter);
  });

  it('announces whole-queue denial in the shared card', async () => {
    vi.mocked(fetchTaskRequests).mockRejectedValueOnce(
      new ApiError(403, { code: 'permission.denied', message: 'finding.manage required' }),
    );
    renderWithClient(<TaskRequestsRoute />);

    expect(await screen.findByText('Task 요청 목록을 볼 권한이 없습니다. 관리자에게 권한을 요청하세요.'))
      .toHaveAttribute('role', 'status');
  });

  it('renders permission denied instead of the queue unavailable copy for a 403', async () => {
    vi.mocked(fetchTaskRequests).mockRejectedValueOnce(
      new ApiError(403, {
        code: 'permission.denied',
        message: 'finding.manage capability required',
      }),
    );
    renderWithClient(<TaskRequestsRoute />);

    const panel = await screen.findByText('Task 요청 목록');
    expect(panel.closest('[data-state]')).toHaveAttribute('data-state', 'denied');
    expect(
      screen.getByText(
        'Task 요청 목록을 볼 권한이 없습니다. 관리자에게 권한을 요청하세요.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText('finding.manage capability required')).not.toBeInTheDocument();
    expect(screen.queryByText('Task 요청 목록을 불러오지 못했습니다')).not.toBeInTheDocument();
  });

  it('keeps a non-permission queue failure unavailable', async () => {
    // The list and its counts both fail on the first try.
    const failure = new ApiError(500, { code: 'internal.unexpected', message: 'server failed' });
    vi.mocked(fetchTaskRequests).mockRejectedValueOnce(failure).mockRejectedValueOnce(failure);
    renderWithClient(<TaskRequestsRoute />);

    expect(await screen.findByText('Task 요청 목록을 불러오지 못했습니다')).toBeInTheDocument();
    expect(screen.getByText('잠시 후 다시 시도하세요.')).toBeInTheDocument();
    expect(document.querySelector('[data-state="denied"]')).not.toBeInTheDocument();

    const attemptsBeforeRetry = vi.mocked(fetchTaskRequests).mock.calls.length;
    await userEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(await screen.findByRole('button', { name: /REQ-42/ })).toBeInTheDocument();
    expect(vi.mocked(fetchTaskRequests).mock.calls.length).toBeGreaterThan(attemptsBeforeRetry);
  });

  it('tells that one of the two reads failed above the rows the other one brought', async () => {
    vi.mocked(fetchTaskRequests).mockRejectedValueOnce(
      new ApiError(500, { code: 'internal.unexpected', message: 'server failed' }),
    );
    renderWithClient(<TaskRequestsRoute />);

    const notice = await screen.findByText('최신 내용을 불러오지 못했습니다. 지금 보이는 내용은 그대로입니다.');
    expect(screen.getByRole('button', { name: /REQ-42/ })).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(notice).not.toBeInTheDocument());
  });

  it('hides the reviewer filter while the queue is permission-blocked', async () => {
    vi.mocked(fetchTaskRequests).mockRejectedValueOnce(
      new ApiError(403, {
        code: 'permission.denied',
        message: 'finding.manage capability required',
      }),
    );
    renderWithClient(<TaskRequestsRoute />);

    await screen.findByText('Task 요청 목록');
    expect(screen.queryByRole('combobox', { name: '검토자 필터' })).not.toBeInTheDocument();
  });

  it('shows the filtered-empty state on the pending tab for 내 검토 요청 and clears the filter', async () => {
    vi.mocked(fetchTaskRequests).mockImplementation(async (options) =>
      options?.reviewer === 'me'
        ? taskRequestPage([], options)
        : taskRequestPage([taskRequest], options),
    );
    renderWithClient(<TaskRequestsRoute />);

    await screen.findByRole('button', { name: /REQ-42/ });
    fireEvent.click(screen.getByRole('combobox', { name: '검토자 필터' }));
    fireEvent.click(await screen.findByRole('option', { name: '내 검토 요청' }));
    expect(await screen.findByText('현재 조건에 맞는 Task 요청이 없습니다')).toBeInTheDocument();
    expect(screen.queryByText('검토 중인 Task 요청이 없습니다')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '필터 초기화' }));
    expect(await screen.findByRole('button', { name: /REQ-42/ })).toBeInTheDocument();
    expect(screen.queryByText('현재 조건에 맞는 Task 요청이 없습니다')).not.toBeInTheDocument();
  });

  it('shows «…» while requester lookup is pending and settles to login ID or «이름 확인 불가» on empty, failed or refused reads', async () => {
    const originalImpl = vi.mocked(resolveActors).getMockImplementation();
    try {
      let release!: (value: Awaited<ReturnType<typeof resolveActors>>) => void;
      vi.mocked(resolveActors).mockImplementation(
        () => new Promise((resolve) => { release = resolve; }),
      );

      const first = renderWithClient(<TaskRequestsRoute />);
      const row = await screen.findByRole('button', { name: /REQ-42/ });
      expect(row).toHaveTextContent('요청자 …');
      expect(row).not.toHaveTextContent('이름 확인 불가');

      await act(async () => {
        release({
          actors: [{ id: taskRequest.requester_actor_id, display_name: '', email: 'req.login@example.test' }],
          teams: [],
        });
      });
      await waitFor(() => expect(row).toHaveTextContent('요청자 req.login'));
      first.unmount();

      vi.mocked(resolveActors).mockResolvedValue({ actors: [], teams: [] });
      const missing = renderWithClient(<TaskRequestsRoute />);
      const missingRow = await screen.findByRole('button', { name: /REQ-42/ });
      await waitFor(() => expect(missingRow).toHaveTextContent('요청자 이름 확인 불가'));
      missing.unmount();

      vi.mocked(resolveActors).mockRejectedValue(new Error('403 forbidden'));
      const refused = renderWithClient(<TaskRequestsRoute />);
      const refusedRow = await screen.findByRole('button', { name: /REQ-42/ });
      await waitFor(() => expect(refusedRow).toHaveTextContent('요청자 이름 확인 불가'));
      refused.unmount();
    } finally {
      vi.mocked(resolveActors).mockReset();
      if (originalImpl) vi.mocked(resolveActors).mockImplementation(originalImpl);
    }
  });
});

it('filters assigned reviewers for the list and every status badge', async () => {
  const other = {
    ...taskRequest,
    id: '10000000-0000-0000-0000-000000000099',
    display_id: 'REQ-99',
    assigned_reviewer_actor_id: '60000000-0000-0000-0000-000000000006',
  };
  vi.mocked(fetchTaskRequests).mockImplementation(async (options) => {
    const page = taskRequestPage([taskRequest, other], options);
    return options?.reviewer === 'me'
      ? taskRequestPage([other], options)
      : page;
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <TaskRequestsRoute />
    </QueryClientProvider>,
  );
  await screen.findByRole('button', { name: /REQ-42/ });
  fireEvent.click(screen.getByRole('combobox', { name: '검토자 필터' }));
  fireEvent.click(await screen.findByRole('option', { name: '내 검토 요청' }));
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: /REQ-42/ })).not.toBeInTheDocument(),
  );
  expect(await screen.findByRole('button', { name: /REQ-99/ })).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: /^전체/ })).toHaveTextContent('1');
  expect(screen.getByRole('tab', { name: /^검토 중/ })).toHaveTextContent('1');
  expect(screen.getByRole('tab', { name: /^승인됨/ })).toHaveTextContent('0');
  expect(screen.getByRole('tab', { name: /^반려됨/ })).toHaveTextContent('0');
  expect(screen.getByRole('tab', { name: /^근거 추가 필요/ })).toHaveTextContent('0');
  for (const tab of screen.getAllByRole('tab')) {
    expect(Number(tab.textContent?.match(/\d+/)?.[0])).toBeLessThanOrEqual(1);
  }
});
