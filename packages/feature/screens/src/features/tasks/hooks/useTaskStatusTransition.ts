import { captureApiSession } from '../../../lib/api/client';
import { mapUnknownError } from '../../../lib/api/errorMapper';
import { mintIdempotencyKey } from '../../../lib/api/idempotency';
import { updateTaskStatus } from '../../../lib/api/tasks';
import { ApiError } from '../../../lib/api/types';
import { useHostSeam } from '../../../lib/host/host-seam';
import { useSaveFrame } from '../../../lib/query/useSaveFrame';
import { invalidateRecovery } from '../../../lib/query/recovery';
import type { TaskDto, TaskStatus } from '@ap/feature-shared';
import {
  type QueryKey,
  hashKey,
  useMutation,
  useQueryClient,
} from '@tanstack/react-query';
import * as React from 'react';
import { type TaskBoardScope, TASK_BOARD_SUMMARY_KINDS, taskBoardSummaryKey } from './useTaskBoardData';

type BoardLists =
  | {
      mode: 'status';
      includesFallback: (task: TaskDto) => boolean;
      columnKey: (status: TaskStatus) => QueryKey;
    }
  | { mode: 'open'; openKey: QueryKey };

/** Where the board's caches live right now; read at each invocation. */
export type TaskBoardCaches =
  | (BoardLists & { summaryScope?: TaskBoardScope })
  | { mode: 'detail'; detailKey: QueryKey };

type Transition = {
  previous: TaskDto;
  target: TaskStatus;
  scopeKey: string;
  readKeys: QueryKey[];
  command?: { saved(): void; failed(): void } | undefined;
};

const REFETCH_DEADLINE_MS = 1_500;

function summaryKeys(scope?: TaskBoardScope) {
  return scope ? Object.values(TASK_BOARD_SUMMARY_KINDS).map((kind) => taskBoardSummaryKey(kind, scope)) : [];
}

type Reconciliation = { keys: Map<string, QueryKey>; broad: boolean };

function isStaleWrite(error: unknown) {
  return error instanceof ApiError && error.code === 'conflict.stale_write';
}

export function useTaskStatusTransition(caches: TaskBoardCaches, scopeKey = '') {
  const client = useQueryClient();
  const { notifyError } = useHostSeam();
  const isSessionCurrent = React.useMemo(() => captureApiSession(), []);
  const frame = useSaveFrame<{ card: TaskDto; status: TaskStatus }>(scopeKey);
  const running = React.useRef(new Set<Transition>());
  const queued = React.useRef<Reconciliation | null>(null);
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const mounted = React.useRef(false);
  const currentBoard = React.useRef({ caches, scopeKey });
  const reads = React.useRef(0);
  const [isReconciling, setIsReconciling] = React.useState(false);

  const flush = React.useCallback(() => {
    const batch = queued.current;
    if (!batch) return;
    if (!isSessionCurrent()) {
      if (timer.current !== null) clearTimeout(timer.current);
      timer.current = null;
      queued.current = null;
      running.current.clear();
      return;
    }
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    queued.current = null;
    for (const delta of running.current) {
      for (const key of delta.readKeys) batch.keys.set(hashKey(key), key);
    }
    reads.current += 1;
    if (mounted.current) setIsReconciling(true);
    if (batch.broad) {
      for (const query of client.getQueryCache().findAll({ queryKey: ['tasks'], type: 'active' })) {
        batch.keys.set(query.queryHash, query.queryKey);
      }
    }
    const activeKeys = Array.from(batch.keys.values(), (queryKey) => ({
      queryKey, exact: true, type: 'active' as const,
    }));
    const cancellations = Promise.all(activeKeys.map((key) => client.cancelQueries(key)));
    // Cancellation reverts query state, so mark it stale after cancelling.
    void client.invalidateQueries({ queryKey: ['tasks'], refetchType: 'none' });
    const touched = activeKeys.map(async (active) => {
      await cancellations;
      if (!isSessionCurrent()) return;
      const { queryKey } = active;
      if (queryKey[0] === 'task') {
        void client.invalidateQueries({ queryKey, exact: true, refetchType: 'none' });
      }
      await client.refetchQueries(active);
    });
    void Promise.all(touched).finally(() => {
      if (!isSessionCurrent()) return;
      reads.current -= 1;
      if (mounted.current && reads.current === 0 && !queued.current) {
        setIsReconciling(false);
      }
    });
  }, [client, isSessionCurrent]);

  React.useLayoutEffect(() => {
    currentBoard.current = { caches, scopeKey };
  }, [caches, scopeKey]);

  React.useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      flush();
    };
  }, [flush]);

  const previousScope = React.useRef(scopeKey);
  React.useEffect(() => {
    if (previousScope.current !== scopeKey) flush();
    previousScope.current = scopeKey;
  }, [scopeKey, flush]);

  function queueReconciliation(delta: Transition | undefined, { broad }: { broad: boolean }) {
    if (!isSessionCurrent()) return;
    const batch = (queued.current ??= { keys: new Map(), broad: false });
    batch.broad ||= broad || !mounted.current;
    for (const key of delta?.readKeys ?? []) batch.keys.set(hashKey(key), key);
    const active = currentBoard.current;
    if (delta && delta.scopeKey !== active.scopeKey && active.caches.mode !== 'detail') {
      const board = active.caches;
      const lists = board.mode === 'open'
        ? [board.openKey]
        : [board.columnKey(delta.previous.status), board.columnKey(delta.target)];
      for (const key of [...lists, ...summaryKeys(board.summaryScope)]) batch.keys.set(hashKey(key), key);
    }
    // onSettled still counts this invocation. Never extend the oldest settlement's deadline.
    const overlapping = client.isMutating({ mutationKey: ['task-status-transition'] }) > 1;
    if (!overlapping || !mounted.current) {
      flush();
      return;
    }
    setIsReconciling(true);
    void client.invalidateQueries({ queryKey: ['tasks'], refetchType: 'none' });
    if (timer.current === null) timer.current = setTimeout(flush, REFETCH_DEADLINE_MS);
  }

  const mutation = useMutation({
    mutationKey: ['task-status-transition'],
    mutationFn: ({ task, status }: { task: TaskDto; status: TaskStatus }) => {
      if (!isSessionCurrent()) throw new Error('Task status transition session ended');
      return updateTaskStatus(task.id, status, { ifMatch: task.updated_at, idempotencyKey: mintIdempotencyKey() });
    },
    onMutate: ({ task, status }): Transition => {
      const readKeys: QueryKey[] = [['task', task.id]];
      const boardKeys: QueryKey[] = caches.mode === 'detail' ? [caches.detailKey] : [];
      if (caches.mode === 'open') boardKeys.push(caches.openKey);
      if (caches.mode === 'status') {
        boardKeys.push(caches.columnKey(task.status), caches.columnKey(status));
      }
      if (caches.mode !== 'detail') readKeys.push(...boardKeys, ...summaryKeys(caches.summaryScope));
      const showMove = caches.mode !== 'status' || caches.includesFallback(task);
      const delta: Transition = {
        previous: task,
        target: status,
        scopeKey,
        readKeys,
        command: showMove && isSessionCurrent() ? frame.begin(task.id, { card: task, status }, boardKeys) : undefined,
      };
      running.current.add(delta);
      return delta;
    },
    onError: (error, _variables, delta) => {
      delta?.command?.failed();
      if (!isSessionCurrent()) return;
      if (isStaleWrite(error)) queueReconciliation(delta, { broad: true });
      if (caches.mode !== 'detail' || !mounted.current) notifyError(mapUnknownError(error).message);
    },
    onSuccess: (_data, _variables, delta) => {
      if (!isSessionCurrent()) return;
      delta?.command?.saved();
      void invalidateRecovery(client);
    },
    onSettled: (_data, error, _variables, context) => {
      if (context) running.current.delete(context);
      if (!isSessionCurrent()) return;
      const staleWrite = isStaleWrite(error);
      if (!staleWrite || queued.current) {
        queueReconciliation(context, { broad: caches.mode === 'detail' || staleWrite });
      }
    },
  });
  return { ...mutation, isReconciling, moves: frame.commands, forgetMoves: frame.drop, unconfirmed: frame.unconfirmed };
}
