import type { ListTasksResponse, TaskDetailDto, TaskDto, TaskStatus } from '@ap/feature-shared';
import { QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import fc from 'fast-check';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { configureApiClient } from '../../../../lib/api/client';
import type { getTask, listTasks, updateTaskStatus } from '../../../../lib/api/tasks';
import { ApiError } from '../../../../lib/api/types';
import { taskDetailQueryOptions } from '../../../../lib/cross-system/taskDetailQueryOptions';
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

const { getTaskMock, listTasksMock, notifyErrorMock, updateTaskStatusMock } = vi.hoisted(() => ({
  getTaskMock: vi.fn<typeof getTask>(),
  listTasksMock: vi.fn<typeof listTasks>(),
  notifyErrorMock: vi.fn(),
  updateTaskStatusMock: vi.fn<typeof updateTaskStatus>(),
}));

vi.mock('../../../../lib/api/tasks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/tasks')>()),
  getTask: getTaskMock,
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
  const placements: StatusView['placements'] = new Map(intents.filter(({ id, savedAt }) => (answers.get(id)?.at ?? 0) <= savedAt)
    .map(({ id, target, at }) =>
      [id, { task: makeTask(id, target), at, leftOut: 0, confirmed: 0 }]));
  return { placements, status: (task) => placements.get(task.id)?.task.status ?? answers.get(task.id)?.task.status ?? task.status,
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

        const view = fixtureView(columns, intents);
        const projected = projectStatusColumns(columns, view);
        const known = new Set(columns.flatMap(({ data }) =>
          (data?.pages ?? []).flatMap(({ items }) => items.map(({ id }) => id))));
        const visible = projected.flatMap(({ items }) => items.map(({ id }) => id));
        expect(new Set(visible).size).toBe(visible.length);
        expect(new Set(visible)).toEqual(known);
        for (const { status, items } of projected) for (const task of items) expect(view.status(task)).toBe(status);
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
      fc.constantFrom('unanswered', 'placeholder', 'before-send', 'partial-after-send', 'observed', 'newer-source'),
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
        if (event === 'unanswered') target.data = undefined;
        if (event === 'placeholder') target.at = -1;
        if (event === 'newer-source') source.at = 6;
        else {
          backlog.ids = ['stays'];
          backlog.total = sourceUnloaded + 1;
          todo.ids = event === 'unanswered' ? ['moving'] : ['moving', 'other'];
          // An earlier search with unread pages may already count the card.
          const counted = event === 'placeholder' && targetUnloaded > 0;
          todo.total = event === 'unanswered' ? undefined : targetUnloaded + (counted ? 1 : 2);
        }
        if (event === 'partial-after-send') {
          target.at = 4;
          target.data = makeColumn('todo', 4, ['other'], targetUnloaded + 2).data;
        }
        if (event === 'observed') {
          target.at = 6;
          target.data = makeColumn('todo', 6, ['moving', 'other'], targetUnloaded + 2).data;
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

/** A held read answers late; the server saw its Tasks when it started, or only at the release. */
type Hold = 'no' | 'answer' | 'question';
const SURFACES = ['drag', 'next', 'select'] as const;
type TaskId = 'c1' | 'c2';
type ModelEvent =
  | { kind: 'press'; surface: (typeof SURFACES)[number]; id: TaskId; target: TaskStatus }
  | { kind: 'commit' | 'answer' | 'lost' | 'lost after commit' | 'denied' | 'colleague'; id: TaskId; target: TaskStatus }
  | { kind: 'grant lost' | 'grant back'; id: TaskId; target: TaskStatus }
  | { kind: 'read'; column: number; tail: boolean; hold: Hold }
  | { kind: 'group by'; statusGrouping: boolean }
  | { kind: 'release' | 'hold lists' | 'hold exact reads' | 'read detail' | 'refuse detail' | 'session end' };

const statusArb = fc.constantFrom<TaskStatus>('backlog', 'todo', 'doing');
const idArb = fc.constantFrom<TaskId>('c1', 'c2');
const pressArb = fc.record({
  kind: fc.constant('press' as const), surface: fc.constantFrom(...SURFACES), id: idArb, target: statusArb,
});
const singleArb: fc.Arbitrary<ModelEvent> = fc.oneof(
  { weight: 5, arbitrary: pressArb },
  { weight: 6, arbitrary: fc.record({
    kind: fc.constantFrom('commit' as const, 'answer' as const, 'answer' as const, 'lost' as const, 'lost after commit' as const, 'denied' as const, 'colleague' as const),
    id: idArb, target: statusArb,
  }) },
  { weight: 4, arbitrary: fc.record({
    kind: fc.constant('read' as const), column: fc.nat({ max: 2 }), tail: fc.boolean(), hold: fc.constantFrom<Hold>('no', 'answer', 'question'),
  }) },
  { weight: 2, arbitrary: fc.record({
    kind: fc.constantFrom('grant lost' as const, 'grant lost' as const, 'grant back' as const), id: idArb, target: statusArb,
  }) },
  { weight: 3, arbitrary: fc.record({ kind: fc.constantFrom('release' as const, 'hold exact reads' as const, 'read detail' as const, 'refuse detail' as const) }) },
  { weight: 3, arbitrary: fc.record({ kind: fc.constant('group by' as const), statusGrouping: fc.boolean() }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('session end' as const) }) },
);
const COLUMNS = ['backlog', 'todo', 'doing'] as const;
/**
 * A press the server handles while its target column answers late, with the lists before the receipt. Then the person may
 * look at another grouping and come back, and may press the card again where it is drawn.
 */
const movedArb = fc.record({
  press: pressArb, hold: fc.constantFrom<Hold>('no', 'answer', 'question'), regroup: fc.boolean(),
  again: fc.option(fc.record({ press: pressArb, outcome: fc.constantFrom('answer' as const, 'denied' as const) }), { nil: undefined }),
}).map(({ press, hold, regroup, again }): ModelEvent[] => {
  const { id, target } = press;
  const list = (column: number, held: Hold = 'no'): ModelEvent => ({ kind: 'read', column, tail: false, hold: held });
  const others = [0, 1, 2].filter((column) => COLUMNS[column] !== target);
  return [
    press,
    { kind: 'commit', id, target },
    list(COLUMNS.findIndex((status) => status === target), hold),
    ...others.map((column) => list(column)),
    ...(regroup ? [{ kind: 'group by' as const, statusGrouping: false }] : []),
    { kind: 'answer', id, target },
    ...(regroup ? [list(0), { kind: 'group by' as const, statusGrouping: true }] : []),
    ...(again ? [{ ...again.press, id }, { kind: again.outcome, id, target }] : []),
  ];
});
/** The refusal of a cached or moved Task, before any list answers. */
const refusedArb = idArb.map((id): ModelEvent[] => [
  { kind: 'hold lists' }, { kind: 'grant lost', id, target: 'todo' }, { kind: 'read detail' }, { kind: 'release' },
]);
const eventsArb = fc.array(fc.oneof(
  { weight: 12, arbitrary: singleArb.map((event) => [event]) },
  { weight: 2, arbitrary: movedArb },
  { weight: 2, arbitrary: refusedArb },
), { minLength: 3, maxLength: 16 }).map((groups) => groups.flat());

// Every server answer carries the order in which its read started, so the model can judge what the cache holds.
type Stamped = { seq: number };
/** `committed` is the receipt of a request the server handled while its answer is on the way, or null when it was stale. */
type Write = { status: TaskStatus; ifMatch: string; committed?: TaskDto | null; resolve: (value: TaskDetailDto) => void; reject: (error: unknown) => void };
const HIDDEN = 50;

async function mountModel(holdFirst: readonly TaskStatus[]) {
  let currentSession = true;
  configureApiClient({ basePath: '', isSessionCurrent: () => currentSession });
  const client = createFeatureQueryClient();
  client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } });
  const scope: TaskBoardScope = { managedSystem: undefined, q: undefined, publicUpdate: undefined };
  const filters: TaskBoardServerFilters = {};
  const caches = { mode: 'status' as const, summaryScope: scope,
    columnKey: (status: TaskStatus) => taskBoardColumnKey(scope, filters, status) };
  const openKey = taskBoardColumnKey(scope, filters, 'open');
  const openCaches = { mode: 'open' as const, summaryScope: scope, openKey };
  const columnAnswer = (status: TaskStatus) =>
    client.getQueryData<{ pages: (ListTasksResponse & Stamped)[] }>(caches.columnKey(status))?.pages[0];
  const openAnswer = () => client.getQueryData<ListTasksResponse & Stamped>(openKey);
  let manualWrites = 0;
  const unsubscribe = client.getQueryCache().subscribe((event) => {
    if (event.type !== 'updated') return;
    const { query, action } = event;
    if (action.type === 'success' && action.manual) manualWrites += 1;
    const id = query.queryKey[1];
    if (query.queryKey[0] === 'task' && typeof id === 'string') {
      const { error } = query.state;
      if (error instanceof ApiError && refusals.get(id) !== error) {
        refusals.set(id, error);
        refusedAt.set(id, ++seq);
        pressed.delete(id);
        leftOutAt.delete(id);
      }
    }
    for (const { task } of reads()) see(task);
    if (id === 'board' && action.type === 'success') {
      const { status } = query.queryKey[2] as { status: TaskStatus | 'open' };
      const answer = query.state.data as ListTasksResponse | { pages: ListTasksResponse[] };
      const items = 'pages' in answer ? answer.pages.flatMap((page) => page.items) : answer.items;
      for (const known of pressed.keys()) {
        if (items.some((task) => task.id === known)) continue;
        // The list that should hold the card, or the one it goes back to if its open save fails, answers without it.
        if (status !== 'open' && status !== statusOf(known) && status !== pressed.get(known)?.newest.status) continue;
        leftOutAt.set(known, ++seq);
        leftOut.set(known, (leftOut.get(known) ?? 0) + 1);
      }
    }
  });
  let seq = 0;
  let day = 1;
  let refuseDetail = false;
  let holdExact = false;
  const server: Record<TaskId, TaskDto> = { c1: makeTask('c1', 'backlog'), c2: makeTask('c2', 'todo') };
  const writes = new Map<string, Write[]>();
  const tails = new Set<TaskStatus>();
  const held = new Map<TaskStatus | 'open', Hold>(holdFirst.map((status) => [status, 'answer']));
  const revoked = new Set<string>();
  let releases: (() => void)[] = [];
  // What the model knows of a Task beside the reads in the cache.
  const saving = new Map<string, { from: TaskStatus; target: TaskStatus; seq: number }>();
  const refusedAt = new Map<string, number>();
  const refusals = new Map<string, ApiError>();
  /** The last press of each Task since it was last refused; `moved` is false when its save failed. */
  const pressed = new Map<string, { seq: number; moved: boolean; newest: TaskDto }>();
  /** The newest version that a read or a receipt gave since the press. */
  const see = (task: TaskDto) => {
    const press = pressed.get(task.id);
    if (press && task.updated_at >= press.newest.updated_at) press.newest = task;
  };
  const statusOf = (id: string) => {
    const press = pressed.get(id);
    return (press && saving.get(id)?.target) ?? (press?.newest ?? newestRead(id)?.task)?.status;
  };
  /** When a list that had to hold a pressed Task last answered without it, and how often that happened. */
  const leftOutAt = new Map<string, number>();
  const leftOut = new Map<string, number>();
  const exact = { calls: new Map<string, number>(), started: new Map<string, number>(), open: new Map<string, number>(), atOnce: 0 };
  const wait = () => new Promise<void>((resolve) => { releases.push(resolve); });

  listTasksMock.mockImplementation(async ({ status, status_group: group } = {}) => {
    const started = ++seq;
    const hold = held.get(status ?? 'open');
    if (hold === 'question') await wait();
    const items = Object.values(server).filter((task) => (group === 'open' || task.status === status) && !revoked.has(task.id));
    // A long column counts its Tasks, and has them on a page that was not read.
    const tail = status !== undefined && tails.has(status);
    const answer = { seq: started, items: tail ? [] : items, page: { total: items.length + (tail ? HIDDEN : 0), has_more: tail, cursor: 'next' } };
    if (hold === 'answer') await wait();
    return answer;
  });
  getTaskMock.mockImplementation(async (id) => {
    const answer = { ...server[id as TaskId], source: null, seq: ++seq };
    const refuse = revoked.has(id) || (id === 'c1' && refuseDetail);
    if (id === 'c1') refuseDetail = false;
    exact.calls.set(id, (exact.calls.get(id) ?? 0) + 1);
    exact.started.set(id, answer.seq);
    exact.open.set(id, (exact.open.get(id) ?? 0) + 1);
    // The drawer may restart its own read of c1. Nothing else asks twice at a time.
    if (id === 'c2') exact.atOnce = Math.max(exact.atOnce, exact.open.get(id) ?? 0);
    if (holdExact) await wait();
    exact.open.set(id, (exact.open.get(id) ?? 0) - 1);
    if (refuse) throw new ApiError(404, { code: 'not_found.record', message: 'missing' });
    return answer;
  });
  updateTaskStatusMock.mockImplementation((id, status, { ifMatch }) => new Promise((resolve, reject) => {
    writes.set(id, [...(writes.get(id) ?? []), { status, ifMatch, resolve, reject }]);
  }));

  const detailKey = ['task', 'c1'] as const;
  let statusGrouping = true;
  const hook = renderHook(() => {
    const detail = useQuery(taskDetailQueryOptions('c1'));
    const board = useTaskBoardData({ scope, filters, statusGrouping, detail: detail.data });
    return { board, moves: useTaskStatusTransition(statusGrouping ? caches : openCaches, String(statusGrouping)), drawer: useTaskStatusTransition({ mode: 'detail', detailKey }) };
  }, { wrapper: ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  ) });
  // Query results reach React on a timer, and a reconciliation can start a read from a read.
  const settle = async () => {
    for (let turn = 0; turn < 8; turn += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  };
  await settle();

  function reads() {
    const columns = TASK_BOARD_STATUS_COLUMNS.flatMap((status) => {
      const answer = columnAnswer(status);
      return answer ? answer.items.map((task) => ({ task, seq: answer.seq })) : [];
    });
    const details = ['c1', 'c2'].flatMap((id) => client.getQueryData<TaskDetailDto & Stamped>(['task', id]) ?? []);
    const open = openAnswer();
    return [...columns, ...(open?.items.map((task) => ({ task, seq: open.seq })) ?? []), ...details.map((task) => ({ task, seq: task.seq }))];
  }
  function newestRead(id: string) {
    return reads().filter((read) => read.task.id === id && read.seq > (refusedAt.get(id) ?? 0))
      .sort((a, b) => a.task.updated_at.localeCompare(b.task.updated_at) || a.seq - b.seq).at(-1);
  }
  function check() {
    const { board } = hook.result.current;
    expect(manualWrites).toBe(0);
    for (const id of ['c1', 'c2']) {
      expect(writes.get(id)?.length ?? 0).toBeLessThanOrEqual(1);
      expect(board.statusView.saving(id)).toBe(saving.has(id));
      expect(saving.has(id)).toBe((writes.get(id)?.length ?? 0) === 1);
    }
    const drawn = (id: TaskId) => board.columns.filter(({ items }) => items.some((task) => task.id === id)).map(({ status }) => status);
    const totals = new Map(TASK_BOARD_STATUS_COLUMNS.map((status) => [status, columnAnswer(status)?.page?.total]));
    const add = (status: TaskStatus, cards: number) => totals.set(status, (totals.get(status) ?? 0) + cards);
    for (const id of ['c1', 'c2'] as const) {
      const rows = TASK_BOARD_STATUS_COLUMNS.filter((status) => columnAnswer(status)?.items.some((task) => task.id === id));
      const listed = statusGrouping ? rows.length > 0 : Boolean(openAnswer()?.items.some((task) => task.id === id));
      const refused = refusedAt.has(id) && !newestRead(id);
      // The person pressed the card or a list holds it, and nobody has refused it.
      const wanted = !refused && (pressed.has(id) || listed);
      const status = statusOf(id);
      const left = leftOutAt.get(id);
      if (left !== undefined && wanted && !listed && (statusGrouping || openAnswer()) && client.isFetching({ queryKey: ['task', id] }) === 0) {
        // Only a read of the Task that started after a list left it out can keep the card.
        expect([id, exact.started.get(id) ?? 'no exact read']).toEqual([id, expect.any(Number)]);
        expect(exact.started.get(id)).toBeGreaterThan(left);
      }
      if (!statusGrouping) {
        const cards = board.openItems.filter((task) => task.id === id);
        expect([id, cards.map((task) => task.status)]).toEqual([id, wanted && openAnswer() ? [status] : []]);
        continue;
      }
      expect([id, drawn(id)]).toEqual([id, wanted ? [status] : []]);
      const answer = wanted && status && columnAnswer(status);
      // The card a page does not hold counts, unless the unread pages of an answer after the press may hold it.
      const press = pressed.get(id);
      if (answer && !rows.includes(status) && (!answer.page?.has_more || (press?.moved && answer.seq < press.seq))) add(status, 1);
      for (const row of rows) if (!wanted || row !== status) add(row, -1);
    }
    // A Task whose drawer is closed is read at most once for each list that left it out.
    expect(exact.atOnce).toBeLessThanOrEqual(1);
    expect(exact.calls.get('c2') ?? 0).toBeLessThanOrEqual((leftOut.get('c2') ?? 0) + asked);
    if (statusGrouping) expect(board.columns.map(({ status, total }) => [status, total])).toEqual([...totals]);
    expect(board.loaded).toHaveLength(statusGrouping ? board.columns.flatMap(({ items }) => items).length : board.openItems.length);
  }

  const commit = (id: TaskId, status: TaskStatus) => {
    day += 1;
    server[id] = { ...server[id], status, updated_at: new Date(Date.UTC(2026, 11, day)).toISOString() };
    return server[id];
  };
  // The server handles a request once; its answer can come later.
  const handle = (id: TaskId, write: Write) =>
    (write.committed ??= !revoked.has(id) && write.ifMatch === server[id].updated_at ? commit(id, write.status) : null);
  const outcomes: { settled: boolean }[] = [];
  let asked = 0;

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
        const newest = pressed.get(id)?.newest ?? newestRead(id)?.task;
        const sends = !saving.has(id) && newest !== undefined && newest.status !== target;
        const before = updateTaskStatusMock.mock.calls.length;
        if (sends) {
          saving.set(id, { from: newest.status, target, seq: ++seq });
          pressed.set(id, { seq, moved: true, newest });
          leftOutAt.delete(id);
        }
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
        if (receipt && event.kind === 'answer') see(receipt);
        const press = pressed.get(event.id);
        if (press) press.moved = Boolean(receipt) && event.kind === 'answer';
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
      case 'group by':
        statusGrouping = event.statusGrouping;
        hook.rerender();
        break;
      case 'read': {
        if (!statusGrouping) {
          held.set('open', event.hold);
          await act(async () => { void board.openSet.refetch(); });
          break;
        }
        const column = board.columns[event.column as 0 | 1 | 2];
        tails[event.tail ? 'add' : 'delete'](column.status);
        held.set(column.status, event.hold);
        await act(async () => { void column.query.refetch(); });
        break;
      }
      case 'grant lost':
      case 'grant back':
        revoked[event.kind === 'grant lost' ? 'add' : 'delete'](event.id);
        break;
      case 'hold lists':
        for (const status of [...TASK_BOARD_STATUS_COLUMNS, 'open'] as const) held.set(status, 'question');
        break;
      case 'hold exact reads':
        holdExact = true;
        break;
      case 'release':
        await act(async () => {
          held.clear();
          holdExact = false;
          for (const release of releases) release();
          releases = [];
        });
        break;
      case 'refuse detail':
      case 'read detail':
        refuseDetail = event.kind === 'refuse detail';
        await act(async () => { void client.refetchQueries({ queryKey: detailKey, exact: true }); });
        // Another surface, such as a linked detail, can read the Task the drawer does not show.
        if (revoked.has('c2')) {
          asked += 1;
          await act(async () => { void client.fetchQuery({ ...taskDetailQueryOptions('c2'), staleTime: 0 }).catch(() => undefined); });
        }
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
    hook, server, revoked, saving, writes, outcomes, run, check, settle,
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

const read = (column: number): ModelEvent => ({ kind: 'read', column, tail: false, hold: 'no' });
const on = (kind: 'commit' | 'answer' | 'denied' | 'colleague' | 'grant lost', target: TaskStatus, id: TaskId = 'c1'): ModelEvent => ({ kind, id, target });
const drag = (target: TaskStatus, id: TaskId = 'c1'): ModelEvent => ({ kind: 'press', surface: 'drag', id, target });
const select = (target: TaskStatus): ModelEvent => ({ kind: 'press', surface: 'select', id: 'c1', target });
const release: ModelEvent = { kind: 'release' };
const FIXED_CASES: [ModelEvent[], TaskStatus[]][] = [
  // C22: a colleague moves the card after the save, or before a press in the drawer. Then its grant is lost.
  [[drag('todo'), on('commit', 'todo'), on('answer', 'todo'), on('colleague', 'doing'), read(0), { kind: 'read detail' }, on('grant lost', 'doing'), release, read(2)], ['doing']],
  [[on('colleague', 'doing'), read(2), read(0), on('colleague', 'todo'), { kind: 'read detail' }, select('backlog'), read(2), on('denied', 'todo'), on('grant lost', 'todo'), release, read(1)], ['todo']],
  // C23: the first omission of a Task whose drawer is closed, during its save and after it.
  [[drag('doing', 'c2'), on('commit', 'doing', 'c2'), read(1)], ['doing']],
  [[drag('backlog', 'c2'), on('commit', 'backlog', 'c2'), on('answer', 'backlog', 'c2'), on('grant lost', 'backlog', 'c2'), read(0)], []],
  // A colleague moves it during its save, and its grant is lost before the save is denied.
  [[drag('backlog', 'c2'), on('colleague', 'doing', 'c2'), read(2), on('grant lost', 'doing', 'c2'), read(2), on('denied', 'backlog', 'c2')], []],
  // A colleague moves the card on to To do, which has no first answer, and then Doing drops it.
  [[drag('doing'), on('commit', 'doing'), on('answer', 'doing'), read(2), on('colleague', 'todo'), { kind: 'read detail' }, read(2)], ['todo']],
  [[on('colleague', 'doing'), read(2), read(0), on('colleague', 'todo'), { kind: 'read detail' }, drag('backlog'), on('denied', 'todo')], ['todo']],
];

describe('one status save per Task', () => {
  beforeEach(() => notifyErrorMock.mockReset());

  it('draws the newest known status and never holds a Task without an open request, in any order of events', async () => {
    await fc.assert(fc.asyncProperty(eventsArb, fc.constantFrom<TaskStatus[]>([], ['todo'], ['todo', 'doing']), async (events, holdFirst) => {
      const model = await mountModel(holdFirst);
      try {
        model.check();
        for (const event of events) {
          await model.run(event);
          if (event.kind !== 'session end') {
            model.check();
            continue;
          }
          const { statusView } = model.hook.result.current.board;
          expect(statusView.placements.size).toBe(0);
          expect(['c1', 'c2'].some(statusView.saving)).toBe(false);
          return;
        }
        // Every request answers, and the board ends as the server.
        model.openLists();
        await model.run({ kind: 'release' });
        await model.run({ kind: 'group by', statusGrouping: true });
        for (const id of ['c1', 'c2'] as const) await model.run({ kind: 'answer', id, target: 'todo' });
        await model.readEverything();
        await model.settle();
        model.check();
        expect(model.outcomes.every(({ settled }) => settled)).toBe(true);
        expect(model.hook.result.current.board.columns.map(({ status, items, total }) => [status, items.map(({ id }) => id).sort(), total]))
          .toEqual(TASK_BOARD_STATUS_COLUMNS.map((status) => {
            const ids = Object.values(model.server).filter((task) => task.status === status && !model.revoked.has(task.id)).map(({ id }) => id).sort();
            return [status, ids, ids.length];
          }));
      } finally {
        await model.dispose();
      }
    }), { seed: 5005, numRuns: 80, examples: FIXED_CASES });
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
