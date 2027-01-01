import { listAllTasks } from '../../../lib/api/list-all';
import { listTasks } from '../../../lib/api/tasks';
import { concreteListSystemId } from '../../../lib/cross-system/useListDenial';
import { placeholderDataForSearchOnly } from '../../../lib/query/placeholder-data-for-search';
import { useReadStarts } from '../../../lib/query/use-read';
import type { ListTasksResponse, TaskDto, TaskStatus } from '@ap/feature-shared';
import { type QueryKey, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import * as React from 'react';
import { projectOpenItems, projectStatusColumns, useTaskStatusIntents } from './projectTaskBoard';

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

export type TaskBoardScope = {
  managedSystem: string | undefined;
  q: string | undefined;
  publicUpdate: 'missing' | undefined;
};
/** Personal filters as GET /tasks tokens (comma lists); never part of the summary strip. */
export type TaskBoardServerFilters = {
  priority?: string;
  milestone_id?: string;
  assignee?: string;
};
/** Detail fallback membership, independent of status. Unknown server-only predicates stay unproven. */
export function taskMatchesBoardPopulation(
  task: TaskDto,
  scope: TaskBoardScope,
  filters: TaskBoardServerFilters,
): boolean {
  if (
    scope.managedSystem &&
    scope.managedSystem !== 'all' &&
    task.primary_managed_system_id !== scope.managedSystem
  )
    return false;
  // A detail DTO cannot establish linked VOC/public-update membership.
  if (scope.publicUpdate) return false;
  const q = scope.q?.toLowerCase();
  if (q && !task.title.toLowerCase().includes(q) && !task.display_id.toLowerCase().startsWith(q)) {
    return false;
  }
  if (filters.priority && !filters.priority.split(',').includes(task.priority)) return false;
  if (filters.assignee) {
    const tokens = filters.assignee.split(',');
    const unassigned = task.assignee_actor_id === null && task.assignee_team_id === null;
    if (
      !(tokens.includes('unassigned') && unassigned) &&
      !(task.assignee_actor_id && tokens.includes(task.assignee_actor_id))
    )
      return false;
  }
  if (filters.milestone_id) {
    const tokens = filters.milestone_id.split(',');
    if (
      !(tokens.includes('any') && task.milestone_id !== null) &&
      !(tokens.includes('none') && task.milestone_id === null) &&
      !(task.milestone_id && tokens.includes(task.milestone_id))
    )
      return false;
  }
  return true;
}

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
  intentScopeKey,
}: {
  scope: TaskBoardScope;
  filters: TaskBoardServerFilters;
  statusGrouping: boolean;
  /** The `scopeKey` given to `useTaskStatusTransition`: only its moves are drawn. */
  intentScopeKey: string;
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
  const readStarted = useReadStarts(true);
  const statusReads = rawColumns.map((column) => ({ queryKey: column.queryKey, data: column.query.data }));
  const openRead = { queryKey: openKey, data: openSet.data };
  const intents = useTaskStatusIntents(statusGrouping ? statusReads : [openRead], intentScopeKey);

  // When each read began only matters to a move: with none, a read that changed nothing redraws nothing.
  const starts = intents.length === 0 ? '' : statusReads.map(readStarted).join();
  const projectedColumns = React.useMemo(
    () =>
      projectStatusColumns(
        rawColumns.map(({ status, query }, index) => ({
          status,
          data: query.data,
          readStartedAt: Number(starts.split(',')[index] ?? 0),
          hasMore: query.hasNextPage,
        })),
        intents,
        { scope, filters },
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- rawColumns is a new array each render: its seven reads are listed instead
    [starts, intents, scope, filters, ...rawColumns.flatMap(({ query }) => [query.data, query.hasNextPage])],
  );

  const withProjection = (column: typeof backlog, index: number) => ({
    status: column.status,
    query: column.query,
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

  const rawOpenItems = openSet.data?.items ?? NO_TASKS;
  const openItems = React.useMemo(
    () => projectOpenItems(rawOpenItems, intents),
    [rawOpenItems, intents],
  );
  // Every Task the board has loaded, whichever grouping shows it.
  const loaded = React.useMemo(
    () =>
      statusGrouping
        ? projectedColumns.flatMap((column) => column.items)
        : openItems,
    [statusGrouping, projectedColumns, openItems],
  );
  return { columns, openSet, openItems, openKey, loaded };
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
  const empty =
    query.isSuccess && !query.isPlaceholderData && (rawTotal ?? query.data.items.length) === 0;
  const total =
    query.isPlaceholderData &&
    rawTotal === 0 &&
    concreteListSystemId(scope.managedSystem) !== undefined
      ? undefined
      : rawTotal;
  return { total, empty };
}

export function useTaskBoardSummary(scope: TaskBoardScope) {
  const all = useBoardSummary(TASK_BOARD_SUMMARY_KINDS.all, scope);
  const unassigned = useBoardSummary(TASK_BOARD_SUMMARY_KINDS.unassigned, scope);
  const doing = useBoardSummary(TASK_BOARD_SUMMARY_KINDS.doing, scope);
  return {
    all: all.total,
    unassigned: unassigned.total,
    doing: doing.total,
    empty: {
      all: all.empty,
      unassigned: unassigned.empty,
      doing: doing.empty,
    },
  };
}
