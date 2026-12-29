import { captureApiSession } from '../../../../lib/api/client';
import { errorMapper } from '../../../../lib/api/errorMapper';
import { listAllTasks } from '../../../../lib/api/list-all';
import { linkTaskToFinding } from '../../../../lib/api/tasks';
import type { ApiError } from '../../../../lib/api/types';
import { useIdempotencyKey } from '../../../../lib/api/useIdempotencyKey';
import { useHostSeam } from '../../../../lib/host/host-seam';
import { invalidateRecovery } from '../../../../lib/query/recovery';
import { useFindingReadBusy } from '../../hooks/useFindingReadBusy';
import type { FindingDto } from '@ap/feature-shared';
import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  FieldLabel,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@ap/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import * as React from 'react';

interface LinkTaskModalProps {
  finding: FindingDto;
  open: boolean;
  canSubmit?: boolean;
  onClose: () => void;
}

export function LinkTaskModal({ finding, open, onClose, canSubmit = true }: LinkTaskModalProps): React.ReactElement {
  const { notifyError, notifySuccess } = useHostSeam();
  const queryClient = useQueryClient();
  const recordReading = useFindingReadBusy(finding.id);
  const isSessionCurrent = captureApiSession();
  const [selectedTaskId, setSelectedTaskId] = React.useState('');
  const { key: idempotencyKey, markConsumed } = useIdempotencyKey();
  const tasksQuery = useQuery({
    queryKey: ['tasks', 'finding-link-picker', finding.primary_managed_system_id] as const,
    queryFn: ({ signal }) =>
      listAllTasks({ managed_system_id: finding.primary_managed_system_id, signal }),
    enabled: open,
    staleTime: 30_000,
  });
  const candidates = React.useMemo(
    () =>
      (tasksQuery.data?.items ?? []).filter(
        (task) => task.primary_managed_system_id === finding.primary_managed_system_id,
      ),
    [finding.primary_managed_system_id, tasksQuery.data?.items],
  );
  const mutation = useMutation({
    mutationFn: (taskId: string) =>
      linkTaskToFinding(finding.id, { task_id: taskId }, idempotencyKey),
    onSuccess: () => {
      if (!isSessionCurrent()) return;
      markConsumed();
      notifySuccess('Task가 Finding에 연결되었습니다.');
      void invalidateRecovery(queryClient);
      void queryClient.invalidateQueries({ queryKey: ['finding', finding.id] });
      void queryClient.invalidateQueries({ queryKey: ['findings'] });
      void queryClient.invalidateQueries({ queryKey: ['tasks'] });
    },
    onError: (err: ApiError) => {
      if (isSessionCurrent()) notifyError(errorMapper(err.envelope).message);
    },
  });
  const busy = mutation.isPending || recordReading;
  const canLinkSelection = canSubmit && tasksQuery.isSuccess && !busy &&
    candidates.some(task => task.id === selectedTaskId);

  React.useEffect(() => {
    if (!open) setSelectedTaskId('');
  }, [open]);

  return (
    <Dialog open={open} onOpenChange={(next) => {
      if (!next && !mutation.isPending) onClose();
    }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Task 연결</DialogTitle>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          {tasksQuery.isLoading ? (
            <p className="text-sm text-text-muted">Task 불러오는 중...</p>
          ) : tasksQuery.isError ? (
            <div className="grid gap-2" role="alert">
              <p className="text-sm text-text-danger">Task 목록을 불러오지 못했습니다.</p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  void tasksQuery.refetch();
                }}
              >
                다시 시도
              </Button>
            </div>
          ) : candidates.length === 0 ? (
            <p className="text-sm text-text-muted">
              연결 가능한 같은 시스템 Task가 없습니다.
            </p>
          ) : (
            <>
              <FieldLabel htmlFor="link-task-select">Task</FieldLabel>
              <Select value={selectedTaskId} onValueChange={setSelectedTaskId}>
                <SelectTrigger id="link-task-select">
                  <SelectValue placeholder="기존 Task 선택" />
                </SelectTrigger>
                <SelectContent>
                  {candidates.map((task) => (
                    <SelectItem key={task.id} value={task.id}>
                      {task.title} · {task.display_id}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </>
          )}
        </div>
        <DialogFooter spacing="compact">
          <Button type="button" variant="secondary" onClick={onClose} disabled={mutation.isPending}>
            취소
          </Button>
          <Button
            type="button"
            onClick={() => {
              if (canLinkSelection) {
                mutation.mutate(selectedTaskId, {
                  onSuccess: () => {
                    if (isSessionCurrent()) onClose();
                  },
                });
              }
            }}
            aria-busy={busy}
            disabled={!canLinkSelection}
            data-testid="link-task-submit"
          >
            연결
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
