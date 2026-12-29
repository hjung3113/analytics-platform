export interface OutcomeTaskSummary {
  id: string;
  display_id: string;
  title: string;
}

export interface OutcomeTaskListItem extends OutcomeTaskSummary {
  primary_managed_system_id: string;
}

export function buildOutcomeTaskPickerOptions(args: {
  confirmedTask: OutcomeTaskSummary | null;
  pendingTaskId: string | null;
  systemId: string;
  listItems: readonly OutcomeTaskListItem[] | undefined;
  listUnavailable: boolean;
}): Array<{ value: string; label: string }> {
  const { confirmedTask, pendingTaskId, systemId, listItems, listUnavailable } = args;
  return [
    ...(confirmedTask
      ? [
          {
            value: confirmedTask.id,
            label: `${confirmedTask.display_id} · ${confirmedTask.title}`,
          },
        ]
      : []),
    ...(listUnavailable ? [] : (listItems ?? []))
      .filter(
        (task) =>
          task.primary_managed_system_id === systemId &&
          task.id !== confirmedTask?.id &&
          task.id !== pendingTaskId,
      )
      .map((task) => ({ value: task.id, label: `${task.display_id} · ${task.title}` })),
  ];
}
