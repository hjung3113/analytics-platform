// Attachments module barrel — Slice 3 #22 / PLAN-22 C3a.
//
// Slice 3 ships only `POST /attachments` validation skeleton (C3a). C3b adds
// the upload-then-INSERT happy path + storage failure mapping. C4 adds the
// download stream + the unlinked-attachment purge job.

export { attachmentsRoutes, MAX_ATTACHMENT_BYTES } from './routes.js';
export { MIME_ALLOWLIST } from './mime-allowlist.js';
export {
  DATA_FILE_MAX_BYTES,
  MULTIPART_CEILING_BYTES,
  PLATFORM_FILE_MAX_BYTES,
  UPLOAD_PARSER_LIMITS,
  isMultipartRequest,
  requestAborted,
  readUploadPart,
  type UploadIntakeProfile,
  type UploadPartResult,
} from './upload-part.js';
export { createUploadAdmission, type UploadAdmission } from './upload-admission.js';
export { sanitizeFilename, FilenameSanitizeError } from './filename-sanitize.js';
export {
  createAttachmentsService,
  type AttachmentsService,
  type PreviewAttachmentInput,
  type PreviewAttachmentResult,
} from './service.js';
export { inspectLogArchive, intakeLogArchive, type LogArchiveIntakeResult } from './log-archive.js';
export type { DataFileIntakeResult } from './data-file-intake.js';
export {
  LinkAttachmentsRejected,
  claimUnlinkedAttachment,
  deleteClaimedUnlinkedAttachment,
  linkAttachments,
  linkRejectedFields,
  markAttachmentBytesErased,
  toAttachmentRefForAudit,
} from './repo.js';
export {
  ATTACHMENT_PARENT_KINDS,
  type AttachmentActor,
  type AttachmentLinkRow,
  type AttachmentParentKind,
  type AttachmentParentReader,
} from './parent-kinds.js';
export { attachmentArchivedSql, latestParentAttachmentActivitySql, listAttachmentsByParent, type ParentAttachmentRow } from './repo-read.js';
export { readRoundLogUploads } from './round-log-uploads.js';
export { recordAttachmentRead } from './read-audit.js';
export { deleteParentFile } from './delete-parent-file.js';
