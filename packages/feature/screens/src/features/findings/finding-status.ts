import type { FindingStatus } from '@ap/feature-shared';

export function isFindingFinished(status: FindingStatus): boolean {
  return status === 'not_actionable' || status === 'converted' || status === 'archived';
}
