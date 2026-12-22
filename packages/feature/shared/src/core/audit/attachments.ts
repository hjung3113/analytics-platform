// Attachments audit detail schemas (Slice 3 #22 / PLAN-22 C3a — FO ADR-0017).
// `attachment_uploaded` records a successful POST /attachments commit.
//
// Privacy invariant: `filename` MUST NOT appear in the audit detail. Filenames
// may contain PII or attacker-controlled strings (mojibake, control chars,
// homoglyphs) and the audit log is broadly readable. The sanitized filename
// is persisted on `voc_attachments.filename` for the download path; the audit
// log only references the row by id + a filename-free `storage_key` reference
// (`{workspace_id}/{attachment_id}`, not the object key, which ends in the name).
// `.strict()` enforces this
// at the schema boundary — any caller that accidentally passes a `filename`
// field is rejected before the row is written.
//
// Imported by audit-events.ts to register into AUDIT_EVENT_DETAIL_SCHEMAS.

import { z } from 'zod';

const uuid = () => z.string().uuid();

export const attachmentUploadedDetailSchema = z
  .object({
    attachment_id: uuid(),
    actor_id: uuid(),
    storage_key: z.string().min(1),
    size_bytes: z.number().int().nonnegative(),
    mime_type: z.string().min(1),
  })
  .strict();
export type AttachmentUploadedDetail = z.infer<typeof attachmentUploadedDetailSchema>;

/**
 * `attachment_read` (#3807 b, ADR-0182): one row per download or preview of a file whose parent kind audits its reads.
 * Ids, the way of reading and a preview's window only, never the filename or a byte of the file (same privacy invariant as above).
 * `parent_kind` lists only the kinds whose attachment reader records reads (log-lifecycle `issueAttachmentParent`,
 * log-knowledge `knowledgeItemAttachmentParent` and log-lifecycle `projectAttachmentParent`).
 */
export const ATTACHMENT_READ_VIAS = ['download', 'preview', 'worker'] as const;
/**
 * The rows a preview read asked for (#3807 c1): the requested first source row and row count. Row numbers only: a sheet
 * name or a cell is file content and never enters audit.
 */
export const attachmentReadWindowSchema = z
  .object({
    from: z.number().int().min(1),
    limit: z.number().int().min(1),
  })
  .strict();
export type AttachmentReadWindow = z.infer<typeof attachmentReadWindowSchema>;
export const attachmentReadDetailSchema = z
  .object({
    attachment_id: uuid(),
    parent_kind: z.enum(['validation_issue', 'knowledge_item', 'development_project', 'validation_round_log']),
    parent_id: uuid(),
    via: z.enum(ATTACHMENT_READ_VIAS),
    window: attachmentReadWindowSchema.optional(),
  })
  .strict()
  .refine((detail) => detail.window === undefined || detail.via === 'preview', {
    message: 'only a preview read has a window',
    path: ['window'],
  });
export type AttachmentReadDetail = z.infer<typeof attachmentReadDetailSchema>;

export const ATTACHMENT_AUDIT_EVENT_TYPES = ['attachment_uploaded', 'attachment_read'] as const;

export const ATTACHMENT_AUDIT_EVENT_DETAIL_SCHEMAS = {
  attachment_uploaded: attachmentUploadedDetailSchema,
  attachment_read: attachmentReadDetailSchema,
} as const satisfies Record<(typeof ATTACHMENT_AUDIT_EVENT_TYPES)[number], z.ZodTypeAny>;

/** File deletion audits identify the row and history event. */
export const attachmentDeletedDetail = z.object({ attachmentId: z.string().uuid(), eventId: z.string().uuid() }).strict();
