import type { VALIDATION_ISSUE_STATES } from './audit/log-lifecycle.js';
import type { TipTapDoc } from './vocs/create-request.js';

export const VALIDATION_ISSUE_ACTIVITY_CATEGORIES = ['comment', 'history', 'attachment'] as const;
export type ValidationIssueActivityCategory = (typeof VALIDATION_ISSUE_ACTIVITY_CATEGORIES)[number];

/**
 * A comment's citation of a row range in one of its issue's data files (#3807 d), as written. `sheet` names the sheet
 * of a spreadsheet and `delimiter` the split of a text file, as the attachment preview names them; exactly one is set.
 * Rows are source rows (1-based, header row counted), `rowFrom` to `rowTo` inclusive.
 */
export interface RowReference {
  attachmentId: string;
  sha256: string;
  sheet: string | null;
  rowFrom: number;
  rowTo: number;
  delimiter: string | null;
}

/**
 * A row citation as the activity read returns it. `deleted` is true once the file's deletion is recorded; then
 * `fileName` is null, as on the file's attachment entries (a name can hold personal data).
 */
export interface RowReferenceRead extends RowReference {
  fileName: string | null;
  deleted: boolean;
}

/**
 * Bounds of a comment's row citations (#3807 d): at most `perComment` citations, each spanning at most `rowSpan` rows.
 * Single source for the server input rule and the SQL CHECKs; `menus/log-dev/log-models/src/mock/row-references.ts`
 * keeps a marked copy (menus may not import feature packages) that the platform-api menu drift test pins to these values.
 */
export const VALIDATION_ISSUE_ROW_REFERENCE_LIMITS = { perComment: 10, rowSpan: 1000 } as const;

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
  /** `fileName` is null on every entry of a file whose deletion is recorded; `reason` is set on the `deleted` entry only. */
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
