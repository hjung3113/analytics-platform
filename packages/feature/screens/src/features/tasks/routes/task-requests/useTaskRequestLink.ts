import { behindGate } from '../../../../lib/query/read-retention';
import { fromConfirmed, useCheckQuery, type Decided } from '../../../../lib/query/use-read';
import { armWrite } from '../../../../lib/query/armWrite';
import { mapUnknownError } from '../../../../lib/api/errorMapper';
import { mintIdempotencyKey } from '../../../../lib/api/idempotency';
import { fetchPermissionCheckViaClient } from '../../../../lib/api/permission-reads';
import { listAllTasks } from '../../../../lib/api/list-all';
import { linkExistingTask } from '../../../../lib/api/tasks';
import type { ApiError } from '../../../../lib/api/types';
import { useHostSeam } from '../../../../lib/host/host-seam';
import { invalidateNavCounts } from '../../../../lib/query/navCounts';
import type { TaskDto, TaskRequestDto } from '@ap/feature-shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import * as React from 'react';

import { canLinkExistingTaskRequest } from './predicates';
import { permissionCheckQueryKey } from '../../../../lib/cross-system/usePermissionCheckBridge';

export interface UseTaskRequestLinkArgs {
  item: TaskRequestDto;
  readReady: boolean;
  confirmedItem?: TaskRequestDto;
  currentRole: string | null;
}

export interface UseTaskRequestLinkResult {
  open: boolean;
  setOpen: React.Dispatch<React.SetStateAction<boolean>>;
  isTasksLoading: boolean;
  inScopeTasks: TaskDto[] | undefined;
  isPending: boolean;
  /** Last link mutation's settled result, independent of toast state. */
  result: TaskDto | null;
  /** Request that produced the last link result, so selection changes cannot leak it. */
  resultTaskRequestId: string | null;
  /** Last link mutation's settled error, independent of toast state. */
  error: ApiError | null;
  canLinkExisting: boolean;
  link: ((taskId: string) => void) | undefined;
}

export function useTaskRequestLink({
  item,
  currentRole,
  readReady,
  confirmedItem = item,
}: UseTaskRequestLinkArgs): UseTaskRequestLinkResult {
  const queryClient = useQueryClient();
  const { notifyError, notifySuccess } = useHostSeam();
  const [linkOpen, setLinkOpen] = React.useState(false);
  const lastItemRef = React.useRef(item);

  React.useEffect(() => {
    if (lastItemRef.current === item) return;
    lastItemRef.current = item;
    setLinkOpen(false);
  }, [item]);

  const manageCheck = useCheckQuery({
    queryKey: permissionCheckQueryKey({ capability: 'finding.manage', managedSystemId: item.primary_managed_system_id }),
    queryFn: ({ signal }) =>
      fetchPermissionCheckViaClient('finding.manage', {
        managedSystemId: item.primary_managed_system_id,
        signal,
      }),
    enabled: currentRole !== 'admin',
    staleTime: 60 * 1000,
  });
  const canManage = currentRole === 'admin' || (manageCheck.confirmed?.state === 'approved');

  const tasksQuery = useCheckQuery({
    queryKey: ['tasks', 'backlog-picker', item.primary_managed_system_id] as const,
    meta: behindGate('tasks', item.primary_managed_system_id),
    queryFn: ({ signal }) =>
      listAllTasks({ managed_system_id: item.primary_managed_system_id, signal }),
    enabled: linkOpen,
    staleTime: 30 * 1000,
  });
  const inScopeTasks = React.useMemo(
    () =>
      tasksQuery.shown?.items.filter(
        (task) => task.primary_managed_system_id === item.primary_managed_system_id,
      ),
    [tasksQuery.shown?.items, item.primary_managed_system_id],
  );

  const linkMutation = useMutation<TaskDto, ApiError, Decided<{ taskId: string; taskRequestId: string }>>({
    mutationFn: async ({ value: { taskId, taskRequestId } }) => {
      return linkExistingTask(taskRequestId, { task_id: taskId }, mintIdempotencyKey());
    },
    onSuccess: (task) => {
      invalidateNavCounts(queryClient);
      void queryClient.invalidateQueries({ queryKey: ['task-requests'] });
      void queryClient.invalidateQueries({ queryKey: ['task-request'] });
      void queryClient.invalidateQueries({ queryKey: ['home-pending-task-requests'] });
      void queryClient.invalidateQueries({ queryKey: ['home-my-tasks'] });
      void queryClient.invalidateQueries({ queryKey: ['tasks'] });
      notifySuccess(`Task ${task.display_id}을 연결했습니다.`);
      setLinkOpen(false);
    },
    onError: (err) => {
      notifyError(mapUnknownError(err).message);
    },
  });

  const requestRead = { confirmed: readReady && canManage && canLinkExistingTaskRequest(confirmedItem.status)
    ? confirmedItem : undefined };
  const request = fromConfirmed({ request: requestRead }, ({ request }) => request);
  const tasks = fromConfirmed({ tasks: tasksQuery }, ({ tasks }) => tasks);
  const link = armWrite({ request, tasks }, () => !linkMutation.isPending ? (taskId: string) => {
    const target = fromConfirmed({ request: requestRead, tasks: tasksQuery }, ({ request, tasks }) =>
      tasks.items.some((task) => task.id === taskId && task.primary_managed_system_id === request.primary_managed_system_id)
        ? { taskId, taskRequestId: request.id } : undefined);
    if (target) linkMutation.mutate(target);
  } : undefined);
  return {
    open: linkOpen,
    setOpen: setLinkOpen,
    isTasksLoading: tasksQuery.isPending,
    inScopeTasks,
    isPending: linkMutation.isPending,
    result: linkMutation.data ?? null,
    resultTaskRequestId: linkMutation.variables?.value.taskRequestId ?? null,
    error: linkMutation.error ?? null,
    canLinkExisting: request !== undefined,
    link,
  };
}
