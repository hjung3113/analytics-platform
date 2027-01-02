import { type ListTasksResponse, type TaskDto, type TaskStatus, splitTaskListTokens } from '@ap/feature-shared';
import type { InfiniteData } from '@tanstack/react-query';

import type { Placement } from './taskStatusAnswers';

export type ColumnServerInput = {
  status: TaskStatus;
  data: InfiniteData<ListTasksResponse, unknown> | undefined;
  at: number;
};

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
function taskMatchesBoardPopulation(task: TaskDto, scope: TaskBoardScope, filters: TaskBoardServerFilters): boolean {
  // A detail DTO cannot establish linked VOC/public-update membership.
  if (scope.publicUpdate) return false;
  if (scope.managedSystem && scope.managedSystem !== 'all' &&
      task.primary_managed_system_id !== scope.managedSystem) return false;
  const q = scope.q?.toLowerCase();
  if (q && !task.title.toLowerCase().includes(q) && !task.display_id.toLowerCase().startsWith(q)) return false;
  const matches = (filter: string | undefined, ...values: (string | null)[]) =>
    !filter || splitTaskListTokens(filter).some((token) => values.includes(token));
  const unassigned = task.assignee_actor_id === null && task.assignee_team_id === null;
  return matches(filters.priority, task.priority) &&
    matches(filters.assignee, task.assignee_actor_id, unassigned ? 'unassigned' : null) &&
    matches(filters.milestone_id, task.milestone_id, task.milestone_id === null ? 'none' : 'any');
}

export type StatusView = {
  placements: ReadonlyMap<string, Placement>;
  status: (task: TaskDto) => TaskStatus;
  refused: (id: string) => boolean;
};

const isOpen = (status: TaskStatus) => status !== 'done' && status !== 'released';

/** The pressed Tasks that belong on this board and that none of its lists holds. Only an exact read says that one is gone. */
export function movesWithoutRow(
  rows: readonly TaskDto[], view: StatusView, scope: TaskBoardScope, filters: TaskBoardServerFilters, openOnly: boolean,
): TaskDto[] {
  if (view.placements.size === 0) return [];
  const listed = new Set(rows.map(({ id }) => id));
  return [...view.placements.values()].map(({ task }) => task).filter((task) =>
    !listed.has(task.id) && taskMatchesBoardPopulation(task, scope, filters) && (!openOnly || isOpen(view.status(task))));
}

export function projectStatusColumns(
  columns: readonly ColumnServerInput[],
  view: StatusView,
  moved: readonly TaskDto[] = [],
  publicUpdate?: TaskBoardScope['publicUpdate'],
) {
  const answers = new Map(columns.map((column) => [column.status, {
    column,
    rows: new Map(column.data?.pages.flatMap((page) => page.items).map((task) => [task.id, task])),
    incoming: [] as TaskDto[],
    added: 0,
  }]));
  const sources = new Map<string, { task: TaskDto; at: number; column?: TaskStatus | undefined; placement?: TaskStatus }>();
  for (const { column, rows } of answers.values()) {
    for (const task of rows.values()) {
      const source = sources.get(task.id);
      if (!source || column.at > source.at) sources.set(task.id, { task, at: column.at, column: column.status });
    }
  }
  for (const task of moved) sources.set(task.id, { task, at: 0, column: view.placements.get(task.id)?.from });
  for (const [id, source] of sources) {
    const status = view.refused(id) ? source.column : view.status(source.task);
    if (status === undefined || (publicUpdate && status !== source.column && status !== 'released')) continue;
    // Without an answer for this search the column cannot draw the card, so it waits where it was.
    const target = [status, source.column].map((place) => place && answers.get(place))
      .find((place) => place && (place.rows.has(id) || (place.column.data && place.column.at >= 0)));
    if (!target) continue;
    source.placement = target.column.status;
    if (target.rows.has(id)) continue;
    target.incoming.push(projectTaskDetail(source.task, () => target.column.status));
    // A partial answer that started after the press may already count the card in its unread pages.
    if (target.column.at <= (view.placements.get(id)?.at ?? -1) || !target.column.data?.pages.at(-1)?.page?.has_more) target.added++;
  }

  return [...answers.values()].map(({ column, rows, incoming: items, added }) => {
    let removed = 0;
    for (const task of rows.values()) {
      if (sources.get(task.id)?.placement !== column.status) removed++;
      else items.push(task);
    }
    const total = column.data?.pages[0]?.page?.total;
    return { status: column.status, items, total: total === undefined ? undefined : Math.max(0, total + added - removed) };
  });
}

export function projectOpenItems(items: TaskDto[], view: StatusView, moved: readonly TaskDto[]) {
  const seen = new Set<string>();
  let projected: TaskDto[] | undefined;
  for (const [index, task] of items.entries()) {
    const status = view.refused(task.id) ? task.status : view.status(task);
    const duplicate = seen.has(task.id);
    seen.add(task.id);
    if (duplicate || status !== task.status) projected ??= items.slice(0, index);
    if (!duplicate && (status === task.status || isOpen(status))) {
      projected?.push(projectTaskDetail(task, () => status));
    }
  }
  return moved.length > 0
    ? [...moved.map((task) => projectTaskDetail(task, view.status)), ...(projected ?? items)]
    : projected ?? items;
}

export function projectTaskDetail<T extends TaskDto | undefined>(detail: T, statusFor: StatusView['status']): T {
  if (!detail) return detail;
  const status = statusFor(detail);
  return status === detail.status ? detail : { ...detail, status };
}
