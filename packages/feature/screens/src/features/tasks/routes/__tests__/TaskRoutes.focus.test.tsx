type ApiModule = typeof import('../../../../lib/api');
import * as api from '../../../../lib/api';
import * as areasApi from '../../../../lib/api/analytics-areas';
import * as milestonesApi from '../../../../lib/api/milestones';
import * as taskRequestsApi from '../../../../lib/api/task-requests';
import { ApiError } from '../../../../lib/api/types';
import { useMe } from '../../../../lib/auth/useMe';
import { AppFrame } from '../../../../test/detail-slot-host';
import {
  parseAppSearch,
  stringifyAppSearch,
} from '../../../../test/host-adapters/lib/router/search-serialization';
import { TasksRouteView, validateTasksSearch } from '../../../../test/screen-host/routes/_authed/tasks';
import { taskRequestPage } from '../../../../test/task-request-pages';
import {
  type TaskDetailDto,
  type TaskRequestDto,
  listTaskRequestsQuerySchema,
  listTasksQuerySchema,
} from '@ap/feature-shared';
import { DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type * as React from 'react';
import { toast } from 'sonner';
import { afterEach, expect, it, vi } from 'vitest';

const scope = '30000000-0000-0000-0000-000000000003';
const requester = '20000000-0000-0000-0000-000000000002';
// Fixtures from TaskRequestsRoute.decision.test.tsx and TaskListRoute.test.tsx.
const request: TaskRequestDto = {
  id: '10000000-0000-0000-0000-000000000001',
  workspace_id: '90000000-0000-0000-0000-000000000009',
  display_id: 'REQ-1071',
  source_type: 'finding',
  source_id: '40000000-0000-0000-0000-000000000004',
  primary_managed_system_id: scope,
  evidence_summary: 'Evidence summary',
  requested_outcome: 'Review the candidate task',
  requester_actor_id: requester,
  status: 'pending_review',
  assigned_reviewer_actor_id: null,
  assigned_reviewer_team_id: null,
  reviewer_actor_id: null,
  decision_reason: null,
  decided_at: null,
  created_at: '2026-07-10T00:00:00.000Z',
  updated_at: '2026-07-10T00:00:00.000Z',
};
const request2: TaskRequestDto = {
  ...request,
  id: '10000000-0000-0000-0000-000000000002',
  display_id: 'REQ-1072',
  requested_outcome: 'Review the second candidate',
};
const requests = [request, request2];
const task: TaskDetailDto = {
  id: request.id,
  workspace_id: request.workspace_id,
  display_id: 'TASK-1000',
  primary_managed_system_id: scope,
  title: '매출 리포트 쿼리 플랜 개선',
  status: 'backlog',
  priority: 'high',
  assignee_actor_id: requester,
  assignee_team_id: null,
  due_date: null,
  milestone_id: null,
  analytics_area_id: null,
  source_task_request_id: null,
  created_by: requester,
  created_at: request.created_at,
  updated_at: request.updated_at,
  source: {
    finding: {
      id: request.source_id,
      display_id: 'FIN-179',
      title: '리포트 속도 저하',
      summary: '쿼리 플랜 개선 필요',
      evidence_count: 3,
    },
  },
};
const task2: TaskDetailDto = {
  ...task,
  id: request2.id,
  display_id: 'TASK-1001',
  title: '정산 배치 실패 알림 정리',
  priority: 'medium',
};
const tasks = [task, task2];
// The barrel slots for the three decision writes (and the conversion) take the task-requests module's own implementations, not the
// forwarders below, so an unspied call never loops barrel -> module forwarder -> barrel.
vi.mock('../../../../lib/api', async (original) => {
  const taskRequests =
    await vi.importActual<typeof import('../../../../lib/api/task-requests')>('../../../../lib/api/task-requests');
  const tasksModule = await vi.importActual<typeof import('../../../../lib/api/tasks')>('../../../../lib/api/tasks');
  return {
    ...(await original<ApiModule>()),
    convertTaskRequest: tasksModule.convertTaskRequest,
    approveTaskRequest: taskRequests.approveTaskRequest,
    rejectTaskRequest: taskRequests.rejectTaskRequest,
    requestMoreEvidenceForTaskRequest: taskRequests.requestMoreEvidenceForTaskRequest,
    fetchTaskRequests: vi.fn(async ({ signal: _signal, ...raw } = {}) => {
      const query = listTaskRequestsQuerySchema.parse(raw);
      const scoped =
        !query.managed_system_id ||
        query.managed_system_id === 'all' ||
        query.managed_system_id === scope;
      if (query.limit === 1)
        return {
          items: scoped ? requests : [],
          page: { total: scoped ? requests.length : 0, has_more: false },
        };
      const items = scoped
        ? requests.filter((item) => !query.status || item.status === query.status)
        : [];
      return { items, page: { total: items.length, has_more: false } };
    }),
    getTaskRequest: vi.fn(async (id: string) => {
      const found = requests.find((item) => item.id === id);
      if (!found) throw new Error('Unexpected request ID');
      return found;
    }),
    listTasks: vi.fn(async ({ signal: _signal, ...raw } = {}) => {
      const query = listTasksQuerySchema.parse(raw);
      const items = tasks.filter(
        (item) =>
          (!query.managed_system_id ||
            query.managed_system_id === 'all' ||
            query.managed_system_id === scope) &&
          (!query.status || query.status === item.status) &&
          (!query.assignee || query.assignee === 'me' || query.assignee === item.assignee_actor_id),
      );
      return { items, page: { total: items.length, has_more: false } };
    }),
    getTask: vi.fn(async (id: string) => {
      const found = tasks.find((item) => item.id === id);
      if (!found) throw new Error('Unexpected Task ID');
      return found;
    }),
    resolveActors: vi.fn(async () => ({ actors: [], teams: [] })),
    fetchPermissionCheck: vi.fn(async () => ({ state: 'approved', decision: { allow: true } })),
    // Extra reads the real AppFrame host performs (fullscreen cases).
    fetchCapabilityScope: vi.fn(async () => ({ scope: { kind: 'all' } })),
    fetchNavCounts: vi.fn(async () => ({ counts: {} })),
    fetchSavedViews: vi.fn(async () => ({ items: [] })),
  };
});
// Screens import the module paths; forward at call time so the barrel mock and spies above still apply.
vi.mock('../../../../lib/api/task-requests', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/task-requests')>()),
  fetchTaskRequests: (...args: Parameters<typeof api.fetchTaskRequests>) =>
    api.fetchTaskRequests(...args),
  getTaskRequest: (...args: Parameters<typeof api.getTaskRequest>) => api.getTaskRequest(...args),
  approveTaskRequest: (...args: Parameters<typeof api.approveTaskRequest>) =>
    api.approveTaskRequest(...args),
  rejectTaskRequest: (...args: Parameters<typeof api.rejectTaskRequest>) =>
    api.rejectTaskRequest(...args),
  requestMoreEvidenceForTaskRequest: (
    ...args: Parameters<typeof api.requestMoreEvidenceForTaskRequest>
  ) => api.requestMoreEvidenceForTaskRequest(...args),
}));
vi.mock('../../../../lib/api/tasks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/tasks')>()),
  convertTaskRequest: (...args: Parameters<typeof api.convertTaskRequest>) =>
    api.convertTaskRequest(...args),
  listTasks: (...args: Parameters<typeof api.listTasks>) => api.listTasks(...args),
  getTask: (...args: Parameters<typeof api.getTask>) => api.getTask(...args),
}));
vi.mock('../../../../lib/api/actors', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/actors')>()),
  resolveActors: (...args: Parameters<typeof api.resolveActors>) => api.resolveActors(...args),
}));
vi.mock('../../../../lib/api/permissions', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/permissions')>()),
  fetchPermissionCheck: (...args: Parameters<typeof api.fetchPermissionCheck>) =>
    api.fetchPermissionCheck(...args),
}));
vi.mock('../../../../lib/api/permission-reads', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/permission-reads')>()),
  fetchPermissionCheckViaClient: (...args: Parameters<typeof api.fetchPermissionCheck>) =>
    api.fetchPermissionCheck(...args),
}));
vi.mock('../../../../lib/auth/useMe', () => ({
  useMe: () => ({ data: { actor: { id: requester, role_level: 'admin' } } }),
}));
vi.mock('../../../../lib/api/me', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/me')>()),
  useMeBridge: () => {
    const me = useMe();
    return { ...me, confirmed: me.data };
  },
}));
vi.mock('../../../../lib/cross-system/useWorkspaceActors', () => ({
  useWorkspaceActors: () => ({ actors: [] }),
}));
vi.mock('../../../../lib/api/registry-reads', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/registry-reads')>()),
  fetchManagedSystems: async () => ({ items: [{ id: scope, name: 'Billing Ops' }] }),
}));
vi.mock('../../../findings/public', () => ({ useFindingDetail: () => ({ data: null }) }));
vi.mock('../../../findings/hooks/useFindingDetail', () => ({
  useFindingDetail: () => ({ data: null }),
}));
vi.mock('../../../../lib/api/entity-links', () => ({
  fetchTaskRequestEntityLinks: async () => ({ items: [] }),
}));
vi.mock('../../../../lib/api/tasks-comments', async (original) => ({
  ...(await original<typeof import('../../../../lib/api/tasks-comments')>()),
  listTaskComments: async () => ({ items: [], page: { has_more: false } }),
}));
// The real ListShell registers the real panel in the same slot contract as AppFrame.
function DetailPanelSlotHost() {
  const { ref } = useDetailPanelSlotHost();
  return <div ref={ref} />;
}
function DetailPanelHost({ children }: { children: React.ReactNode }) {
  return (
    <DetailPanelSlotProvider>
      {children}
      <DetailPanelSlotHost />
    </DetailPanelSlotProvider>
  );
}
let slowLoad = 0;
function createTasksRouter(
  view: string,
  host: (children: React.ReactNode) => React.ReactNode,
  query = `managedSystem=${scope}&`,
) {
  const root = createRootRoute();
  const route = createRoute({
    getParentRoute: () => root,
    path: '/tasks',
    validateSearch: validateTasksSearch,
    beforeLoad: async () => {
      await new Promise((resolve) => setTimeout(resolve, slowLoad));
    },
    component: () => host(<TasksRouteView search={route.useSearch()} />),
  });
  const history = createMemoryHistory({
    initialEntries: [`/tasks?view=${view}&${query}param=${request.id}`],
  });
  const router = createRouter({
    routeTree: root.addChildren([route]),
    history,
    parseSearch: parseAppSearch,
    stringifySearch: stringifyAppSearch,
  });
  return { router, history };
}
function mount(view: 'requests' | 'backlog' | 'board') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { router } = createTasksRouter(view, (children) => (
    <DetailPanelHost>{children}</DetailPanelHost>
  ));
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { client, router };
}

it.each(['backlog', 'board'] as const)('closes the selected Task when the %s list is denied', async (view) => {
  const { client, router } = mount(view);
  const heading = await screen.findByRole('heading', { name: task.title });
  const fetch = vi.spyOn(api, 'listTasks').mockRejectedValue(
    new ApiError(403, { code: 'permission.denied', message: 'finding.manage required' }),
  );
  try {
    await act(async () => client.invalidateQueries({ queryKey: ['tasks'] }));
    await waitFor(() => expect(router.state.location.search.param).toBeUndefined());
    expect(heading).not.toBeInTheDocument();
  } finally {
    cleanup();
    client.clear();
    fetch.mockRestore();
  }
});

it.each([
  ['/flow/task-list?focus=<task-id>', 'backlog'],
  ['/flow/tasks?focus=<task-id>', 'board'],
] as const)(
  'shows the Task status Select when a Task Request link opens detail through %s',
  async (_path, view) => {
    const sourceTaskRequestId = '70000000-0000-4000-8000-000000000007';
    const detail = vi.spyOn(api, 'getTask').mockResolvedValue({
      ...task,
      source_task_request_id: sourceTaskRequestId,
      source: {
        task_request: {
          id: sourceTaskRequestId,
          display_id: 'REQ-42',
          status: 'converted',
        },
      },
    });
    const mounted = mount(view);
    try {
      expect(await screen.findByRole('combobox', { name: '상태' })).toBeInTheDocument();
      expect(mounted.router.state.location.search.param).toBe(request.id);
    } finally {
      cleanup();
      mounted.client.clear();
      detail.mockRestore();
    }
  },
);

// Real fullscreen host (acceptance D/E): the real AppFrame renders <main hidden>
// while the panel is expanded, so the row is inside a [hidden] ancestor on close.
function mountWithFrame(view: 'backlog') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { router } = createTasksRouter(view, (children) => (
    <AppFrame
      activeDomain="tasks"
      sidebarEntries={[{ id: 'tasks-backlog', label: 'Tasks', href: '/tasks?view=backlog' }]}
    >
      {children}
    </AppFrame>
  ));
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { client, router };
}
async function settleQueries(client: QueryClient) {
  await waitFor(() => expect(client.isFetching()).toBe(0));
}
function listRow(displayId: string) {
  const row = screen
    .getAllByRole('button')
    .find((element) => element.textContent?.includes(displayId));
  expect(row, `list row for ${displayId}`).toBeDefined();
  return row as HTMLElement;
}
afterEach(cleanup);

it('runs the module implementation for an unspied decision write instead of recursing', async () => {
  const failure = await taskRequestsApi
    .requestMoreEvidenceForTaskRequest(request.id, { note: 'more' }, 'key-1')
    .then(
      () => null,
      (error: unknown) => error,
    );
  expect(failure).not.toBeInstanceOf(RangeError);
});
// Keyboard rows removed (owner decision 60-2): fireEvent.keyDown + click does not
// prove native keyboard activation in jsdom.
it.each(['requests', 'backlog'] as const)(
  'returns focus to the selected %s row after closing the panel',
  async (view) => {
    const mounted = mount(view);
    await screen.findByRole('heading', {
      name: view === 'requests' ? request.requested_outcome : task.title,
    });
    await settleQueries(mounted.client);
    const row = listRow(view === 'requests' ? 'REQ-1071' : 'TASK-1000');
    const focusInTargets: Array<Element | null> = [];
    let closeButton: HTMLElement | null = null;
    let rowFocusCloseConnected: boolean | null = null;
    const onFocusIn = (event: FocusEvent) => {
      focusInTargets.push(event.target as Element | null);
      if (event.target === row && closeButton !== null) {
        rowFocusCloseConnected = closeButton.isConnected;
      }
    };
    document.addEventListener('focusin', onFocusIn);
    try {
      const close = await screen.findByRole('button', { name: '패널 닫기' });
      closeButton = close;
      await act(async () => {
        close.focus();
      });
      expect(document.activeElement).toBe(close);
      fireEvent.click(close);
      await waitFor(() => {
        expect(screen.queryByRole('button', { name: '패널 닫기' })).not.toBeInTheDocument();
        expect(mounted.router.state.location.search.param).toBeUndefined();
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(document.activeElement).toBe(row);
      expect(focusInTargets).toContain(row);
      // No focus event ever landed on `body`. (Sampling `document.activeElement` in
      // the `focusout` listener is not usable as an assertion in jsdom: `focus()`
      // clears `_lastFocusedElement` before dispatching blur/focusout, so the blur
      // of the close button always samples body even when focus lands directly on
      // the row; and the broken no-op close fires no focusout at all.)
      expect(focusInTargets).not.toContain(document.body);
      // Focus reached the row while the close button was still connected: the
      // close handler focuses the row synchronously, before the panel unmounts
      // the button, so focus never rests on `body` in between.
      expect(rowFocusCloseConnected).toBe(true);
    } finally {
      document.removeEventListener('focusin', onFocusIn);
    }
  },
);
// backlog has no equivalent state: the Task list has no tabs, so the selected row
// cannot leave the shown list the way a Task Request can on a status-tab switch.
it('does not focus a list row when the selected request is absent from the shown tab', async () => {
  const mounted = mount('requests');
  await screen.findByRole('heading', { name: request.requested_outcome });
  await settleQueries(mounted.client);
  // Radix tabs activate on mouseDown (see packages/feature/screens/docs/traps.md). The
  // approved tab excludes the pending_review request, so its row unmounts.
  fireEvent.mouseDown(await screen.findByRole('tab', { name: /^승인됨/ }));
  await screen.findByRole('heading', { name: request.requested_outcome });
  await settleQueries(mounted.client);
  // The loading state remounts the route; re-query the freshly rendered close button.
  const close = await screen.findByRole('button', { name: '패널 닫기' });
  await act(async () => {
    close.focus();
  });
  expect(document.activeElement).toBe(close);
  fireEvent.click(close);
  await waitFor(() => {
    expect(screen.queryByRole('button', { name: '패널 닫기' })).not.toBeInTheDocument();
    expect(mounted.router.state.location.search.param).toBeUndefined();
  });
  await act(async () => {
    await Promise.resolve();
  });
  expect(document.activeElement?.getAttribute('role')).not.toBe('button');
});
it('#2530: the open request offers decisions only while it is a row of the shown tab', async () => {
  const mounted = mount('requests');
  await screen.findByRole('heading', { name: request.requested_outcome });
  await settleQueries(mounted.client);
  expect(await screen.findByRole('button', { name: '승인' })).toBeInTheDocument();
  // Two incompatible tabs in a row: the pending request stays readable but never actionable.
  for (const tab of [/^승인됨/, /^반려됨/]) {
    fireEvent.mouseDown(await screen.findByRole('tab', { name: tab }));
    await settleQueries(mounted.client);
    await screen.findByRole('heading', { name: request.requested_outcome });
    expect(screen.queryByRole('button', { name: '승인' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '반려' })).not.toBeInTheDocument();
    expect(screen.getByTestId('task-request-outside-list')).toHaveTextContent(
      '이 요청은 지금 목록에 없습니다. 결정하려면 「검토 중」 목록에서 요청을 여세요.',
    );
  }
  fireEvent.mouseDown(await screen.findByRole('tab', { name: /^검토 중/ }));
  await settleQueries(mounted.client);
  expect(await screen.findByRole('button', { name: '승인' })).toBeInTheDocument();
  expect(screen.queryByTestId('task-request-outside-list')).not.toBeInTheDocument();
});
it('returns focus to the row after closing a fullscreen panel in the real AppFrame host', async () => {
  const mounted = mountWithFrame('backlog');
  await screen.findByRole('heading', { name: task.title });
  await settleQueries(mounted.client);
  const row = listRow('TASK-1000');
  // jsdom 25 lets focus land inside [hidden], so the final identity alone cannot
  // tell a synchronous focus of the hidden row from the real rAF retry. The row
  // must receive focus only after the retry saw it visible: pin the hidden state
  // of AppFrame's main at the moment the row is focused.
  let rowFocusMainHidden: HTMLElement['hidden'] | null = null;
  const onFocusIn = (event: FocusEvent) => {
    if (event.target === row) rowFocusMainHidden = screen.getByTestId('app-main').hidden;
  };
  document.addEventListener('focusin', onFocusIn);
  try {
    fireEvent.click(await screen.findByRole('button', { name: '크게 보기' }));
    expect(screen.getByTestId('app-main')).toHaveProperty('hidden', true);
    fireEvent.click(screen.getByRole('button', { name: '패널 닫기' }));
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: '패널 닫기' })).not.toBeInTheDocument();
      expect(screen.getByTestId('app-main')).toHaveProperty('hidden', false);
    });
    await waitFor(() => expect(document.activeElement).toBe(row));
    expect(rowFocusMainHidden).toBe(false);
  } finally {
    document.removeEventListener('focusin', onFocusIn);
  }
});
it('cancels the pending focus return when another row is selected before a frame runs', async () => {
  const mounted = mountWithFrame('backlog');
  await screen.findByRole('heading', { name: task.title });
  await settleQueries(mounted.client);
  const firstRow = listRow('TASK-1000');
  fireEvent.click(await screen.findByRole('button', { name: '크게 보기' }));
  expect(screen.getByTestId('app-main')).toHaveProperty('hidden', true);
  // Hold frames back so the pending return cannot fire between close and selection.
  const frames: Array<FrameRequestCallback> = [];
  const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
    frames.push(callback);
    return frames.length;
  });
  try {
    const close = await screen.findByRole('button', { name: '패널 닫기' });
    await act(async () => {
      fireEvent.click(close);
      await mounted.router.navigate({
        to: '/tasks',
        search: (previous: { param?: string }) => ({ ...previous, param: task2.id }),
      });
    });
    await screen.findByRole('heading', { name: task2.title });
    await act(async () => {
      const queued = frames.splice(0);
      for (const callback of queued) callback(performance.now());
      await Promise.resolve();
    });
    expect(screen.getByTestId('app-main')).toHaveProperty('hidden', false);
    expect(document.activeElement).not.toBe(firstRow);
  } finally {
    rafSpy.mockRestore();
  }
});

it.each(['approved', 'rejected'] as const)(
  'preserves %s focus through a delayed current-tab refetch in the real AppFrame',
  async (status) => {
    const user = userEvent.setup();
    const result: TaskRequestDto = { ...request, status, decision_reason: '검토 완료' };
    let resolvePage!: (value: Awaited<ReturnType<typeof api.fetchTaskRequests>>) => void;
    // `api.fetchTaskRequests` is already the module mock's vi.fn, and spyOn returns that same fn (Vitest 4+): take its
    // implementation before replacing it, or the fallback calls the replacement and recurses (#3030).
    const fetch = vi.spyOn(api, 'fetchTaskRequests');
    const originalFetch = fetch.getMockImplementation();
    if (!originalFetch) throw new Error('the api module mock gives fetchTaskRequests an implementation');
    fetch.mockImplementation((query) =>
      query?.status === 'pending_review' && mutation.mock.calls.length > 0
        ? new Promise((resolve) => {
            resolvePage = resolve;
          })
        : originalFetch(query),
    );
    const mutation = vi
      .spyOn(api, status === 'approved' ? 'approveTaskRequest' : 'rejectTaskRequest')
      .mockResolvedValue(result);
    const detail = vi.spyOn(api, 'getTaskRequest').mockImplementation(async (id) =>
      id === request.id && mutation.mock.calls.length > 0
        ? result
        : (requests.find((item) => item.id === id) ?? request),
    );
    const areas = vi
      .spyOn(areasApi, 'fetchAnalyticsAreas')
      .mockResolvedValue({ items: [], total: 0 });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { router } = createTasksRouter('requests', (children) => (
      <AppFrame
        activeDomain="tasks"
        sidebarEntries={[{ id: 'requests', label: 'Task 요청', href: '/tasks?view=requests' }]}
      >
        {children}
      </AppFrame>
    ));
    try {
      render(
        <QueryClientProvider client={client}>
          <RouterProvider router={router} />
        </QueryClientProvider>,
      );
      await screen.findByRole('heading', { name: '검토 결정' });
      const action = status === 'approved' ? '승인' : '반려';
      await user.click(screen.getByRole('button', { name: action }));
      const dialog = await screen.findByRole('dialog');
      await user.type(within(dialog).getByRole('textbox'), '검토 완료');
      await user.click(within(dialog).getByRole('button', { name: action }));
      const focusTarget =
        status === 'approved'
          ? await screen.findByRole('button', { name: 'Task로 전환' })
          : await screen.findByRole('button', { name: new RegExp(request2.display_id) });
      await waitFor(() => expect(focusTarget).toHaveFocus());
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(document.activeElement).toBe(focusTarget);
      await act(async () => resolvePage(taskRequestPage([request2])));
      expect(document.activeElement).toBe(focusTarget);
      expect(router.state.location.search.param).toBe(
        status === 'approved' ? request.id : request2.id,
      );
    } finally {
      cleanup();
      client.clear();
      fetch.mockRestore();
      mutation.mockRestore();
      detail.mockRestore();
      areas.mockRestore();
    }
  },
);

it.each([false, true] as const)(
  'keeps the rejection dialog connected until confirmed empty expanded=%s',
  async (expanded) => {
    const row = { ...request, status: 'needs_more_evidence' as const };
    let release!: (value: Awaited<ReturnType<typeof api.fetchTaskRequests>>) => void;
    let decided = false;
    const fetch = vi.spyOn(api, 'fetchTaskRequests').mockImplementation(async (query) => {
      if (query?.limit === 1) return taskRequestPage([row]);
      if (decided)
        return new Promise((resolve) => {
          release = resolve;
        });
      return taskRequestPage(query?.status === row.status ? [row] : [], query);
    });
    const detail = vi.spyOn(api, 'getTaskRequest').mockResolvedValue(row);
    const mutation = vi.spyOn(api, 'rejectTaskRequest').mockImplementation(async () => {
      decided = true;
      return { ...row, status: 'rejected' };
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { router } = createTasksRouter('requests', (children) => (
      <AppFrame activeDomain="tasks" sidebarEntries={[]}>
        {children}
      </AppFrame>
    ));
    const disconnectedFocus: Element[] = [];
    let dialog: HTMLElement | undefined;
    let hiddenAtHeadingFocus: HTMLElement['hidden'] | undefined;
    const observer = new MutationObserver(() => {
      if (dialog && !dialog.isConnected && document.activeElement)
        disconnectedFocus.push(document.activeElement);
    });
    const recordFocus = (event: FocusEvent) => {
      if ((event.target as HTMLElement).textContent === '현재 조건에 맞는 Task 요청이 없습니다')
        hiddenAtHeadingFocus = screen.getByTestId('app-main').hidden;
    };
    document.addEventListener('focusin', recordFocus);
    observer.observe(document.body, { childList: true, subtree: true });
    try {
      render(
        <QueryClientProvider client={client}>
          <RouterProvider router={router} />
        </QueryClientProvider>,
      );
      await screen.findByRole('heading', { name: '검토 결정' });
      await waitFor(() =>
        expect(screen.getByRole('tab', { name: /^근거 추가 필요/ })).toHaveAttribute(
          'aria-selected',
          'true',
        ),
      );
      if (expanded) fireEvent.click(screen.getByRole('button', { name: '크게 보기' }));
      const action = '반려';
      fireEvent.click(screen.getByRole('button', { name: action }));
      dialog = await screen.findByRole('dialog');
      fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: '검토 완료' } });
      fireEvent.click(within(dialog).getByRole('button', { name: action }));
      await waitFor(() => expect(router.state.location.search.param).toBeUndefined());
      expect(dialog.isConnected).toBe(true);
      expect(
        screen.queryByRole('heading', { name: '현재 조건에 맞는 Task 요청이 없습니다' }),
      ).not.toBeInTheDocument();
      await waitFor(() => expect(release).toBeTypeOf('function'));
      await act(async () => release(taskRequestPage([], { status: row.status })));
      const heading = await screen.findByRole('heading', {
        name: '현재 조건에 맞는 Task 요청이 없습니다',
      });
      await waitFor(() => expect(heading).toHaveFocus());
      expect(heading).toHaveAttribute('tabindex', '-1');
      expect(dialog.isConnected).toBe(false);
      expect(hiddenAtHeadingFocus).toBe(false);
      expect(disconnectedFocus).not.toContain(document.body);
    } finally {
      observer.disconnect();
      document.removeEventListener('focusin', recordFocus);
      cleanup();
      client.clear();
      fetch.mockRestore();
      detail.mockRestore();
      mutation.mockRestore();
    }
  },
);

it('collapses an expanded rejection panel before the next row receives focus', async () => {
  const mutation = vi
    .spyOn(api, 'rejectTaskRequest')
    .mockResolvedValue({ ...request, status: 'rejected' });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { router } = createTasksRouter('requests', (children) => (
    <AppFrame activeDomain="tasks" sidebarEntries={[]}>
      {children}
    </AppFrame>
  ));
  let hiddenAtFocus: HTMLElement['hidden'] | undefined;
  const record = (event: FocusEvent) => {
    if ((event.target as HTMLElement)?.dataset.requestId === request2.id)
      hiddenAtFocus = screen.getByTestId('app-main').hidden;
  };
  document.addEventListener('focusin', record);
  try {
    render(
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    await screen.findByRole('heading', { name: '검토 결정' });
    fireEvent.click(screen.getByRole('button', { name: '크게 보기' }));
    expect(screen.getByTestId('app-main')).toHaveProperty('hidden', true);
    fireEvent.click(screen.getByRole('button', { name: '반려' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: '검토 완료' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '반려' }));
    await waitFor(() => expect(hiddenAtFocus).toBe(false));
    expect(screen.getByRole('button', { name: /REQ-1072/ })).toHaveFocus();
  } finally {
    document.removeEventListener('focusin', record);
    cleanup();
    client.clear();
    mutation.mockRestore();
  }
});

it('keeps the approved request selected through a delayed current-tab refetch', async () => {
  let decided = false;
  let releasePage!: (value: Awaited<ReturnType<typeof api.fetchTaskRequests>>) => void;
  const fetch = vi.spyOn(api, 'fetchTaskRequests').mockImplementation(async (query) => {
    if (query?.limit === 1) return taskRequestPage(requests);
    if (decided)
      return new Promise((resolve) => {
        releasePage = resolve;
      });
    return { items: [request], page: { has_more: true, cursor: 'next-page', total: 2 } };
  });
  const mutation = vi.spyOn(api, 'approveTaskRequest').mockImplementation(async () => {
    decided = true;
    return { ...request, status: 'approved' };
  });
  const detail = vi.spyOn(api, 'getTaskRequest').mockImplementation(async () =>
    decided ? { ...request, status: 'approved' } : request,
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { router } = createTasksRouter('requests', (children) => (
    <DetailPanelHost>{children}</DetailPanelHost>
  ));
  try {
    render(
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    await screen.findByRole('heading', { name: '검토 결정' });
    fireEvent.click(screen.getByRole('button', { name: '승인' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByRole('textbox'), {
      target: { value: '검토 완료' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '승인' }));
    const convert = await screen.findByRole('button', { name: 'Task로 전환' });
    await waitFor(() => expect(convert).toHaveFocus());
    await waitFor(() => expect(releasePage).toBeTypeOf('function'));
    expect(router.state.location.search.param).toBe(request.id);
    expect(dialog.isConnected).toBe(false);
    await act(async () =>
      releasePage({ items: [], page: { has_more: false, total: 1 } }),
    );
    await settleQueries(client);
    expect(router.state.location.search.param).toBe(request.id);
    expect(screen.getAllByText('승인됨').some((element) => element.className.includes('rounded-sm')))
      .toBe(true);
    expect(screen.getByRole('button', { name: 'Task로 전환' })).toHaveFocus();
  } finally {
    cleanup();
    client.clear();
    fetch.mockRestore();
    mutation.mockRestore();
    detail.mockRestore();
  }
});

it('closes approval and leaves a failed current-tab refetch to the list retry', async () => {
  let decided = false;
  let recovered = false;
  let failPage!: (error: Error) => void;
  const fetch = vi.spyOn(api, 'fetchTaskRequests').mockImplementation(async (query) => {
    if (query?.limit === 1) return taskRequestPage(requests);
    if (!decided) return taskRequestPage([request], query);
    if (recovered) return taskRequestPage([request2], query);
    return new Promise((_resolve, reject) => {
      failPage = reject;
    });
  });
  const mutation = vi.spyOn(api, 'approveTaskRequest').mockImplementation(async () => {
    decided = true;
    return { ...request, status: 'approved' };
  });
  const detail = vi.spyOn(api, 'getTaskRequest').mockImplementation(async () =>
    decided ? { ...request, status: 'approved' } : request,
  );
  const { client } = mount('requests');
  try {
    await screen.findByRole('heading', { name: '검토 결정' });
    await settleQueries(client);
    fireEvent.click(screen.getByRole('button', { name: '승인' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: '검토 완료' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '승인' }));
    await waitFor(() => expect(failPage).toBeTypeOf('function'));
    await act(async () =>
      failPage(new ApiError(500, { code: 'internal.unexpected', message: 'temporary failure' })),
    );
    await waitFor(() =>
      expect(
        client
          .getQueryCache()
          .findAll({ queryKey: ['task-requests', scope, 'pages'] })
          .some((query) => query.state.error !== null),
      ).toBe(true),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.queryByRole('button', { name: 'Task로 전환' })).not.toBeInTheDocument();
    expect(screen.getByText('Task 요청 목록을 불러오지 못했습니다')).toBeVisible();
    const retry = screen.getByRole('button', { name: '다시 시도' });
    await waitFor(() => expect(retry).toHaveFocus());
    const readsBeforeRetry = fetch.mock.calls.length;
    recovered = true;
    fireEvent.click(retry);
    await waitFor(() => expect(fetch.mock.calls.length).toBeGreaterThan(readsBeforeRetry));
  } finally {
    cleanup();
    client.clear();
    fetch.mockRestore();
    mutation.mockRestore();
    detail.mockRestore();
  }
});

it('bounds focus work when the Task conversion action refuses focus', async () => {
    let decided = false;
    const fetch = vi.spyOn(api, 'fetchTaskRequests').mockImplementation(async (query) => {
      if (query?.limit === 1) return taskRequestPage(requests);
      return taskRequestPage(decided ? [request2] : requests, query);
    });
    const mutation = vi.spyOn(api, 'approveTaskRequest').mockImplementation(async () => {
      decided = true;
      return { ...request, status: 'approved' };
    });
    const detail = vi.spyOn(api, 'getTaskRequest').mockImplementation(async () =>
      decided ? { ...request, status: 'approved' } : request,
    );
    const frames = new Map<number, FrameRequestCallback>();
    let frameId = 0;
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      frames.set(++frameId, callback);
      return frameId;
    });
    const cancel = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
      frames.delete(id);
    });
    const { client, router } = mount('requests');
    let focus: ReturnType<typeof vi.spyOn> | undefined;
    let blockedFocusCalls = 0;
    const nativeFocus = HTMLElement.prototype.focus;
    try {
      await screen.findByRole('heading', { name: '검토 결정' });
      await settleQueries(client);
      focus = vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (
        this: HTMLElement,
        options,
      ) {
        if (this.dataset.testid === 'task-request-convert-action') {
          blockedFocusCalls += 1;
          return;
        }
        nativeFocus.call(this, options);
      });
      fireEvent.click(screen.getByRole('button', { name: '승인' }));
      const dialog = await screen.findByRole('dialog');
      fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: '검토 완료' } });
      fireEvent.click(within(dialog).getByRole('button', { name: '승인' }));
      await screen.findByTestId('task-request-convert-action');
      await settleQueries(client);
      for (let frame = 0; frame < 50; frame++) {
        await act(async () => {
          const pending = [...frames.values()];
          frames.clear();
          for (const callback of pending) callback(frame * 16);
        });
      }
      expect(frames.size).toBe(0);
      if (focus) {
        expect(blockedFocusCalls).toBeGreaterThan(0);
        expect(blockedFocusCalls).toBeLessThanOrEqual(10);
      }
      expect(dialog.isConnected).toBe(true);
      expect(dialog).toHaveAttribute('data-state', 'closed');
      expect(router.state.location.search.param).toBe(request.id);
    } finally {
      focus?.mockRestore();
      cleanup();
      client.clear();
      raf.mockRestore();
      cancel.mockRestore();
      fetch.mockRestore();
      mutation.mockRestore();
      detail.mockRestore();
    }
  });

it('opens the converted Task from the persistent toast action through the real router', async () => {
  const row = { ...request, status: 'approved' as const, source_type: 'voc' as const };
  const fetch = vi
    .spyOn(api, 'fetchTaskRequests')
    .mockImplementation(async (query) => taskRequestPage([row], query));
  const detail = vi.spyOn(api, 'getTaskRequest').mockResolvedValue(row);
  const areas = vi
    .spyOn(areasApi, 'fetchAnalyticsAreas')
    .mockResolvedValue({ items: [], total: 0 });
  const milestones = vi.spyOn(milestonesApi, 'listMilestones').mockResolvedValue({ items: [] });
  const conversion = vi
    .spyOn(api, 'convertTaskRequest')
    .mockResolvedValue({ ...task, assignee_actor_id: null });
  const success = vi.spyOn(toast, 'success');
  const mounted = mount('requests');
  try {
    fireEvent.click(await screen.findByRole('button', { name: 'Task로 전환' }));
    const submit = await screen.findByTestId('task-request-convert-submit');
    await waitFor(() => expect(submit).not.toBeDisabled());
    fireEvent.click(submit);
    await waitFor(() => expect(success).toHaveBeenCalled());
    const options = success.mock.calls[0]?.[1];
    expect(options).toMatchObject({
      duration: Number.POSITIVE_INFINITY,
      action: { label: 'Task 열기' },
    });
    const action = options?.action;
    if (!action || typeof action !== 'object' || !('onClick' in action))
      throw new Error('Expected a toast action');
    const toastAction = render(
      <button type="button" onClick={action.onClick}>
        Task 열기
      </button>,
    );
    fireEvent.click(toastAction.getByRole('button', { name: 'Task 열기' }));
    await waitFor(() =>
      expect(mounted.router.state.location.search).toMatchObject({
        view: 'backlog',
        param: task.id,
      }),
    );
  } finally {
    cleanup();
    mounted.client.clear();
    fetch.mockRestore();
    detail.mockRestore();
    areas.mockRestore();
    milestones.mockRestore();
    conversion.mockRestore();
    success.mockRestore();
  }
});

// The route load is slow, as in the real app (beforeLoad reads), so the click lands while the decision's own
// selection clear is still settling: the URL never leaves the request id.
it.each([10, 60])(
  'reopens the approved request from the toast action %ims after the only pending request left the queue',
  async (clickDelay) => {
    slowLoad = 100;
    let rows: TaskRequestDto[] = [request];
    const approved: TaskRequestDto = { ...request, status: 'approved' };
    const fetch = vi.spyOn(api, 'fetchTaskRequests').mockImplementation(async (query) => {
      await new Promise((resolve) => setTimeout(resolve, 150));
      return taskRequestPage(
        rows.filter((row) => !query?.status || row.status === query.status),
        query,
      );
    });
    const detail = vi
      .spyOn(api, 'getTaskRequest')
      .mockImplementation(async () => rows[0] ?? request);
    const mutation = vi.spyOn(api, 'approveTaskRequest').mockImplementation(async () => {
      rows = [approved];
      return approved;
    });
    const areas = vi
      .spyOn(areasApi, 'fetchAnalyticsAreas')
      .mockResolvedValue({ items: [], total: 0 });
    const success = vi.spyOn(toast, 'success');
    const user = userEvent.setup();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { router } = createTasksRouter(
      'requests',
      (children) => (
        <AppFrame
          activeDomain="tasks"
          sidebarEntries={[
            { id: 'requests', label: 'Task 요청', href: '/tasks?view=requests' },
          ]}
        >
          {children}
        </AppFrame>
      ),
      '',
    );
    try {
      render(
        <QueryClientProvider client={client}>
          <RouterProvider router={router} />
        </QueryClientProvider>,
      );
      await screen.findByRole('heading', { name: '검토 결정' });
      await user.click(screen.getByRole('button', { name: '승인' }));
      const dialog = await screen.findByRole('dialog');
      await user.type(within(dialog).getByRole('textbox'), '검토 완료');
      await user.click(within(dialog).getByRole('button', { name: '승인' }));
      await waitFor(() => expect(success).toHaveBeenCalledTimes(1));
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Task로 전환' })).toHaveFocus(),
      );
      await user.click(screen.getByRole('button', { name: '패널 닫기' }));
      await waitFor(() => expect(router.state.location.search.param).toBeUndefined());
      const action = success.mock.calls[0]?.[1]?.action;
      if (!action || typeof action !== 'object' || !('onClick' in action))
        throw new Error('Expected a toast action');
      await new Promise((resolve) => setTimeout(resolve, clickDelay));
      await act(async () => {
        action.onClick({} as never);
      });
      await waitFor(() =>
        expect(router.state.location.search).toMatchObject({
          view: 'requests',
          param: request.id,
        }),
      );
      await waitFor(
        () =>
          expect(screen.getByRole('tab', { name: /^승인됨/, hidden: true })).toHaveAttribute(
            'aria-selected',
            'true',
          ),
        { timeout: 3000 },
      );
      expect(router.state.location.search.param).toBe(request.id);
    } finally {
      slowLoad = 0;
      cleanup();
      client.clear();
      fetch.mockRestore();
      detail.mockRestore();
      mutation.mockRestore();
      areas.mockRestore();
      success.mockRestore();
    }
  },
);
