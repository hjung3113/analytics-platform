import type { ListTasksResponse, TaskDto } from '@ap/feature-shared';
import { QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { listTasks } from '../../../../lib/api/tasks';
import { createFeatureQueryClient } from '../../../../lib/query/query-client';
import { linkedTask } from '../../../../test/fixtures/finding-detail';
import { taskBoardColumnKey, taskBoardColumnOptions, useTaskBoardData } from '../useTaskBoardData';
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
const boardScope = { managedSystem: undefined, q: undefined, publicUpdate: undefined };
const filters = {};

describe('useTaskStatusTransition permission alignment', () => {
  beforeEach(() => {
    listTasksMock.mockReset();
    updateTaskStatusMock.mockReset();
    notifyErrorMock.mockReset();
  });

  it.each([1, 2])(
    'sends a board move waiting for a mounted loading column when %i permission signal(s) arrive',
    async (signals) => {
      const client = createFeatureQueryClient();
      const { source: _s, ...base } = linkedTask;
      const moved = { ...base, status: 'backlog' } as const;
      const point = ['permission-check', 'finding.manage', moved.primary_managed_system_id];
      client.setQueryData(point, { state: 'approved', decision: { allow: true } });

      const done: Array<{ go: (p: ListTasksResponse) => void; signal: AbortSignal | undefined }> = [];
      listTasksMock.mockImplementation(({ status, signal } = {}) =>
        status === 'done'
          ? new Promise((resolve, reject) => {
              done.push({ go: resolve, signal });
              signal?.addEventListener('abort', () =>
                reject(new DOMException('aborted', 'AbortError')),
              );
            })
          : Promise.resolve({
              items: status === 'backlog' ? [moved] : [],
              page: { total: status === 'backlog' ? 1 : 0, has_more: false },
            }),
      );
      updateTaskStatusMock.mockResolvedValue({ ...moved, status: 'done' });

      const hook = renderHook(
        () => {
          const board = useTaskBoardData({ scope: boardScope, filters, statusGrouping: true });
          return {
            board,
            mutation: useTaskStatusTransition({
              mode: 'status',
              summaryScope: boardScope,
              includesFallback: () => true,
              columnKey: (status) => taskBoardColumnKey(boardScope, filters, status),
              ensureColumn: (status) =>
                client.ensureInfiniteQueryData(taskBoardColumnOptions(boardScope, filters, status)),
            }),
          };
        },
        {
          wrapper: ({ children }: { children: ReactNode }) => (
            <QueryClientProvider client={client}>{children}</QueryClientProvider>
          ),
        },
      );

      await waitFor(() => expect(hook.result.current.board.loaded).toContainEqual(moved));

      act(() => {
        hook.result.current.mutation.mutate({ task: moved, status: 'done' });
      });
      await act(async () => {
        await Promise.resolve();
      });

      act(() => {
        client.setQueryData(point, { state: 'request_access', decision: { allow: false } });
      });
      if (signals === 2) {
        act(() => {
          client.setQueryData(point, { state: 'approved', decision: { allow: true } });
        });
      }

      const empty = { items: [], page: { total: 0, has_more: false } };
      await act(async () => {
        for (const d of done) d.go(empty);
        await new Promise((r) => setTimeout(r, 20));
      });
      await act(async () => {
        for (const d of done) {
          d.go({
            items: updateTaskStatusMock.mock.calls.length ? [{ ...moved, status: 'done' }] : [],
            page: { total: 1, has_more: false },
          });
        }
        await new Promise((r) => setTimeout(r, 50));
      });

      expect(updateTaskStatusMock).toHaveBeenCalledOnce();
      expect(notifyErrorMock).not.toHaveBeenCalled();

      await act(async () => {
        for (let i = 0; i < 5; i += 1) {
          for (const d of done) {
            d.go({ items: [{ ...moved, status: 'done' }], page: { total: 1, has_more: false } });
          }
          await new Promise((r) => setTimeout(r, 10));
        }
      });
      await waitFor(() =>
        expect(client.getQueryState(taskBoardColumnKey(boardScope, filters, 'done'))).toMatchObject(
          { fetchStatus: 'idle', isInvalidated: false },
        ),
      );
    },
  );

  it('keeps optimistic detail status when a permission signal arrives before the write cancels a read', async () => {
    const client = createFeatureQueryClient();
    const point = ['permission-check', 'finding.manage', 'x'];
    client.setQueryData(point, { state: 'approved', decision: { allow: true } });

    const reads: Array<(t: TaskDto) => void> = [];
    let finish!: (t: TaskDto) => void;
    updateTaskStatusMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );

    let first = true;
    const hook = renderHook(
      () => {
        const detail = useQuery({
          queryKey: detailKey,
          staleTime: 30_000,
          queryFn: ({ signal }) => {
            void signal;
            if (first) {
              first = false;
              return Promise.resolve(task);
            }
            return new Promise<TaskDto>((resolve) => {
              reads.push(resolve);
            });
          },
        });
        return { detail, mutation: useTaskStatusTransition({ mode: 'detail', detailKey }) };
      },
      {
        wrapper: ({ children }: { children: ReactNode }) => (
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        ),
      },
    );

    await waitFor(() => expect(hook.result.current.detail.data).toEqual(task));
    act(() => {
      void client.invalidateQueries({ queryKey: detailKey });
    });
    await waitFor(() => expect(reads.length).toBe(1));

    act(() => {
      client.setQueryData(point, { state: 'request_access', decision: { allow: false } });
    });
    await act(async () => {
      hook.result.current.mutation.mutate({ task, status: 'done' });
      await new Promise((r) => setTimeout(r, 10));
    });

    expect(hook.result.current.detail.data?.status).toBe('done');
    await act(async () => {
      for (const go of reads) go(task);
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(hook.result.current.detail.data?.status).toBe('done');

    await act(async () => {
      finish({ ...task, status: 'done' } as TaskDto);
      await new Promise((r) => setTimeout(r, 10));
    });
  });
});
