import type { FindingStatus } from '@ap/feature-shared/enums';
import { findRichContentNodes } from '../../../lib/rich-content/mentions.js';

export function canAddFindingNote(parentArchivedAt: Date | null): boolean {
  return parentArchivedAt === null;
}

export function findingNoteAllowsBody(body: unknown): boolean {
  return findRichContentNodes(body, 'attachmentRef').length === 0;
}

export function canAttachSurveyEvidence(status: FindingStatus): boolean {
  return status !== 'archived';
}

export function canLinkFindingWithoutTask<Finding extends { linked_task_id: string | null }>(
  finding: Finding | null,
): finding is Finding & { linked_task_id: null } {
  return finding?.linked_task_id === null;
}

export function decideFindingTaskLink(
  activeLinks: readonly { target_id: string }[],
  taskId: string,
): 'allowed' | 'unchanged' | 'already_linked' {
  if (activeLinks.length === 0) return 'allowed';
  return activeLinks.every((link) => link.target_id === taskId) ? 'unchanged' : 'already_linked';
}
