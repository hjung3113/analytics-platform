import { useMe } from '../../../../lib/auth/useMe';
import { HOME_INBOX_COPY } from '../../../../lib/copy/home';
import { PERMISSION_BLOCKED_REASONS } from '../../../../lib/copy/permission-reasons';
import { HostSeamProvider, useHostSeam } from '../../../../lib/host/host-seam';
import { TaskBoardRoute } from '../../../../test/screen-host/features/tasks/routes/TaskBoardRoute';
import { TaskListRoute } from '../../../../test/screen-host/features/tasks/routes/TaskListRoute';
import { TasksRouteView } from '../../../../test/screen-host/routes/_authed/tasks';
import { type TaskDto, listTasksQuerySchema } from '@ap/feature-shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const navigate = vi.hoisted(() => vi.fn());
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useNavigate: () => navigate,
}));
vi.mock('@ap/ui', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@ap/ui')>()),
  ListShell: ({
    notice,
      list,
    detailPanel,
    toolbar,
  }: { notice?: ReactNode;
      list: ReactNode; detailPanel?: ReactNode; toolbar?: { title?: ReactNode } }) => (
    <main>
      {toolbar?.title}
      {notice}{list}
      <aside>{detailPanel}</aside>
    </main>
  ),
  WorkbenchShell: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}));
vi.mock('../../../../lib/api/me', async (io) => ({
  ...(await io<typeof import('../../../../lib/api/me')>()),
  useMeBridge: () => useMe(),
}));
vi.mock('../../../../lib/auth/useMe', () => ({
  useMe: () => ({
    data: { actor: { id: '20000000-0000-0000-0000-000000000002', role_level: 'admin' } },
  }),
}));
vi.mock('../../../../lib/cross-system/useWorkspaceActors', () => ({
  useWorkspaceActors: () => ({ actors: [] }),
}));
vi.mock('../../../../lib/api/registry-reads', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/registry-reads')>()),
  fetchManagedSystems: async () => ({ items: [] }),
}));
vi.mock('../../../../test/host-adapters/features/tasks/components/TaskDetailPanel', () => ({
  TaskDetailPanel: ({ taskId }: { taskId: string }) => (
    <section data-testid="selected-task">{taskId}</section>
  ),
}));
const ms = '30000000-0000-0000-0000-000000000003';
const task: TaskDto = {
  id: '10000000-0000-0000-0000-000000000001',
  workspace_id: '90000000-0000-0000-0000-000000000009',
  display_id: 'TASK-1',
  primary_managed_system_id: ms,
  title: 'First Task',
  status: 'backlog',
  priority: 'high',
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
const second = {
  ...task,
  id: '10000000-0000-0000-0000-000000000002',
  display_id: 'TASK-2',
  title: 'Second Task',
};
const response = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
function mount(ui: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}
function AnchorHost({ children }: { children: ReactNode }) {
  const base = useHostSeam();
  return (
    <HostSeamProvider value={{ ...base, Link: ({ to, children: content }) => <a href={to}>{content}</a> }}>
      {children}
    </HostSeamProvider>
  );
}
describe('Task list paging and independent selection', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    navigate.mockReset();
  });
  it('AC-981 restores a page-two param, appends rows and keeps the exact total', async () => {
    const cursors: Array<string | undefined> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input), 'http://localhost');
        if (url.pathname === `/tasks/${second.id}`) return response({ ...second, source: null });
        const query = listTasksQuerySchema.parse(Object.fromEntries(url.searchParams));
        expect(query.limit).toBe(50);
        cursors.push(query.cursor);
        return response(
          query.cursor === undefined
            ? { items: [task], page: { total: 80, has_more: true, cursor: 'next' } }
            : { items: [second], page: { has_more: false } },
        );
      }),
    );
    mount(<TaskListRoute selectedParam={second.id} managedSystem={ms} />);
    expect(await screen.findByTestId('selected-task')).toHaveTextContent(second.id);
    expect(screen.getByText('80건')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '더 불러오기' }));
    expect(await screen.findByText('Second Task')).toBeInTheDocument();
    expect(screen.getByText('First Task')).toBeInTheDocument();
    expect(cursors).toEqual([undefined, 'next']);
    expect(screen.getByText('80건')).toBeInTheDocument();
  });
  it.each([403, 500] as const)(
    'handles a %i failure on the next cursor after page one succeeds',
    async (status) => {
      const cursors: Array<string | undefined> = [];
      let nextCalls = 0;
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL) => {
          const url = new URL(String(input), 'http://localhost');
          if (url.pathname === `/tasks/${task.id}`) return response({ ...task, source: null });
          if (url.pathname === `/tasks/${second.id}`) return response({ ...second, source: null });
          const query = listTasksQuerySchema.parse(Object.fromEntries(url.searchParams));
          cursors.push(query.cursor);
          if (query.cursor === undefined) {
            return response({ items: [task], page: { total: 80, has_more: true, cursor: 'next' } });
          }
          nextCalls += 1;
          if (status === 403) {
            return response(
              { code: 'permission.denied', message: 'finding.manage required' },
              403,
            );
          }
          if (nextCalls === 1) {
            return response({ code: 'internal.unexpected', message: 'server failed' }, 500);
          }
          return response({ items: [second], page: { has_more: false } });
        }),
      );
      mount(
        <AnchorHost>
          <TaskListRoute managedSystem={ms} />
        </AnchorHost>,
      );
      expect(await screen.findByText('First Task')).toBeInTheDocument();
      expect(screen.getByText('전체 Task')).toBeInTheDocument();
      expect(screen.getByText('80건')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: HOME_INBOX_COPY.loadMore }));

      if (status === 403) {
        const reason = await screen.findByText(PERMISSION_BLOCKED_REASONS.taskList);
        expect(reason.closest('[data-state="denied"]')).toBeInTheDocument();
        expect(screen.queryByText(/^(?:Tasks|전체 Task)$/)).not.toBeInTheDocument();
        expect(screen.queryByText('80건')).not.toBeInTheDocument();
        expect(screen.queryByText('First Task')).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: HOME_INBOX_COPY.loadMore })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: HOME_INBOX_COPY.retry })).not.toBeInTheDocument();
        expect(cursors).toEqual([undefined, 'next']);
        return;
      }

      const retryButton = await screen.findByRole('button', { name: HOME_INBOX_COPY.retry });
      expect(retryButton).toBeInTheDocument();
      expect(document.querySelector('[data-state="denied"]')).not.toBeInTheDocument();
      expect(screen.getByText('전체 Task')).toBeInTheDocument();
      expect(screen.getByText('80건')).toBeInTheDocument();
      expect(screen.getByText('First Task')).toBeInTheDocument();

      fireEvent.click(retryButton);
      expect(await screen.findByText('Second Task')).toBeInTheDocument();
      expect(screen.getByText('First Task')).toBeInTheDocument();
      expect(cursors).toEqual([undefined, 'next', 'next']);
    },
  );
  it.each(['missing', 'filtered'] as const)(
    'AC-981 reconciles %s param only after detail resolves',
    async (state) => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL) => {
          const url = new URL(String(input), 'http://localhost');
          if (url.pathname === `/tasks/${second.id}`)
            return state === 'missing'
              ? response({ code: 'not_found.record', message: 'missing' }, 404)
              : response({
                  ...second,
                  primary_managed_system_id: '30000000-0000-0000-0000-000000000099',
                  source: null,
                });
          if (url.pathname === `/tasks/${task.id}`) return response({ ...task, source: null });
          expect(
            listTasksQuerySchema.parse(Object.fromEntries(url.searchParams)).public_update,
          ).toBe('missing');
          return response({ items: [task], page: { total: 1, has_more: false } });
        }),
      );
      mount(
        <TaskListRoute
          selectedParam={second.id}
          managedSystem={ms}
          filters={{ public_update: 'missing' }}
        />,
      );
      await waitFor(() =>
        expect(navigate).toHaveBeenCalledWith({
          to: '/tasks',
          replace: true,
          search: expect.any(Function),
        }),
      );
      const cleanupSearch = navigate.mock.calls.at(-1)?.[0].search;
      expect(
        cleanupSearch({
          view: 'backlog',
          managedSystem: ms,
          public_update: 'missing',
          param: second.id,
        }),
      ).toEqual({
        view: 'backlog',
        managedSystem: ms,
        public_update: 'missing',
      });
      expect(screen.queryByText(second.id)).not.toBeInTheDocument();
    },
  );
  it('AC-981 bounds the Task board to a page per status column instead of one unbounded request', async () => {
    const queries: Array<ReturnType<typeof listTasksQuerySchema.parse>> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input), 'http://localhost');
        if (url.pathname !== '/tasks') return response({ items: [] });
        const query = listTasksQuerySchema.parse(Object.fromEntries(url.searchParams));
        queries.push(query);
        return response({
          items: query.status === 'backlog' ? [task] : [],
          page: { has_more: false, total: query.status === 'backlog' ? 1 : 0 },
        });
      }),
    );
    mount(<TaskBoardRoute />);
    await screen.findByText('TASK-1');
    expect(queries.length).toBeGreaterThan(0);
    for (const query of queries) {
      expect(query.limit).toBeDefined();
      expect(query.cursor).toBeUndefined();
    }
    expect(
      queries
        .filter((query) => query.limit === 50)
        .map((query) => query.status)
        .sort(),
    ).toEqual(['backlog', 'doing', 'done', 'released', 'reopened', 'review', 'todo'].sort());
  });
});

it.each(['backlog', 'my'] as const)(
  'sends intersecting report filters from %s on every page',
  async (view) => {
    const queries: Array<ReturnType<typeof listTasksQuerySchema.parse>> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input), 'http://localhost');
        if (url.pathname === `/tasks/${task.id}`) return response({ ...task, source: null });
        if (url.pathname === `/tasks/${second.id}`) return response({ ...second, source: null });
        queries.push(listTasksQuerySchema.parse(Object.fromEntries(url.searchParams)));
        return response({
          items: queries.length === 1 ? [task] : [second],
          page: { total: 2, has_more: queries.length === 1, cursor: 'next' },
        });
      }),
    );
    mount(
      <TaskListRoute
        view={view}
        managedSystem={ms}
        filters={{
          'filter.analytics_area': 'unset',
          status: 'doing',
          status_group: 'in-flight',
          overdue: true,
          public_update: 'missing',
          reporter_update: 'needed',
        }}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: '더 불러오기' }));
    await waitFor(() => expect(queries).toHaveLength(2));
    for (const query of queries)
      expect(query).toMatchObject({
        managed_system_id: ms,
        analytics_area_id: 'unset',
        status: 'doing',
        status_group: 'in-flight',
        overdue: 'true',
        public_update: 'missing',
        reporter_update: 'needed',
        ...(view === 'my' ? { assignee: 'me' } : {}),
      });
    expect(queries[1]?.cursor).toBe('next');
  },
);

it('keeps board requests limited to the existing public_update filter', async () => {
  const queries: Array<ReturnType<typeof listTasksQuerySchema.parse>> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://localhost');
      if (url.pathname !== '/tasks') return response({ items: [] });
      const query = listTasksQuerySchema.parse(Object.fromEntries(url.searchParams));
      queries.push(query);
      return response({
        items: query.status === 'backlog' ? [task] : [],
        page: { has_more: false, total: query.status === 'backlog' ? 1 : 0 },
      });
    }),
  );
  mount(
    <TasksRouteView
      search={{
        view: 'board',
        managedSystem: ms,
        'filter.analytics_area': 'unset',
        status: 'doing',
        status_group: 'in-flight',
        overdue: true,
        public_update: 'missing',
        reporter_update: 'needed',
      }}
    />,
  );
  await screen.findByText('TASK-1');
  // Backlog column page: only the scope and the public-update filter, plus its own paging.
  expect(queries.find((query) => query.status === 'backlog')).toEqual({
    managed_system_id: ms,
    public_update: 'missing',
    status: 'backlog',
    limit: 50,
  });
  for (const query of queries) {
    expect(query).not.toHaveProperty('overdue');
    expect(query).not.toHaveProperty('status_group');
    expect(query).not.toHaveProperty('reporter_update');
    expect(query).not.toHaveProperty('analytics_area_id');
  }
});
