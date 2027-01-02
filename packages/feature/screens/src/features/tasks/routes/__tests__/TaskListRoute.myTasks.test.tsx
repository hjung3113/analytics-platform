import { TasksRouteView } from '../../../../test/screen-host/routes/_authed/tasks';
import { type TaskDto, listTasksQuerySchema } from '@ap/feature-shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import type * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiClientMock = vi.hoisted(() => vi.fn());
const navigateMock = vi.hoisted(() => vi.fn());

vi.mock('../../../../lib/api/client', () => ({ apiClient: apiClientMock }));

vi.mock('../../../../lib/api/registry-reads', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/registry-reads')>()),
  fetchManagedSystems: vi.fn(async () => ({ items: [] })),
}));

vi.mock('../../../../lib/cross-system/useWorkspaceActors', () => ({
  useWorkspaceActors: () => ({ actors: [] }),
}));

vi.mock('@tanstack/react-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-router')>();
  return { ...actual, useNavigate: () => navigateMock };
});

vi.mock('@ap/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@ap/ui')>();
  return {
    ...actual,
    ListShell: ({
      toolbar,
      notice,
      list,
      detailPanel,
    }: {
      toolbar?: { title?: React.ReactNode };
      notice?: React.ReactNode;
      list: React.ReactNode;
      detailPanel?: React.ReactNode;
    }) => (
      <div data-shell="list">
        {toolbar && (
          <header>
            <h2>{toolbar.title}</h2>
          </header>
        )}
        <main>{notice}{list}</main>
        <aside>{detailPanel}</aside>
      </div>
    ),
  };
});

vi.mock('../../../../test/host-adapters/features/tasks/components/TaskDetailPanel', () => ({
  TaskDetailPanel: () => null,
}));

const ASSIGNEE_ID = '20000000-0000-0000-0000-000000000002';

const task: TaskDto = {
  id: '10000000-0000-0000-0000-000000000001',
  workspace_id: '90000000-0000-0000-0000-000000000009',
  display_id: 'TASK-1000',
  primary_managed_system_id: '30000000-0000-0000-0000-000000000003',
  title: '매출 리포트 쿼리 플랜 개선',
  status: 'backlog',
  priority: 'high',
  assignee_actor_id: ASSIGNEE_ID,
  assignee_team_id: null,
  due_date: null,
  milestone_id: null,
  analytics_area_id: null,
  source_task_request_id: null,
  created_by: '20000000-0000-0000-0000-000000000002',
  created_at: '2026-07-10T00:00:00.000Z',
  updated_at: '2026-07-10T00:00:00.000Z',
};

function renderWithClient(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
  return client;
}

function taskListQuery() {
  const path = apiClientMock.mock.calls.find(
    ([method, requestPath]) => method === 'GET' && String(requestPath).startsWith('/tasks'),
  )?.[1];
  if (typeof path !== 'string') throw new Error('Task list request was not sent');

  const search = new URL(path, 'http://localhost').searchParams;
  return listTasksQuerySchema.parse(Object.fromEntries(search.entries()));
}

describe('TaskListRoute My Tasks view', () => {
  beforeEach(() => {
    apiClientMock.mockReset();
    apiClientMock.mockImplementation(async (_method: string, path: string) => {
      if (path === '/tasks' || path.startsWith('/tasks?')) {
        return {
          status: 200,
          data: { items: [task], page: { total: 1, has_more: false } },
          etag: undefined,
          requestId: undefined,
        };
      }
      throw new Error(`Unexpected API request: ${path}`);
    });
    navigateMock.mockReset();
  });

  it.each([
    {
      routeView: 'my' as const,
      taskView: 'my' as const,
      expectedQuery: { limit: 50, assignee: 'me' },
    },
    {
      routeView: 'backlog' as const,
      taskView: 'backlog' as const,
      expectedQuery: { limit: 50 },
    },
    { routeView: 'inbox' as const, taskView: 'backlog' as const, expectedQuery: { limit: 50 } },
    { routeView: undefined, taskView: 'backlog' as const, expectedQuery: { limit: 50 } },
  ])(
    'sends the correct filter for route view $routeView and uses its cache key',
    async ({ routeView, taskView, expectedQuery }) => {
      const search = routeView !== undefined ? { view: routeView } : {};
      const client = renderWithClient(<TasksRouteView search={search} />);

      expect(await screen.findByText(task.title)).toBeInTheDocument();
      expect(taskListQuery()).toEqual(expectedQuery);
      expect(client.getQueryCache().findAll({ queryKey: ['tasks', taskView] })).toHaveLength(1);
    },
  );

  it('AC-981 appends a cursor page and displays the server total', async () => {
    const queries: Array<{ limit?: number | undefined; cursor?: string | undefined }> = [];
    apiClientMock.mockImplementation(async (_method, path: string) => {
      const query = listTasksQuerySchema.parse(
        Object.fromEntries(new URL(path, 'http://localhost').searchParams),
      );
      queries.push(query);
      return {
        status: 200,
        data:
          query.cursor === undefined
            ? { items: [task], page: { total: 87, has_more: true, cursor: 'next' } }
            : {
                items: [
                  { ...task, id: '10000000-0000-0000-0000-000000000099', title: 'Next Task' },
                ],
                page: { has_more: false },
              },
      };
    });
    renderWithClient(<TasksRouteView search={{ view: 'my' }} />);
    expect(await screen.findByText('87건')).toBeInTheDocument();
    expect(queries[0]?.limit).toBe(50);
    fireEvent.click(screen.getByRole('button', { name: '더 불러오기' }));
    expect(await screen.findByText('Next Task')).toBeInTheDocument();
    expect(screen.getByText(task.title)).toBeInTheDocument();
    expect(screen.getByText('87건')).toBeInTheDocument();
    // A first-page refetch may land after the cursor read under load; assert the cursor read happened.
    expect(queries.map((query) => query.cursor)).toContain('next');
  });

  it.each(['my', 'backlog'] as const)(
    'shows the unavailable assignee label for an assigned row in %s',
    async (view) => {
      renderWithClient(<TasksRouteView search={{ view }} />);

      const title = await screen.findByText(task.title);
      const row = title.closest<HTMLElement>('[data-list-row]');
      if (!row) throw new Error('Task row is missing');
      expect(within(row).getByText('이름 확인 불가', { exact: true })).toBeInTheDocument();
      expect(within(row).queryByText('알 수 없는 사용자', { exact: true })).not.toBeInTheDocument();
      expect(row).not.toHaveTextContent(ASSIGNEE_ID.slice(0, 8));
    },
  );

  it('omits assignee metadata for an unassigned My Tasks row', async () => {
    apiClientMock.mockResolvedValueOnce({
      status: 200,
      data: { items: [{ ...task, assignee_actor_id: null }], page: { total: 1, has_more: false } },
    });
    renderWithClient(<TasksRouteView search={{ view: 'my' }} />);

    const title = await screen.findByText(task.title);
    const row = title.closest<HTMLElement>('[data-list-row]');
    if (!row) throw new Error('Task row is missing');
    expect(within(row).queryByText('이름 확인 불가', { exact: true })).not.toBeInTheDocument();
    expect(within(row).queryByText('담당자 없음', { exact: true })).not.toBeInTheDocument();
  });

  it.each([
    { view: 'my' as const, title: '내 Task' },
    { view: 'backlog' as const, title: '전체 Task' },
  ])('shows the $title toolbar with a count', async ({ view, title }) => {
    renderWithClient(<TasksRouteView search={{ view }} />);

    expect(
      await screen.findByRole('heading', { name: new RegExp(`^${title}\\s*1건$`) }),
    ).toBeInTheDocument();
    expect(screen.getByText('1건')).toBeInTheDocument();
  });

  it('shows the My Tasks empty state when no Task is assigned to the actor', async () => {
    apiClientMock.mockImplementationOnce(async () => ({
      status: 200,
      data: { items: [], page: { total: 0, has_more: false } },
      etag: undefined,
      requestId: undefined,
    }));
    renderWithClient(<TasksRouteView search={{ view: 'my' }} />);

    expect(await screen.findByText('나에게 배정된 Task가 없습니다.')).toBeInTheDocument();
  });
});
