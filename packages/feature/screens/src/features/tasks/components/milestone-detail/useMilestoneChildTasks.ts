import { listAllTasks } from '../../../../lib/api/list-all';
import type { TaskDto } from '@ap/feature-shared';
import { useContentQuery } from '../../../../lib/query/use-read';

export function useMilestoneChildTasks(milestoneId: string): {
  childTasks: TaskDto[] | undefined;
  error: Error | null;
} {
  const query = useContentQuery({
    queryKey: ['tasks', { milestone_id: milestoneId }] as const,
    queryFn: ({ signal }) => listAllTasks({ milestone_id: milestoneId, signal }),
    staleTime: 30 * 1000,
  });

  // A settled error suppresses retained rows so navigation counts and the section share one barrier.
  return {
    childTasks: query.error == null ? query.data?.items : undefined,
    error: query.error,
  };
}
