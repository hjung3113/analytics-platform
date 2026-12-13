import type { MilestoneStatusFilter, TaskStatus } from '@ap/feature-shared/enums';

export function didTaskStatusChange(from: TaskStatus, to: TaskStatus): boolean {
  return from !== to;
}

export function didTaskEnterReleased(from: TaskStatus, to: TaskStatus): boolean {
  return from !== 'released' && to === 'released';
}

export function getMilestoneStatusChange(
  from: string,
  to: MilestoneStatusFilter | undefined,
) {
  if (to === undefined || from === to) return null;
  return { from_status: from, to_status: to };
}
