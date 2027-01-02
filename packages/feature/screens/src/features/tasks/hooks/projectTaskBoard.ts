import { type ListTasksResponse, type TaskDto, type TaskStatus, splitTaskListTokens } from '@ap/feature-shared';
import type { InfiniteData } from '@tanstack/react-query';

import type { TaskStatusIntent } from './taskStatusAnswers';

export type ColumnServerInput = {
  status: TaskStatus;
  data: InfiniteData<ListTasksResponse, unknown> | undefined;
  at: number;
};
type Population = { scope: TaskBoardScope; filters: TaskBoardServerFilters; detail?: TaskDto | undefined };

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

type StatusView = {
  moves: ReadonlyMap<string, TaskStatusIntent>;
  status: (task: TaskDto) => TaskStatus;
  refused: (id: string) => boolean;
};

export function projectStatusColumns(
  columns: readonly ColumnServerInput[],
  view: StatusView,
  population?: Population,
) {
  const answers = new Map(columns.map((column) => [column.status, {
    column,
    rows: new Map(column.data?.pages.flatMap((page) => page.items).map((task) => [task.id, task])),
    incoming: [] as TaskDto[],
    added: 0,
  }]));
  const sources = new Map<string, { task: TaskDto; at: number; column?: TaskStatus; placement?: TaskStatus }>();
  for (const { column, rows } of answers.values()) {
    for (const task of rows.values()) {
      const source = sources.get(task.id);
      if (!source || column.at > source.at) sources.set(task.id, { task, at: column.at, column: column.status });
    }
  }
  const { detail, scope, filters } = population ?? {};
  if (detail && scope && filters && view.moves.has(detail.id) && !sources.has(detail.id) &&
      taskMatchesBoardPopulation(detail, scope, filters)) {
    sources.set(detail.id, { task: detail, at: 0 });
  }
  for (const [id, source] of sources) {
    const refused = view.refused(id);
    const status = refused ? source.column : view.status(source.task);
    if (status === undefined || (scope?.publicUpdate && status !== source.column && status !== 'released')) continue;
    const target = answers.get(status);
    const move = view.moves.get(id);
    const destination = target?.column.data && target.column.at >= 0 &&
      (target.rows.has(id) || !move || target.column.at <= move.at)
      ? status : source.column;
    if (destination === undefined) continue;
    source.placement = destination;
    if (target && destination === status && !target.rows.has(id)) {
      target.incoming.push(projectTaskDetail(source.task, () => status));
      if ((move && target.column.at <= (move.sentAt ?? move.at)) ||
          !target.column.data?.pages.at(-1)?.page?.has_more) target.added++;
    }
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

export function projectOpenItems(
  items: TaskDto[], view: StatusView, at: number | undefined, population: Population | undefined,
) {
  const seen = new Set<string>();
  let projected: TaskDto[] | undefined;
  const isOpen = (status: TaskStatus) => status !== 'done' && status !== 'released';
  for (const [index, task] of items.entries()) {
    const status = view.refused(task.id) ? task.status : view.status(task);
    const duplicate = seen.has(task.id);
    seen.add(task.id);
    if (duplicate || status !== task.status) projected ??= items.slice(0, index);
    if (!duplicate && (status === task.status || isOpen(status))) {
      projected?.push(projectTaskDetail(task, () => status));
    }
  }
  const { detail, scope, filters } = population ?? {};
  const move = detail && view.moves.get(detail.id);
  if (detail && move && at !== undefined && at <= move.at && scope && filters &&
      !seen.has(detail.id) && taskMatchesBoardPopulation(detail, scope, filters) && isOpen(view.status(detail))) {
    return [projectTaskDetail(detail, view.status), ...(projected ?? items)];
  }
  return projected ?? items;
}

export function projectTaskDetail<T extends TaskDto | undefined>(detail: T, statusFor: StatusView['status']): T {
  if (!detail) return detail;
  const status = statusFor(detail);
  return status === detail.status ? detail : { ...detail, status };
}
