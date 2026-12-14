import { personFallbackLabel } from '@ap/ui';
import { TASK_PRIORITY_LABELS } from '../../../../lib/copy/enum-labels';
import { TASK_BOARD_COPY } from '../../../../lib/copy/task-board';
import { RESPONSIBILITY_COPY } from '../../../../lib/copy/tasks';
import type { TaskDto } from '@ap/feature-shared';
import { SeverityBadge, UnassignedBadge } from '../../../../ui/index';
import { UserAvatar } from '@ap/ui';
import { useDraggable } from '@dnd-kit/core';
import { useId } from 'react';

import { taskPriorityToSeverity } from '../../adapters/taskDisplayAdapters';

export function TaskBoardCard({
  task,
  selected,
  onSelect,
  managedSystemName,
  assigneeName,
  unknownActorLabel,
  enabled,
}: {
  task: TaskDto;
  selected: boolean;
  onSelect: () => void;
  managedSystemName: string;
  assigneeName?: string | undefined;
  unknownActorLabel?: string | undefined;
  enabled: boolean;
}) {
  const draggable = useDraggable({
    id: task.id,
    data: { task },
    disabled: !enabled,
    attributes: { roleDescription: TASK_BOARD_COPY.roleDescription },
  });
  const disabledHintId = useId();
  const unresolvedAssigneeId = useId();
  const hasUnresolvedAssignee = !task.assignee_team_id && !assigneeName && task.assignee_actor_id != null;
  const dragHintId = enabled ? draggable.attributes['aria-describedby'] : disabledHintId;
  const description = [dragHintId, hasUnresolvedAssignee ? unresolvedAssigneeId : undefined]
    .filter(Boolean).join(' ');
  return (
    <button
      ref={draggable.setNodeRef}
      data-task-board-card-id={task.id}
      type="button"
      {...(enabled ? draggable.listeners : {})}
      {...(enabled ? draggable.attributes : {})}
      aria-describedby={description || undefined}
      onClick={onSelect}
      aria-label={`${task.display_id}: ${task.title}`}
      // eslint-disable-next-line shadcn/no-arbitrary-values -- Keep colour/shadow motion but restore source opacity immediately after the drop overlay leaves.
      className={`w-full ${enabled ? 'cursor-grab' : 'cursor-pointer'} rounded-sm border border-border-subtle bg-surface-card p-3 text-left shadow-sm transition-[color,background-color,border-color,box-shadow] ${selected ? 'ring-1 ring-border-selected' : ''} ${draggable.isDragging ? 'opacity-35' : ''}`}
    >
      <TaskBoardCardContent
        task={task}
        managedSystemName={managedSystemName}
        assigneeName={assigneeName}
        unknownActorLabel={unknownActorLabel}
        unresolvedAssigneeId={unresolvedAssigneeId}
      />
      {!enabled && (
        <span id={disabledHintId} className="sr-only">
          상태 그룹화일 때만 드래그로 상태가 변경됩니다.
        </span>
      )}
    </button>
  );
}

export function TaskBoardCardPreview({
  task,
  selected,
  managedSystemName,
  assigneeName,
  unknownActorLabel,
}: {
  task: TaskDto;
  selected: boolean;
  managedSystemName: string;
  assigneeName?: string | undefined;
  unknownActorLabel?: string | undefined;
}) {
  return (
    <div
      aria-hidden="true"
      className={`w-full rounded-sm border border-border-subtle bg-surface-card p-3 text-left shadow-sm ${selected ? 'ring-1 ring-border-selected' : ''}`}
    >
      <TaskBoardCardContent
        task={task}
        managedSystemName={managedSystemName}
        assigneeName={assigneeName}
        unknownActorLabel={unknownActorLabel}
      />
    </div>
  );
}

function TaskBoardCardContent({
  task,
  managedSystemName,
  assigneeName,
  unknownActorLabel,
  unresolvedAssigneeId,
}: {
  task: TaskDto;
  managedSystemName: string;
  assigneeName?: string | undefined;
  unknownActorLabel?: string | undefined;
  unresolvedAssigneeId?: string;
}) {
  return (
    <>
      <div className="flex items-center gap-1.5">
        <span className="shrink-0 whitespace-nowrap font-mono text-xs text-text-muted">
          {task.display_id}
        </span>
        <SeverityBadge
          severity={taskPriorityToSeverity(task.priority)}
          label={TASK_PRIORITY_LABELS[task.priority]}
          ariaLabel={`우선순위 ${TASK_PRIORITY_LABELS[task.priority]}`}
          className="shrink-0 whitespace-nowrap"
        />
      </div>
      {/* TaskDto does not project finding linkage or linked VOC counts; only TaskDetailDto.source does. */}
      <div className="mt-2 wrap-anywhere text-sm font-medium text-text-primary">{task.title}</div>
      <div className="mt-3 flex items-center justify-between gap-2 text-xs text-text-muted">
        <span className="flex min-w-0 items-center gap-1.5 truncate">
          <span className="h-1.5 w-1.5 rounded-full bg-accent-info" />
          {managedSystemName}
        </span>
        {task.assignee_team_id ? (
          <span className="min-w-0 truncate">
            {RESPONSIBILITY_COPY.teamMark} · {assigneeName}
          </span>
        ) : assigneeName ? (
          <UserAvatar user={{ display_name: assigneeName }} size="sm" />
        ) : task.assignee_actor_id != null ? (
          <span id={unresolvedAssigneeId} className="inline-flex items-center gap-2">
            <UserAvatar user={null} size="sm" />
            {unknownActorLabel ?? personFallbackLabel({})}
          </span>
        ) : (
          <UnassignedBadge />
        )}
      </div>
    </>
  );
}
