import type { ListTasksResponse, TaskDetailDto, TaskDto, TaskStatus } from '@ap/feature-shared';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import fc from 'fast-check';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { configureApiClient } from '../../../../lib/api/client';
import type { listTasks, updateTaskStatus } from '../../../../lib/api/tasks';
import { ApiError } from '../../../../lib/api/types';
import { createFeatureQueryClient } from '../../../../lib/query/query-client';
import { resolveTaskStatus, taskQueueSize, type TaskStatusIntent } from '../taskStatusAnswers';
import {
  projectStatusColumns,
  type ColumnServerInput,
} from '../projectTaskBoard';
import {
  TASK_BOARD_STATUS_COLUMNS,
  taskBoardColumnKey,
  type TaskBoardScope,
  type TaskBoardServerFilters,
  useTaskBoardData,
} from '../useTaskBoardData';
import { useTaskStatusTransition } from '../useTaskStatusTransition';

const { listTasksMock, notifyErrorMock, updateTaskStatusMock } = vi.hoisted(() => ({
  listTasksMock: vi.fn<typeof listTasks>(),
  notifyErrorMock: vi.fn(),
  updateTaskStatusMock: vi.fn<typeof updateTaskStatus>(),
}));

vi.mock('../../../../lib/api/tasks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/tasks')>()),
  listTasks: listTasksMock,
  updateTaskStatus: updateTaskStatusMock,
}));

vi.mock('../../../../lib/host/host-seam', () => ({
  useHostSeam: () => ({ notifyError: notifyErrorMock }),
}));

const BASE_TASK: Omit<TaskDto, 'id' | 'display_id' | 'title' | 'status'> = {
  workspace_id: '90000000-0000-4000-8000-000000000001',
  primary_managed_system_id: '30000000-0000-4000-8000-000000000001',
  priority: 'medium',
  assignee_actor_id: null,
  assignee_team_id: null,
  due_date: null,
  milestone_id: null,
  analytics_area_id: null,
  source_task_request_id: null,
  created_by: '40000000-0000-4000-8000-000000000001',
  created_at: '2026-12-01T00:00:00.000Z',
  updated_at: '2026-12-01T00:00:00.000Z',
};

function makeTask(id: string, status: TaskStatus): TaskDto {
  return { ...BASE_TASK, id, display_id: `TASK-${id}`, title: `Task ${id}`, status };
}

const NEXT_STATUS: Partial<Record<TaskStatus, TaskStatus>> = {
  backlog: 'todo',
  todo: 'doing',
  doing: 'review',
  review: 'done',
  done: 'released',
  reopened: 'todo',
};

function fixtureView(columns: ColumnServerInput[], intents: TaskStatusIntent[]) {
  const moves = new Map(intents.map((intent) => [intent.id, intent]));
  const answers = new Map<string, { task: TaskDto; at: number }>();
  for (const { at, data } of columns) {
    for (const page of data?.pages ?? []) {
      for (const task of page.items) {
        if (at > (answers.get(task.id)?.at ?? -1)) answers.set(task.id, { task, at });
      }
    }
  }
  return { moves, status: (task: TaskDto) => resolveTaskStatus(task, answers.get(task.id), moves.get(task.id)),
    refused: () => false };
}

describe('projectStatusColumns pure invariants', () => {
  it('places every card at most once and enforces the exact count rule across arbitrary server pages and intents', () => {
    const statusArb = fc.constantFrom(...TASK_BOARD_STATUS_COLUMNS);
    const idArb = fc.constantFrom('a', 'b', 'c', 'd', 'e', 'f');

    const columnsArb = fc.tuple(
      ...TASK_BOARD_STATUS_COLUMNS.map((status) =>
        fc.record({
          status: fc.constant(status),
          readStartedAt: fc.integer({ min: 1, max: 20 }),
          hasMore: fc.boolean(),
          loaded: fc.boolean(),
          total: fc.integer({ min: 0, max: 10 }),
          page1: fc.array(idArb, { maxLength: 4 }),
          page2: fc.array(idArb, { maxLength: 4 }),
        }),
      ),
    );

    const intentsArb = fc.array(
      fc.record({
        taskId: idArb,
        status: statusArb,
        sentAt: fc.integer({ min: 1, max: 20 }),
        confirmationDelay: fc.integer({ min: 0, max: 20 }),
      }),
      { maxLength: 5 },
    );

    fc.assert(
      fc.property(columnsArb, intentsArb, (rawCols, rawIntents) => {
        const columns: ColumnServerInput[] = rawCols.map((col) => ({
          status: col.status,
          at: col.readStartedAt,
          data: col.loaded
            ? {
                pages: [
                  {
                    items: col.page1.map((id) => makeTask(id, col.status)),
                    page: { total: col.total, has_more: col.hasMore, cursor: col.hasMore ? 'p2' : undefined },
                  },
                  {
                    items: col.page2.map((id) => makeTask(id, col.status)),
                    page: { total: col.total, has_more: col.hasMore },
                  },
                ],
                pageParams: [undefined, 'p2'],
              }
            : undefined,
        }));

        const intents: TaskStatusIntent[] = rawIntents.map((intent) => ({
          id: intent.taskId,
          target: intent.status,
          at: intent.sentAt + intent.confirmationDelay,
          sentAt: intent.sentAt,
        }));

        const projected = projectStatusColumns(columns, fixtureView(columns, intents));
        const known = new Set(columns.flatMap(({ data }) =>
          (data?.pages ?? []).flatMap(({ items }) => items.map(({ id }) => id))));
        const visible = projected.flatMap(({ items }) => items.map(({ id }) => id));
        expect(new Set(visible).size).toBe(visible.length);
        expect(visible.every((id) => known.has(id))).toBe(true);
        for (const [index, column] of columns.entries()) {
          if (!column.data) expect(projected[index]?.total).toBeUndefined();
        }
      }),
      { numRuns: 200 },
    );

    // The model describes the visible lanes and server counts for each scheduled event.
    // Generate extra rows outside the loaded page independently of the movement.
    fc.assert(fc.property(
      fc.nat({ max: 50 }),
      fc.nat({ max: 50 }),
      fc.constantFrom('waiting', 'placeholder', 'before-send', 'partial-after-send', 'observed', 'newer-source'),
      (sourceUnloaded, targetUnloaded, event) => {
        const makeColumn = (status: TaskStatus, at: number, ids: string[], total: number): ColumnServerInput => ({
          status, at,
          data: {
            pages: [{ items: ids.map((id) => makeTask(id, status)), page: { total, has_more: total > ids.length } }],
            pageParams: [undefined],
          },
        });
        const source = makeColumn('backlog', 1, ['moving', 'stays'], sourceUnloaded + 2);
        const target = makeColumn('todo', 2, ['other'], targetUnloaded + 1);
        const move: TaskStatusIntent = { id: 'moving', target: 'todo', sentAt: 3, at: 5 };
        const backlog = { status: 'backlog', ids: ['moving', 'stays'], total: sourceUnloaded + 2 };
        const todo: { status: TaskStatus; ids: string[]; total: number | undefined } = {
          status: 'todo', ids: ['other'], total: targetUnloaded + 1,
        };
        if (event === 'waiting') {
          target.data = undefined;
          todo.ids = [];
          todo.total = undefined;
        }
        if (event === 'placeholder') target.at = -1;
        if (event === 'newer-source') source.at = 6;
        if (event === 'before-send' || event === 'partial-after-send' || event === 'observed') {
          backlog.ids = ['stays'];
          backlog.total = sourceUnloaded + 1;
          todo.ids = ['moving', 'other'];
        }
        if (event === 'before-send') todo.total = targetUnloaded + 2;
        if (event === 'partial-after-send') {
          target.at = 4;
          target.data = makeColumn('todo', 4, ['other'], targetUnloaded + 2).data;
          todo.total = targetUnloaded + 2;
        }
        if (event === 'observed') {
          target.at = 6;
          target.data = makeColumn('todo', 6, ['moving', 'other'], targetUnloaded + 2).data;
          todo.total = targetUnloaded + 2;
        }
        const columns = [source, target];
        const result = projectStatusColumns(columns, fixtureView(columns, [move]));
        expect(result.map(({ status, items, total }) => ({
          status, ids: items.map(({ id }) => id).sort(), total,
        }))).toEqual([backlog, todo]);
      },
    ), { seed: 5005, numRuns: 100 });
  });
});

type BoardEvent =
  | 'move-1-todo'
  | 'move-1-doing'
  | 'next-1'
  | 'move-2-doing'
  | 'save-accept'
  | 'save-refuse'
  | 'save-stale'
  | 'save-offline'
  | 'reread-backlog-with-1'
  | 'reread-backlog-without-1'
  | 'reread-todo-with-1'
  | 'reread-todo-without-1-partial'
  | 'reread-todo-without-1-full'
  | 'load-more-backlog'
  | 'fail-full-backlog'
  | 'toggle-filter'
  | 'session-end';

const BOARD_EVENTS: readonly BoardEvent[] = [
  'move-1-todo',
  'move-1-doing',
  'next-1',
  'move-2-doing',
  'save-accept',
  'save-refuse',
  'save-stale',
  'save-offline',
  'reread-backlog-with-1',
  'reread-backlog-without-1',
  'reread-todo-with-1',
  'reread-todo-without-1-partial',
  'reread-todo-without-1-full',
  'load-more-backlog',
  'fail-full-backlog',
  'toggle-filter',
  'session-end',
];

type PendingWrite = {
  taskId: string;
  target: TaskStatus;
  resolve: (value: TaskDetailDto) => void;
  reject: (error: unknown) => void;
};

type BoardModel = {
  presses: number;
  sessionAlive: boolean;
  filtered: boolean;
  serverStatus: Record<'c1' | 'c2', TaskStatus>;
};

async function mountBoardPropertyHarness() {
  let currentSession = true;
  configureApiClient({ basePath: '', isSessionCurrent: () => currentSession });
  const client = createFeatureQueryClient();
  client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retryDelay: 0 } });
  let manualCacheWrites = 0;
  const setQueryDataSpy = vi.spyOn(client, 'setQueryData');
  const setQueriesDataSpy = vi.spyOn(client, 'setQueriesData');
  const unsubscribeCache = client.getQueryCache().subscribe((event) => {
    if (event.type === 'updated' && event.action.type === 'success' && event.action.manual) {
      manualCacheWrites += 1;
    }
  });
  const pendingWrites: PendingWrite[] = [];
  const lastServerPages = new Map<string, ListTasksResponse>();
  const serverTasks: Record<'c1' | 'c2', TaskDto> = {
    c1: makeTask('c1', 'backlog'),
    c2: makeTask('c2', 'todo'),
  };
  let nextResponseOverride: ((status: TaskStatus | undefined, cursor: string | undefined) => ListTasksResponse | 'fail') | null = null;

  const defaultAnswer = (status: TaskStatus | undefined, cursor: string | undefined): ListTasksResponse => {
    if (cursor) {
      return { items: [], page: { total: status === 'backlog' ? 1 : status === 'todo' ? 1 : 0, has_more: false } };
    }
    const items = Object.values(serverTasks).filter((t) => t.status === status);
    return {
      items,
      page: { total: items.length, has_more: false },
    };
  };

  listTasksMock.mockImplementation(async ({ status, cursor } = {}) => {
    const answer = nextResponseOverride?.(status, cursor) ?? defaultAnswer(status, cursor);
    if (answer === 'fail') {
      throw new ApiError(500, { code: 'internal.unexpected', message: 'full read failed' });
    }
    if (status) {
      const key = `${status}:${cursor ?? '0'}`;
      lastServerPages.set(key, answer);
    }
    return answer;
  });

  updateTaskStatusMock.mockImplementation((taskId, status) =>
    new Promise<TaskDetailDto>((resolve, reject) => {
      pendingWrites.push({ taskId, target: status, resolve, reject });
    }),
  );

  const scopeRef: { current: TaskBoardScope } = {
    current: { managedSystem: undefined, q: undefined, publicUpdate: undefined },
  };
  const filters: TaskBoardServerFilters = {};

  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );

  const hook = renderHook(
    ({ scope }: { scope: TaskBoardScope }) => {
      const board = useTaskBoardData({ scope, filters, statusGrouping: true });
      const caches = {
        mode: 'status' as const,
        summaryScope: scope,
        columnKey: (status: TaskStatus) => taskBoardColumnKey(scope, filters, status),
      };
      const transition = useTaskStatusTransition(caches, JSON.stringify(scope));
      return { board, transition, scope };
    },
    { wrapper, initialProps: { scope: scopeRef.current } },
  );

  await waitFor(() => {
    expect(hook.result.current.board.columns.every((c) => c.query.isSuccess)).toBe(true);
  });

  function checkInvariants(model: BoardModel) {
    // 1. At most one send per press.
    expect(updateTaskStatusMock.mock.calls.length).toBeLessThanOrEqual(model.presses);

    // 2. Each card appears at most once across all columns.
    const seen = new Set<string>();
    for (const col of hook.result.current.board.columns) {
      for (const item of col.items) {
        expect(seen.has(item.id)).toBe(false);
        seen.add(item.id);
      }
    }

    // 3. No write into the cache by the client: zero manual cache updates and exact server values.
    expect(setQueryDataSpy).not.toHaveBeenCalled();
    expect(setQueriesDataSpy).not.toHaveBeenCalled();
    expect(manualCacheWrites).toBe(0);
    if (!model.filtered) {
      for (const status of TASK_BOARD_STATUS_COLUMNS) {
        const data = client.getQueryData<{ pages: ListTasksResponse[]; pageParams: unknown[] }>(
          taskBoardColumnKey(scopeRef.current, filters, status),
        );
        if (!data) continue;
        for (const [pageIdx, page] of data.pages.entries()) {
          const cursorKey = pageIdx === 0 ? '0' : String(data.pageParams[pageIdx] ?? pageIdx);
          const serverRef = lastServerPages.get(`${status}:${cursorKey}`);
          if (serverRef) {
            expect(page).toEqual(serverRef);
          }
        }
      }
    }

    // 4. Session end leaves ledger empty.
    if (!model.sessionAlive) {
      expect(taskQueueSize(client)).toBe(0);
    }
  }

  return {
    client,
    hook,
    pendingWrites,
    serverTasks,
    lastServerPages,
    setNextOverride: (fn: typeof nextResponseOverride) => {
      nextResponseOverride = fn;
    },
    endSession: () => {
      currentSession = false;
      client.clear();
    },
    switchScope: (q: string | undefined) => {
      scopeRef.current = { managedSystem: undefined, q, publicUpdate: undefined };
      hook.rerender({ scope: scopeRef.current });
    },
    checkInvariants,
    dispose: async () => {
      unsubscribeCache();
      setQueryDataSpy.mockRestore();
      setQueriesDataSpy.mockRestore();
      hook.unmount();
      await client.cancelQueries();
      client.clear();
      configureApiClient({ basePath: '' });
    },
  };
}

type Real = Awaited<ReturnType<typeof mountBoardPropertyHarness>>;

function commandFor(event: BoardEvent): fc.AsyncCommand<BoardModel, Real> {
  return {
    toString: () => event,
    check: (model) => model.sessionAlive,
    async run(model, real) {
      const findTask = (id: 'c1' | 'c2') =>
        real.hook.result.current.board.loaded.find((t) => t.id === id) ?? real.serverTasks[id];

      switch (event) {
        case 'move-1-todo':
        case 'move-1-doing':
        case 'move-2-doing': {
          const id = event === 'move-2-doing' ? 'c2' : 'c1';
          const status: TaskStatus = event === 'move-1-todo' ? 'todo' : 'doing';
          model.presses += 1;
          await act(async () => {
            void real.hook.result.current.transition.mutateAsync({ task: findTask(id), status }).catch(() => undefined);
          });
          break;
        }
        case 'next-1': {
          const task = findTask('c1');
          const next = NEXT_STATUS[task.status];
          if (next) {
            model.presses += 1;
            await act(async () => {
              void real.hook.result.current.transition.mutateAsync({ task, status: next }).catch(() => undefined);
            });
          }
          break;
        }
        case 'save-accept': {
          const pending = real.pendingWrites.shift();
          if (!pending) break;
          const key = pending.taskId as 'c1' | 'c2';
          model.serverStatus[key] = pending.target;
          real.serverTasks[key] = { ...real.serverTasks[key], status: pending.target };
          await act(async () => {
            pending.resolve({ ...real.serverTasks[key], source: null });
            await Promise.resolve();
          });
          break;
        }
        case 'save-refuse': {
          const pending = real.pendingWrites.shift();
          if (!pending) break;
          await act(async () => {
            pending.reject(new ApiError(403, { code: 'permission.denied', message: 'denied' }));
            await Promise.resolve();
          });
          break;
        }
        case 'save-stale': {
          const pending = real.pendingWrites.shift();
          if (!pending) break;
          await act(async () => {
            pending.reject(new ApiError(409, { code: 'conflict.stale_write', message: 'stale' }));
            await Promise.resolve();
          });
          break;
        }
        case 'save-offline': {
          const pending = real.pendingWrites.shift();
          if (!pending) break;
          await act(async () => {
            pending.reject(new Error('Network offline'));
            await Promise.resolve();
          });
          break;
        }
        case 'reread-backlog-with-1': {
          real.setNextOverride((status) =>
            status === 'backlog'
              ? { items: [makeTask('c1', 'backlog')], page: { total: 1, has_more: false } }
              : { items: [], page: { total: 0, has_more: false } },
          );
          await act(async () => {
            await real.hook.result.current.board.columns[0].query.refetch();
          });
          real.setNextOverride(null);
          break;
        }
        case 'reread-backlog-without-1': {
          real.setNextOverride((status) =>
            status === 'backlog'
              ? { items: [makeTask('stays', 'backlog')], page: { total: 1, has_more: false } }
              : { items: [], page: { total: 0, has_more: false } },
          );
          await act(async () => {
            await real.hook.result.current.board.columns[0].query.refetch();
          });
          real.setNextOverride(null);
          break;
        }
        case 'reread-todo-with-1': {
          real.setNextOverride((status) =>
            status === 'todo'
              ? { items: [makeTask('c1', 'todo')], page: { total: 1, has_more: false } }
              : { items: [], page: { total: 0, has_more: false } },
          );
          await act(async () => {
            await real.hook.result.current.board.columns[1].query.refetch();
          });
          real.setNextOverride(null);
          break;
        }
        case 'reread-todo-without-1-partial': {
          real.setNextOverride((status) =>
            status === 'todo'
              ? { items: [], page: { total: 5, has_more: true, cursor: 'p2' } }
              : { items: [], page: { total: 0, has_more: false } },
          );
          await act(async () => {
            await real.hook.result.current.board.columns[1].query.refetch();
          });
          real.setNextOverride(null);
          break;
        }
        case 'reread-todo-without-1-full': {
          real.setNextOverride((status) =>
            status === 'todo'
              ? { items: [], page: { total: 0, has_more: false } }
              : { items: [], page: { total: 0, has_more: false } },
          );
          await act(async () => {
            await real.hook.result.current.board.columns[1].query.refetch();
          });
          real.setNextOverride(null);
          break;
        }
        case 'load-more-backlog': {
          await act(async () => {
            await real.hook.result.current.board.columns[0].query.fetchNextPage();
          });
          break;
        }
        case 'fail-full-backlog': {
          real.setNextOverride(() => 'fail');
          await act(async () => {
            await real.hook.result.current.board.columns[0].query.refetch();
          });
          real.setNextOverride(null);
          break;
        }
        case 'toggle-filter': {
          model.filtered = !model.filtered;
          real.switchScope(model.filtered ? 'Task' : undefined);
          break;
        }
        case 'session-end': {
          model.sessionAlive = false;
          real.endSession();
          break;
        }
      }

      real.checkInvariants(model);
    },
  };
}

describe('useTaskStatusTransition mounted board property tests', () => {
  beforeEach(() => {
    listTasksMock.mockReset();
    updateTaskStatusMock.mockReset();
    notifyErrorMock.mockReset();
  });

  it('preserves uniqueness, pure server cache references, send bounds, and convergence when settled', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.commands(
          BOARD_EVENTS.map((event) => fc.constant(commandFor(event))),
          { maxCommands: 12 },
        ),
        async (commands) => {
          listTasksMock.mockReset();
          updateTaskStatusMock.mockReset();
          notifyErrorMock.mockReset();
          const real = await mountBoardPropertyHarness();
          const model: BoardModel = {
            presses: 0,
            sessionAlive: true,
            filtered: false,
            serverStatus: { c1: 'backlog', c2: 'todo' },
          };
          try {
            await fc.asyncModelRun(() => ({ model, real }), commands);

            if (model.sessionAlive) {
              // Settle every remaining write as accepted and re-read all columns from the server.
              while (real.pendingWrites.length > 0) {
                const pending = real.pendingWrites.shift();
                if (!pending) break;
                const key = pending.taskId as 'c1' | 'c2';
                model.serverStatus[key] = pending.target;
                real.serverTasks[key] = { ...real.serverTasks[key], status: pending.target };
                await act(async () => {
                  pending.resolve({ ...real.serverTasks[key], source: null });
                  await Promise.resolve();
                });
              }
              real.setNextOverride(null);
              if (model.filtered) {
                real.switchScope(undefined);
              }
              await act(async () => {
                await Promise.all(
                  real.hook.result.current.board.columns.map((c) => c.query.refetch()),
                );
              });

              // Once everything is settled and re-read, board equals server exactly.
              await waitFor(() => {
                for (const col of real.hook.result.current.board.columns) {
                  const expectedIds = Object.entries(model.serverStatus)
                    .filter(([, status]) => status === col.status)
                    .map(([id]) => id)
                    .sort();
                  const actualIds = col.items.map((t) => t.id).sort();
                  expect(actualIds).toEqual(expectedIds);
                  expect(col.total).toBe(expectedIds.length);
                }
              });
            }
          } finally {
            await real.dispose();
          }
        },
      ),
      { seed: 5005, numRuns: 30 },
    );
  }, 60_000);

  it('settles gestures across lost answers, intervening writes and reconnect', async () => {
    await fc.assert(fc.asyncProperty(
      fc.constantFrom('doing', 'review'),
      fc.boolean(),
      fc.boolean(),
      async (otherStatus, loseReplay, replaceDuringReplay) => {
        updateTaskStatusMock.mockReset();
        const real = await mountBoardPropertyHarness();
        const { hook, client, serverTasks, pendingWrites } = real;
        const lost = new Error('Connection lost');
        const outcomes = new Map<string, 'pending' | 'done' | 'error'>();
        const press = async (name: string, status: TaskStatus) => {
          outcomes.set(name, 'pending');
          await act(async () => {
            void hook.result.current.transition.mutateAsync({ task: serverTasks.c1, status })
              .then(() => outcomes.set(name, 'done'), () => outcomes.set(name, 'error'));
          });
        };
        const take = () => {
          const write = pendingWrites.shift();
          if (!write) throw new Error('Expected a dispatched request');
          return write;
        };
        const confirm = (status: TaskStatus, day: number) => {
          serverTasks.c1 = { ...serverTasks.c1, status, updated_at: `2026-12-0${day}T00:00:00.000Z` };
          return { ...serverTasks.c1, source: null };
        };
        const readBoard = async () => {
          await act(async () => {
            await Promise.all(hook.result.current.board.columns.map((column) => column.query.refetch()));
          });
        };
        try {
          await press('first', 'todo');
          const first = take();
          const receipt = confirm('todo', 2);
          await act(async () => { first.reject(lost); });
          expect(outcomes.get('first')).toBe('error');

          const colleague = confirm(otherStatus, 3);
          await act(async () => {
            await client.fetchQuery({ queryKey: ['task', colleague.id], queryFn: async () => colleague });
          });
          await press('queued', 'reopened');
          const replay = take();
          expect(updateTaskStatusMock.mock.calls[1]).toEqual(updateTaskStatusMock.mock.calls[0]);
          if (replaceDuringReplay) {
            await press('same-target', 'todo');
            expect(outcomes.get('queued')).toBe('done'); // Superseded.
            expect(outcomes.get('same-target')).toBe('pending');
          }
          const latest = replaceDuringReplay ? 'same-target' : 'queued';
          const target = replaceDuringReplay ? 'todo' : 'reopened';
          if (loseReplay) {
            await act(async () => { replay.reject(lost); });
            expect(outcomes.get(latest)).toBe('error');
            expect(hook.result.current.board.statusView.moves.get(colleague.id)?.at).not.toBe(Infinity);
            await readBoard();
            expect(hook.result.current.board.loaded.find(({ id }) => id === colleague.id)?.status).toBe(otherStatus);
            await press('online', target);
            const onlineReplay = take();
            expect(updateTaskStatusMock.mock.calls[2]).toEqual(updateTaskStatusMock.mock.calls[0]);
            await act(async () => { onlineReplay.resolve(receipt); });
          } else {
            await act(async () => { replay.resolve(receipt); });
          }

          const fresh = take();
          const active = loseReplay ? 'online' : latest;
          expect(outcomes.get(active)).toBe('pending');
          expect(fresh.target).toBe(target);
          const options = updateTaskStatusMock.mock.lastCall?.[2];
          expect(options?.ifMatch).toBe(colleague.updated_at);
          expect(options?.idempotencyKey).not.toBe(updateTaskStatusMock.mock.calls[0]?.[2]?.idempotencyKey);
          const saved = confirm(target, 4);
          await act(async () => { fresh.resolve(saved); });
          expect(outcomes.get(active)).toBe('done');
          expect([...outcomes.values()]).not.toContain('pending');
          expect(hook.result.current.board.statusView.moves.get(saved.id)?.at).not.toBe(Infinity);
          await readBoard();
          expect(hook.result.current.board.loaded.find(({ id }) => id === saved.id)?.status).toBe(saved.status);
          expect(pendingWrites).toEqual([]);
        } finally {
          await real.dispose();
        }
      },
    ), { seed: 5005, numRuns: 16 });
  });

  it('measures one projectStatusColumns call for 7 columns of 200 cards and 5 intents', () => {
    const cols: ColumnServerInput[] = TASK_BOARD_STATUS_COLUMNS.map((status, ci) => ({
      status,
      at: 1,
      data: {
        pages: [
          {
            items: Array.from({ length: 200 }, (_, i) => makeTask(`${ci}-${i}`, status)),
            page: { total: 200, has_more: false },
          },
        ],
        pageParams: [undefined],
      },
    }));
    const intents: TaskStatusIntent[] = Array.from({ length: 5 }, (_, i) => ({
      id: `0-${i}`,
      target: 'todo',
      at: 2,
    }));
    const view = fixtureView(cols, intents);
    for (let i = 0; i < 50; i += 1) projectStatusColumns(cols, view);
    const runs = 1000;
    const t0 = performance.now();
    for (let i = 0; i < runs; i += 1) projectStatusColumns(cols, view);
    const elapsed = performance.now() - t0;
    console.info(`[perf] projectStatusColumns 7x200x5: ${(elapsed / runs).toFixed(4)} ms/call (${runs} runs in ${elapsed.toFixed(1)} ms)`);
    expect(elapsed / runs).toBeLessThan(10);
  });
});
