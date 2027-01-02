import { type ListTasksResponse, type TaskDto, type TaskStatus, splitTaskListTokens } from '@ap/feature-shared';
import type { InfiniteData } from '@tanstack/react-query';

export type TaskStatusIntent = { id: string; target: TaskStatus; at: number; sentAt?: number };

export type ColumnServerInput = {
  status: TaskStatus;
  data: InfiniteData<ListTasksResponse, unknown> | undefined;
  at: number;
};
type Population = { scope: TaskBoardScope; filters: TaskBoardServerFilters; detail?: TaskDto | undefined; detailAt?: number | undefined };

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

function statusFor(task: TaskDto, intents: ReadonlyMap<string, TaskStatusIntent>, at: number) {
  const wanted = intents.get(task.id);
  return wanted && at >= 0 && at <= wanted.at ? wanted.target : task.status;
}

export function projectStatusColumns(
  columns: readonly ColumnServerInput[],
  intents: readonly TaskStatusIntent[],
  population?: Population,
) {
  const wanted = new Map(intents.map((intent) => [intent.id, intent]));
  const answers = new Map(columns.map((column) => [column.status, {
    column,
    rows: column.data?.pages.flatMap((page) => page.items) ?? [],
    incoming: new Map<string, { task: TaskDto; addsToTotal: boolean }>(),
  }]));
  const { detail, detailAt, scope, filters } = population ?? {};
  const placed = new Set<string>();
  const confirmed = new Map<string, ColumnServerInput>();
  const sendTo = (task: TaskDto, status: TaskStatus) => {
    const answer = answers.get(status);
    const intent = wanted.get(task.id);
    if (!answer?.column.data || !intent || confirmed.has(task.id) ||
        answer.column.at < 0 || answer.column.at > intent.at) return;
    answer.incoming.set(task.id, {
      task: { ...task, status },
      addsToTotal: answer.column.at <= (intent.sentAt ?? intent.at) || !answer.column.data.pages.at(-1)?.page?.has_more,
    });
  };

  let detailInBoard = false;
  for (const { column, rows } of answers.values()) {
    for (const task of rows) {
      if (task.id === detail?.id) detailInBoard = true;
      const intent = wanted.get(task.id);
      if (intent && column.at > intent.at && column.at > (confirmed.get(task.id)?.at ?? -1)) {
        confirmed.set(task.id, column);
      }
    }
  }
  for (const { column, rows } of answers.values()) {
    for (const task of rows) {
      const status = statusFor(task, wanted, column.at);
      if (status !== column.status && (!scope?.publicUpdate || status === 'released')) sendTo(task, status);
    }
  }
  if (detail && !detailInBoard && detailAt !== undefined && scope && filters &&
      taskMatchesBoardPopulation(detail, scope, filters)) {
    const status = statusFor(detail, wanted, detailAt);
    if (status === wanted.get(detail.id)?.target) sendTo(detail, status);
  }

  return [...answers.values()].map(({ column, rows, incoming }) => {
    const counted = new Set(rows.map((task) => task.id));
    let delta = 0;
    const items: TaskDto[] = [];
    for (const [id, { task, addsToTotal }] of incoming) {
      if (counted.has(id) || placed.has(id)) continue;
      placed.add(id);
      items.push(task);
      if (addsToTotal) delta++;
    }
    for (const task of rows) {
      const status = statusFor(task, wanted, column.at);
      const newer = confirmed.get(task.id);
      if ((status !== column.status && (answers.get(status)?.column.data || scope?.publicUpdate)) ||
          (newer && newer !== column && column.at <= (wanted.get(task.id)?.at ?? -1))) {
        if (counted.delete(task.id)) delta--;
      } else if ((!newer || newer === column) && !placed.has(task.id)) {
        placed.add(task.id);
        items.push(task);
      }
    }
    const total = column.data?.pages[0]?.page?.total;
    return { status: column.status, items, total: total === undefined ? undefined : Math.max(0, total + delta) };
  });
}

export function projectOpenItems(
  items: TaskDto[], intents: readonly TaskStatusIntent[], at: number | undefined, population: Population | undefined,
) {
  const wanted = new Map(intents.map((intent) => [intent.id, intent]));
  const seen = new Set<string>();
  let projected: TaskDto[] | undefined;
  for (const [index, task] of items.entries()) {
    const status = statusFor(task, wanted, at ?? -1);
    const duplicate = seen.has(task.id);
    seen.add(task.id);
    if (duplicate || status !== task.status) projected ??= items.slice(0, index);
    if (!duplicate && (status === task.status || (status !== 'done' && status !== 'released'))) {
      projected?.push(status === task.status ? task : { ...task, status });
    }
  }
  const { detail, detailAt, scope, filters } = population ?? {};
  const intent = detail && wanted.get(detail.id);
  if (detail && intent && at !== undefined && at <= intent.at && detailAt !== undefined &&
      scope && filters && !seen.has(detail.id) && taskMatchesBoardPopulation(detail, scope, filters)) {
    const status = statusFor(detail, wanted, detailAt);
    if (status === intent.target && status !== 'done' && status !== 'released') {
      return [{ ...detail, status }, ...(projected ?? items)];
    }
  }
  return projected ?? items;
}

export function projectTaskDetail<T extends TaskDto | undefined>(detail: T, intents: readonly TaskStatusIntent[]): T {
  const intent = detail && intents.find(({ id }) => id === detail.id);
  return detail && intent && intent.target !== detail.status ? { ...detail, status: intent.target } : detail;
}
