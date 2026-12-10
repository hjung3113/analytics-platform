import type { VALIDATION_ISSUE_STATES } from './audit/log-lifecycle.js';
import type { RowReferenceRead } from './row-reference.js';
import type { TipTapDoc } from './vocs/create-request.js';

export const VALIDATION_ISSUE_ACTIVITY_CATEGORIES = ['comment', 'history', 'attachment'] as const;
export type ValidationIssueActivityCategory = (typeof VALIDATION_ISSUE_ACTIVITY_CATEGORIES)[number];

interface ActivityEntry {
  id: string;
  at: string;
  actorId: string;
}

type IssueState = (typeof VALIDATION_ISSUE_STATES)[number];

export type ValidationIssueActivityEntry = ActivityEntry & (
  | { kind: 'comment'; body: string; bodyRichContent: TipTapDoc | null; correctsCommentId: string | null; references: RowReferenceRead[] }
  | { kind: 'transition'; from: IssueState; to: IssueState; reason: string | null; assigneeActorId: string | null; basisCommentId: string | null; occurrenceId: string | null; duplicateOfIssueId: string | null }
  | { kind: 'correction'; field: string; body: string; correctsEventId: string | null }
  | { kind: 'occurrence'; roundId: string; attemptId: string | null; ruleResultId: string | null; evidenceCount: number }
  /** `fileName` is null on every entry for an archived file. The `deleted` history entry records the actor, time and reason. */
  | { kind: 'attachment'; attachmentId: string; fileName: string | null; sizeBytes: number; action: 'attached' | 'deleted'; reason: string | null }
);

export const VALIDATION_ISSUE_ACTIVITY_KINDS_BY_CATEGORY: Readonly<Record<ValidationIssueActivityCategory, readonly ValidationIssueActivityEntry['kind'][]>> = {
  comment: ['comment'],
  history: ['transition', 'correction', 'occurrence'],
  attachment: ['attachment'],
};

export interface ValidationIssueActivityParams {
  issueId: string;
  categories?: ValidationIssueActivityCategory[];
  cursor?: string;
  limit?: number;
}

export interface ValidationIssueActivityPage {
  rows: ValidationIssueActivityEntry[];
  olderCursor?: string;
}

export type ValidationIssueActivityResponse = ValidationIssueActivityPage | null;
