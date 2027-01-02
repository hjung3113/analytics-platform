import { listAllTasks } from '../../../lib/api/list-all';
import { listTasks } from '../../../lib/api/tasks';
import { concreteListSystemId } from '../../../lib/cross-system/useListDenial';
import { answeredEmpty } from '../../../lib/query/list-view';
import { placeholderDataForSearchOnly } from '../../../lib/query/placeholder-data-for-search';
import type { ListTasksResponse, TaskDto, TaskStatus } from '@ap/feature-shared';
import { type QueryKey, useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import * as React from 'react';
import { movesWithoutRow, projectOpenItems, projectStatusColumns, projectTaskDetail, type TaskBoardScope, type TaskBoardServerFilters } from './projectTaskBoard';
import { taskDetailQueryOptions } from '../../../lib/cross-system/taskDetailQueryOptions';
import { readStart } from '../../../lib/query/use-read';
import { useTaskStatusView } from './taskStatusAnswers';

export const TASK_BOARD_PAGE_SIZE = 50;
export const TASK_BOARD_STATUS_COLUMNS: readonly TaskStatus[] = [
  'backlog',
  'todo',
  'doing',
  'review',
  'done',
  'released',
  'reopened',
];
/** Prefix of every board list cache; sits under `['tasks']` so shared invalidations reach it. */
export const TASK_BOARD_KEY = ['tasks', 'board'] as const;

export type { TaskBoardScope, TaskBoardServerFilters } from './projectTaskBoard';

export type TaskBoardColumnId = TaskStatus | 'open';

function scopeParams(scope: TaskBoardScope) {
  return {
    ...(scope.q === undefined ? {} : { q: scope.q }),
    ...(scope.managedSystem === undefined ? {} : { managed_system_id: scope.managedSystem }),
    ...(scope.publicUpdate === 'missing' ? { public_update: scope.publicUpdate } : {}),
  };
}

export function taskBoardColumnKey(
  scope: TaskBoardScope,
  filters: TaskBoardServerFilters,
  status: TaskBoardColumnId,
): QueryKey {
  return [
    ...TASK_BOARD_KEY,
    {
      managedSystem: scope.managedSystem,
      q: scope.q,
      publicUpdate: scope.publicUpdate,
      filters,
      status,
    },
  ];
}

export function taskBoardColumnOptions(
  scope: TaskBoardScope,
  filters: TaskBoardServerFilters,
  status: TaskStatus,
) {
  const queryKey = taskBoardColumnKey(scope, filters, status);
  return {
    queryKey,
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: ListTasksResponse) =>
      last.page?.has_more ? last.page.cursor : undefined,
    queryFn: ({ signal, pageParam }: { signal: AbortSignal; pageParam: string | undefined }) =>
      listTasks({
        signal,
        status,
        limit: TASK_BOARD_PAGE_SIZE,
        ...scopeParams(scope),
        ...filters,
        ...(pageParam === undefined ? {} : { cursor: pageParam }),
      }),
    staleTime: 30_000,
  };
}

const NO_TASKS: TaskDto[] = [];
const loadedRows = (data: { pages: readonly ListTasksResponse[] } | undefined) =>
  data?.pages.reduce((sum, page) => sum + page.items.length, 0) ?? 0;

function useBoardColumn(
  status: TaskStatus,
  scope: TaskBoardScope,
  filters: TaskBoardServerFilters,
  enabled: boolean,
) {
  const options = taskBoardColumnOptions(scope, filters, status);
  const query = useInfiniteQuery({
    ...options,
    enabled,
    placeholderData: (previousData, previousQuery) =>
      placeholderDataForSearchOnly(options.queryKey, previousData, previousQuery),
  });
  return { status, queryKey: options.queryKey, query };
}

/**
 * Status grouping: one infinite query per status column (fixed hook order, enabled only while
 * grouped by status). Other groupings: the whole open set, fetched page by page (the swimlanes group it locally).
 */
export function useTaskBoardData({
  scope,
  filters,
  statusGrouping,
  detail,
}: {
  scope: TaskBoardScope;
  filters: TaskBoardServerFilters;
  statusGrouping: boolean;
  detail?: TaskDto | undefined;
}) {
  const backlog = useBoardColumn('backlog', scope, filters, statusGrouping);
  const todo = useBoardColumn('todo', scope, filters, statusGrouping);
  const doing = useBoardColumn('doing', scope, filters, statusGrouping);
  const review = useBoardColumn('review', scope, filters, statusGrouping);
  const done = useBoardColumn('done', scope, filters, statusGrouping);
  const released = useBoardColumn('released', scope, filters, statusGrouping);
  const reopened = useBoardColumn('reopened', scope, filters, statusGrouping);
  const rawColumns = [backlog, todo, doing, review, done, released, reopened] as const;
  const openKey = taskBoardColumnKey(scope, filters, 'open');
  const openSet = useQuery<ListTasksResponse>({
    queryKey: openKey,
    enabled: !statusGrouping,
    placeholderData: (previousData, previousQuery) =>
      placeholderDataForSearchOnly(openKey, previousData, previousQuery),
    queryFn: ({ signal }) =>
      listAllTasks({ signal, status_group: 'open', ...scopeParams(scope), ...filters }),
    staleTime: 30_000,
  });
  const statusView = useTaskStatusView();
  const client = useQueryClient();
  const readableDetail = detail && !statusView.refused(detail.id) ? detail : undefined;
  const rawOpenItems = openSet.data?.items ?? NO_TASKS;
  const moved = React.useMemo(
    () => {
      if (!statusGrouping && (!openSet.data || openSet.isPlaceholderData)) return NO_TASKS;
      const rows = statusGrouping ? rawColumns.flatMap(({ query }) => query.data?.pages.flatMap((page) => page.items) ?? []) : rawOpenItems;
      return movesWithoutRow(rows, statusView, scope, filters, !statusGrouping);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fixed columns: the seven data dependencies are listed in order
    [statusGrouping, openSet.data, openSet.isPlaceholderData, statusView, scope, filters, ...rawColumns.map(({ query }) => query.data)],
  );
  // The lists cannot say whether a Task they leave out is gone. A read of that Task, started after they did, can.
  React.useEffect(() => {
    for (const { id } of moved) {
      const placement = statusView.placements.get(id);
      if (!placement || placement.leftOut <= placement.confirmed) continue;
      // A read that runs already is joined; the status view is new when it ends. The store keeps what it answers.
      void client.fetchQuery({ ...taskDetailQueryOptions(id), staleTime: 0 }).catch(() => undefined);
    }
  }, [client, moved, statusView]);
  // The status view is new at every answer of a Task list, so these orders are never behind it.
  const starts = rawColumns.map(({ query, queryKey }) =>
    query.isPlaceholderData || query.data === undefined ? -1 : readStart(client, { queryKey, data: query.data })).join();
  const projectedColumns = React.useMemo(
    () => projectStatusColumns(
      rawColumns.map(({ status, query }, index) => ({
        status,
        data: query.data,
        at: Number(starts.split(',')[index]),
      })),
      statusView,
      moved,
      scope.publicUpdate,
    ),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fixed columns: the seven data dependencies are listed in order
    [starts, statusView, moved, scope.publicUpdate, ...rawColumns.map(({ query }) => query.data)],
  );

  const withProjection = (column: typeof backlog, index: number) => ({
    status: column.status,
    query: column.query,
    /** What the list itself answered, before the moves in flight are laid over it. */
    serverRows: loadedRows(column.query.data),
    items: projectedColumns[index]?.items ?? NO_TASKS,
    total: projectedColumns[index]?.total,
  });
  const columns = [
    withProjection(backlog, 0),
    withProjection(todo, 1),
    withProjection(doing, 2),
    withProjection(review, 3),
    withProjection(done, 4),
    withProjection(released, 5),
    withProjection(reopened, 6),
  ] as const;

  const openItems = React.useMemo(
    () => projectOpenItems(rawOpenItems, statusView, moved),
    [rawOpenItems, statusView, moved],
  );
  // Every Task the board has loaded, whichever grouping shows it.
  const loaded = React.useMemo(
    () =>
      statusGrouping
        ? projectedColumns.flatMap((column) => column.items)
        : openItems,
    [statusGrouping, projectedColumns, openItems],
  );
  const serverEmpty = statusGrouping
    ? answeredEmpty(rawColumns.map(({ query }) => query), rawColumns.reduce((sum, { query }) => sum + loadedRows(query.data), 0))
    : answeredEmpty([openSet], rawOpenItems.length);
  const selectedTask = React.useMemo(
    () => projectTaskDetail(readableDetail, statusView.status), [readableDetail, statusView]);
  const readKeys = statusGrouping ? rawColumns.map(({ queryKey }) => queryKey) : [openKey];
  return { columns, openSet, openItems, openKey, loaded, readKeys, serverEmpty, selectedTask, statusView };
}

/** Operational totals: board scope and `q` only, never the personal filters. */
export const TASK_BOARD_SUMMARY_KINDS = { all: 'all', unassigned: 'unassigned', doing: 'doing' } as const;
export type TaskBoardSummaryKind = keyof typeof TASK_BOARD_SUMMARY_KINDS;

export function taskBoardSummaryKey(kind: TaskBoardSummaryKind, scope: TaskBoardScope) {
  return [
    'tasks',
    'board-summary',
    {
      managedSystem: scope.managedSystem,
      q: scope.q,
      publicUpdate: scope.publicUpdate,
      kind,
    },
  ] as const;
}

function useBoardSummary(kind: TaskBoardSummaryKind, scope: TaskBoardScope) {
  const queryKey = taskBoardSummaryKey(kind, scope);
  const query = useQuery<ListTasksResponse>({
    queryKey,
    placeholderData: (previousData, previousQuery) =>
      placeholderDataForSearchOnly(queryKey, previousData, previousQuery),
    queryFn: ({ signal }) =>
      listTasks({
        signal,
        limit: 1,
        ...(kind === 'unassigned' ? { assignee: 'unassigned' } : {}),
        ...(kind === 'doing' ? { status: 'doing' as const } : {}),
        ...scopeParams(scope),
      }),
    staleTime: 30_000,
  });
  const rawTotal = query.data?.page?.total;
  const empty = answeredEmpty([query], rawTotal ?? query.data?.items.length ?? 0);
  const total =
    query.isPlaceholderData &&
    rawTotal === 0 &&
    concreteListSystemId(scope.managedSystem) !== undefined
      ? undefined
      : rawTotal;
  return { query, total, empty, emptyList: empty && queryKey };
}

export function useTaskBoardSummary(scope: TaskBoardScope) {
  const all = useBoardSummary(TASK_BOARD_SUMMARY_KINDS.all, scope);
  const unassigned = useBoardSummary(TASK_BOARD_SUMMARY_KINDS.unassigned, scope);
  const doing = useBoardSummary(TASK_BOARD_SUMMARY_KINDS.doing, scope);
  return {
    all: all.total,
    unassigned: unassigned.total,
    doing: doing.total,
    reads: [all.query, unassigned.query, doing.query],
    emptyLists: [all.emptyList, unassigned.emptyList, doing.emptyList],
    empty: {
      all: all.empty,
      unassigned: unassigned.empty,
      doing: doing.empty,
    },
  };
}
