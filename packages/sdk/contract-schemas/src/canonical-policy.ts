// The one entrance of the canonical @ap/contracts policy into the schemas. @ap/contracts stays the only owner of these values:
// re-export exactly what a schema needs, never a copy. A new source file here also goes into turbo.json `@ap/contract-schemas#build` inputs.
/* eslint-disable ap/no-relative-package-escape -- The private runtime compiler emits these sources beside the schemas, so the server runtime gets no SDK dependency. */
export { LOG_ARCHIVE_ENTRY_MAX_BYTES, LOG_ARCHIVE_ENTRY_NAME_MAX, LOG_ARCHIVE_ENTRY_NAME_PATTERN, LOG_ARCHIVE_MAX_BYTES, LOG_ARCHIVE_MAX_ENTRIES, isLogArchiveEntries } from '../../contracts/src/adapter/log-archive.ts';
export { UUID_SHAPE_SOURCE } from '../../contracts/src/adapter/uuid-shape.ts';
export { RESULT_FAILURE_REASONS } from '../../contracts/src/links/result.ts';
export { PREVIEW_MAX_ROWS, PREVIEW_MAX_COLUMNS, PREVIEW_MAX_CELL_CHARS, PREVIEW_WINDOW_MAX_CHARS, ROUND_LOG_ENTRY_PREVIEW_ID, ROUND_LOG_ENTRY_PREVIEW_INVALID, ROUND_LOG_ENTRY_PREVIEW_PARAMS, ROUND_LOG_PREVIEW_REFUSALS, ROUND_LOG_FILE_REF_MAX, type RoundLogEntryPreview, type RoundLogEntryPreviewRequest, type RoundLogPreviewRefusal } from '../../contracts/src/round-log-preview-policy.ts';
export { ROUND_RESULT_SEND_ID, ROUND_RESULT_SEND_KEYS, type RoundResultSendInput, type RoundResultSendReceipt, ROUND_WORKSPACE_PARAMS, ROUND_WORKSPACE_ID, type RoundWorkspace } from '../../contracts/src/round-workspace.ts';
export { VALIDATION_WORKER_KIND, VALIDATION_WORKER_KIND_MAX, VALIDATION_WORKER_NAME_MAX } from '../../contracts/src/worker-identity.ts';
