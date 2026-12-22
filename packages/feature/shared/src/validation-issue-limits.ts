/** Human validation records (#1808 N1). Oversized input is refused, never truncated.
 * Single source for the server, the screens and the SQL CHECK docs; `menus/log-dev/log-models/src/mock/issues.ts` keeps a
 * marked copy (menus may not import feature packages) that `__tests__/validation-issue-limits.test.ts` pins to these values. */
export const VALIDATION_ISSUE_LIMITS = {
  title: 200,
  body: 8000,
  /** State-transition reason. A comment's limit is `COMMENT_BODY_MAX` of `@ap/contracts` (#3808). */
  reason: 4000,
  evidencePerOccurrence: 20,
  pageDefault: 50,
  pageMax: 100,
} as const;

/** #3807 b: uploads linked to an issue in one `validationIssueAttachFiles` call (no menu copy yet, so kept outside the pinned object). */
export const VALIDATION_ISSUE_FILES_PER_ATTACH = 10;

/** #3807 h: the admin file delete's reason, in Unicode code points after trimming; the DB check of
 * `validation_issue_attachment_event.reason` holds the same bound (no menu copy yet). */
export const VALIDATION_ISSUE_FILE_DELETE_REASON_MAX = 500;
