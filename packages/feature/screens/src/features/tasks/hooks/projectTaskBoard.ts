import type { ListTasksResponse, TaskDetailDto, TaskDto, TaskStatus } from '@ap/feature-shared';
import type { InfiniteData } from '@tanstack/react-query';
import { type GoverningRead } from '../../../lib/query/use-read';
import { useSaveFrame } from '../../../lib/query/use-save-frame';
import {
  type TaskBoardScope,
  type TaskBoardServerFilters,
  taskMatchesBoardPopulation,
} from './useTaskBoardData';

export type TaskStatusIntent = {
  kind: 'task-status';
  taskId: string;
  task: TaskDto;
  status: TaskStatus;
  /** Logical order captured when the move intent was created (`nextReadOrder()`). */
  sentAt: number;
  /** Board scope key where the move was initiated (keeps intents isolated across groupings/scopes). */
  scopeKey: string;
};

export type ColumnServerInput = {
  status: TaskStatus;
  data: InfiniteData<ListTasksResponse, unknown> | undefined;
  /** Logical start order of this column's current full read (`useReadStarts`). */
  readStartedAt: number;
  /** True when the server indicated more pages remain (`hasNextPage`). */
  hasMore: boolean;
};

export type ProjectedColumn = {
  status: TaskStatus;
  items: TaskDto[];
  total: number | undefined;
};

const CLOSED: readonly TaskStatus[] = ['done', 'released'];
/** One array while nothing moves, so the board's memos hold across renders. */
const NO_INTENTS: TaskStatusIntent[] = [];

export function isTaskStatusIntent(value: unknown): value is TaskStatusIntent {
  return typeof value === 'object' && value !== null && (value as { kind?: unknown }).kind === 'task-status';
}

export function stripTaskDetail(task: TaskDto): TaskDto {
  const { source: _source, ...rest } = task as TaskDto & { source?: unknown };
  return rest;
}

function indexIntents(intents: readonly TaskStatusIntent[]): Map<string, TaskStatusIntent> {
  const byId = new Map<string, TaskStatusIntent>();
  for (const intent of intents) {
    byId.set(intent.taskId, intent);
  }
  return byId;
}

/**
 * Pure projection of server status-column pages plus live move intents.
 * Never mutates `columns[i].data` or any Task object in the cache.
 *
 * Rules:
 * - A card appears on the board at most once across all columns and pages.
 * - A count changes when the answer it came with still says otherwise: its loaded pages do, or it was
 *   read before the move was sent. A later read that holds only some of the pages keeps its own total.
 */
export function projectStatusColumns(
  columns: readonly ColumnServerInput[],
  intents: readonly TaskStatusIntent[],
  population?: { scope: TaskBoardScope; filters: TaskBoardServerFilters },
): ProjectedColumn[] {
  const intentById = indexIntents(intents);
  const totalDelta = new Map<TaskStatus, number>();
  const serverTaskById = new Map<string, TaskDto>();
  const columnHasCard = new Map<TaskStatus, Set<string>>();

  for (const column of columns) {
    totalDelta.set(column.status, 0);
    const ids = new Set<string>();
    columnHasCard.set(column.status, ids);
    if (!column.data) continue;
    for (const page of column.data.pages) {
      for (const item of page.items) {
        ids.add(item.id);
        if (!serverTaskById.has(item.id)) serverTaskById.set(item.id, item);
      }
    }
  }

  // Group intents by destination column and compute total deltas.
  const incomingByStatus = new Map<TaskStatus, TaskDto[]>();
  const columnByStatus = new Map<TaskStatus, ColumnServerInput>();
  for (const column of columns) columnByStatus.set(column.status, column);

  for (const intent of intentById.values()) {
    const loadedAnywhere = serverTaskById.has(intent.taskId);
    const eligible =
      loadedAnywhere ||
      !population ||
      taskMatchesBoardPopulation(intent.task, population.scope, population.filters);
    const targetColumn = columnByStatus.get(intent.status);
    const targetLoaded = targetColumn?.data !== undefined;
    const targetIds = columnHasCard.get(intent.status);
    const targetHasCard = targetIds?.has(intent.taskId) ?? false;

    for (const column of columns) {
      if (column.status === intent.status) continue;
      // A matching card the column had not loaded is still in the total of a read from before the move.
      const countedUnloaded = eligible && !loadedAnywhere && column.status === intent.task.status
        && column.hasMore && column.readStartedAt <= intent.sentAt;
      if (columnHasCard.get(column.status)?.has(intent.taskId) || countedUnloaded) {
        totalDelta.set(column.status, (totalDelta.get(column.status) ?? 0) - 1);
      }
    }

    if (eligible && targetLoaded && targetColumn && !targetHasCard) {
      const incoming = incomingByStatus.get(intent.status) ?? [];
      const base = serverTaskById.get(intent.taskId) ?? stripTaskDetail(intent.task);
      incoming.push({ ...stripTaskDetail(base), status: intent.status });
      incomingByStatus.set(intent.status, incoming);

      if (targetColumn.readStartedAt <= intent.sentAt || !targetColumn.hasMore) {
        totalDelta.set(intent.status, (totalDelta.get(intent.status) ?? 0) + 1);
      }
    }
  }

  const placed = new Set<string>();
  return columns.map((column) => {
    const rawTotal = column.data?.pages[0]?.page?.total;
    const total =
      rawTotal === undefined
        ? undefined
        : Math.max(0, rawTotal + (totalDelta.get(column.status) ?? 0));
    if (!column.data) {
      return { status: column.status, items: [], total };
    }

    const items: TaskDto[] = [];
    // Moved-in cards go at the top of the destination column (matches prior UX).
    const incoming = incomingByStatus.get(column.status);
    if (incoming) {
      for (const task of incoming) {
        if (placed.has(task.id)) continue;
        placed.add(task.id);
        items.push(task);
      }
    }

    for (const page of column.data.pages) {
      for (const item of page.items) {
        if (placed.has(item.id)) continue;
        const intent = intentById.get(item.id);
        if (intent && intent.status !== column.status) continue;
        placed.add(item.id);
        items.push(intent ? { ...item, status: intent.status } : item);
      }
    }

    return { status: column.status, items, total };
  });
}

/** Pure projection of the open-tasks list using the same intent map and uniqueness rule. */
export function projectOpenItems(
  items: readonly TaskDto[],
  intents: readonly TaskStatusIntent[],
): TaskDto[] {
  if (items.length === 0) return [];
  const intentById = indexIntents(intents);
  const placed = new Set<string>();
  const result: TaskDto[] = [];
  for (const item of items) {
    if (placed.has(item.id)) continue;
    placed.add(item.id);
    const intent = intentById.get(item.id);
    if (!intent) {
      result.push(item);
      continue;
    }
    if (CLOSED.includes(intent.status)) continue;
    result.push({ ...item, status: intent.status });
  }
  return result;
}

/** Pure projection of a Task detail DTO using the same intent map. */
export function projectTaskDetail<T extends TaskDetailDto | TaskDto | undefined>(
  detail: T,
  intents: readonly TaskStatusIntent[],
): T {
  if (!detail) return detail;
  const intentById = indexIntents(intents);
  const intent = intentById.get(detail.id);
  if (!intent || intent.status === detail.status) return detail;
  return { ...detail, status: intent.status };
}

/** Reads live Task status-move intents from the shared `useSaveFrame` ledger. */
export function useTaskStatusIntents(
  reads: readonly GoverningRead[],
  scopeKey?: string,
): TaskStatusIntent[] {
  const frame = useSaveFrame<TaskStatusIntent>();
  const entries = frame.on(...reads);
  const result: TaskStatusIntent[] = [];
  for (const entry of entries) {
    if (!isTaskStatusIntent(entry.target)) continue;
    if (scopeKey !== undefined && entry.target.scopeKey !== scopeKey) continue;
    result.push(entry.target);
  }
  return result.length === 0 ? NO_INTENTS : result;
}
