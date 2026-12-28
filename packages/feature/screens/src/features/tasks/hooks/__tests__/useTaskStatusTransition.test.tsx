import type { listTasks } from '../../../../lib/api/tasks';
import { createFeatureQueryClient } from '../../../../lib/query/query-client';
import { linkedTask } from '../../../../test/fixtures/finding-detail';
import { ApiError } from '../../../../lib/api/types';
import type { ListTasksResponse, TaskDto } from '@ap/feature-shared';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { taskBoardColumnKey, taskBoardColumnOptions, useTaskBoardData, useTaskBoardSummary } from '../useTaskBoardData';
import { useTaskStatusTransition } from '../useTaskStatusTransition';

const { listTasksMock, notifyErrorMock, updateTaskStatusMock } = vi.hoisted(() => ({
  listTasksMock: vi.fn<typeof listTasks>(),
  notifyErrorMock: vi.fn(),
  updateTaskStatusMock: vi.fn(),
}));

vi.mock('../../../../lib/api/tasks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/tasks')>()),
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
const detailRead = vi.fn(async () => backlogTask);

async function setupBoard({
  holdReview = false,
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  initialTasks = [backlogTask] as TaskDto[],
} = {}) {
  let finishReview!: (page: ListTasksResponse) => void;
  let reviewSignal: AbortSignal | undefined;
  listTasksMock.mockImplementation(async ({ status, limit, cursor, signal } = {}) => {
    if (holdReview && status === 'review') {
      reviewSignal = signal;
      return new Promise((resolve) => (finishReview = resolve));
    }
    return {
      items: status === 'backlog' && !cursor ? initialTasks : [],
      page: { total: initialTasks.length, cursor: 'next', has_more: limit === 50 && status === 'backlog' && !cursor },
    };
  });
  const hook = renderHook(() => {
    const board = useTaskBoardData({ scope: boardScope, filters, statusGrouping: true });
    useTaskBoardSummary(boardScope);
    useQuery({ queryKey: detailKey, queryFn: detailRead, staleTime: 30_000 });
    const caches = {
      mode: 'status' as const,
      summaryScope: boardScope,
      includesFallback: () => true,
      columnKey: (status: TaskDto['status']) => taskBoardColumnKey(boardScope, filters, status),
      ensureColumn: (status: TaskDto['status']) =>
        client.ensureInfiniteQueryData(taskBoardColumnOptions(boardScope, filters, status)),
    };
    return { board, mutation: useTaskStatusTransition(caches) };
  }, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  await waitFor(() => {
    expect(listTasksMock).toHaveBeenCalledTimes(10);
    expect(hook.result.current.board.loaded).toContainEqual(initialTasks[0]);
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
  });
  afterEach(() => vi.useRealTimers());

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

  it.each(['success', 'error'] as const)('keeps concurrent projections consistent with loaded values (%s)', async (outcome) => {
    const client = createFeatureQueryClient();
    const { source: _source, ...base } = linkedTask;
    const moved = { ...base, status: 'backlog' } as const;
    const other = { ...moved, id: task.id, primary_managed_system_id: task.id };
    const { result } = await setupBoard({ client, initialTasks: [moved, other] });
    const point = ['permission-check', 'finding.manage', moved.primary_managed_system_id];
    client.setQueryData(point, { state: 'approved', decision: { allow: true } });
    let finish!: () => void;
    let finishOther!: (task: TaskDto) => void;
    updateTaskStatusMock
      .mockImplementationOnce(() => new Promise((resolve, reject) => {
        finish = () => {
          if (outcome === 'success') resolve({ ...moved, status: 'todo' });
          else reject(writeError);
        };
      }))
      .mockImplementationOnce(() => new Promise((resolve) => { finishOther = resolve; }));
    act(() => { result.current.mutation.mutate({ task: moved, status: 'todo' }); });
    await waitFor(() => expect(result.current.board.loaded).toContainEqual({ ...moved, status: 'todo' }));
    act(() => { result.current.mutation.mutate({ task: other, status: 'todo' }); });
    await waitFor(() => expect(result.current.board.loaded).toContainEqual({ ...other, status: 'todo' }));

    listTasksMock.mockImplementation(async ({ status } = {}) => ({
      items: status === 'backlog' ? [other] : [],
      page: { total: status === 'backlog' ? 1 : 0, has_more: false },
    }));
    act(() => { client.setQueryData(point, { state: 'request_access', decision: { allow: false } }); });
    const projected = { ...other, status: 'todo' } as const;
    await waitFor(() => expect(result.current.board.loaded).toEqual([projected]));
    const expected = { pages: [{ items: [projected], page: { total: 1, has_more: false } }], pageParams: [undefined] };
    const destination = taskBoardColumnKey(boardScope, filters, 'todo');
    const source = taskBoardColumnKey(boardScope, filters, 'backlog');
    expect(client.getQueryData(destination)).toEqual(expected);
    expect(client.getQueryData(source)).toMatchObject({ pages: [{ items: [], page: { total: 0 } }] });
    await act(async () => finish());
    await waitFor(() => expect(client.isMutating({ mutationKey: ['task-status-transition'] })).toBe(1));
    expect(result.current.board.loaded).toEqual([projected]);
    expect(client.getQueryData(destination)).toEqual(expected);
    expect(client.getQueryData(source)).toMatchObject({ pages: [{ items: [], page: { total: 0 } }] });
    listTasksMock.mockImplementation(async ({ status } = {}) => ({
      items: status === 'todo' ? [projected] : [],
      page: { total: status === 'todo' ? 1 : 0, has_more: false },
    }));
    await act(async () => finishOther(projected));
    await waitFor(() => expect(result.current.mutation.isSuccess).toBe(true));
    expect(client.getQueryData(destination)).toEqual(expected);
  });

  it('retires a projection across observer lifetimes', async () => {
    const client = createFeatureQueryClient();
    const { source: _source, ...base } = linkedTask;
    const moved = { ...base, status: 'backlog' } as const;
    const { result, unmount } = await setupBoard({ client, initialTasks: [moved] });
    const point = ['permission-check', 'finding.manage', moved.primary_managed_system_id];
    client.setQueryData(point, { state: 'approved', decision: { allow: true } });
    let finish!: (error: Error) => void;
    updateTaskStatusMock.mockImplementationOnce(() => new Promise((_resolve, reject) => { finish = reject; }));
    let write!: Promise<unknown>;
    act(() => {
      write = result.current.mutation.mutateAsync({ task: moved, status: 'todo' }).catch(() => undefined);
    });
    await waitFor(() => expect(result.current.board.loaded).toContainEqual({ ...moved, status: 'todo' }));
    unmount();
    client.setQueryData(point, { state: 'request_access', decision: { allow: false } });
    const source = taskBoardColumnKey(boardScope, filters, 'backlog');
    const page = { pages: [{ items: [], page: { total: 0, has_more: false } }], pageParams: [undefined] };
    client.setQueryData(source, page);
    await act(async () => { finish(writeError); await write; });
    expect(client.getQueryData(source)).toEqual(page);
  });

  it('allows an unrelated first page to finish during a move', async () => {
    const { result, finishReview, reviewSignal } = await setupBoard({ holdReview: true });
    await act(async () => { await result.current.mutation.mutateAsync({ task: backlogTask, status: 'todo' }); });
    expect(reviewSignal?.aborted).toBe(false);
    await act(async () => finishReview({ items: [], page: { total: 9, has_more: false } }));
    await waitFor(() => expect(result.current.board.columns[3].total).toBe(9));
  });

  it.each(['source-first', 'target-first'] as const)(
    'keeps a newer card returned by the destination read while a move is pending (%s)',
    async (order) => {
      const client = createFeatureQueryClient();
      const { source: _source, ...base } = linkedTask;
      const moved = { ...base, title: 'Old title', status: 'backlog' } as const;
      const updated = { ...moved, title: 'New title from server', status: 'todo' } as const;
      const { result } = await setupBoard({ client, initialTasks: [moved] });
      const point = ['permission-check', 'finding.manage', moved.primary_managed_system_id];
      client.setQueryData(point, { state: 'approved', decision: { allow: true } });

      let finishMove!: (value: TaskDto) => void;
      updateTaskStatusMock.mockImplementationOnce(
        () => new Promise((resolve) => (finishMove = resolve)),
      );

      act(() => {
        result.current.mutation.mutate({ task: moved, status: 'todo' });
      });
      await waitFor(() => expect(result.current.board.loaded).toContainEqual({ ...moved, status: 'todo' }));

      let resolveSource!: (page: ListTasksResponse) => void;
      let resolveTarget!: (page: ListTasksResponse) => void;
      listTasksMock.mockImplementation(({ status } = {}) => {
        if (status === 'backlog') {
          return new Promise((resolve) => {
            resolveSource = resolve;
          });
        }
        if (status === 'todo') {
          return new Promise((resolve) => {
            resolveTarget = resolve;
          });
        }
        return Promise.resolve({ items: [], page: { total: 0, has_more: false } });
      });

      act(() => {
        client.setQueryData(point, { state: 'request_access', decision: { allow: false } });
      });
      await waitFor(() => {
        expect(resolveSource).toBeTypeOf('function');
        expect(resolveTarget).toBeTypeOf('function');
      });

      const emptyPage = { items: [], page: { total: 0, has_more: false } };
      const targetPage = { items: [updated], page: { total: 1, has_more: false } };
      if (order === 'source-first') {
        await act(async () => {
          resolveSource(emptyPage);
          await Promise.resolve();
        });
        await act(async () => {
          resolveTarget(targetPage);
          await Promise.resolve();
        });
      } else {
        await act(async () => {
          resolveTarget(targetPage);
          await Promise.resolve();
        });
        await act(async () => {
          resolveSource(emptyPage);
          await Promise.resolve();
        });
      }

      const destination = taskBoardColumnKey(boardScope, filters, 'todo');
      await waitFor(() => {
        expect(client.getQueryData<{ pages: ListTasksResponse[] }>(destination)?.pages[0]?.items).toEqual([updated]);
        expect(result.current.board.loaded).toContainEqual(updated);
      });

      listTasksMock.mockImplementation(async ({ status } = {}) =>
        status === 'todo' ? targetPage : emptyPage,
      );
      await act(async () => finishMove(updated));
      await waitFor(() => expect(result.current.mutation.isSuccess).toBe(true));
      expect(client.getQueryData<{ pages: ListTasksResponse[] }>(destination)?.pages[0]?.items).toEqual([updated]);
    },
  );

  it('sends a move into an unloaded column even when a permission answer changes while that column loads', async () => {
    const client = createFeatureQueryClient();
    const { source: _source, ...base } = linkedTask;
    const moved = { ...base, status: 'backlog' } as const;
    const sourceKey = taskBoardColumnKey(boardScope, filters, 'backlog');
    const targetKey = taskBoardColumnKey(boardScope, filters, 'done');
    const point = ['permission-check', 'finding.manage', moved.primary_managed_system_id];

    client.setQueryData(point, { state: 'approved', decision: { allow: true } });
    client.setQueryData(sourceKey, {
      pages: [{ items: [moved], page: { total: 1, has_more: false } }],
      pageParams: [undefined],
    });

    let finishTargetLoad!: (page: ListTasksResponse) => void;
    listTasksMock.mockImplementation(({ status } = {}) => {
      if (status === 'done') {
        return new Promise((resolve) => {
          finishTargetLoad = resolve;
        });
      }
      return Promise.resolve({ items: [], page: { total: 0, has_more: false } });
    });

    const hook = renderHook(
      () =>
        useTaskStatusTransition({
          mode: 'status',
          summaryScope: boardScope,
          includesFallback: () => true,
          columnKey: (status) => taskBoardColumnKey(boardScope, filters, status),
          ensureColumn: (status) =>
            client.ensureInfiniteQueryData(taskBoardColumnOptions(boardScope, filters, status)),
        }),
      {
        wrapper: ({ children }: { children: ReactNode }) => (
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        ),
      },
    );

    let write!: Promise<unknown>;
    act(() => {
      write = hook.result.current.mutateAsync({ task: moved, status: 'done' });
    });
    await waitFor(() => expect(finishTargetLoad).toBeTypeOf('function'));

    act(() => {
      client.setQueryData(point, { state: 'request_access', decision: { allow: false } });
    });

    await act(async () => {
      finishTargetLoad({ items: [], page: { total: 0, has_more: false } });
      await write;
    });

    expect(updateTaskStatusMock).toHaveBeenCalledOnce();
    expect(updateTaskStatusMock).toHaveBeenCalledWith(
      moved.id,
      'done',
      expect.objectContaining({ ifMatch: moved.updated_at }),
    );
    expect(client.getQueryData(targetKey)).toBeUndefined();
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
