import { splitTaskListTokens, taskPrioritySchema, type TaskPriority } from '@ap/feature-shared';

export function parseTaskPriorityFilter(priority: string | undefined): TaskPriority[] | undefined {
  if (priority === undefined) return undefined;
  return splitTaskListTokens(priority).map((token) => taskPrioritySchema.parse(token));
}
