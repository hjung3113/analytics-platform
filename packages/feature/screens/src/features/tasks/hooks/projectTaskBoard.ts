import { type ListTasksResponse, type TaskDto, type TaskStatus, splitTaskListTokens } from '@ap/feature-shared';
import type { InfiniteData } from '@tanstack/react-query';

import type { Move } from './taskStatusAnswers';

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

export type StatusView = {
  /** Moves being saved, and saved ones no read carries yet. */
  moves: ReadonlyMap<string, Move>;
  status: (task: TaskDto) => TaskStatus;
  refused: (id: string) => boolean;
};

/**
 * A moved Task stays on the board when no list holds it: the list it left can be read before the one it goes to.
 * A read of where it goes that started after the server's last word about the move, the receipt or a list that
 * left the Task out, and holds no Task either, means it is gone.
 */
function movesWithoutRow(
  view: StatusView,
  population: Population | undefined,
  hasRow: (id: string) => boolean,
  readAt: (status: TaskStatus) => number,
): TaskDto[] {
  if (!population) return [];
  const { detail, scope, filters } = population;
  return [...view.moves].flatMap(([id, { task, status, at, answered }]) => {
    if (hasRow(id) || view.refused(id)) return [];
    const leftOut = readAt(task.status);
    if (readAt(status) > (answered ?? (leftOut > at ? leftOut : Infinity))) return [];
    const known = detail?.id === id ? detail : task;
    return taskMatchesBoardPopulation(known, scope, filters) ? [known] : [];
  });
}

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
  const scope = population?.scope;
  for (const task of movesWithoutRow(view, population, (id) => sources.has(id), (status) => answers.get(status)?.column.at ?? 0)) {
    sources.set(task.id, { task, at: 0 });
  }
  for (const [id, source] of sources) {
    const status = view.refused(id) ? source.column : view.status(source.task);
    if (status === undefined || (scope?.publicUpdate && status !== source.column && status !== 'released')) continue;
    const target = answers.get(status);
    // Without an answer for this search the column cannot draw the card, so it waits where it was read.
    if (!target?.column.data || target.column.at < 0) {
      if (source.column) source.placement = source.column;
      continue;
    }
    source.placement = status;
    if (target.rows.has(id)) continue;
    target.incoming.push(projectTaskDetail(source.task, () => status));
    const move = view.moves.get(id);
    // A partial answer that started after the press may already count the card in its unread pages.
    if ((move && target.column.at <= move.at) || !target.column.data.pages.at(-1)?.page?.has_more) target.added++;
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
  items: TaskDto[], view: StatusView, population: Population | undefined, at: number,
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
  const moved = movesWithoutRow(view, population, (id) => seen.has(id), () => at).filter((task) => isOpen(view.status(task)));
  return moved.length > 0
    ? [...moved.map((task) => projectTaskDetail(task, view.status)), ...(projected ?? items)]
    : projected ?? items;
}

export function projectTaskDetail<T extends TaskDto | undefined>(detail: T, statusFor: StatusView['status']): T {
  if (!detail) return detail;
  const status = statusFor(detail);
  return status === detail.status ? detail : { ...detail, status };
}
