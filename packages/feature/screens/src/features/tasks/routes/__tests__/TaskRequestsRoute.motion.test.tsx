import { fetchTaskRequests } from '../../../../lib/api';
import * as barrel from '../../../../lib/api';
import { useMe } from '../../../../lib/auth/useMe';
import { TaskRequestsRoute } from '../../../../test/screen-host/features/tasks/routes/TaskRequestsRoute';
import { taskRequestPage } from '../../../../test/task-request-pages';
import type { ListTaskRequestsResponse, TaskRequestDto } from '@ap/feature-shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { useLayoutEffect, useSyncExternalStore } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { installListMotionEnvironment } from '../../../voc/components/triage/__tests__/list-motion-environment';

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

vi.mock('../../../../lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api')>()),
  fetchTaskRequests: vi.fn(),
  resolveActors: async () => ({ actors: [], teams: [] }),
}));
// The hooks import the module paths; forward at call time so the barrel fakes above still apply.
vi.mock('../../../../lib/api/task-requests', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/task-requests')>()),
  fetchTaskRequests: (...args: Parameters<typeof barrel.fetchTaskRequests>) =>
    barrel.fetchTaskRequests(...args),
  getTaskRequest: async (id: string) => rows.find((row) => row.id === id),
}));
vi.mock('../../../../lib/api/actors', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/actors')>()),
  resolveActors: (...args: Parameters<typeof barrel.resolveActors>) =>
    barrel.resolveActors(...args),
}));
vi.mock('../../../../lib/api/me', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/me')>()),
  useMeBridge: () => useMe(),
}));
vi.mock('../../../../lib/auth/useMe', () => ({
  useMe: () => ({ data: { actor: { id: 'admin', role_level: 'admin' } } }),
}));
vi.mock('../../../../lib/api/registry-reads', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/registry-reads')>()),
  fetchManagedSystems: async () => ({ items: [] }),
}));
// Motion tests await isFetching() === 0; the picker's candidate read must not
// keep a query in flight.
vi.mock('../../../../lib/cross-system/useWorkspaceActors', () => ({
  useWorkspaceActors: () => ({ actors: [] }),
}));
vi.mock('@ap/ui', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@ap/ui')>()),
  ListShell: ({ list, detailPanel }: { list: ReactNode; detailPanel?: ReactNode }) => (
    <main>
      {list}
      <aside>
        {detailPanel}
        <SlotContent />
      </aside>
    </main>
  ),
}));
vi.mock('../../../../ui/index', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../ui/index')>()),
  useDetailPanelSlot: (node: import('react').ReactNode) => {
    useLayoutEffect(() => {
      slot.set(node);
      return () => slot.set(undefined);
    }, [node]);
  },
}));
vi.mock('../task-requests/TaskRequestPanelParts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../task-requests/TaskRequestPanelParts')>();
  const TaskRequestPanelBody = ({
    item,
    onDecisionComplete,
  }: {
    item: TaskRequestDto;
    onDecisionComplete?: (item: TaskRequestDto) => void;
  }) => (
    <section>
      <button type="button" onClick={() => onDecisionComplete?.({ ...item, status: 'approved' })}>
        Approve selected
      </button>
      <button type="button" onClick={() => onDecisionComplete?.({ ...item, status: 'converted' })}>
        Convert selected
      </button>
    </section>
  );
  return {
    ...actual,
    TaskRequestPanelBody,
    TaskRequestPanelFrame: ({ parts }: { parts: { body: ReactNode } }) => parts.body,
    // The real builder names its own Body, so the stub is swapped in on the parts it returns.
    buildTaskRequestPanelParts: (
      props: Parameters<typeof actual.buildTaskRequestPanelParts>[0],
    ) => ({
      ...actual.buildTaskRequestPanelParts(props),
      body: <TaskRequestPanelBody key={props.item.id} {...props} />,
    }),
  };
});

const rows: TaskRequestDto[] = [1, 2, 3].map((n) => ({
  id: `10000000-0000-0000-0000-00000000000${n}`,
  workspace_id: '90000000-0000-0000-0000-000000000009',
  display_id: `REQ-${n}`,
  source_type: 'finding',
  source_id: '40000000-0000-0000-0000-000000000004',
  primary_managed_system_id: 'scope-a',
  evidence_summary: 'Evidence',
  requested_outcome: `Request ${n}`,
  requester_actor_id: '20000000-0000-0000-0000-000000000002',
  status: 'pending_review',
  assigned_reviewer_actor_id: null,
  assigned_reviewer_team_id: null,
  reviewer_actor_id: null,
  decision_reason: null,
  decided_at: null,
  created_at: '2026-07-10T00:00:00.000Z',
  updated_at: '2026-07-10T00:00:00.000Z',
}));
let client: QueryClient;
let environment: ReturnType<typeof installListMotionEnvironment>;
afterEach(() => {
  cleanup();
  client.clear();
  environment.restore();
  vi.resetAllMocks();
});
const key = (scope: string, tab: string) => ['task-requests', scope, 'pages', tab];
function seed(scope: string, tab: string, items: TaskRequestDto[]) {
  client.setQueryData(
    key(scope, tab),
    {
      pages: [taskRequestPage(items)],
      pageParams: [undefined],
    },
    { updatedAt: Date.now() - 60_000 },
  );
}
function mount() {
  environment = installListMotionEnvironment();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.mocked(fetchTaskRequests).mockImplementation(async (query) => taskRequestPage(rows, query));
  const tree = (scope: string) => (
    <QueryClientProvider client={client}>
      <TaskRequestsRoute managedSystem={scope} selectedParam={rows[0]?.id} />
    </QueryClientProvider>
  );
  const view = render(tree('scope-a'));
  return (scope: string) => view.rerender(tree(scope));
}
async function settled() {
  await waitFor(() => expect(client.isFetching()).toBe(0));
  await act(async () => {});
}

it.each([
  ['decision', 'empty'],
  ['decision', 'rows'],
  ['tab', 'empty'],
  ['tab', 'rows'],
  ['scope', 'empty'],
  ['scope', 'rows'],
] as const)(
  'preserves %s context through stale %s refreshes and revisits',
  async (switchBy, cachePhase) => {
    const changeScope = mount();
    await screen.findByRole('button', { name: /REQ-1/ });
    await settled();
    for (let visit = 0; visit < 2; visit += 1) {
      const cachedRows = cachePhase === 'empty' ? [] : rows;
      const targetScope = switchBy === 'scope' ? 'scope-b' : 'scope-a';
      const targetTab = switchBy === 'tab' ? 'approved' : 'pending_review';
      const fresh: TaskRequestDto[] = rows.slice(2).map((row) => ({ ...row, status: targetTab }));
      seed(targetScope, targetTab, cachedRows);
      let resolve!: (page: ListTaskRequestsResponse) => void;
      const deferred = new Promise<ListTaskRequestsResponse>((done) => {
        resolve = done;
      });
      vi.mocked(fetchTaskRequests).mockImplementation(async (query) => {
        if (query?.limit === 1) return taskRequestPage(rows);
        expect(query?.limit).toBe(50);
        if (query?.managed_system_id === targetScope && query.status === targetTab) return deferred;
        return taskRequestPage(rows, query);
      });
      environment.animate.mockClear();
      if (switchBy === 'scope') changeScope(targetScope);
      else if (switchBy === 'decision')
        fireEvent.click(screen.getByRole('button', { name: 'Approve selected' }));
      else fireEvent.mouseDown(screen.getByRole('tab', { name: /^승인됨/ }));
      await waitFor(() =>
        expect(client.getQueryState(key(targetScope, targetTab))?.fetchStatus).toBe('fetching'),
      );
      if (cachePhase === 'rows')
        expect(screen.getByRole('button', { name: /REQ-2/ })).toBeInTheDocument();
      else if (switchBy !== 'decision')
        expect(
          screen.getByText(
            switchBy === 'scope'
              ? '검토 중인 Task 요청이 없습니다'
              : '현재 조건에 맞는 Task 요청이 없습니다',
          ),
        ).toBeInTheDocument();
      await act(async () => {});
      if (switchBy !== 'decision') expect(environment.animate).not.toHaveBeenCalled();
      await act(async () => {
        resolve(taskRequestPage(fresh));
      });
      await settled();
      if (switchBy === 'decision')
        await act(async () => {
          for (const result of environment.animate.mock.results) {
            const calls = result.value.addEventListener.mock.calls as Array<[string, () => void]>;
            for (const [event, callback] of calls) if (event === 'finish') callback();
          }
        });
      expect(screen.getByRole('button', { name: /REQ-3/ })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /REQ-2/ })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /REQ-1/ })).not.toBeInTheDocument();
      if (switchBy !== 'decision') expect(environment.animate).not.toHaveBeenCalled();
      if (switchBy === 'scope') changeScope('scope-a');
      else if (switchBy === 'decision') {
        fireEvent.mouseDown(screen.getByRole('tab', { name: /^전체/ }));
        await settled();
        fireEvent.mouseDown(screen.getByRole('tab', { name: /^검토 중/ }));
      } else fireEvent.mouseDown(screen.getByRole('tab', { name: /^검토 중/ }));
      await settled();
      // Restore the decided row for a second independent decision into the visited context.
      await act(async () => {
        client.setQueryData(key('scope-a', 'pending_review'), {
          pages: [taskRequestPage(rows)],
          pageParams: [undefined],
        });
      });
      await screen.findByRole('button', { name: /REQ-1/ });
    }
  },
);

it('keeps all-tab decision membership and load-more boundary and scroll until a fresh empty result', async () => {
  mount();
  await screen.findByRole('button', { name: /REQ-1/ });
  fireEvent.mouseDown(screen.getByRole('tab', { name: /^전체/ }));
  await settled();
  const removedRow = screen.getByRole('button', { name: /REQ-1/ });
  const boundary = removedRow.parentElement as HTMLElement;
  boundary.scrollTop = 123;
  let resolve!: (page: ListTaskRequestsResponse) => void;
  vi.mocked(fetchTaskRequests).mockImplementation(async (query) => {
    if (query?.limit === 1) return taskRequestPage(rows);
    if (query?.cursor) {
      const template = rows[2];
      if (!template) throw new Error('Missing append fixture');
      return taskRequestPage([{ ...template, id: 'appended', display_id: 'REQ-4' }]);
    }
    return new Promise<ListTaskRequestsResponse>((done) => {
      resolve = done;
    });
  });
  environment.animate.mockClear();
  fireEvent.click(screen.getByRole('button', { name: 'Convert selected' }));
  expect(removedRow.isConnected).toBe(true);
  expect(removedRow).toHaveTextContent('검토 중');
  await waitFor(() => expect(client.getQueryState(key('scope-a', 'all'))?.fetchStatus).toBe('fetching'));
  expect(screen.getByRole('button', { name: /REQ-2/ }).parentElement).toBe(boundary);
  expect(boundary.scrollTop).toBe(123);
  await act(async () => {
    resolve({ items: rows.slice(1, 2), page: { has_more: true, cursor: 'next' } });
  });
  await settled();
  expect(screen.getByRole('button', { name: /REQ-2/ }).parentElement).toBe(boundary);
  expect(boundary.scrollTop).toBe(123);
  // Finish real auto-animate removals before testing a later user-driven append.
  // The scoped Web Animations stub does not deliver browser finish events itself.
  await act(async () => {
    for (const result of environment.animate.mock.results) {
      const calls = result.value.addEventListener.mock.calls as Array<[string, () => void]>;
      for (const [event, callback] of calls) if (event === 'finish') callback();
    }
  });
  environment.animate.mockClear();
  fireEvent.click(screen.getByRole('button', { name: '더 불러오기' }));
  await screen.findByRole('button', { name: /REQ-4/ });
  await settled();
  expect(environment.animate.mock.contexts).toContain(
    screen.getByRole('button', { name: /REQ-4/ }),
  );
  expect(screen.getByRole('button', { name: /REQ-4/ }).parentElement).toBe(boundary);
  expect(boundary.scrollTop).toBe(123);
  // All-tab membership is retained even on conversion; only an authoritative
  // empty read can replace these rows with a truthful empty state.
  fireEvent.click(screen.getByRole('button', { name: /REQ-2/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Convert selected' }));
  await waitFor(() => expect(client.getQueryState(key('scope-a', 'all'))?.fetchStatus).toBe('fetching'));
  await act(async () => resolve(taskRequestPage([])));
  await settled();
  expect(screen.getByText('Task 요청이 없습니다.')).toBeInTheDocument();
  expect(boundary.isConnected).toBe(false);
});
