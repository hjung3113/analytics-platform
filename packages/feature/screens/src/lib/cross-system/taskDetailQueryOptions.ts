import type { TaskDetailDto } from '@ap/feature-shared';
import { getTask } from '../api/tasks';
import { isFinalAnswer, withdrawOnRefusal } from '../query/refused-read';

/** All readers of this key share fetch and refusal policy, including key-based refetches after a write. */
export function taskDetailQueryOptions(id: string | null) {
  return {
    queryKey: ['task', id] as const,
    queryFn: ({ signal }: { signal: AbortSignal }) => getTask(id as string, signal),
    staleTime: 30_000,
    retry: (failureCount: number, error: unknown) => !isFinalAnswer(error) && failureCount < 1,
    behavior: withdrawOnRefusal<TaskDetailDto>(),
  };
}
