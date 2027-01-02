import type { listTasks } from '../../../../lib/api/tasks';
import { ApiError } from '../../../../lib/api/types';
import { createFeatureQueryClient } from '../../../../lib/query/query-client';
import type { ListTasksResponse, TaskDto } from '@ap/feature-shared';
import { onlineManager, QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { taskBoardColumnKey, useTaskBoardData, useTaskBoardSummary } from '../useTaskBoardData';
import { useTaskStatusTransition } from '../useTaskStatusTransition';

const { listTasksMock, notifyErrorMock, updateTaskStatusMock } = vi.hoisted(() => ({
  listTasksMock: vi.fn<typeof listTasks>(),
  notifyErrorMock: vi.fn(),
  updateTaskStatusMock: vi.fn(),
}));

vi.mock('../../../../lib/api/tasks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/tasks')>()),
  getTask: () => detailRead(),
  listTasks: listTasksMock,
  updateTaskStatus: updateTaskStatusMock,
}));

vi.mock('../../../../lib/host/host-seam', () => ({
  useHostSeam: () => ({ notifyError: notifyErrorMock }),
}));

const task = {
  id: '10000000-0000-0000-0000-000000000001',
  status: 'todo',
  updated_at: '2026-11-19T00:00:00.000Z',
} as TaskDto;
const detailKey = ['task', task.id] as const;
const writeError = new ApiError(500, {
  code: 'internal.unexpected',
  message: 'Temporary status write failure',
});

const backlogTask = { ...task, status: 'backlog' } as const;
const boardScope = { managedSystem: undefined, q: undefined, publicUpdate: undefined };
const filters = {};
const readBacklogTask = async (): Promise<TaskDto> => backlogTask;
const detailRead = vi.fn(readBacklogTask);

async function setupBoard({
  holdReview = false,
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
} = {}) {
  let finishReview!: (page: ListTasksResponse) => void;
  let reviewSignal: AbortSignal | undefined;
  listTasksMock.mockImplementation(async ({ status, limit, cursor, signal } = {}) => {
    if (holdReview && status === 'review') {
      reviewSignal = signal;
      return new Promise((resolve) => (finishReview = resolve));
    }
    return {
      items: status === 'backlog' && !cursor ? [backlogTask] : [],
      page: { total: 1, cursor: 'next', has_more: limit === 50 && status === 'backlog' && !cursor },
    };
  });
  const hook = renderHook(() => {
    const board = useTaskBoardData({ scope: boardScope, filters, statusGrouping: true });
    useTaskBoardSummary(boardScope);
    useQuery({ queryKey: detailKey, queryFn: detailRead, staleTime: 30_000 });
    const caches = {
      mode: 'status' as const,
      summaryScope: boardScope,
      columnKey: (status: TaskDto['status']) => taskBoardColumnKey(boardScope, filters, status),
    };
    return { board, mutation: useTaskStatusTransition(caches) };
  }, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  await waitFor(() => {
    expect(listTasksMock).toHaveBeenCalledTimes(10);
    expect(hook.result.current.board.loaded).toContainEqual(backlogTask);
  });
  await act(async () => { await hook.result.current.board.columns[0].query.fetchNextPage(); });
  listTasksMock.mockClear();
  detailRead.mockClear();
  return { ...hook, client, finishReview, reviewSignal };
}

function taskReads() {
  return listTasksMock.mock.calls.map(([options]) =>
    [options?.limit, options?.status, options?.cursor, options?.assignee],
  );
}

const moveReads = [
  [50, 'backlog', undefined, undefined],
  [50, 'backlog', 'next', undefined],
  [50, 'todo', undefined, undefined],
  [1, undefined, undefined, undefined],
  [1, undefined, undefined, 'unassigned'],
  [1, 'doing', undefined, undefined],
];

describe('useTaskStatusTransition board reconciliation', () => {
  beforeEach(() => {
    listTasksMock.mockReset();
    updateTaskStatusMock.mockReset().mockResolvedValue(backlogTask);
    detailRead.mockReset().mockImplementation(readBacklogTask);
  });
  afterEach(() => vi.useRealTimers());

  it.each(['receipt', 'refusal'] as const)('keeps a moved card the source list already left out, until its exact read refuses after the %s', async (end) => {
    const { result } = await setupBoard({ client: createFeatureQueryClient() });
    let finish!: (value: TaskDto) => void;
    let refuse!: (error: unknown) => void;
    updateTaskStatusMock.mockImplementationOnce(() => new Promise((resolve, reject) => { finish = resolve; refuse = reject; }));
    act(() => result.current.mutation.mutate({ task: backlogTask, status: 'todo' }));
    await waitFor(() => expect(result.current.board.columns[1].items).toHaveLength(1));
    listTasksMock.mockResolvedValue({ items: [], page: { total: 0, has_more: false } });
    await act(async () => { await result.current.board.columns[0].query.refetch(); });
    await waitFor(() => expect(result.current.board.columns[0].total).toBe(0));
    expect(result.current.board.columns[1].items.map(({ id }) => id)).toEqual([task.id]);

    // The lists still leave the Task out, so what ends the card is the read of the Task itself.
    detailRead.mockRejectedValue(new ApiError(404, { code: 'not_found.record', message: 'gone' }));
    await act(async () => {
      if (end === 'refusal') refuse(new ApiError(403, { code: 'permission.denied', message: 'denied' }));
      else finish({ ...backlogTask, status: 'todo', updated_at: '2026-12-01T00:00:00.000Z' });
    });
    await waitFor(() => expect(result.current.board.loaded).toHaveLength(0));
    expect(result.current.board.columns[1].total).toBe(0);
  });

  it('does not wake the board for an answer that holds no Task', async () => {
    const client = createFeatureQueryClient();
    const { result } = await setupBoard({ client });
    updateTaskStatusMock.mockImplementationOnce(() => new Promise(() => {}));
    act(() => result.current.mutation.mutate({ task: backlogTask, status: 'todo' }));
    await waitFor(() => expect(result.current.board.columns[1].items).toHaveLength(1));
    const before = result.current;
    await act(async () => { await client.fetchQuery({ queryKey: ['unrelated'], queryFn: async () => ({ value: 1 }) }); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(result.current).toBe(before);
  });

  it('sends nothing for a second press while the save runs, and the next press uses the receipt version', async () => {
    const { result } = await setupBoard();
    let finish!: (value: TaskDto) => void;
    updateTaskStatusMock.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    await act(async () => {
      result.current.mutation.mutate({ task: backlogTask, status: 'todo' });
      result.current.mutation.mutate({ task: backlogTask, status: 'doing' });
    });
    expect(updateTaskStatusMock).toHaveBeenCalledTimes(1);
    expect(result.current.board.columns[1].items.map(({ id }) => id)).toEqual([task.id]);
    expect(result.current.board.statusView.saving(task.id)).toBe(true);
    await act(async () => finish({ ...backlogTask, status: 'todo', updated_at: '2026-12-01T00:00:00.000Z' }));
    expect(updateTaskStatusMock).toHaveBeenCalledTimes(1);
    expect(result.current.board.statusView.saving(task.id)).toBe(false);
    await act(async () => { await result.current.mutation.mutateAsync({ task: backlogTask, status: 'doing' }); });
    expect(updateTaskStatusMock.mock.calls[1]).toEqual([
      task.id, 'doing', expect.objectContaining({ ifMatch: '2026-12-01T00:00:00.000Z' }),
    ]);
  });

  it.each([
    ['a lost connection', new Error('connection lost')],
    ['a server failure', writeError],
  ])('ends the save as failed after %s, reads everything again and replays nothing', async (_label, error) => {
    const { result } = await setupBoard({ client: createFeatureQueryClient() });
    notifyErrorMock.mockClear();
    updateTaskStatusMock.mockRejectedValueOnce(error);
    const colleague = { ...backlogTask, status: 'review', updated_at: '2026-12-02T00:00:00.000Z' } as const;
    detailRead.mockResolvedValueOnce(colleague);
    const move = { task: backlogTask, status: 'todo' } as const;
    await act(async () => { await expect(result.current.mutation.mutateAsync(move)).rejects.toBe(error); });
    await waitFor(() => expect(result.current.mutation.isReconciling).toBe(false));
    expect(notifyErrorMock).toHaveBeenCalledOnce();
    expect(result.current.board.columns[1].items).toEqual([]);
    expect(result.current.board.columns[3].items.map(({ id }) => id)).toEqual([task.id]);
    expect(taskReads().filter(([limit]) => limit === 50).map(([, status]) => status)).toEqual(
      expect.arrayContaining(['backlog', 'todo', 'doing', 'review', 'done', 'released', 'reopened']),
    );
    expect(detailRead).toHaveBeenCalledOnce();
    expect(updateTaskStatusMock).toHaveBeenCalledTimes(1);
    await act(async () => { await result.current.mutation.mutateAsync(move); });
    const [first, second] = updateTaskStatusMock.mock.calls;
    expect(second).toEqual([task.id, 'todo', expect.objectContaining({ ifMatch: colleague.updated_at })]);
    expect(second?.[2].idempotencyKey).not.toBe(first?.[2].idempotencyKey);
    expect(result.current.board.statusView.saving(task.id)).toBe(false);
  });

  it('sends at once offline, so a failed request cannot hold the Task until the connection is back', async () => {
    const { result } = await setupBoard();
    updateTaskStatusMock.mockRejectedValueOnce(new Error('offline'));
    onlineManager.setOnline(false);
    try {
      await act(async () => { result.current.mutation.mutate({ task: backlogTask, status: 'todo' }); });
      expect(updateTaskStatusMock).toHaveBeenCalledTimes(1);
      expect(result.current.board.statusView.saving(task.id)).toBe(false);
      expect(result.current.board.columns[0].items).toContainEqual(backlogTask);
    } finally {
      await act(async () => { onlineManager.setOnline(true); });
    }
    expect(updateTaskStatusMock).toHaveBeenCalledTimes(1);
  });

  it('keeps a newer read over a receipt that arrives after it', async () => {
    const { result, client } = await setupBoard({ client: createFeatureQueryClient() });
    let finish!: (value: TaskDto) => void;
    updateTaskStatusMock.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    act(() => result.current.mutation.mutate({ task: backlogTask, status: 'todo' }));
    detailRead.mockResolvedValueOnce({ ...backlogTask, status: 'doing', updated_at: '2026-12-02T00:00:00.000Z' });
    await act(async () => { await client.refetchQueries({ queryKey: detailKey, exact: true }); });
    expect(result.current.board.columns[1].items.map(({ id }) => id)).toEqual([task.id]);
    listTasksMock.mockImplementation(() => new Promise(() => {}));
    detailRead.mockImplementationOnce(() => new Promise(() => {}));
    await act(async () => finish({ ...backlogTask, status: 'todo', updated_at: '2026-12-01T00:00:00.000Z' }));
    expect(result.current.board.columns[2].items.map(({ id }) => id)).toEqual([task.id]);
    expect(result.current.board.columns[1].items).toEqual([]);
  });

  it('C12 a press during a save that ends stale is not completed later on the old status', async () => {
    const { result } = await setupBoard({ client: createFeatureQueryClient() });
    let rejectMove!: (error: Error) => void;
    updateTaskStatusMock.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectMove = reject; }));
    act(() => result.current.mutation.mutate({ task: backlogTask, status: 'todo' }));
    await act(async () => { await result.current.mutation.mutateAsync({ task: backlogTask, status: 'backlog' }); });
    expect(result.current.board.columns[1].items.map(({ id }) => id)).toEqual([task.id]);
    let answer!: (value: TaskDto) => void;
    detailRead.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    await act(async () => rejectMove(new ApiError(409, { code: 'conflict.stale_write', message: 'Stale' })));
    expect(result.current.board.columns[0].items.map(({ id }) => id)).toEqual([task.id]);
    await act(async () => answer({ ...backlogTask, status: 'doing', updated_at: '2026-12-02T00:00:00.000Z' }));
    await waitFor(() => expect(result.current.board.columns[2].items.map(({ id }) => id)).toEqual([task.id]));
    expect(updateTaskStatusMock).toHaveBeenCalledTimes(1);
  });

  it.each([[false, 0, 1], [true, 51, 51]] as const)(
    'C14 a save that ended leaves the card where a newer detail read says (partial destination: %s)',
    async (hasMore, serverTotal, total) => {
      const { result, client } = await setupBoard({ client: createFeatureQueryClient() });
      updateTaskStatusMock.mockResolvedValueOnce({ ...backlogTask, status: 'todo', updated_at: '2026-12-01T00:00:00.000Z' });
      // The source column keeps its old row: its refresh never answers.
      listTasksMock.mockImplementation(async ({ status } = {}) => status === 'backlog' ? new Promise(() => {})
        : { items: [], page: { total: status === 'doing' ? serverTotal : 0, has_more: status === 'doing' && hasMore, cursor: 'next' } });
      await act(async () => { await result.current.mutation.mutateAsync({ task: backlogTask, status: 'todo' }); });
      await act(async () => { await result.current.board.columns[2].query.refetch(); });
      detailRead.mockResolvedValueOnce({ ...backlogTask, status: 'doing', updated_at: '2026-12-02T00:00:00.000Z' });
      await act(async () => { await client.refetchQueries({ queryKey: detailKey, exact: true }); });
      const { columns, statusView } = result.current.board;
      expect(columns.map(({ items }) => items.length)).toEqual([0, 0, 1, 0, 0, 0, 0]);
      expect(columns[2].total).toBe(total);
      expect(statusView.saving(task.id)).toBe(false);
      expect(statusView.status(backlogTask)).toBe('doing');
    },
  );

  it('C10 draws the read-only correction without adding to a partial destination total', async () => {
    const { result, client } = await setupBoard({ client: createFeatureQueryClient() });
    listTasksMock.mockResolvedValueOnce({ items: [], page: { total: 51, has_more: true, cursor: 'next' } });
    await act(async () => { await result.current.board.columns[1].query.refetch(); });
    const moved = { ...backlogTask, status: 'todo', updated_at: '2026-12-01T00:00:00.000Z' } as const;
    detailRead.mockResolvedValueOnce(moved);
    await act(async () => { await client.refetchQueries({ queryKey: detailKey, exact: true }); });
    expect(result.current.board.columns[1].items).toEqual([{ ...backlogTask, status: 'todo' }]);
    expect(result.current.board.columns[1].total).toBe(51);
  });

  it('shows a later answer even when the acknowledged move still governs an older column answer', async () => {
    const { result } = await setupBoard({ client: createFeatureQueryClient() });
    const saved = { ...backlogTask, status: 'todo' } as const;
    const later = { ...saved, status: 'doing', updated_at: '2026-12-03T00:00:00.000Z' } as const;
    updateTaskStatusMock.mockResolvedValueOnce(saved);
    // Hold the detail too so Doing is the first post-save answer carrying the Task.
    detailRead.mockImplementationOnce(() => new Promise(() => {}));
    listTasksMock.mockImplementation(async ({ status } = {}) => status === 'doing'
      ? { items: [later], page: { total: 1, has_more: false } }
      : new Promise(() => {}));
    await act(async () => { await result.current.mutation.mutateAsync({ task: backlogTask, status: 'todo' }); });
    expect(result.current.board.columns[1].items.map((item) => item.id)).toEqual([saved.id]);
    await act(async () => { await result.current.board.columns[2].query.refetch(); });
    await waitFor(() => expect(result.current.board.columns[2].items).toEqual([later]));
    expect(result.current.board.columns[1].items).toHaveLength(0);
    expect(result.current.board.columns[1].total).toBe(1);
  });

  it('re-reads both touched columns, every summary, and the detail while marking other columns stale', async () => {
    const { result, client } = await setupBoard();
    await act(async () => { await result.current.mutation.mutateAsync({ task: backlogTask, status: 'todo' }); });
    await waitFor(() => expect(result.current.mutation.isReconciling).toBe(false));
    expect(taskReads()).toHaveLength(6);
    expect(taskReads()).toEqual(expect.arrayContaining(moveReads));
    expect(detailRead).toHaveBeenCalledOnce();
    for (const column of ['doing', 'review', 'done', 'released', 'reopened'] as const) {
      expect(client.getQueryCache().find({ queryKey: taskBoardColumnKey(boardScope, filters, column) })?.isStale()).toBe(true);
    }
  });

  it('re-reads all seven columns and three summaries after a stale write', async () => {
    const { result } = await setupBoard();
    updateTaskStatusMock.mockRejectedValueOnce(new ApiError(409, { code: 'conflict.stale_write', message: 'Stale' }));
    await act(async () => {
      await result.current.mutation.mutateAsync({ task: backlogTask, status: 'todo' }).catch(() => undefined);
    });
    await waitFor(() => expect(result.current.mutation.isReconciling).toBe(false));
    expect(taskReads()).toHaveLength(11);
    expect(taskReads()).toEqual(expect.arrayContaining([
      ...moveReads,
      ...['doing', 'review', 'done', 'released', 'reopened'].map((status) => [50, status, undefined, undefined]),
    ]));
  });

  it('re-reads the union of overlapping moves once at the deadline', async () => {
    const { result } = await setupBoard();
    let finishFirst!: (value: TaskDto) => void;
    let finishSecond!: (value: TaskDto) => void;
    updateTaskStatusMock.mockImplementationOnce(() => new Promise((resolve) => (finishFirst = resolve)))
      .mockImplementationOnce(() => new Promise((resolve) => (finishSecond = resolve)));
    const other = { ...backlogTask, id: 'second', status: 'todo' } as const;
    let first!: Promise<unknown>;
    let second!: Promise<unknown>;
    act(() => { first = result.current.mutation.mutateAsync({ task: backlogTask, status: 'todo' }); });
    await waitFor(() => expect(finishFirst).toBeTypeOf('function'));
    act(() => { second = result.current.mutation.mutateAsync({ task: other, status: 'doing' }); });
    await waitFor(() => expect(finishSecond).toBeTypeOf('function'));
    vi.useFakeTimers();
    await act(async () => {
      finishFirst(backlogTask);
      await first;
    });
    expect(listTasksMock).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(1_500); });
    const reads = taskReads();
    await act(async () => { finishSecond(other); await second; });
    expect(reads).toHaveLength(7);
    expect(reads).toEqual(expect.arrayContaining([...moveReads, [50, 'doing', undefined, undefined]]));
  });

  it.each(['saved', 'rejected'] as const)('keeps the server count when the source column was re-read without the moved card: %s', async (end) => {
    const { result } = await setupBoard();
    const stays = { ...backlogTask, id: 'stays' } as const;
    let finish!: (error?: unknown) => void;
    updateTaskStatusMock.mockImplementationOnce(() => new Promise((resolve, reject) => {
      finish = (error) => (error ? reject(error) : resolve({ ...backlogTask, status: 'todo', updated_at: '2026-12-01T00:00:00.000Z' }));
    }));
    let move!: Promise<unknown>;
    act(() => { move = result.current.mutation.mutateAsync({ task: backlogTask, status: 'todo' }).catch(() => undefined); });
    await waitFor(() => expect(finish).toBeTypeOf('function'));

    // The server has moved the card, but its answer to the write is still on the way.
    listTasksMock.mockImplementation(async ({ status } = {}) => ({
      items: status === 'backlog' ? [stays] : [], page: { total: status === 'backlog' ? 1 : 0, has_more: false },
    }));
    await act(async () => { await result.current.board.columns[0].query.refetch(); });
    await waitFor(() => expect(result.current.board.columns[0].items).toEqual([stays]));
    expect(result.current.board.columns[0].total).toBe(1);

    // No read answers any more, so what is seen next is what the end of the write left.
    listTasksMock.mockImplementation(() => new Promise(() => {}));
    await act(async () => { finish(end === 'rejected' ? writeError : undefined); await move; });
    // After a failure the card is back in the column it came from, until a read of the Task says otherwise.
    const back = end === 'rejected' ? [task.id] : [];
    expect(result.current.board.columns[0].items.map(({ id }) => id)).toEqual([...back, stays.id]);
    expect(result.current.board.columns[0].total).toBe(1 + back.length);
  });

  it('keeps the same cards array over a render that changed nothing', async () => {
    const { result, rerender } = await setupBoard();
    await waitFor(() => expect(result.current.board.columns[0].query.data?.pages).toHaveLength(2));
    const { columns, loaded } = result.current.board;
    rerender();
    expect(result.current.board.loaded).toBe(loaded);
    expect(result.current.board.columns[0].items).toBe(columns[0].items);
  });

  it('allows an unrelated first page to finish during a move', async () => {
    const { result, finishReview, reviewSignal } = await setupBoard({ holdReview: true });
    await act(async () => { await result.current.mutation.mutateAsync({ task: backlogTask, status: 'todo' }); });
    expect(reviewSignal?.aborted).toBe(false);
    await act(async () => finishReview({ items: [], page: { total: 9, has_more: false } }));
    await waitFor(() => expect(result.current.board.columns[3].total).toBe(9));
  });
});

function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(detailKey, task);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const hook = renderHook(
    () => useTaskStatusTransition({ mode: 'detail', detailKey }),
    { wrapper },
  );
  return { ...hook, client };
}

describe('useTaskStatusTransition detail errors', () => {
  beforeEach(() => {
    notifyErrorMock.mockReset();
    updateTaskStatusMock.mockReset();
  });

  it('keeps a mounted detail error available without a toast', async () => {
    updateTaskStatusMock.mockRejectedValueOnce(writeError);
    const { result, client } = setup();

    await act(async () => {
      await result.current
        .mutateAsync({ task, status: 'doing' })
        .catch(() => undefined);
    });

    expect(result.current.isError).toBe(true);
    expect(client.getQueryData(detailKey)).toMatchObject({ status: 'todo' });
    expect(notifyErrorMock).not.toHaveBeenCalled();
    client.clear();
  });

  it('toasts a detail write failure that arrives after the detail view unmounts', async () => {
    let rejectWrite!: (error: ApiError) => void;
    updateTaskStatusMock.mockImplementationOnce(
      () => new Promise((_resolve, reject) => (rejectWrite = reject)),
    );
    const { result, unmount, client } = setup();

    act(() => {
      void result.current.mutateAsync({ task, status: 'doing' }).catch(() => undefined);
    });
    await waitFor(() => expect(updateTaskStatusMock).toHaveBeenCalledOnce());
    unmount();

    await act(async () => {
      rejectWrite(writeError);
    });

    expect(client.getQueryData(detailKey)).toMatchObject({ status: 'todo' });
    expect(notifyErrorMock).toHaveBeenCalledOnce();
    expect(notifyErrorMock).toHaveBeenCalledWith(expect.any(String));
    client.clear();
  });
});
