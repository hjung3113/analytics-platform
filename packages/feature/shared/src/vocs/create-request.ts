import { z } from 'zod';

import { SOURCE_CONTEXTS } from '../enums/voc.js';

import { isTipTapDocBlank } from './rich-content.js';
import { vocScreenContextSchema } from './screen-context.js';

export { SOURCE_CONTEXTS } from '../enums/voc.js';
export const sourceContextSchema = z.enum(SOURCE_CONTEXTS);
export type SourceContext = z.infer<typeof sourceContextSchema>;

// TipTap doc — opaque jsonb at the wire boundary; sanitizer in apps/platform-api
// validates structure. Keep loose here to avoid duplicating the surface
// allowlists across packages.
export const tipTapDocSchema = z.object({
  type: z.literal('doc'),
  content: z.array(z.unknown()).optional(),
});
export type TipTapDoc = z.infer<typeof tipTapDocSchema>;

export function emptyTipTapDoc(): TipTapDoc {
  return { type: 'doc', content: [] };
}

// PLAN-22 C7b: `AttachmentRef` retained for audit replay
// (`voc_description_edited.detail.changes.attachments: { from, to }`).
// Wire-in request schemas no longer accept `attachments: AttachmentRef[]` —
// they accept `attachment_ids: string[]` referencing pre-uploaded
// voc.voc_attachments rows (PLAN-22 C3b).
export const attachmentRefSchema = z.object({
  id: z.string().uuid(),
  name: z.string().min(1),
  size_bytes: z.number().int().nonnegative(),
  mime_type: z.string().min(1),
  storage_uri: z.string().min(1),
});
export type AttachmentRef = z.infer<typeof attachmentRefSchema>;

// PLAN-22 C7b: shared wire shape for "link these pre-uploaded attachments to
// this VOC / comment". Max 10 per parent (voc.md §4.4 dropzone constraint).
export const MAX_ATTACHMENT_IDS_PER_PARENT = 10;
export const attachmentIdsSchema = z
  .array(z.string().uuid())
  .max(MAX_ATTACHMENT_IDS_PER_PARENT);

// The client correlation id an error screen shows (`client-…`, #606): same acceptance as a client-error
// report (`client-` prefix, at most 80 characters) and the `X-Correlation-Id` alphabet, so it is a safe
// lookup key. It is a key, not a permission.
export const VOC_TRACE_ID_MAX_LENGTH = 80;
export const vocTraceIdSchema = z
  .string()
  .max(VOC_TRACE_ID_MAX_LENGTH)
  .regex(/^client-[A-Za-z0-9._-]+$/);

export const FORBIDDEN_CREATE_FIELDS = [
  'reporter_id',
  'severity',
  'reporter_facing_status',
  'triage_state',
  'display_id',
] as const;
export type ForbiddenCreateField = (typeof FORBIDDEN_CREATE_FIELDS)[number];

/** One title rule for every VOC write (#5131): trimmed, then 1..200 characters. A read takes the stored value as it is. */
export const vocTitleSchema = z.string().trim().min(1).max(200);

export const createVocRequestSchema = z.object({
  primary_managed_system_id: z.string().uuid(),
  title: vocTitleSchema,
  // Korean because `VocComposeScreen` renders this message verbatim under the
  // editor. The schema's other messages are still zod's English defaults —
  // pre-existing, and not something this change should widen into.
  description_rich_content: tipTapDocSchema.refine((doc) => !isTipTapDocBlank(doc), {
    message: '상세 설명을 입력해 주세요.',
  }),
  analytics_area_id: z.string().uuid().optional(),
  source_context: sourceContextSchema.default('direct_use'),
  attachment_ids: attachmentIdsSchema.optional(),
  // Optional client error id (#606); absent stays absent (stored null).
  trace_id: vocTraceIdSchema.optional(),
  // Optional screen context captured when filing (#4694); absent stays absent (stored null).
  screen_context: vocScreenContextSchema.optional(),
  owner_user_id: z.string().uuid().nullable().optional(),
  owner_team_id: z.string().uuid().nullable().optional(),
});
export type CreateVocRequest = z.infer<typeof createVocRequestSchema>;
