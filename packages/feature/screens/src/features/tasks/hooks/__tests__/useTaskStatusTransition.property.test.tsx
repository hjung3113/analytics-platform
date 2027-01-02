import type { ListTasksResponse, TaskDetailDto, TaskDto, TaskStatus } from '@ap/feature-shared';
import { QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import fc from 'fast-check';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { configureApiClient } from '../../../../lib/api/client';
import type { listTasks, updateTaskStatus } from '../../../../lib/api/tasks';
import { ApiError } from '../../../../lib/api/types';
import { createFeatureQueryClient } from '../../../../lib/query/query-client';
import {
  projectStatusColumns,
  type ColumnServerInput,
  type StatusView,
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

type FixtureMove = { id: string; target: TaskStatus; at: number; savedAt: number };

/** The projector's view of moves that stand until a read starts after `savedAt`. */
function fixtureView(columns: ColumnServerInput[], intents: FixtureMove[]): StatusView {
  const answers = new Map<string, { task: TaskDto; at: number }>();
  for (const { at, data } of columns) {
    for (const task of data?.pages.flatMap((page) => page.items) ?? []) {
      if (at > (answers.get(task.id)?.at ?? -1)) answers.set(task.id, { task, at });
    }
  }
  const moves = new Map(intents.filter(({ id, savedAt }) => (answers.get(id)?.at ?? 0) <= savedAt)
    .map(({ id, target, at, savedAt }) => [id, { task: makeTask(id, target), status: target, at, answered: savedAt }]));
  return { moves, status: (task) => moves.get(task.id)?.status ?? answers.get(task.id)?.task.status ?? task.status,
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

        const intents: FixtureMove[] = rawIntents.map((intent) => ({
          id: intent.taskId,
          target: intent.status,
          at: intent.sentAt,
          savedAt: intent.sentAt + intent.confirmationDelay,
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
        const move: FixtureMove = { id: 'moving', target: 'todo', at: 3, savedAt: 5 };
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

const SURFACES = ['drag', 'next', 'select'] as const;
type TaskId = 'c1' | 'c2';
type ModelEvent =
  | { kind: 'press'; surface: (typeof SURFACES)[number]; id: TaskId; target: TaskStatus }
  | { kind: 'commit' | 'answer' | 'lost' | 'lost after commit' | 'denied' | 'colleague'; id: TaskId; target: TaskStatus }
  | { kind: 'read'; column: number; tail: boolean; hold: boolean }
  | { kind: 'release' | 'read detail' | 'refuse detail' | 'session end' };

const statusArb = fc.constantFrom<TaskStatus>('backlog', 'todo', 'doing');
const idArb = fc.constantFrom<TaskId>('c1', 'c2');
const pressArb = fc.record({
  kind: fc.constant('press' as const), surface: fc.constantFrom(...SURFACES), id: idArb, target: statusArb,
});
const eventArb: fc.Arbitrary<ModelEvent> = fc.oneof(
  { weight: 5, arbitrary: pressArb },
  { weight: 6, arbitrary: fc.record({
    kind: fc.constantFrom('commit' as const, 'answer' as const, 'answer' as const, 'lost' as const, 'lost after commit' as const, 'denied' as const, 'colleague' as const),
    id: idArb, target: statusArb,
  }) },
  { weight: 4, arbitrary: fc.record({
    kind: fc.constant('read' as const), column: fc.nat({ max: 2 }), tail: fc.boolean(), hold: fc.boolean(),
  }) },
  { weight: 3, arbitrary: fc.record({ kind: fc.constantFrom('release' as const, 'read detail' as const, 'refuse detail' as const) }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('session end' as const) }) },
);

// Every server answer carries the order in which its read started, so the model can judge what the cache holds.
type Stamped = { seq: number };
/** `committed` is the receipt of a request the server handled while its answer is on the way, or null when it was stale. */
type Write = { status: TaskStatus; ifMatch: string; committed?: TaskDto | null; resolve: (value: TaskDetailDto) => void; reject: (error: unknown) => void };
const HIDDEN = 50;

async function mountModel() {
  let currentSession = true;
  configureApiClient({ basePath: '', isSessionCurrent: () => currentSession });
  const client = createFeatureQueryClient();
  client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } });
  let manualWrites = 0;
  const unsubscribe = client.getQueryCache().subscribe((event) => {
    if (event.type === 'updated' && event.action.type === 'success' && event.action.manual) manualWrites += 1;
  });
  let seq = 0;
  let day = 1;
  let refuseDetail = false;
  const server: Record<TaskId, TaskDto> = { c1: makeTask('c1', 'backlog'), c2: makeTask('c2', 'todo') };
  const writes = new Map<string, Write[]>();
  const tails = new Set<TaskStatus>();
  const held = new Set<TaskStatus>();
  let releases: (() => void)[] = [];
  // What the model knows of a Task beside the reads in the cache.
  const saving = new Map<string, { from: TaskStatus; target: TaskStatus; seq: number; answered?: number }>();
  const saved = new Map<string, { from: TaskStatus; target: TaskStatus; seq: number; version: string; answered: number }>();
  const refusedAt = new Map<string, number>();

  listTasksMock.mockImplementation(async ({ status } = {}) => {
    const items = Object.values(server).filter((task) => task.status === status);
    // A long column counts its Tasks, and has them on a page that was not read.
    const tail = status !== undefined && tails.has(status);
    const answer = { seq: ++seq, items: tail ? [] : items, page: { total: items.length + (tail ? HIDDEN : 0), has_more: tail, cursor: 'next' } };
    if (status && held.has(status)) await new Promise<void>((resolve) => { releases.push(resolve); });
    return answer;
  });
  updateTaskStatusMock.mockImplementation((id, status, { ifMatch }) => new Promise((resolve, reject) => {
    writes.set(id, [...(writes.get(id) ?? []), { status, ifMatch, resolve, reject }]);
  }));

  const scope: TaskBoardScope = { managedSystem: undefined, q: undefined, publicUpdate: undefined };
  const filters: TaskBoardServerFilters = {};
  const caches = { mode: 'status' as const, summaryScope: scope,
    columnKey: (status: TaskStatus) => taskBoardColumnKey(scope, filters, status) };
  const detailKey = ['task', 'c1'] as const;
  const hook = renderHook(() => {
    const detail = useQuery({ queryKey: detailKey, queryFn: async () => {
      const answer = { ...server.c1, source: null, seq: ++seq };
      if (!refuseDetail) return answer;
      refuseDetail = false;
      refusedAt.set('c1', ++seq);
      throw new ApiError(403, { code: 'permission.denied', message: 'denied' });
    } });
    const board = useTaskBoardData({ scope, filters, statusGrouping: true, detail: detail.data });
    return { board, moves: useTaskStatusTransition(caches), drawer: useTaskStatusTransition({ mode: 'detail', detailKey }) };
  }, { wrapper: ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  ) });
  // Query results reach React on a timer, and a reconciliation can start a read from a read.
  const settle = async () => {
    for (let turn = 0; turn < 4; turn += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  };
  await settle();

  const columnAnswer = (status: TaskStatus) =>
    client.getQueryData<{ pages: (ListTasksResponse & Stamped)[] }>(caches.columnKey(status))?.pages[0];
  function reads() {
    const columns = TASK_BOARD_STATUS_COLUMNS.flatMap((status) => {
      const answer = columnAnswer(status);
      return answer ? answer.items.map((task) => ({ task, seq: answer.seq })) : [];
    });
    const detail = client.getQueryData<TaskDetailDto & Stamped>(detailKey);
    return detail ? [...columns, { task: detail, seq: detail.seq }] : columns;
  }
  function newestRead(id: string) {
    return reads().filter((read) => read.task.id === id && read.seq > (refusedAt.get(id) ?? 0))
      .sort((a, b) => a.task.updated_at.localeCompare(b.task.updated_at) || a.seq - b.seq).at(-1);
  }
  /** `saved` ends with a read of its version or a newer one, or with a refusal. */
  function forgetCarried() {
    for (const [id, save] of saved) {
      if ((newestRead(id)?.task.updated_at ?? '') >= save.version || save.seq < (refusedAt.get(id) ?? 0)) saved.delete(id);
    }
  }
  function check() {
    forgetCarried();
    const { board } = hook.result.current;
    expect(manualWrites).toBe(0);
    for (const id of ['c1', 'c2']) {
      expect(writes.get(id)?.length ?? 0).toBeLessThanOrEqual(1);
      expect(board.statusView.saving(id)).toBe(saving.has(id));
      expect(saving.has(id)).toBe((writes.get(id)?.length ?? 0) === 1);
    }
    const expected = new Map(TASK_BOARD_STATUS_COLUMNS.map((status) => [status, { ids: [] as string[], total: columnAnswer(status)?.page?.total }]));
    for (const id of ['c1', 'c2'] as const) {
      const rows = TASK_BOARD_STATUS_COLUMNS.filter((status) => columnAnswer(status)?.items.some((task) => task.id === id));
      const refusal = refusedAt.get(id) ?? 0;
      const save = saving.get(id);
      const move = save && save.seq > refusal ? save : saved.get(id);
      const read = newestRead(id);
      if (rows.length === 0 && refusal > 0 && !read) continue;
      // Without a row only a move puts a card on the board, and a later read of where it went decides.
      if (rows.length === 0) {
        if (!move) continue;
        const leftOut = columnAnswer(move.from)?.seq ?? 0;
        if ((columnAnswer(move.target)?.seq ?? 0) > (move.answered ?? (leftOut > move.seq ? leftOut : Infinity))) continue;
      }
      const source = rows.toSorted((a, b) => (columnAnswer(a)?.seq ?? 0) - (columnAnswer(b)?.seq ?? 0)).at(-1);
      const drawn = refusal > 0 && !read ? source : move?.target ?? read?.task.status;
      if (!drawn) throw new Error('A drawn card has a status');
      for (const status of rows) {
        const column = expected.get(status);
        if (column && status !== drawn) column.total = (column.total ?? 0) - 1;
      }
      const destination = expected.get(drawn);
      const answer = columnAnswer(drawn);
      if (!destination || !answer) throw new Error('Every column has an answer');
      destination.ids.push(id);
      if (!rows.includes(drawn) && (!answer.page?.has_more || (move && answer.seq < move.seq))) {
        destination.total = (destination.total ?? 0) + 1;
      }
    }
    expect(board.columns.map(({ status, items, total }) => ({ status, ids: items.map(({ id }) => id).sort(), total })))
      .toEqual([...expected].map(([status, { ids, total }]) => ({ status, ids, total })));
  }

  const commit = (id: TaskId, status: TaskStatus) => {
    day += 1;
    server[id] = { ...server[id], status, updated_at: new Date(Date.UTC(2026, 11, day)).toISOString() };
    return server[id];
  };
  // The server handles a request once; its answer can come later.
  const handle = (id: TaskId, write: Write) =>
    (write.committed ??= write.ifMatch === server[id].updated_at ? commit(id, write.status) : null);
  const outcomes: { settled: boolean }[] = [];

  async function run(next: ModelEvent) {
    // An answer goes to an open request when there is one.
    const open = [...writes].find(([, requests]) => requests.length > 0)?.[0] as TaskId | undefined;
    const event = 'id' in next && next.kind !== 'press' && !writes.get(next.id)?.length && open ? { ...next, id: open } : next;
    const { board, moves, drawer } = hook.result.current;
    switch (event.kind) {
      case 'press': {
        const { id, target } = event;
        const task = board.loaded.find((item) => item.id === id);
        if (!task) break;
        forgetCarried();
        const known = saved.get(id)?.target ?? newestRead(id)?.task.status;
        const sends = !saving.has(id) && known !== undefined && known !== target;
        const before = updateTaskStatusMock.mock.calls.length;
        if (sends) saving.set(id, { from: known, target, seq: ++seq });
        const press = event.surface === 'select' ? drawer : moves;
        const outcome = { settled: false };
        outcomes.push(outcome);
        await act(async () => {
          // The second press of the same turn never counts.
          for (const status of [target, 'review'] as const) {
            if (status === 'review' && !sends) continue;
            void press.mutateAsync({ task, status }).catch(() => undefined)
              .finally(() => { if (status === target) outcome.settled = true; });
          }
        });
        expect(updateTaskStatusMock.mock.calls.length - before).toBe(sends ? 1 : 0);
        expect(outcome.settled).toBe(!sends);
        break;
      }
      case 'commit': {
        const write = writes.get(event.id)?.[0];
        if (write) handle(event.id, write);
        break;
      }
      case 'answer':
      case 'lost':
      case 'lost after commit':
      case 'denied': {
        const write = writes.get(event.id)?.shift();
        const move = saving.get(event.id);
        if (!write || !move) break;
        saving.delete(event.id);
        const receipt = event.kind === 'answer' || event.kind === 'lost after commit' ? handle(event.id, write) : undefined;
        if (receipt && event.kind === 'answer' && move.seq > (refusedAt.get(event.id) ?? 0)) {
          saved.set(event.id, { ...move, version: receipt.updated_at, answered: ++seq });
        }
        await act(async () => {
          if (event.kind === 'denied') write.reject(new ApiError(403, { code: 'permission.denied', message: 'denied' }));
          else if (event.kind !== 'answer') write.reject(new Error('connection lost'));
          else if (receipt) write.resolve({ ...receipt, source: null });
          else write.reject(new ApiError(409, { code: 'conflict.stale_write', message: 'stale' }));
        });
        break;
      }
      case 'colleague':
        if (server[event.id].status !== event.target) commit(event.id, event.target);
        break;
      case 'read': {
        const column = board.columns[event.column as 0 | 1 | 2];
        tails[event.tail ? 'add' : 'delete'](column.status);
        held[event.hold ? 'add' : 'delete'](column.status);
        await act(async () => { void column.query.refetch(); });
        break;
      }
      case 'release':
        await act(async () => {
          held.clear();
          for (const release of releases) release();
          releases = [];
        });
        break;
      case 'refuse detail':
      case 'read detail':
        refuseDetail = event.kind === 'refuse detail';
        await act(async () => { await client.refetchQueries({ queryKey: detailKey, exact: true }); });
        break;
      case 'session end':
        await act(async () => {
          currentSession = false;
          client.clear();
        });
    }
    await settle();
  }

  return {
    hook, server, saving, writes, outcomes, run, check, settle,
    readEverything: () => act(async () => { await client.refetchQueries({ queryKey: ['tasks', 'board'] }); }),
    openLists: () => { tails.clear(); held.clear(); },
    dispose: async () => {
      unsubscribe();
      hook.unmount();
      await client.cancelQueries();
      client.clear();
      configureApiClient({ basePath: '' });
    },
  };
}

describe('one status save per Task', () => {
  beforeEach(() => notifyErrorMock.mockReset());

  it('draws the newest known status and never holds a Task without an open request, in any order of events', async () => {
    await fc.assert(fc.asyncProperty(fc.array(eventArb, { minLength: 3, maxLength: 14 }), async (events) => {
      const model = await mountModel();
      try {
        model.check();
        for (const event of events) {
          await model.run(event);
          if (event.kind !== 'session end') {
            model.check();
            continue;
          }
          const { statusView } = model.hook.result.current.board;
          expect(statusView.moves.size).toBe(0);
          expect(['c1', 'c2'].some(statusView.saving)).toBe(false);
          return;
        }
        // Every request answers, and the board ends as the server.
        model.openLists();
        await model.run({ kind: 'release' });
        for (const id of ['c1', 'c2'] as const) await model.run({ kind: 'answer', id, target: 'todo' });
        await model.readEverything();
        await model.settle();
        model.check();
        expect(model.outcomes.every(({ settled }) => settled)).toBe(true);
        expect(model.hook.result.current.board.columns.map(({ status, items, total }) => [status, items.map(({ id }) => id).sort(), total]))
          .toEqual(TASK_BOARD_STATUS_COLUMNS.map((status) => {
            const ids = Object.values(model.server).filter((task) => task.status === status).map(({ id }) => id).sort();
            return [status, ids, ids.length];
          }));
      } finally {
        await model.dispose();
      }
    }), { seed: 5005, numRuns: 60 });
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
    const intents: FixtureMove[] = Array.from({ length: 5 }, (_, i) => ({
      id: `0-${i}`,
      target: 'todo',
      at: 2,
      savedAt: 2,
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
