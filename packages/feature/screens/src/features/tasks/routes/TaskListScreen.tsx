import { withdrawsRecord } from '../../../lib/query/refused-read';
import { actorLabelsById } from '../../../lib/cross-system/actor-labels';
import { personFallbackLabel } from '@ap/ui';
import { ListLoadMore } from '../../../components/ListLoadMore';
import { ListStateMessage } from '../../../components/ListStateMessage';
import { ScopedListDenialCard } from '../../../components/ScopedListDenialCard';
import { useMeBridge } from '../../../lib/api/me';
import { listTasks } from '../../../lib/api/tasks';
import { ApiError, isPermissionDenied } from '../../../lib/api/types';
import { TASK_PRIORITY_LABELS, TASK_STATUS_LABELS } from '../../../lib/copy/enum-labels';
import { GLOSSARY } from '../../../lib/copy/glossary';
import { LIST_SEARCH_EMPTY_LABEL, LIST_SEARCH_PLACEHOLDER } from '../../../lib/copy/list-search';
import { PERMISSION_BLOCKED_REASONS } from '../../../lib/copy/permission-reasons';
import {
  TASK_REPORT_FILTER_COPY as FILTER_COPY,
  TASK_LINK_MISSING_MESSAGE,
} from '../../../lib/copy/tasks';
import { useListDenial, useScopedEmptyListPermission } from '../../../lib/cross-system/useListDenial';
import { useWorkspaceActors } from '../../../lib/cross-system/useWorkspaceActors';
import { formatCount } from '../../../lib/format/count';
import { FeatureTimestamp } from '../../../components/FeatureTimestamp';
import { useHostSearchWriter } from '../../../lib/host/useHostSearchWriter';
import { placeholderDataForSearchOnly } from '../../../lib/query/placeholder-data-for-search';
import { taskDetailQueryOptions } from '../../../lib/cross-system/taskDetailQueryOptions';
import { useAnalyticsAreaFilterLabel } from '../../../lib/useAnalyticsAreaFilterLabel';
import { useCommittedSearchDraft } from '../../../lib/useCommittedSearchDraft';
import { type ListTasksResponse, type TaskStatus, taskStatusSchema } from '@ap/feature-shared';
import { InternalTaskBadge, OutlineBadge, UnassignedBadge } from '../../../ui/index';
import {
  ActiveFilterBar,
  ListShell,
  ObjectRow,
  PermissionBlockedPanel,
  SearchInput,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@ap/ui';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import * as React from 'react';
import {
  resolveTaskAssignee,
  taskPriorityToSeverity,
  taskTeamMark,
  useTaskManagedSystemNames,
  useTaskTeamNames,
} from '../adapters/taskDisplayAdapters';
import { LinkTargetMissingNotice } from '../components/LinkTargetMissingNotice';
import { useCloseFocusReturn } from '../hooks/useCloseFocusReturn';
import { useTaskPanelSelection } from '../hooks/useTaskPanelSelection';
import { validateTasksSearch } from './task-search';

const PAGE_SIZE = 50;
export const FILTER_KEYS = [
  'q',
  'filter.analytics_area',
  'status',
  'status_group',
  'overdue',
  'public_update',
  'reporter_update',
] as const;

export type TaskListFilters = {
  q?: string | undefined;
  'filter.analytics_area'?: string | undefined;
  status?: TaskStatus | undefined;
  status_group?: 'in-flight' | undefined;
  overdue?: true | undefined;
  public_update?: 'missing' | undefined;
  reporter_update?: 'needed' | undefined;
};

/**
 * The `/tasks` search as feature strings, the shape `useHostSearchWriter` needs: `validateTasksSearch` with its
 * boolean `overdue` as `'true'` (a host search is strings; the standalone seam turns it back, see TaskListRoute).
 */
function validateTaskListSearch(raw: unknown) {
  const { overdue, ...rest } = validateTasksSearch(raw);
  return { ...rest, overdue: overdue === true ? ('true' as const) : undefined };
}

function dot() {
  return <span className="h-1 w-1 rounded-full bg-text-muted/60" aria-hidden="true" />;
}

export interface TaskListScreenProps {
  /** The hosted menu's capability for scoped list reads. */
  capability?: string;
  view: 'backlog' | 'my';
  /** `false`: the list never selects its first row; the selection is the URL `param` only (the host owns the detail). */
  autoSelect: boolean;
  /** The host's detail for the selected Task; `onClose` drops `param` from the URL. */
  renderDetail: (
    taskId: string,
    options: {
      view: 'backlog' | 'my';
      actorNamesById: ReadonlyMap<string, string>;
      managedSystemNamesById: ReadonlyMap<string, string>;
      onClose: () => void;
    },
  ) => React.ReactNode;
}

export function TaskListScreen({ capability = 'finding.manage', view, autoSelect, renderDetail }: TaskListScreenProps) {
  // Writes fold on the latest pending search and any host navigation drops the fold (useHostSearchWriter).
  const { search, write } = useHostSearchWriter('/tasks', validateTaskListSearch);
  const selectedParam = search.param;
  const managedSystem = search.managedSystem;
  const filters: TaskListFilters = {
    q: search.q,
    'filter.analytics_area': search['filter.analytics_area'],
    status: search.status,
    status_group: search.status_group,
    overdue: search.overdue === 'true' ? true : undefined,
    public_update: search.public_update,
    reporter_update: search.reporter_update,
  };
  const writeSearch = React.useCallback(
    (draft: string) => {
      const next = draft.trim();
      if (next === (search.q ?? '')) return false;
      write(
        ({ q: _q, ...previous }) => ({
          ...previous,
          ...(next === '' ? {} : { q: next }),
        }),
        { replace: true },
      );
      return true;
    },
    [search.q, write],
  );
  const searchInputRef = React.useRef<HTMLInputElement>(null);
  const { draft, setDraft, commit } = useCommittedSearchDraft({
    committed: filters.q ?? '',
    write: writeSearch,
  });
  const { rowRef, returnFocus, cancel } = useCloseFocusReturn(
    JSON.stringify([view, managedSystem ?? null]),
  );
  const onSelectionChange = React.useCallback(
    (id: string | null, replace: boolean) => {
      write(
        (previous) => {
          if (id !== null) return { ...previous, view, param: id };
          const { param: _param, ...rest } = previous;
          return rest;
        },
        { replace },
      );
    },
    [write, view],
  );
  const wireFilters = {
    ...(filters.q === undefined ? {} : { q: filters.q }),
    ...(filters['filter.analytics_area'] === undefined
      ? {}
      : { analytics_area_id: filters['filter.analytics_area'] }),
    ...(filters.status === undefined ? {} : { status: filters.status }),
    ...(filters.status_group === undefined ? {} : { status_group: filters.status_group }),
    ...(filters.overdue === undefined ? {} : { overdue: 'true' as const }),
    ...(filters.public_update === undefined ? {} : { public_update: filters.public_update }),
    ...(filters.reporter_update === undefined ? {} : { reporter_update: filters.reporter_update }),
  };
  const areaLabel = useAnalyticsAreaFilterLabel(filters['filter.analytics_area'], managedSystem);
  const removeFilters = (keys: readonly (keyof TaskListFilters)[]) => {
    write((previous) => {
      const next = { ...previous };
      for (const key of keys) delete next[key];
      return next;
    });
  };
  const labels = {
    q: `${LIST_SEARCH_PLACEHOLDER}: ${filters.q ?? ''}`,
    'filter.analytics_area': areaLabel,
    status:
      filters.status === undefined ? '' : FILTER_COPY.status(TASK_STATUS_LABELS[filters.status]),
    status_group: FILTER_COPY.inFlight,
    overdue: FILTER_COPY.overdue,
    public_update: FILTER_COPY.publicUpdate,
    reporter_update: FILTER_COPY.reporterUpdate,
  };
  const activeFilters = FILTER_KEYS.flatMap((key) =>
    filters[key] === undefined
      ? []
      : [{ key, label: labels[key], onRemove: () => removeFilters([key]) }],
  );
  const tasksKey = ['tasks', view, managedSystem, 'pages', wireFilters] as const;
  const tasksQuery = useInfiniteQuery({
    queryKey: tasksKey,
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: ListTasksResponse) =>
      last.page?.has_more ? last.page.cursor : undefined,
    queryFn: ({ signal, pageParam }) =>
      listTasks({
        signal,
        limit: PAGE_SIZE,
        ...wireFilters,
        ...(pageParam === undefined ? {} : { cursor: pageParam }),
        ...(view === 'my' ? { assignee: 'me' } : {}),
        ...(managedSystem !== undefined ? { managed_system_id: managedSystem } : {}),
      }),
    placeholderData: (previousData, previousQuery) =>
      placeholderDataForSearchOnly(tasksKey, previousData, previousQuery),
    staleTime: 30 * 1000,
  });
  const { actors, isPending: actorsPending } = useWorkspaceActors();
  const managedSystemNamesById = useTaskManagedSystemNames();
  const items = React.useMemo(
    () => tasksQuery.data?.pages.flatMap((page) => page.items) ?? [],
    [tasksQuery.data],
  );
  const teamNames = useTaskTeamNames(items);
  const { selectedId, linkMissing, selectRow, closePanel, markLinkMissing } = useTaskPanelSelection(
    {
      // Previous rows stay clickable while loading, but cannot auto-select for the new context.
      selectedParam,
      items: tasksQuery.isPlaceholderData ? [] : items,
      context: [view, JSON.stringify([managedSystem, wireFilters])],
      onSelectionChange,
      autoSelect,
    },
  );
  const scopedPermission = useScopedEmptyListPermission({
    capability,
    managedSystemId: managedSystem,
    empty: tasksQuery.isSuccess && !tasksQuery.isPlaceholderData && items.length === 0,
  });
  const scopeCheckFailed = scopedPermission.state === 'error';
  const listFailed =
    tasksQuery.isError &&
    (!tasksQuery.isFetchNextPageError || isPermissionDenied(tasksQuery.error));
  const listUnavailable = scopeCheckFailed || listFailed;
  const scopedBlocked = scopedPermission.state === 'blocked';
  const { denied: listPermissionDenied, cardProps } = useListDenial({
    error: listFailed ? tasksQuery.error : null,
    forbidden: 'permission',
    scopedPermission,
    managedSystemId: managedSystem,
    identity: JSON.stringify(tasksKey),
    ...(scopedBlocked || isPermissionDenied(tasksQuery.error)
      ? { drawer: { selectedId, close: closePanel } } : {}),
  });
  // A denied refetch keeps the cached pages; the blocked state shows no count derived from them.
  const scopeUnverified = scopedPermission.state === 'checking' || scopedPermission.state === 'error';
  const total = listPermissionDenied || scopeUnverified ? undefined : tasksQuery.data?.pages[0]?.page?.total;
  const me = useMeBridge();
  const detailQuery = useQuery({
    ...taskDetailQueryOptions(selectedId),
    enabled: selectedId !== null,
  });
  const actorNamesById = React.useMemo(
    () => actorLabelsById(actors),
    [actors],
  );

  // #1032: a new selection (row click or URL param) cancels a pending focus return.
  React.useEffect(() => {
    if (selectedId !== null) cancel();
  }, [selectedId, cancel]);

  const selected =
    !linkMissing && selectedId
      ? (items.find((item) => item.id === selectedId) ?? detailQuery.data ?? null)
      : null;
  React.useEffect(() => {
    const item = detailQuery.data;
    const filteredOut =
      item !== undefined &&
      item.id === selectedId &&
      ((managedSystem !== undefined &&
        managedSystem !== 'all' &&
        item.primary_managed_system_id !== managedSystem) ||
        (view === 'my' && me.data !== undefined && item.assignee_actor_id !== me.data.actor.id));
    if (
      (detailQuery.error instanceof ApiError && detailQuery.error.status === 404) ||
      filteredOut
    ) {
      markLinkMissing();
    }
  }, [
    detailQuery.data,
    detailQuery.error,
    selectedId,
    managedSystem,
    view,
    me.data,
    markLinkMissing,
  ]);

  // #682 owner decision sets title/count and empty copy within the prototype Tasks list.
  return (
    <ListShell
      {...(!listPermissionDenied
        ? {
            toolbar: {
              actions: (
                <SearchInput
                  inputRef={searchInputRef}
                  placeholder={LIST_SEARCH_PLACEHOLDER}
                  value={draft}
                  onValueChange={setDraft}
                  onCommit={commit}
                />
              ),
              title: (
                <span className="flex items-center gap-2">
                  {view === 'my' ? GLOSSARY.myTasks : GLOSSARY.allTasks}
                  {total !== undefined ? <OutlineBadge>{formatCount(total)}</OutlineBadge> : null}
                </span>
              ),
            },
          }
        : {})}
      tabs={
        view === 'my' && !listPermissionDenied ? (
          <div className="my-2">
            <Select
              value={filters.status ?? filters.status_group ?? 'all'}
              onValueChange={(value) => {
                write(({ status: _status, status_group: _group, ...previous }) => ({
                  ...previous,
                  ...(value === 'all'
                    ? {}
                    : value === 'in-flight'
                      ? { status_group: 'in-flight' as const }
                      : { status: taskStatusSchema.parse(value) }),
                }));
              }}
            >
              <SelectTrigger density="compact" className="w-fit" aria-label="Task 상태">
                <span className="mr-1 text-text-muted">{FILTER_COPY.status('')}</span>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">전체 상태</SelectItem>
                <SelectItem value="in-flight">{FILTER_COPY.inFlightOption}</SelectItem>
                {taskStatusSchema.options.map((status) => (
                  <SelectItem key={status} value={status}>
                    {TASK_STATUS_LABELS[status]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : undefined
      }
      list={
        <>
          {!listPermissionDenied ? (
            <ActiveFilterBar
              items={activeFilters}
              onClearAll={() => removeFilters(FILTER_KEYS)}
              className="mx-5 my-2"
            />
          ) : null}
          {tasksQuery.isLoading || scopedPermission.state === 'checking' ? (
            <div className="p-4 text-sm text-text-muted">Task를 불러오는 중…</div>
          ) : listPermissionDenied ? (
            <ScopedListDenialCard
              {...cardProps}
              category="Task 목록"
              reason={PERMISSION_BLOCKED_REASONS.taskList}
              returnRouteIntent={view === 'my' ? '/tasks?view=my' : '/tasks?view=backlog'}
              capability={capability}
              recoverToMyVocs
            />
          ) : null}
          {listUnavailable && !listPermissionDenied && scopedPermission.state !== 'checking' && (
            <ListStateMessage
              variant="error"
              title="Task 목록을 불러오지 못했습니다"
              body="잠시 후 다시 시도하세요."
              action={{
                label: '다시 시도',
                onClick: scopeCheckFailed ? scopedPermission.retry : () => void tasksQuery.refetch(),
              }}
            />
          )}
          {!tasksQuery.isLoading && !listPermissionDenied && !scopeUnverified &&
            (!listFailed || (items.length > 0 && !withdrawsRecord(tasksQuery.error))) && (
            <>
              {items.map((task) => {
                const assignee = resolveTaskAssignee(task.assignee_actor_id, actorNamesById);
                return (
                  <ObjectRow
                    key={task.id}
                    ref={rowRef(task.id)}
                    id={task.display_id}
                    title={task.title}
                    selected={selected?.id === task.id}
                    density="default"
                    severity={taskPriorityToSeverity(task.priority)}
                    onClick={() => selectRow(task.id)}
                    badges={<InternalTaskBadge status={task.status} />}
                    meta={
                      <>
                        <span>{TASK_PRIORITY_LABELS[task.priority]}</span>
                        {view !== 'my' || task.assignee_actor_id ? (
                          <>
                            {dot()}
                            <span>
                              {task.assignee_actor_id ? (
                                assignee.kind === 'resolved' ? (
                                  assignee.displayName
                                ) : (
                                  personFallbackLabel({ pending: actorsPending })
                                )
                              ) : task.assignee_team_id ? (
                                taskTeamMark(task.assignee_team_id, teamNames)
                              ) : (
                                <UnassignedBadge />
                              )}
                            </span>
                          </>
                        ) : null}
                        {dot()}
                        <span>
                          {managedSystemNamesById.get(task.primary_managed_system_id) ??
                            '시스템'}
                        </span>
                        {dot()}
                        <span><FeatureTimestamp at={task.updated_at} notation="list" /></span>
                      </>
                    }
                  />
                );
              })}
              <ListLoadMore
                hasMore={tasksQuery.hasNextPage}
                loadingMore={tasksQuery.isFetchingNextPage}
                failed={tasksQuery.isFetchNextPageError}
                onLoadMore={() => void tasksQuery.fetchNextPage()}
              />
              {items.length === 0 &&
                (filters.q ? (
                  <ListStateMessage
                    variant="filtered"
                    title={LIST_SEARCH_EMPTY_LABEL}
                    action={{
                      label: '검색 초기화',
                      focusTarget: () => searchInputRef.current,
                      onClick: () => writeSearch(''),
                    }}
                  />
                ) : activeFilters.length > 0 ? (
                  <ListStateMessage
                    variant="filtered"
                    title={FILTER_COPY.empty}
                    body={activeFilters.map((filter) => filter.label).join(' · ')}
                  />
                ) : view === 'my' ? (
                  <ListStateMessage variant="empty" title="나에게 배정된 Task가 없습니다." />
                ) : (
                  <ListStateMessage
                    variant="empty"
                    title="Task가 없습니다."
                    body="생성된 Task가 여기에 표시됩니다."
                  />
                ))}
            </>
          )}
        </>
      }
      detailPanel={
        scopedBlocked ? null : linkMissing ? (
          <LinkTargetMissingNotice message={TASK_LINK_MISSING_MESSAGE} />
        ) : isPermissionDenied(detailQuery.error) ? (
          <PermissionBlockedPanel
            state="denied"
            category="Task detail"
            reason={PERMISSION_BLOCKED_REASONS.taskDetail}
            className="m-4"
          />
        ) : selected ? (
          renderDetail(selected.id, {
            view,
            actorNamesById,
            managedSystemNamesById,
            onClose: () => {
              returnFocus(selected.id);
              closePanel();
            },
          })
        ) : null
      }
    />
  );
}
