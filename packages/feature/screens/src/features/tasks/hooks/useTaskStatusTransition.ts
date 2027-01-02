import { captureApiSession } from '../../../lib/api/client';
import { mapUnknownError } from '../../../lib/api/errorMapper';
import { updateTaskStatus } from '../../../lib/api/tasks';
import { ApiError } from '../../../lib/api/types';
import { useHostSeam } from '../../../lib/host/host-seam';
import { invalidateRecovery } from '../../../lib/query/recovery';
import type { TaskDto, TaskStatus } from '@ap/feature-shared';
import {
  type QueryKey,
  hashKey,
  useMutation,
  useQueryClient,
} from '@tanstack/react-query';
import * as React from 'react';
import { taskWriteBasis, useTaskStatusSequence } from './taskStatusAnswers';
import {
  TASK_BOARD_SUMMARY_KINDS,
  type TaskBoardScope,
  taskBoardSummaryKey,
} from './useTaskBoardData';

type BoardLists =
  | {
      mode: 'status';
      columnKey: (status: TaskStatus) => QueryKey;
      /** Loads a column's first page when no cache exists so the moved card can render there. */
      ensureColumn: (status: TaskStatus) => Promise<unknown>;
    }
  | { mode: 'open'; openKey: QueryKey };

/** Where the board's caches live right now; read at each invocation. */
export type TaskBoardCaches =
  | (BoardLists & { summaryScope?: TaskBoardScope })
  | { mode: 'detail'; detailKey: QueryKey };

type MoveContext = {
  scopeKey: string;
  previousStatus: TaskStatus;
  target: TaskStatus;
  readKeys: QueryKey[];
};

type Reconciliation = { keys: Set<string>; broad: boolean };

const REFETCH_DEADLINE_MS = 1_500;

function summaryKeys(scope?: TaskBoardScope) {
  return scope ? Object.values(TASK_BOARD_SUMMARY_KINDS).map((kind) => taskBoardSummaryKey(kind, scope)) : [];
}

function isStaleWrite(error: unknown) {
  return error instanceof ApiError && error.code === 'conflict.stale_write';
}

export function useTaskStatusTransition(caches: TaskBoardCaches, scopeKey = '') {
  const client = useQueryClient();
  const { notifyError } = useHostSeam();
  const sequence = useTaskStatusSequence();
  const isSessionCurrent = React.useMemo(() => captureApiSession(), []);
  const pendingReads = React.useRef(new Set<MoveContext>());
  const queued = React.useRef<Reconciliation | null>(null);
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const mounted = React.useRef(false);
  const currentBoard = React.useRef({ caches, scopeKey });
  const reads = React.useRef(0);
  const [isReconciling, setIsReconciling] = React.useState(false);

  const flush = React.useCallback(() => {
    const batch = queued.current;
    if (!batch) return;
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    queued.current = null;
    if (!isSessionCurrent()) {
      pendingReads.current.clear();
      return;
    }
    for (const pending of pendingReads.current) {
      for (const key of pending.readKeys) batch.keys.add(hashKey(key));
    }
    reads.current += 1;
    if (mounted.current) setIsReconciling(true);
    // Refetch alone can reuse an in-flight first read with no cached data.
    const touched = {
      type: 'active' as const,
      predicate: ({ queryKey, queryHash }: { queryKey: QueryKey; queryHash: string }) =>
        batch.keys.has(queryHash) || (batch.broad && queryKey[0] === 'tasks'),
    };
    const cancelled = client.cancelQueries({
      ...touched,
      fetchStatus: 'fetching',
      predicate: (query) => touched.predicate(query) && query.state.data === undefined,
    });
    // Cancellation reverts query state, so mark it stale after cancelling.
    void client.invalidateQueries({ queryKey: ['tasks'], refetchType: 'none' });
    void cancelled.then(async () => {
      if (!isSessionCurrent()) return;
      void client.invalidateQueries({ queryKey: ['task'], predicate: touched.predicate, refetchType: 'none' });
      await client.refetchQueries(touched);
    }).finally(() => {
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

  function queueReconciliation(context: MoveContext, broad: boolean) {
    if (!isSessionCurrent()) return;
    const batch = (queued.current ??= { keys: new Set(), broad: false });
    batch.broad ||= broad || !mounted.current;
    for (const key of context.readKeys) batch.keys.add(hashKey(key));
    const active = currentBoard.current;
    if (context.scopeKey !== active.scopeKey && active.caches.mode !== 'detail') {
      const board = active.caches;
      const lists = board.mode === 'open'
        ? [board.openKey]
        : [board.columnKey(context.previousStatus), board.columnKey(context.target)];
      for (const key of [...lists, ...summaryKeys(board.summaryScope)]) batch.keys.add(hashKey(key));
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
    mutationFn: async ({ id, target, version, key }: {
      id: string; target: TaskStatus; version: string; key: string;
      context: MoveContext; saved: (version: string) => void; failed: () => void;
    }) => {
      if (!isSessionCurrent()) throw new Error('Task status transition session ended');
      const receipt = await updateTaskStatus(id, target, { ifMatch: version, idempotencyKey: key });
      if (receipt.id !== id || typeof receipt.updated_at !== 'string') {
        throw new Error('Task status receipt did not identify the saved Task and version');
      }
      return receipt;
    },
    onError: (error, { context, failed }) => {
      pendingReads.current.delete(context);
      if (!isSessionCurrent()) return;
      failed();
      if (isStaleWrite(error)) queueReconciliation(context, true);
      if (caches.mode !== 'detail' || !mounted.current) notifyError(mapUnknownError(error).message);
    },
    onSuccess: (data, { context, saved }) => {
      pendingReads.current.delete(context);
      if (!isSessionCurrent()) return;
      saved(data.updated_at);
      void invalidateRecovery(client);
    },
    onSettled: (_data, error, { context }) => {
      if (!isSessionCurrent()) return;
      const staleWrite = isStaleWrite(error);
      if (!staleWrite || queued.current) {
        queueReconciliation(context, caches.mode === 'detail' || staleWrite);
      }
    },
  });
  const sendMutation = mutation.mutateAsync;

  function mutateAsync({ task: { id, status: previousStatus, updated_at }, status: target }: { task: TaskDto; status: TaskStatus }) {
    if (!isSessionCurrent()) return Promise.resolve();
    const readKeys: QueryKey[] = [['task', id]];
    if (caches.mode !== 'detail') readKeys.push(...summaryKeys(caches.summaryScope));
    if (caches.mode === 'open') readKeys.push(caches.openKey);
    if (caches.mode === 'status') readKeys.push(caches.columnKey(previousStatus), caches.columnKey(target));
    const context = { scopeKey, previousStatus, target, readKeys };
    let version: string | undefined;
    return sequence.submit(id, target, async (key, receipt, saved, failed) => {
      if (caches.mode === 'status' && !client.getQueryData(caches.columnKey(target))) {
        await caches.ensureColumn(target);
      }
      if (!isSessionCurrent()) return;
      if (version === undefined) {
        const basis = taskWriteBasis(client, id, receipt && receipt.version >= updated_at
          ? { version: receipt.version, target: receipt.target as TaskStatus }
          : { version: updated_at, target: previousStatus });
        version = basis.version;
        context.previousStatus = basis.target;
        if (caches.mode === 'status') readKeys.push(caches.columnKey(basis.target));
      }
      pendingReads.current.add(context);
      await sendMutation({ id, target, version, key, context, saved, failed });
    });
  }

  return {
    ...mutation,
    mutateAsync,
    mutate: (move: Parameters<typeof mutateAsync>[0]) => { void mutateAsync(move).catch(() => {}); },
    isReconciling,
  };
}
