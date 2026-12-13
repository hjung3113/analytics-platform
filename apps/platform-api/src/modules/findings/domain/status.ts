import type { FindingStatus } from '@ap/feature-shared/enums';

type UserDirectedStatus = 'draft' | 'active' | 'not_actionable';
const allowedTransitions: Record<UserDirectedStatus, readonly UserDirectedStatus[]> = {
  draft: ['active', 'not_actionable'],
  active: ['not_actionable'],
  not_actionable: ['active'],
};

export function isUserDirectedStatusTarget(status: FindingStatus): status is UserDirectedStatus {
  return Object.hasOwn(allowedTransitions, status);
}

export function decideFindingStatusTransition(
  from: FindingStatus,
  to: UserDirectedStatus,
): 'allowed' | 'unchanged' | 'terminal_source' | 'invalid_transition' {
  if (from === to) return 'unchanged';
  if (!isUserDirectedStatusTarget(from)) return 'terminal_source';
  return allowedTransitions[from].includes(to) ? 'allowed' : 'invalid_transition';
}
