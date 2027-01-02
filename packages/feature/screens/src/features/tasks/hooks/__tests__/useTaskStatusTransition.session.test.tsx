import { ApiError } from '../../../../lib/api/types';
import type { ListTasksResponse, TaskDto } from '@ap/feature-shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { projectTaskDetail } from '../projectTaskBoard';
import { useTaskStatusView } from '../taskStatusAnswers';
import { useTaskStatusTransition } from '../useTaskStatusTransition';

const { updateTaskStatusMock, notifyErrorMock, sessionState, captureApiSessionMock, invalidateRecoveryMock } = vi.hoisted(() => {
  const sessionState = { current: true };
  const isCurrentSession = () => sessionState.current;
  return {
    updateTaskStatusMock: vi.fn(),
    notifyErrorMock: vi.fn(),
    sessionState,
    captureApiSessionMock: vi.fn(() => isCurrentSession),
    invalidateRecoveryMock: vi.fn(),
  };
});

vi.mock('../../../../lib/api/tasks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/tasks')>()),
  updateTaskStatus: updateTaskStatusMock,
}));

vi.mock('../../../../lib/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/client')>()),
  captureApiSession: captureApiSessionMock,
}));

vi.mock('../../../../lib/host/host-seam', () => ({
  useHostSeam: () => ({ notifyError: notifyErrorMock }),
}));

vi.mock('../../../../lib/query/recovery', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/query/recovery')>()),
  invalidateRecovery: invalidateRecoveryMock,
}));

const task = {
  id: '10000000-0000-0000-0000-000000000001',
  status: 'todo',
  updated_at: '2026-11-19T00:00:00.000Z',
} as TaskDto;
const detailKey = ['task', task.id] as const;

beforeEach(() => {
  sessionState.current = true;
  updateTaskStatusMock.mockReset();
  notifyErrorMock.mockReset();
  captureApiSessionMock.mockClear();
  invalidateRecoveryMock.mockClear();
});

afterEach(() => vi.useRealTimers());

function withClient(client: QueryClient) {
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

function setupDetail() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(detailKey, task);
  const hook = renderHook(
    () => {
      const transition = useTaskStatusTransition({ mode: 'detail', detailKey });
      const { status } = useTaskStatusView();
      return { ...transition, projected: projectTaskDetail(task, status) };
    },
    { wrapper: withClient(client) },
  );
  return { ...hook, client };
}

describe('useTaskStatusTransition session lifecycle', () => {
  it('never writes detail cache or starts completion effects when its captured feature session ends', async () => {
    const { result, client } = setupDetail();
    const currentSessionTask = { ...task, status: 'released', updated_at: '2026-12-01T00:00:00.000Z' } as TaskDto;
    let finishWrite!: (value: TaskDto) => void;
    updateTaskStatusMock.mockImplementationOnce(
      () => new Promise((resolve) => { finishWrite = resolve; }),
    );
    let pending!: Promise<unknown>;
    act(() => { pending = result.current.mutateAsync({ task, status: 'doing' }).catch(() => undefined); });
    await waitFor(() => expect(finishWrite).toBeTypeOf('function'));

    sessionState.current = false;
    client.clear();
    client.setQueryData(detailKey, currentSessionTask);
    const setQueryData = vi.spyOn(client, 'setQueryData');

    await act(async () => {
      finishWrite({ ...task, status: 'doing' });
      await pending;
    });

    expect(setQueryData).not.toHaveBeenCalled();
    expect(client.getQueryData(detailKey)).toEqual(currentSessionTask);
    expect(invalidateRecoveryMock).not.toHaveBeenCalled();
  });

  it('C13 gives the caller the outcome of its request, not of the session', async () => {
    const { result, client } = setupDetail();
    let rejectWrite!: (error: Error) => void;
    updateTaskStatusMock.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectWrite = reject; }));
    const outcomes: unknown[] = [];
    await act(async () => {
      void result.current.mutateAsync({ task, status: 'doing' }).then(() => outcomes.push('done'), (error) => outcomes.push(error));
    });
    await act(async () => {
      sessionState.current = false;
      client.clear();
    });
    expect(outcomes).toEqual([]);
    const error = new Error('late rejection');
    await act(async () => rejectWrite(error));
    expect(outcomes).toEqual([error]);
    expect(notifyErrorMock).not.toHaveBeenCalled();
  });

  it('never writes board cache when its captured feature session ends', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const columnKey = (status: TaskDto['status']) => ['tasks', 'board-fixture', status] as const;
    client.setQueryData(columnKey('todo'), {
      pages: [{ items: [task], page: { total: 1, cursor: 'next', has_more: false } }],
      pageParams: [undefined],
    });
    let finishWrite!: (value: TaskDto) => void;
    updateTaskStatusMock.mockImplementationOnce(
      () => new Promise((resolve) => { finishWrite = resolve; }),
    );
    const hook = renderHook(() => useTaskStatusTransition({
      mode: 'status',
      columnKey,
    }), { wrapper: withClient(client) });
    let pending!: Promise<unknown>;
    act(() => { pending = hook.result.current.mutateAsync({ task, status: 'doing' }).catch(() => undefined); });
    await waitFor(() => expect(finishWrite).toBeTypeOf('function'));

    sessionState.current = false;
    client.clear();
    const currentSessionTask = { ...task, id: 'current-session-task', status: 'doing' } as TaskDto;
    const currentTarget = {
      pages: [{ items: [currentSessionTask], page: { total: 1, cursor: 'next', has_more: false } }],
      pageParams: [undefined],
    };
    client.setQueryData(columnKey('doing'), currentTarget);
    const setQueryData = vi.spyOn(client, 'setQueryData');

    await act(async () => {
      finishWrite({ ...task, status: 'doing' });
      await pending;
    });

    expect(updateTaskStatusMock).toHaveBeenCalledOnce();
    expect(setQueryData).not.toHaveBeenCalled();
    expect(client.getQueryData(columnKey('doing'))).toEqual(currentTarget);
  });

  it('never writes open-list cache when its captured feature session ends', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const openKey = ['tasks', 'open-fixture'] as const;
    client.setQueryData<ListTasksResponse>(openKey, {
      items: [task],
      page: { total: 1, has_more: false },
    });
    const hook = renderHook(
      () => useTaskStatusTransition({ mode: 'open', openKey }),
      { wrapper: withClient(client) },
    );
    let finishWrite!: (value: TaskDto) => void;
    updateTaskStatusMock.mockImplementationOnce(
      () => new Promise((resolve) => { finishWrite = resolve; }),
    );
    let pending!: Promise<unknown>;
    act(() => { pending = hook.result.current.mutateAsync({ task, status: 'doing' }).catch(() => undefined); });
    await waitFor(() => expect(finishWrite).toBeTypeOf('function'));

    sessionState.current = false;
    client.clear();
    const currentSessionTask = { ...task, status: 'released', updated_at: '2026-12-01T00:00:00.000Z' } as TaskDto;
    const currentOpen = { items: [currentSessionTask], page: { total: 1, has_more: false } };
    client.setQueryData<ListTasksResponse>(openKey, currentOpen);
    const setQueryData = vi.spyOn(client, 'setQueryData');

    await act(async () => {
      finishWrite({ ...task, status: 'doing' });
      await pending;
    });

    expect(setQueryData).not.toHaveBeenCalled();
    expect(client.getQueryData(openKey)).toEqual(currentOpen);
  });

  it.each(['success', '401'] as const)(
    'ignores an old %s completion after the feature session changes',
    async (outcome) => {
      let finishWrite!: (value: TaskDto) => void;
      let rejectWrite!: (error: ApiError) => void;
      updateTaskStatusMock.mockImplementationOnce(
        () => new Promise((resolve, reject) => { finishWrite = resolve; rejectWrite = reject; }),
      );
      const { result, unmount, client } = setupDetail();
      let pending!: Promise<unknown>;
      act(() => { pending = result.current.mutateAsync({ task, status: 'doing' }).catch(() => undefined); });
      await waitFor(() => expect(finishWrite).toBeTypeOf('function'));

      sessionState.current = false;
      unmount();
      client.clear();
      const currentSessionTask = { ...task, status: 'released', updated_at: '2026-12-01T00:00:00.000Z' } as TaskDto;
      client.setQueryData(detailKey, currentSessionTask);
      const setQueryData = vi.spyOn(client, 'setQueryData');
      const invalidateQueries = vi.spyOn(client, 'invalidateQueries');

      await act(async () => {
        if (outcome === 'success') finishWrite({ ...task, status: 'doing' });
        else rejectWrite(new ApiError(401, { code: 'auth.session_invalid', message: 'Session ended' }));
        await pending;
      });

      expect(client.getQueryData(detailKey)).toEqual(currentSessionTask);
      expect(setQueryData).not.toHaveBeenCalled();
      expect(invalidateQueries).not.toHaveBeenCalled();
      expect(invalidateRecoveryMock).not.toHaveBeenCalled();
      expect(notifyErrorMock).not.toHaveBeenCalled();
    },
  );

  it('keeps same-session completion effects after the detail view unmounts', async () => {
    let finishWrite!: (value: TaskDto) => void;
    updateTaskStatusMock.mockImplementationOnce(
      () => new Promise((resolve) => { finishWrite = resolve; }),
    );
    const { result, unmount, client } = setupDetail();
    let pending!: Promise<unknown>;
    act(() => { pending = result.current.mutateAsync({ task, status: 'doing' }); });
    await waitFor(() => expect(finishWrite).toBeTypeOf('function'));
    unmount();
    const returned = { ...task, status: 'doing', updated_at: '2026-12-02T00:00:00.000Z' } as TaskDto;

    await act(async () => {
      finishWrite(returned);
      await pending;
    });

    expect(client.getQueryData(detailKey)).toEqual(task);
    expect(invalidateRecoveryMock).toHaveBeenCalledOnce();
    const reopened = renderHook(
      () => projectTaskDetail(task, useTaskStatusView().status),
      { wrapper: withClient(client) },
    );
    expect(reopened.result.current?.status).toBe('doing');
  });

  it('drops a scheduled reconciliation after the feature session ends', async () => {
    const finishes: Array<(value: TaskDto) => void> = [];
    updateTaskStatusMock.mockImplementation(
      () => new Promise((resolve) => finishes.push(resolve)),
    );
    const { result, client } = setupDetail();
    let first!: Promise<unknown>;
    let second!: Promise<unknown>;
    act(() => {
      first = result.current.mutateAsync({ task, status: 'doing' });
      second = result.current.mutateAsync({ task: { ...task, id: 'another-task' }, status: 'review' }).catch(() => undefined);
    });
    await waitFor(() => expect(finishes).toHaveLength(2));
    const finishFirst = finishes[0];
    const finishSecond = finishes[1];
    if (!finishFirst || !finishSecond) throw new Error('Both Task status writes should be pending');
    vi.useFakeTimers();

    await act(async () => {
      finishFirst({ ...task, status: 'doing' });
      await first;
    });
    expect(result.current.isReconciling).toBe(true);

    sessionState.current = false;
    const currentSessionTask = { ...task, status: 'released', updated_at: '2026-12-03T00:00:00.000Z' } as TaskDto;
    client.setQueryData(detailKey, currentSessionTask);
    const invalidateQueries = vi.spyOn(client, 'invalidateQueries');
    const refetchQueries = vi.spyOn(client, 'refetchQueries');

    await act(async () => { await vi.advanceTimersByTimeAsync(1_500); });
    await act(async () => {
      finishSecond({ ...task, status: 'review' });
      await second;
    });

    expect(client.getQueryData(detailKey)).toEqual(currentSessionTask);
    expect(invalidateQueries).not.toHaveBeenCalled();
    expect(refetchQueries).not.toHaveBeenCalled();
    expect(invalidateRecoveryMock).toHaveBeenCalledOnce();
  });

  it('keeps normal completion effects while the captured feature session is current', async () => {
    const returned = { ...task, status: 'doing', updated_at: '2026-12-02T00:00:00.000Z' } as TaskDto;
    updateTaskStatusMock.mockResolvedValueOnce(returned);
    const { result, client } = setupDetail();

    await act(async () => {
      await result.current.mutateAsync({ task, status: 'doing' });
    });

    expect(client.getQueryData(detailKey)).toEqual(task);
    expect(result.current.projected?.status).toBe('doing');
    expect(invalidateRecoveryMock).toHaveBeenCalledOnce();
  });
});
