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
import { nextReadOrder, readProvenance } from '../../../../lib/query/read-retention';
import { saveLedgerSize } from '../../../../lib/query/use-save-frame';
import {
  projectStatusColumns,
  type ColumnServerInput,
  type TaskStatusIntent,
} from '../projectTaskBoard';
import {
  TASK_BOARD_STATUS_COLUMNS,
  taskBoardColumnKey,
  taskBoardColumnOptions,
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

        const projected = projectStatusColumns(columns, intents);

        // 1. Every card appears at most once across the entire board.
        const seen = new Set<string>();
        for (const col of projected) {
          for (const item of col.items) {
            expect(seen.has(item.id)).toBe(false);
            seen.add(item.id);
          }
        }

        // 2. Count rule for every column.
        const latestIntent = new Map<string, TaskStatusIntent>();
        for (const intent of intents) latestIntent.set(intent.id, intent);

        const colHas = new Map<TaskStatus, Set<string>>();
        for (const col of columns) {
          const ids = new Set<string>();
          if (col.data) {
            for (const page of col.data.pages) {
              for (const item of page.items) ids.add(item.id);
            }
          }
          colHas.set(col.status, ids);
        }

        for (const col of columns) {
          const out = projected.find((p) => p.status === col.status);
          if (!out) throw new Error(`Missing projected column for ${col.status}`);
          if (!col.data) {
            expect(out.total).toBeUndefined();
            continue;
          }
          const rawTotal = col.data.pages[0]?.page?.total;
          if (rawTotal === undefined) throw new Error(`Missing total for ${col.status}`);
          const ids = colHas.get(col.status) ?? new Set<string>();
          const removed = [...ids].filter((id) => {
            const intent = latestIntent.get(id);
            if (!intent || intent.at < col.at) return false;
            const newerRow = columns.some((other) => other.at > intent.at && colHas.get(other.status)?.has(id));
            return newerRow || (intent.target !== col.status &&
              columns.some((other) => other.status === intent.target && other.data !== undefined));
          }).length;
          const added = out.items.filter((item) => {
            const intent = latestIntent.get(item.id);
            return !ids.has(item.id) && intent &&
              (col.at <= (intent.sentAt ?? intent.at) || !col.data?.pages.at(-1)?.page?.has_more);
          }).length;
          for (const item of out.items) {
            expect([...colHas.values()].some((held) => held.has(item.id))).toBe(true);
          }
          const expectedDelta = added - removed;
          expect(out.total).toBe(Math.max(0, rawTotal + expectedDelta));
        }
      }),
      { numRuns: 200 },
    );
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
  | 'fail-page-backlog'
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
  'fail-page-backlog',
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
      throw new ApiError(500, { code: 'internal.unexpected', message: 'page failed' });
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
        ensureColumn: (status: TaskStatus) =>
          client.ensureInfiniteQueryData(taskBoardColumnOptions(scope, filters, status)),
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
      expect(saveLedgerSize(client)).toBe(0);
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
    check: (model) => {
      if (!model.sessionAlive) return false;
      if (event === 'save-accept' || event === 'save-refuse' || event === 'save-stale' || event === 'save-offline') {
        return true;
      }
      return true;
    },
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
        case 'fail-page-backlog': {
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

              // Verify read provenance exists on the production query client.
              expect(readProvenance(real.client)).toBeDefined();
              void nextReadOrder();

              // Once everything is settled and re-read, board equals server exactly.
              await waitFor(() => {
                for (const col of real.hook.result.current.board.columns) {
                  const expectedIds = Object.values(real.serverTasks)
                    .filter((t) => t.status === col.status)
                    .map((t) => t.id)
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
    for (let i = 0; i < 50; i += 1) projectStatusColumns(cols, intents);
    const runs = 1000;
    const t0 = performance.now();
    for (let i = 0; i < runs; i += 1) projectStatusColumns(cols, intents);
    const elapsed = performance.now() - t0;
    console.info(`[perf] projectStatusColumns 7x200x5: ${(elapsed / runs).toFixed(4)} ms/call (${runs} runs in ${elapsed.toFixed(1)} ms)`);
    expect(elapsed / runs).toBeLessThan(10);
  });
});
