import { fromConfirmed, useQueryReadResult } from '../../../lib/query/use-read';
import { hasFetchedAnswer } from '../../../lib/query/read-retention';
import { actorLabelsById } from '../../../lib/cross-system/actor-labels';
import { personFallbackLabel } from '@ap/ui';
import { readErrorMessage } from '../../../lib/copy/rate-limit';
import { ListStateMessage } from '../../../components/ListStateMessage';
import { ScopedListDenialCard } from '../../../components/ScopedListDenialCard';
import { mapUnknownError } from '../../../lib/api/errorMapper';
import { listMilestones } from '../../../lib/api/milestones';
import { ApiError, isPermissionDenied } from '../../../lib/api/types';
import { TASK_PRIORITY_LABELS, TASK_STATUS_LABELS } from '../../../lib/copy/enum-labels';
import { LIST_SEARCH_EMPTY_LABEL, LIST_SEARCH_PLACEHOLDER } from '../../../lib/copy/list-search';
import { PERMISSION_BLOCKED_REASONS } from '../../../lib/copy/permission-reasons';
import { TASK_BOARD_COPY } from '../../../lib/copy/task-board';
import { useListDenial, useScopedEmptyListPermission } from '../../../lib/cross-system/useListDenial';
import {
  MILESTONE_LABEL,
  TASK_MILESTONE_COPY,
  TASK_REPORT_FILTER_COPY as FILTER_COPY,
  TASK_LINK_MISSING_MESSAGE,
} from '../../../lib/copy/tasks';
import { useWorkspaceActors } from '../../../lib/cross-system/useWorkspaceActors';
import { formatCount } from '../../../lib/format/count';
import { HostLink, useHostNavigate, useHostSeam, useHostSearch } from '../../../lib/host/host-seam';
import { searchHref } from '../../../lib/host/search';
import { taskDetailQueryOptions } from '../../../lib/cross-system/taskDetailQueryOptions';
import { useCommittedSearchDraft } from '../../../lib/useCommittedSearchDraft';
import { type ListTasksResponse, type TaskDto, type TaskStatus, taskPrioritySchema } from '@ap/feature-shared';
import { OutlineBadge } from '../../../ui/index';
import {
  ActiveFilterBar,
  ListFilterButton,
  SearchInput,
  WorkbenchShell,
  prefersReducedMotion,
  readMotionTiming,
  subscribeMotion,
} from '@ap/ui';
import {
  type Announcements,
  DndContext,
  defaultDropAnimation,
  type DragEndEvent,
  DragOverlay,
  type DragStartEvent,
  type DropAnimation,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import { type InfiniteData, useQuery, useQueryClient } from '@tanstack/react-query';
import * as React from 'react';
import { createPortal } from 'react-dom';
import {
  resolveTaskAssignee,
  taskTeamLabel,
  useTaskManagedSystemNames,
  useTaskTeamNames,
} from '../adapters/taskDisplayAdapters';
import { LinkTargetMissingNotice } from '../components/LinkTargetMissingNotice';
import { TaskBoardCardPreview } from '../components/task-board/TaskBoardCard';
import { TaskBoardColumn } from '../components/task-board/TaskBoardColumn';
import {
  type TaskBoardGroupBy,
  TaskBoardGroupByButton,
} from '../components/task-board/TaskBoardGroupByButton';
import { useTaskBoardDragGeometry } from '../components/task-board/useTaskBoardDragGeometry';
import {
  type TaskBoardServerFilters,
  taskBoardColumnKey,
  taskBoardColumnOptions,
  taskMatchesBoardPopulation,
  useTaskBoardData,
  useTaskBoardSummary,
} from '../hooks/useTaskBoardData';
import { useTaskBoardKeyboardFocus } from '../hooks/useTaskBoardKeyboardFocus';
import { useTaskPanelSelection } from '../hooks/useTaskPanelSelection';
import { useTaskStatusTransition } from '../hooks/useTaskStatusTransition';
import { validateTasksSearch } from './task-search';

// Never auto-select: the board opens a card only from the URL or a click.
function taskDropAnimation(): DropAnimation | null {
  const timing = readMotionTiming('slow', 'enter');
  if (timing.durationMs === 0) return null;
  return {
    duration: timing.durationMs,
    easing: timing.easing,
    sideEffects: args => {
      const restore = defaultDropAnimation.sideEffects?.(args);
      const unsubscribe = subscribeMotion(() => {
        if (prefersReducedMotion()) {
          // The overlay waits for animation.onfinish before it releases the overlay and restores the original node.
          for (const animation of args.dragOverlay.node.getAnimations?.() ?? []) animation.finish();
        }
      });
      return () => { unsubscribe(); restore?.(); };
    },
  };
}

const NO_AUTO_SELECT: readonly { id: string }[] = [];
const SELECTION_LIMIT = 20;
function preventKeyboardArrowDefault(event: KeyboardEvent) {
  if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.code)) {
    event.preventDefault();
  }
}

function TaskBoardDndContext({
  onDragStart,
  onDragEnd,
  onDragCancel,
  ...props
}: React.ComponentProps<typeof DndContext>) {
  const [keyboardDragActive, setKeyboardDragActive] = React.useState(false);
  React.useEffect(() => {
    if (!keyboardDragActive) return;
    document.addEventListener('keydown', preventKeyboardArrowDefault);
    return () => document.removeEventListener('keydown', preventKeyboardArrowDefault);
  }, [keyboardDragActive]);
  return (
    <DndContext
      {...props}
      onDragStart={(event) => {
        setKeyboardDragActive(event.activatorEvent instanceof KeyboardEvent);
        onDragStart?.(event);
      }}
      onDragEnd={(event) => {
        setKeyboardDragActive(false);
        onDragEnd?.(event);
      }}
      onDragCancel={(event) => {
        setKeyboardDragActive(false);
        onDragCancel?.(event);
      }}
    />
  );
}

type Filters = Record<string, string[]>;

function groupValue(task: TaskDto, groupBy: TaskBoardGroupBy): string {
  if (groupBy === 'priority') return task.priority;
  if (groupBy === 'managedSystem') return task.primary_managed_system_id;
  if (groupBy === 'assignee')
    return (
      task.assignee_actor_id ??
      (task.assignee_team_id ? `team:${task.assignee_team_id}` : '__unassigned')
    );
  return task.status;
}

const FILTER_TOKENS: Record<string, string> = {
  __any: 'any',
  __none: 'none',
  __unassigned: 'unassigned',
};

// Filter checkboxes -> GET /tasks tokens. The popup values stay React state, not URL state.
function toServerFilters(filters: Filters): TaskBoardServerFilters {
  const list = (key: string) =>
    (filters[key] ?? []).map((value) => FILTER_TOKENS[value] ?? value).join(',');
  const priority = list('priority');
  const milestone = list('milestone');
  const assignee = list('assignee');
  return {
    ...(priority === '' ? {} : { priority }),
    ...(milestone === '' ? {} : { milestone_id: milestone }),
    ...(assignee === '' ? {} : { assignee }),
  };
}

export interface TaskBoardScreenProps {
  /** The hosted menu's capability for scoped list reads. */
  capability?: string;
  /** The host's detail for the selected Task, rendered in place; `onClose` drops `param` from the URL. */
  renderDetail: (
    taskId: string,
    options: {
      actorNamesById: ReadonlyMap<string, string>;
      actorsPending?: boolean | undefined;
      managedSystemNamesById: ReadonlyMap<string, string>;
      hasActionFooter: boolean;
      onMoveToNextStatus(taskId: string): void;
      onClose(): void;
    },
  ) => React.ReactNode;
}

/** The board's slice of the `/tasks` search as feature strings. */
function validateBoardSearch(raw: unknown) {
  const { q, managedSystem, param, public_update } = validateTasksSearch(raw);
  return { q, managedSystem, param, public_update };
}

const BOARD_VIEW = 'board';
const REQUESTS_VIEW = 'requests';

export function TaskBoardScreen({ capability = 'finding.manage', renderDetail }: TaskBoardScreenProps) {
  const hostSearch = useHostSearch();
  const {
    q,
    managedSystem,
    param: selectedParam,
    public_update: publicUpdate,
  } = React.useMemo(() => validateBoardSearch(hostSearch), [hostSearch]);
  const navigate = useHostNavigate();
  const { canLink } = useHostSeam();
  const boardHref = React.useCallback(
    (changes: {
      q?: string | undefined;
      param?: string | undefined;
      public_update?: string | undefined;
    }) =>
      searchHref('/tasks', {
        view: BOARD_VIEW,
        q: 'q' in changes ? changes.q : q,
        managedSystem,
        param: 'param' in changes ? changes.param : selectedParam,
        public_update: 'public_update' in changes ? changes.public_update : publicUpdate,
      }),
    [q, managedSystem, selectedParam, publicUpdate],
  );
  const requestsHref = searchHref('/tasks', { view: REQUESTS_VIEW, managedSystem });
  const requestsLinkable = canLink(requestsHref);
  const queryClient = useQueryClient();
  const writeSearch = React.useCallback(
    (draft: string) => {
      const next = draft.trim();
      if (next === (q ?? '')) return false;
      navigate(boardHref({ q: next === '' ? undefined : next }), { replace: true });
      return true;
    },
    [navigate, boardHref, q],
  );
  const searchInputRef = React.useRef<HTMLInputElement>(null);
  const { draft, setDraft, commit } = useCommittedSearchDraft({
    committed: q ?? '',
    write: writeSearch,
  });
  const [activeTask, setActiveTask] = React.useState<TaskDto | null>(null);
  const [dropAnimation, setDropAnimation] = React.useState<DropAnimation | null>(null);
  const geometry = useTaskBoardDragGeometry();
  const { boardScroller } = geometry;
  // The global CSS stops the overlay's keyboard transition when the preference changes.
  const overlayTransition = 'transform var(--motion-duration-fast) var(--motion-ease-standard)';
  const [groupBy, setGroupBy] = React.useState<TaskBoardGroupBy>('status');
  const [filters, setFilters] = React.useState<Filters>({});
  const [milestoneScope, setMilestoneScope] = React.useState(managedSystem);
  // Milestone choices are scope-bound: a held exact choice does not survive a scope change.
  if (milestoneScope !== managedSystem) {
    setMilestoneScope(managedSystem);
    if (filters.milestone?.some((value) => !(value in FILTER_TOKENS))) {
      const kept = filters.milestone.filter((value) => value in FILTER_TOKENS);
      const { milestone: _milestone, ...rest } = filters;
      setFilters(kept.length > 0 ? { ...rest, milestone: kept } : rest);
    }
  }
  const serverFilters = React.useMemo(() => toServerFilters(filters), [filters]);
  const filtersKey = JSON.stringify(serverFilters);
  const hasPersonalFilters = filtersKey !== '{}';
  const statusGrouping = groupBy === 'status';
  const scope = React.useMemo(
    () => ({ managedSystem, q, publicUpdate }),
    [managedSystem, q, publicUpdate],
  );
  const data = useTaskBoardData({ scope, filters: serverFilters, statusGrouping });
  const summary = useTaskBoardSummary(scope);
  const caches = React.useMemo(
    () =>
      statusGrouping
        ? ({
            mode: 'status',
            summaryScope: scope,
            includesFallback: (task: TaskDto) =>
              taskMatchesBoardPopulation(task, scope, serverFilters),
            columnKey: (status: TaskStatus) => taskBoardColumnKey(scope, serverFilters, status),
            ensureColumn: (status: TaskStatus) =>
              queryClient.ensureInfiniteQueryData(
                taskBoardColumnOptions(scope, serverFilters, status),
              ),
          } as const)
        : ({ mode: 'open', openKey: data.openKey, summaryScope: scope } as const),
    [statusGrouping, scope, serverFilters, queryClient, data.openKey],
  );
  const mutation = useTaskStatusTransition(
    caches,
    JSON.stringify({ groupBy, ...scope, filters: serverFilters }),
  );
  const { actors, error: actorsError, isPending: actorsPending } = useWorkspaceActors();
  const unknownActorLabel = readErrorMessage(actorsError, personFallbackLabel({ pending: actorsPending }));
  const systemNames = useTaskManagedSystemNames();
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: geometry.coordinateGetter,
      scrollBehavior: 'auto',
    }),
  );
  const actorNames = React.useMemo(
    () => actorLabelsById(actors),
    [actors],
  );
  const items = data.loaded;
  const teamNames = useTaskTeamNames(items);

  // Selection: URL param or a click only (no first-item auto-selection); a Task that no loaded
  // page contains resolves through GET /tasks/:id.
  const onSelectionChange = React.useCallback(
    (id: string | null, replace: boolean) => {
      if (id !== null) {
        navigate(boardHref({ param: id }));
        return;
      }
      navigate(boardHref({ param: undefined }), replace ? { replace: true } : undefined);
    },
    [navigate, boardHref],
  );
  const { selectedId, linkMissing, selectRow, closePanel, markLinkMissing } = useTaskPanelSelection(
    {
      selectedParam,
      items: NO_AUTO_SELECT,
      context: ['board', managedSystem],
      onSelectionChange,
    },
  );
  const detailOptions = taskDetailQueryOptions(selectedId);
  const detailQuery = useQuery({ ...detailOptions, enabled: selectedId !== null });
  const detailRead = useQueryReadResult(detailQuery, detailOptions);
  function taskTarget(id: string) {
    return fromConfirmed({ board: { confirmed: data.confirmedItems } }, ({ board }) =>
      board.find((task) => task.id === id)) ??
      fromConfirmed({ detailRead }, ({ detailRead }) => detailRead.id === id ? detailRead : undefined);
  }
  function dragTarget(task: TaskDto) {
    if (!statusGrouping) return undefined;
    const { queryHash } = queryClient.defaultQueryOptions({
      queryKey: taskBoardColumnKey(scope, serverFilters, task.status),
    });
    const source = queryClient.getQueryCache().get<InfiniteData<ListTasksResponse>>(queryHash);
    // A read can settle before React commits the new column state.
    const confirmed = source?.state.status === 'success' && hasFetchedAnswer(queryClient, queryHash)
      ? source.state.data : undefined;
    return fromConfirmed({ source: { confirmed } }, ({ source }) =>
      source.pages.flatMap((page) => page.items).find(({ id }) => id === task.id));
  }
  // Retire the gesture's card when its source loses confirmation, even if a retry succeeds before release.
  if (statusGrouping && activeTask && !data.columns.find(({ status }) => status === activeTask.status)?.confirmed) {
    setActiveTask(null);
  }
  React.useEffect(() => {
    const detail = detailQuery.data;
    const outOfScope =
      detail !== undefined &&
      detail.id === selectedId &&
      managedSystem !== undefined &&
      managedSystem !== 'all' &&
      detail.primary_managed_system_id !== managedSystem;
    if ((detailQuery.error instanceof ApiError && detailQuery.error.status === 404) || outOfScope) {
      markLinkMissing();
    }
  }, [detailQuery.data, detailQuery.error, selectedId, managedSystem, markLinkMissing]);

  const focusScope = React.useMemo(
    () => ({ groupBy, managedSystem, publicUpdate, q, filters: filtersKey }),
    [groupBy, managedSystem, publicUpdate, q, filtersKey],
  );
  const queryStates = statusGrouping ? data.columns.map((column) => column.query) : [data.openSet];
  const anyFetching = queryStates.some((query) => query.isFetching);
  const keyboardFocus = useTaskBoardKeyboardFocus({
    scope: focusScope,
    tasks: items,
    boardScroller,
    isFetching: anyFetching,
    isReconciling: mutation.isReconciling,
  });
  // Retained route state and its resets. Scope, grouping or filter changes drop everything that
  // belongs to a gesture: the dragged copy, its drop animation, the tracked column and the
  // pickup announcement. The selection follows the URL (useTaskPanelSelection), mutation tokens
  // live with the transition hook for the route's lifetime so late rejections stay guarded, and
  // pending focus recovery clears in useTaskBoardKeyboardFocus.
  const pickupColumn = React.useRef<TaskStatus | null>(null);
  const { reset: resetGeometry } = geometry;
  const resetScope = [managedSystem, publicUpdate, q, groupBy, filtersKey].join('\u0000');
  const lastResetScope = React.useRef(resetScope);
  React.useEffect(() => {
    if (lastResetScope.current === resetScope) return;
    lastResetScope.current = resetScope;
    setActiveTask(null);
    setDropAnimation(null);
    pickupColumn.current = null;
    resetGeometry();
  }, [resetScope, resetGeometry]);

  const columns = React.useMemo(() => {
    if (groupBy === 'status') {
      return data.columns.map((column) => ({
        key: column.status as string,
        label: TASK_STATUS_LABELS[column.status],
      }));
    }
    if (groupBy === 'priority') {
      return [...taskPrioritySchema.options].reverse().map((key) => ({
        key: key as string,
        label: TASK_PRIORITY_LABELS[key],
      }));
    }
    if (groupBy === 'managedSystem')
      return [...systemNames].map(([key, label]) => ({ key, label }));
    return [
      ...new Set(
        items
          .map(
            (t) =>
              t.assignee_actor_id ?? (t.assignee_team_id ? `team:${t.assignee_team_id}` : null),
          )
          .filter((id): id is string => id !== null),
      ),
    ]
      .map((key) => ({
        key,
        label: key.startsWith('team:')
          ? taskTeamLabel(key.slice(5), teamNames)
          : (actorNames.get(key) ?? unknownActorLabel),
      }))
      .concat({ key: '__unassigned', label: '미배정' });
  }, [actorNames, unknownActorLabel, teamNames, items, groupBy, systemNames, data.columns]);

  const milestoneChoices = useQuery({
    queryKey: ['milestones', 'board-options', managedSystem ?? null] as const,
    queryFn: ({ signal }) =>
      listMilestones({
        signal,
        ...(managedSystem !== undefined ? { managed_system_id: managedSystem } : {}),
      }),
    staleTime: 30_000,
  });
  function changeFilters(next: Filters) {
    const bounded: Filters = {};
    for (const [key, values] of Object.entries(next)) {
      // An over-long selection keeps the previous values rather than failing every request.
      bounded[key] = values.length > SELECTION_LIMIT ? (filters[key] ?? []) : values;
      if (bounded[key]?.length === 0) delete bounded[key];
    }
    setFilters(bounded);
  }
  function dropPublicUpdate() {
    navigate(boardHref({ public_update: undefined }));
  }
  const announcements = React.useMemo<Announcements>(() => {
    const taskFor = (active: Parameters<Announcements['onDragStart']>[0]['active']) =>
      active.data.current?.task as TaskDto | undefined;
    const displayId = (active: Parameters<Announcements['onDragStart']>[0]['active']) =>
      taskFor(active)?.display_id ?? String(active.id);
    const columnLabel = (over: Parameters<Announcements['onDragOver']>[0]['over']) =>
      over ? TASK_STATUS_LABELS[over.id as TaskStatus] : null;
    return {
      onDragStart: ({ active }) => {
        const task = taskFor(active);
        pickupColumn.current = task?.status ?? null;
        return TASK_BOARD_COPY.pickup(
          displayId(active),
          task ? TASK_STATUS_LABELS[task.status] : String(active.id),
        );
      },
      onDragOver: ({ active, over }) => {
        if (pickupColumn.current !== null && over?.id === pickupColumn.current) return undefined;
        if (over && over.id !== pickupColumn.current) pickupColumn.current = null;
        return TASK_BOARD_COPY.over(displayId(active), columnLabel(over));
      },
      onDragEnd: ({ active, over }) => TASK_BOARD_COPY.drop(displayId(active), columnLabel(over)),
      onDragCancel: ({ active }) => TASK_BOARD_COPY.cancel(displayId(active)),
    };
  }, []);
  function onDragStart(event: DragStartEvent) {
    keyboardFocus.startDrag();
    geometry.onDragStart(event);
    setDropAnimation(taskDropAnimation());
    setActiveTask((event.active.data.current?.task as TaskDto | undefined) ?? null);
  }
  function onDragEnd(event: DragEndEvent) {
    geometry.onDragEnd();
    const task = event.active.data.current?.task as TaskDto | undefined;
    const target = event.over?.id;
    const decided = task && dragTarget(task);
    const willMove = decided && typeof target === 'string' && decided.value.status !== target;
    // dnd-kit reads this state after the end-event commit.
    setDropAnimation(willMove ? null : taskDropAnimation());
    setActiveTask(null);
    if (willMove) {
      const recoverRejection =
        event.activatorEvent instanceof KeyboardEvent
          ? keyboardFocus.requestMove(decided.value.id, target as TaskStatus)
          : null;
      // Per-invocation promises also settle when a newer mutation supersedes this one.
      void mutation.mutateAsync({ task: decided, status: target as TaskStatus }).catch(() => {
        recoverRejection?.();
      });
    }
  }
  const selected =
    !linkMissing && selectedId
      ? (items.find((item) => item.id === selectedId) ?? detailQuery.data ?? null)
      : null;
  const openDetailId = !linkMissing ? selectedId : null;
  function moveToNextStatus(taskId: string) {
    const task = taskTarget(taskId);
    const nextStatus: Partial<Record<TaskStatus, TaskStatus>> = {
      backlog: 'todo',
      todo: 'doing',
      doing: 'review',
      review: 'done',
      done: 'released',
      reopened: 'todo',
    };
    const next = task && nextStatus[task.value.status];
    if (task && next) {
      keyboardFocus.replaceTask(taskId);
      mutation.mutate({ task, status: next });
    }
  }

  const states = queryStates.map((query) => ({
    query,
    pending: query.isPending,
    errored: query.isError && query.data === undefined,
  }));
  const primaryEmpty =
    items.length === 0 && queryStates.every((query) => query.isSuccess && !query.isPlaceholderData);
  const summaryEmpty = summary.empty.all || summary.empty.unassigned || summary.empty.doing;
  const milestoneChoicesEmpty =
    milestoneChoices.isSuccess &&
    !milestoneChoices.isPlaceholderData &&
    milestoneChoices.data.items.length === 0;
  const scopedPermission = useScopedEmptyListPermission({
    capability,
    managedSystemId: managedSystem,
    empty: primaryEmpty || summaryEmpty || milestoneChoicesEmpty,
  });
  const scopedBlocked = scopedPermission.state === 'blocked';
  const listPermissionError = queryStates.map((query) => query.error).find(isPermissionDenied);
  const { denied, cardProps } = useListDenial({
    error: listPermissionError,
    forbidden: 'permission',
    scopedPermission,
    managedSystemId: managedSystem,
    identity: JSON.stringify(focusScope),
    ...(scopedBlocked || listPermissionError
      ? { drawer: { selectedId, close: closePanel } } : {}),
  });
  const secondaryVerified =
    scopedPermission.state === 'unchecked' || scopedPermission.state === 'allowed';
  const milestoneOptions = React.useMemo(() => {
    if (milestoneChoicesEmpty && !secondaryVerified) return [];
    const fetched = milestoneChoices.isError
      ? []
      : (milestoneChoices.data?.items ?? []).map((milestone) => ({
          value: milestone.id,
          label: `${milestone.display_id} ${milestone.title}`,
        }));
    return [
      { value: '__any', label: TASK_MILESTONE_COPY.present },
      { value: '__none', label: TASK_MILESTONE_COPY.none },
      // A settled read error hides retained choices.
      ...fetched,
    ];
  }, [milestoneChoices.data, milestoneChoices.isError, milestoneChoicesEmpty, secondaryVerified]);
  const filterCategories = React.useMemo(
    () => [
      {
        key: 'priority',
        label: '우선순위',
        options: [...taskPrioritySchema.options].reverse().map((value) => ({
          value,
          label: TASK_PRIORITY_LABELS[value],
        })),
      },
      {
        key: 'milestone',
        label: MILESTONE_LABEL,
        options: milestoneOptions,
      },
      {
        key: 'assignee',
        label: '담당자',
        options: [
          { value: '__unassigned', label: '미배정' },
          ...(actors ?? []).map((actor) => ({ value: actor.id, label: actorNames.get(actor.id) ?? personFallbackLabel({}) })),
        ],
      },
    ],
    [actors, actorNames, milestoneOptions],
  );
  if (denied) {
    return (
      <ScopedListDenialCard
        {...cardProps}
        category="Task 보드"
        reason={PERMISSION_BLOCKED_REASONS.taskList}
        returnRouteIntent="/tasks?view=board"
        capability={capability}
        recoverToMyVocs
      />
    );
  }
  const boardLoading =
    (primaryEmpty && scopedPermission.state === 'checking') ||
    states.every(({ pending }) => pending);
  const scopeCheckFailed = primaryEmpty && scopedPermission.state === 'error';
  const boardError = scopeCheckFailed || states.every(({ errored }) => errored);
  const firstError = states.find(({ errored }) => errored)?.query.error;
  const settled = queryStates.every(
    (query) =>
      query.isSuccess &&
      (!query.isFetching || ('isFetchingNextPage' in query && query.isFetchingNextPage)),
  );
  const totalCount = statusGrouping
    ? data.columns.every((column) => column.total !== undefined)
      ? data.columns.reduce((sum, column) => sum + (column.total ?? 0), 0)
      : undefined
    : data.openSet.isSuccess
      ? data.openItems.length
      : undefined;
  const boardEmpty = settled && totalCount === 0 && !hasPersonalFilters;
  const activeAssignee = activeTask
    ? resolveTaskAssignee(activeTask.assignee_actor_id, actorNames)
    : null;
  const activeFilters =
    publicUpdate === 'missing'
      ? [{ key: 'public_update', label: FILTER_COPY.publicUpdate, onRemove: dropPublicUpdate }]
      : [];
  return (
    <WorkbenchShell
      toolbar={{
        title: (
          <span className="flex items-center gap-2">
            보드
            {settled && !boardLoading && !boardError && totalCount !== undefined ? (
              <OutlineBadge>{formatCount(totalCount)}</OutlineBadge>
            ) : null}
          </span>
        ),
        actions: (
          <>
            <span className="text-xs text-text-muted">
              Task는 Task 요청에서 전환됩니다.{' '}
              {requestsLinkable ? (
                <HostLink
                  to={requestsHref}
                  className="font-medium underline underline-offset-2 hover:text-text-secondary"
                >
                  Task 요청 검토
                </HostLink>
              ) : null}
            </span>
            <SearchInput
              inputRef={searchInputRef}
              placeholder={LIST_SEARCH_PLACEHOLDER}
              value={draft}
              onValueChange={setDraft}
              onCommit={commit}
            />
            <ListFilterButton
              categories={filterCategories}
              values={filters}
              onChange={changeFilters}
            />
            <TaskBoardGroupByButton value={groupBy} onChange={setGroupBy} />
          </>
        ),
      }}
      detailPanel={
        linkMissing ? (
          <LinkTargetMissingNotice message={TASK_LINK_MISSING_MESSAGE} />
        ) : undefined
      }
    >
      {openDetailId
        ? renderDetail(openDetailId, {
            actorNamesById: actorNames,
            actorsPending,
            managedSystemNamesById: systemNames,
            hasActionFooter: selected !== null && selected.status !== 'released',
            onMoveToNextStatus: moveToNextStatus,
            onClose: closePanel,
          })
        : null}
      <div
        aria-live={boardLoading || boardError ? 'polite' : 'off'}
        className="flex h-full min-h-0 flex-col"
      >
        {boardLoading ? (
          <div className="p-4 text-sm text-text-muted">Task 불러오는 중...</div>
        ) : boardError ? (
          <div className="flex min-h-0 flex-1 items-center justify-center p-6">
            <ListStateMessage
              variant="error"
              title="Task 보드를 불러오지 못했습니다."
              body={mapUnknownError(firstError).message}
              action={{
                label: '다시 시도',
                onClick: () => {
                  if (scopeCheckFailed) scopedPermission.retry();
                  if (states.every(({ errored }) => errored)) {
                    for (const { query } of states) void query.refetch();
                  }
                },
              }}
            />
          </div>
        ) : (
          <>
            {!statusGrouping ? (
              <p className="border-b border-border-subtle px-5 py-1.5 text-xs text-text-muted">
                {TASK_BOARD_COPY.openOnlyNote}
              </p>
            ) : null}
            <ActiveFilterBar
              items={activeFilters}
              onClearAll={dropPublicUpdate}
              className="mx-5 my-2"
            />
            <div className="flex items-stretch gap-4 border-b border-border-subtle bg-surface-canvas px-5 py-2.5">
              <StatBlock
                label="전체 Task"
                value={
                  (summary.empty.all || summary.all === 0) && !secondaryVerified
                    ? undefined
                    : summary.all
                }
              />
              <StatDivider />
              <StatBlock
                label="미배정"
                value={
                  (summary.empty.unassigned || summary.unassigned === 0) && !secondaryVerified
                    ? undefined
                    : summary.unassigned
                }
                valueClassName="text-accent-warn"
              />
              <StatDivider />
              <StatBlock
                label="진행 중"
                value={
                  (summary.empty.doing || summary.doing === 0) && !secondaryVerified
                    ? undefined
                    : summary.doing
                }
                valueClassName="text-accent-success"
              />
            </div>
            {boardEmpty && q ? (
              <ListStateMessage
                variant="filtered"
                title={LIST_SEARCH_EMPTY_LABEL}
                action={{
                  label: '검색 초기화',
                  focusTarget: () => searchInputRef.current,
                  onClick: () => writeSearch(''),
                }}
              />
            ) : boardEmpty ? (
              <output className="flex flex-1 items-center justify-center p-6">
                <p className="text-sm text-text-muted">
                  Task는 Task 요청에서 전환됩니다.{' '}
                  {requestsLinkable ? (
                    <HostLink
                      to={requestsHref}
                      className="font-medium underline underline-offset-2 hover:text-text-secondary"
                    >
                      Task 요청 검토
                    </HostLink>
                  ) : null}
                </p>
              </output>
            ) : (
              <TaskBoardDndContext
                sensors={sensors}
                accessibility={{
                  announcements,
                  restoreFocus: false,
                  screenReaderInstructions: TASK_BOARD_COPY.screenReaderInstructions,
                }}
                autoScroll={geometry.autoScroll}
                measuring={geometry.measuring}
                collisionDetection={geometry.collisionDetection}
                cancelDrop={() => activeTask === null || !dragTarget(activeTask)}
                onDragStart={onDragStart}
                onDragEnd={onDragEnd}
                onDragCancel={() => {
                  geometry.onDragEnd();
                  keyboardFocus.cancelDrag();
                  setActiveTask(null);
                }}
              >
                <div ref={boardScroller} className="flex min-h-0 flex-1 gap-3 overflow-x-auto p-4">
                  {columns.map((column, index) => {
                    const source = statusGrouping ? data.columns[index] : undefined;
                    const query = source?.query;
                    const state = query?.isError && !query.isFetchNextPageError
                      ? 'error'
                      : query && query.data === undefined ? 'loading' : 'ready';
                    return (
                      <TaskBoardColumn
                        key={column.key}
                        id={column.key}
                        label={column.label}
                        tasks={
                          source
                            ? source.items
                            : items.filter((task) => groupValue(task, groupBy) === column.key)
                        }
                        {...(source
                          ? { total: source.total ?? (state === 'ready' ? undefined : null) }
                          : {})}
                        state={state}
                        {...(query
                          ? {
                              paging: {
                                hasMore: query.hasNextPage,
                                loadingMore: query.isFetchingNextPage,
                                failed: query.isFetchNextPageError,
                                onLoadMore: () => void query.fetchNextPage(),
                              },
                              onRetry: () => void query.refetch({ cancelRefetch: false }),
                            }
                          : {})}
                        groupBy={groupBy}
                        selectedId={selectedId}
                        selectTask={selectRow}
                        names={{ systems: systemNames, actors: actorNames, teams: teamNames }}
                        unknownActorLabel={unknownActorLabel}
                        enabled={source?.confirmed !== undefined}
                      />
                    );
                  })}
                </div>
                {/* Fixed overlay: render at the body, since the shell's board-window area (`contain: paint`) is the containing block of fixed descendants and would offset the preview from the pointer (#1366). */}
                {createPortal(
                  <DragOverlay dropAnimation={dropAnimation} transition={overlayTransition}>
                    {activeTask && (
                      <TaskBoardCardPreview
                        task={activeTask}
                        unknownActorLabel={unknownActorLabel}
                        selected={activeTask.id === selectedId}
                        managedSystemName={
                          systemNames.get(activeTask.primary_managed_system_id) ?? '시스템'
                        }
                        assigneeName={
                          activeTask.assignee_team_id
                            ? taskTeamLabel(activeTask.assignee_team_id, teamNames)
                            : activeAssignee?.kind === 'resolved'
                              ? activeAssignee.displayName
                              : undefined
                        }
                      />
                    )}
                  </DragOverlay>,
                  document.body,
                )}
              </TaskBoardDndContext>
            )}
          </>
        )}
      </div>
    </WorkbenchShell>
  );
}

function StatBlock({
  label,
  value,
  valueClassName = '',
}: { label: string; value: number | undefined; valueClassName?: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-xs uppercase tracking-wide text-text-muted">{label}</span>
      <span className={`text-base font-semibold tabular-nums ${valueClassName}`}>
        {value ?? '—'}
      </span>
    </div>
  );
}

function StatDivider() {
  return <div className="w-px self-stretch bg-border-subtle" aria-hidden="true" />;
}
