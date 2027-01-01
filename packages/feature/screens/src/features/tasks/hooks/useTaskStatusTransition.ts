import { captureApiSession } from '../../../lib/api/client';
import { mapUnknownError } from '../../../lib/api/errorMapper';
import { mintIdempotencyKey } from '../../../lib/api/idempotency';
import { updateTaskStatus } from '../../../lib/api/tasks';
import { ApiError } from '../../../lib/api/types';
import { useHostSeam } from '../../../lib/host/host-seam';
import { nextReadOrder } from '../../../lib/query/read-retention';
import { invalidateRecovery } from '../../../lib/query/recovery';
import { type SaveAttempt, useSaveFrame } from '../../../lib/query/use-save-frame';
import type { ListTasksResponse, TaskDetailDto, TaskDto, TaskStatus } from '@ap/feature-shared';
import {
  type InfiniteData,
  type QueryClient,
  type QueryKey,
  hashKey,
  useMutation,
  useQueryClient,
} from '@tanstack/react-query';
import * as React from 'react';
import { isTaskStatusIntent, stripTaskDetail, type TaskStatusIntent } from './projectTaskBoard';
import {
  TASK_BOARD_STATUS_COLUMNS,
  TASK_BOARD_SUMMARY_KINDS,
  type TaskBoardScope,
  taskBoardSummaryKey,
} from './useTaskBoardData';

type ColumnPages = InfiniteData<ListTasksResponse, string | undefined>;

type BoardLists =
  | {
      mode: 'status';
      includesFallback: (task: TaskDto) => boolean;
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
  taskId: string;
  scopeKey: string;
  previousStatus: TaskStatus;
  target: TaskStatus;
  isSessionCurrent: () => boolean;
  readKeys: QueryKey[];
  attempt: SaveAttempt | null;
};

type Reconciliation = { keys: Map<string, QueryKey>; broad: boolean };

const REFETCH_DEADLINE_MS = 1_500;

function summaryKeys(scope?: TaskBoardScope) {
  return scope ? Object.values(TASK_BOARD_SUMMARY_KINDS).map((kind) => taskBoardSummaryKey(kind, scope)) : [];
}

function isStaleWrite(error: unknown) {
  return error instanceof ApiError && error.code === 'conflict.stale_write';
}

function columnHasTask(data: ColumnPages | undefined, taskId: string): TaskDto | undefined {
  if (!data) return undefined;
  for (const page of data.pages) {
    const found = page.items.find((item) => item.id === taskId);
    if (found) return found;
  }
  return undefined;
}

function locate(
  client: QueryClient,
  caches: Extract<TaskBoardCaches, { mode: 'status' }>,
  task: TaskDto,
  liveIntent: TaskStatusIntent | undefined,
): { status: TaskStatus; current: TaskDto | undefined } {
  if (liveIntent) return { status: liveIntent.status, current: liveIntent.task };
  // A queued second move can carry a stale Task object; trust the loaded cache first.
  for (const status of TASK_BOARD_STATUS_COLUMNS) {
    const found = columnHasTask(client.getQueryData<ColumnPages>(caches.columnKey(status)), task.id);
    if (found) return { status, current: found };
  }
  return { status: task.status, current: undefined };
}

export function useTaskStatusTransition(caches: TaskBoardCaches, scopeKey = '') {
  const client = useQueryClient();
  const { notifyError } = useHostSeam();
  const frame = useSaveFrame<TaskStatusIntent>();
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
    if (!isSessionCurrent()) {
      if (timer.current !== null) clearTimeout(timer.current);
      timer.current = null;
      queued.current = null;
      pendingReads.current.clear();
      return;
    }
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    queued.current = null;
    for (const pending of pendingReads.current) {
      if (!pending.isSessionCurrent()) continue;
      for (const key of pending.readKeys) batch.keys.set(hashKey(key), key);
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
    // Refetch alone can reuse an in-flight first read with no cached data.
    const cancellations = Promise.all(activeKeys.map((key) =>
      client.cancelQueries({
        ...key,
        fetchStatus: 'fetching',
        predicate: (query) => query.state.data === undefined,
      }),
    ));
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

  function queueReconciliation(context: MoveContext | undefined, { broad }: { broad: boolean }) {
    if (!isSessionCurrent() || (context !== undefined && !context.isSessionCurrent())) return;
    const batch = (queued.current ??= { keys: new Map(), broad: false });
    batch.broad ||= broad || !mounted.current;
    for (const key of context?.readKeys ?? []) batch.keys.set(hashKey(key), key);
    const active = currentBoard.current;
    if (context && context.scopeKey !== active.scopeKey && active.caches.mode !== 'detail') {
      const board = active.caches;
      const lists = board.mode === 'open'
        ? [board.openKey]
        : [board.columnKey(context.previousStatus), board.columnKey(context.target)];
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
    onMutate: async ({ task, status }): Promise<MoveContext> => {
      const context: MoveContext = {
        taskId: task.id,
        scopeKey,
        previousStatus: task.status,
        target: status,
        isSessionCurrent,
        readKeys: [['task', task.id]],
        attempt: null,
      };
      if (!isSessionCurrent()) return context;
      if (caches.mode !== 'detail') context.readKeys.push(...summaryKeys(caches.summaryScope));

      if (caches.mode === 'open') {
        context.readKeys.push(caches.openKey);
        const open = client.getQueryData<ListTasksResponse>(caches.openKey);
        const item = open?.items.find((candidate) => candidate.id === task.id);
        if (item) {
          const intent: TaskStatusIntent = {
            kind: 'task-status',
            taskId: task.id,
            task: stripTaskDetail(item),
            status,
            sentAt: nextReadOrder(),
            scopeKey,
          };
          context.attempt = frame.begin(task.id, intent, caches.openKey);
          pendingReads.current.add(context);
        }
        return context;
      }

      if (caches.mode === 'detail') {
        const detail = client.getQueryData<TaskDetailDto>(caches.detailKey);
        if (detail) {
          context.previousStatus = detail.status;
          const intent: TaskStatusIntent = {
            kind: 'task-status',
            taskId: task.id,
            task: stripTaskDetail(detail),
            status,
            sentAt: nextReadOrder(),
            scopeKey,
          };
          context.attempt = frame.begin(task.id, intent, caches.detailKey);
          pendingReads.current.add(context);
        }
        return context;
      }

      const columnReads = TASK_BOARD_STATUS_COLUMNS.map((colStatus) => {
        const queryKey = caches.columnKey(colStatus);
        return { queryKey, data: client.getQueryData<ColumnPages>(queryKey) };
      });
      const liveIntent = frame
        .on(...columnReads)
        .find((entry) =>
          entry.id === task.id &&
          isTaskStatusIntent(entry.target) &&
          entry.target.scopeKey === scopeKey,
        )?.target;
      const { status: sourceStatus, current } = locate(client, caches, task, liveIntent);
      const sourceKey = caches.columnKey(sourceStatus);
      const targetKey = caches.columnKey(status);
      context.previousStatus = sourceStatus;
      context.readKeys.push(sourceKey, targetKey);
      if (sourceStatus === status) return context;
      const sourceData = client.getQueryData<ColumnPages>(sourceKey);
      if (!liveIntent && !columnHasTask(sourceData, task.id) && !caches.includesFallback(task)) {
        return context;
      }
      // A destination without data cannot render the moved card: load it before registering the intent.
      if (!client.getQueryData(targetKey)) {
        await caches.ensureColumn(status);
        if (!isSessionCurrent()) return context;
      }
      const intent: TaskStatusIntent = {
        kind: 'task-status',
        taskId: task.id,
        task: stripTaskDetail(current ?? task),
        status,
        sentAt: nextReadOrder(),
        scopeKey,
      };
      context.attempt = frame.begin(task.id, intent, sourceKey, targetKey);
      pendingReads.current.add(context);
      return context;
    },
    onError: (error, _variables, context) => {
      if (context) pendingReads.current.delete(context);
      if (!isSessionCurrent() || (context !== undefined && !context.isSessionCurrent())) {
        return;
      }
      context?.attempt?.failed();
      if (isStaleWrite(error)) queueReconciliation(context, { broad: true });
      if (caches.mode !== 'detail' || !mounted.current) {
        notifyError(mapUnknownError(error).message);
      }
    },
    onSuccess: (data, _variables, context) => {
      if (context) pendingReads.current.delete(context);
      if (!isSessionCurrent() || (context !== undefined && !context.isSessionCurrent())) {
        return;
      }
      // The server's own answer, not a prediction: every editor of the detail needs its version for the next save.
      if (caches.mode === 'detail' && context?.attempt) {
        client.setQueryData<TaskDetailDto>(caches.detailKey, (old) => (old ? data : old));
      }
      context?.attempt?.saved();
      void invalidateRecovery(client);
    },
    onSettled: (_data, error, _variables, context) => {
      if (!isSessionCurrent() || (context !== undefined && !context.isSessionCurrent())) return;
      const staleWrite = isStaleWrite(error);
      if (!staleWrite || queued.current) {
        queueReconciliation(context, { broad: caches.mode === 'detail' || staleWrite });
      }
    },
  });
  return { ...mutation, isReconciling };
}
