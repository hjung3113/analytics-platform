import { z } from 'zod';
import {
  FINDING_SEVERITIES,
  FINDING_CONFIDENCES,
  EVIDENCE_HIGHLIGHT_SOURCE_TYPES,
  EVIDENCE_HIGHLIGHT_SENTIMENTS,
  EVIDENCE_HIGHLIGHT_IMPORTANCES,
} from '../enums/findings.js';

import { listLimitSchema, listPageSchema } from '../core/list-page.js';
import { surveyTypeSchema } from '../surveys/dto.js';

import { findingStatusSchema } from './status.js';

export type {
  FindingSourceType,
  FindingSeverity,
  FindingConfidence,
  EvidenceHighlightSourceType,
  EvidenceHighlightSentiment,
  EvidenceHighlightImportance,
} from '../enums/findings.js';

export { findingStatusSchema } from './status.js';
export type { FindingStatus } from './status.js';

export const findingOwnerCandidatesSchema = z.strictObject({
  actors: z.array(z.strictObject({ id: z.string().uuid(), display_name: z.string() })),
});

export type FindingOwnerCandidates = z.infer<typeof findingOwnerCandidatesSchema>;

export const findingSeveritySchema = z.enum(FINDING_SEVERITIES);

export const findingConfidenceSchema = z.enum(FINDING_CONFIDENCES);

export const evidenceHighlightSourceTypeSchema = z.enum(EVIDENCE_HIGHLIGHT_SOURCE_TYPES);

export const evidenceHighlightSentimentSchema = z.enum(EVIDENCE_HIGHLIGHT_SENTIMENTS);

export const evidenceHighlightImportanceSchema = z.enum(EVIDENCE_HIGHLIGHT_IMPORTANCES);

export const createFindingRequestSchema = z
  .object({
    owner_actor_id: z.string().uuid().nullable().optional(),
    owner_team_id: z.string().uuid().nullable().optional(),
    title: z.string().trim().min(1).max(200),
    summary: z.string().trim().min(1),
    severity: findingSeveritySchema,
    confidence: findingConfidenceSchema.optional(),
    analytics_area_id: z.string().uuid().optional(),
    primary_managed_system_id: z.string().uuid().optional(),
  })
  .strict();
export type CreateFindingRequest = z.infer<typeof createFindingRequestSchema>;

export const patchFindingRequestSchema = z
  .object({
    status: findingStatusSchema.optional(),
    owner_actor_id: z.string().uuid().nullable().optional(),
    owner_team_id: z.string().uuid().nullable().optional(),
    reason: z.string().trim().min(1).max(1000).optional(),
  })
  .strict()
  .refine(
    (input) =>
      input.status !== undefined ||
      input.owner_actor_id !== undefined ||
      input.owner_team_id !== undefined,
    { message: 'status or responsibility is required', path: ['status'] },
  );

export type PatchFindingRequest = z.infer<typeof patchFindingRequestSchema>;

export const linkTaskRequestSchema = z
  .object({
    task_id: z.string().uuid(),
  })
  .strict();
export type LinkTaskRequest = z.infer<typeof linkTaskRequestSchema>;

export const findingSourceSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.enum(['voc', 'voc_cluster']),
      id: z.string().uuid(),
      relation_type: z.literal('created_finding'),
      link_id: z.string().uuid().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('survey_response'),
      relation_type: z.literal('generated_finding'),
    })
    .strict(),
]);
export type FindingSource = z.infer<typeof findingSourceSchema>;

const findingDtoBaseSchema = {
  id: z.string().uuid(),
  workspace_id: z.string().uuid(),
  display_id: z.string(),
  primary_managed_system_id: z.string().uuid(),
  title: z.string(),
  summary: z.string(),
  evidence_count: z.number().int().nonnegative(),
  severity: findingSeveritySchema,
  confidence: findingConfidenceSchema.nullable(),
  status: findingStatusSchema,
  owner_actor_id: z.string().uuid().nullable(),
  owner_team_id: z.string().uuid().nullable(),
  default_resolved: z.boolean().optional(),
  source_rule: z
    .enum(['explicit', 'managed_system_owner', 'analytics_area_owner', 'workspace_fallback_queue'])
    .optional(),
  managed_system_id: z.string().uuid().optional(),
  analytics_area_id: z.string().uuid().nullable(),
  linked_task_id: z.string().uuid().nullable(),
  linked_milestone_id: z.string().uuid().nullable(),
  created_by: z.string().uuid(),
  created_at: z.string().datetime(),
  updated_at: z.string().datetime(),
  source: findingSourceSchema.nullable().optional(),
};

export const findingDtoSchema = z.discriminatedUnion('source_type', [
  z
    .object({
      ...findingDtoBaseSchema,
      source_type: z.literal('voc'),
      source_id: z.string().uuid().nullable(),
    })
    .strict(),
  z
    .object({
      ...findingDtoBaseSchema,
      source_type: z.literal('voc_cluster'),
      source_id: z.string().uuid().nullable(),
    })
    .strict(),
  z
    .object({
      ...findingDtoBaseSchema,
      source_type: z.literal('survey'),
      source_id: z.string().uuid().nullable(),
    })
    .strict(),
  z
    .object({
      ...findingDtoBaseSchema,
      source_type: z.literal('survey_response'),
    })
    .strict(),
  z
    .object({
      ...findingDtoBaseSchema,
      source_type: z.literal('manual'),
      source_id: z.string().uuid().nullable(),
    })
    .strict(),
]);
export type FindingDto = z.infer<typeof findingDtoSchema>;

// A successful write does not grant permission to read the Finding.
export const patchFindingResponseSchema = z.union([
  findingDtoSchema,
  z.object({ id: z.string().uuid(), updated_at: z.string().datetime() }).strict(),
]);
export type PatchFindingResponse = z.infer<typeof patchFindingResponseSchema>;

export const listFindingsResponseSchema = z
  .object({
    items: z.array(findingDtoSchema),
    page: listPageSchema.optional(),
  })
  .strict();
export type ListFindingsResponse = z.infer<typeof listFindingsResponseSchema>;

export const addEvidenceHighlightRequestSchema = z
  .object({
    source_type: evidenceHighlightSourceTypeSchema,
    source_id: z.string().uuid().nullable().optional(),
    quote_or_summary: z.string().min(1),
    analytics_area_id: z.string().uuid().nullable().optional(),
    sentiment: evidenceHighlightSentimentSchema.nullable().optional(),
    importance: evidenceHighlightImportanceSchema.nullable().optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.source_type !== 'note' && value.source_id == null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['source_id'],
        message: 'source_id is required unless source_type is note',
      });
    }
  });
export type AddEvidenceHighlightRequest = z.infer<typeof addEvidenceHighlightRequestSchema>;

const evidenceHighlightDtoBaseSchema = {
  id: z.string().uuid(),
  workspace_id: z.string().uuid(),
  finding_id: z.string().uuid(),
  primary_managed_system_id: z.string().uuid(),
  quote_or_summary: z.string().optional(),
  analytics_area_id: z.string().uuid().nullable(),
  sentiment: evidenceHighlightSentimentSchema.nullable(),
  importance: evidenceHighlightImportanceSchema.nullable(),
  created_by: z.string().uuid(),
  created_at: z.string().datetime(),
};

export const evidenceHighlightDtoSchema = z.discriminatedUnion('source_type', [
  z
    .object({
      ...evidenceHighlightDtoBaseSchema,
      source_type: z.literal('voc'),
      // Keep the established nullable VOC source behavior while requiring the key.
      source_id: z.string().uuid().nullable(),
      source_title: z.string().nullable(),
      source_meta: z.string().nullable(),
    })
    .strict(),
  z
    .object({
      ...evidenceHighlightDtoBaseSchema,
      source_type: z.literal('survey_response'),
      source_title: z.literal('Survey response'),
      source_meta: z.string().regex(/^[^·]+ · [^·]+ · Identity protected$/),
    })
    .strict(),
  z
    .object({
      ...evidenceHighlightDtoBaseSchema,
      source_type: z.literal('note'),
      source_id: z.string().uuid().nullable(),
      source_title: z.string().nullable(),
      source_meta: z.string().nullable(),
    })
    .strict(),
]);
export type EvidenceHighlightDto = z.infer<typeof evidenceHighlightDtoSchema>;

export const listEvidenceHighlightsResponseSchema = z
  .object({
    items: z.array(evidenceHighlightDtoSchema),
  })
  .strict();
export type ListEvidenceHighlightsResponse = z.infer<typeof listEvidenceHighlightsResponseSchema>;

export const linkEvidenceRequestSchema = z
  .object({
    source_type: z.literal('voc'),
    source_id: z.string().uuid(),
  })
  .strict();
export type LinkEvidenceRequest = z.infer<typeof linkEvidenceRequestSchema>;

export const listFindingsQuerySchema = z
  .object({
    q: z
      .string()
      .trim()
      .max(100)
      .optional()
      .transform((value) => (value === undefined || value === '' ? undefined : value)),
    analytics_area_id: z.union([z.string().uuid(), z.literal('unset')]).optional(),
    status: z.literal('active').optional(),
    managed_system_id: z.string().uuid().optional(),
    execution: z.literal('none').optional(),
    owner_actor_id: z.string().uuid().optional(),
    owner_team_id: z.string().uuid().optional(),
    assignment: z.enum(['assigned', 'unassigned']).optional(),
    cursor: z.string().optional(),
    limit: listLimitSchema,
  })
  .strict();
/** Request shape: `limit` may be absent (the schema defaults it to 50). */
export type ListFindingsQuery = z.input<typeof listFindingsQuerySchema>;

export * from './comments.js';

// FO ADR-0065 inventory is an independent wire contract; nested Evidence stays unchanged.
export const listEvidenceInventoryQuerySchema = z
  .object({
    managed_system_id: z.union([z.string().uuid(), z.literal('all')]).optional(),
    source_type: evidenceHighlightSourceTypeSchema.optional(),
    q: z.string().trim().max(200).optional(),
    cursor: z.string().optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  })
  .strict();
export type ListEvidenceInventoryQuery = z.infer<typeof listEvidenceInventoryQuerySchema>;

const evidenceInventoryBase = {
  id: z.string().uuid(),
  finding_id: z.string().uuid(),
  primary_managed_system_id: z.string().uuid(),
  analytics_area_id: z.string().uuid().nullable(),
  sentiment: evidenceHighlightSentimentSchema.nullable(),
  importance: evidenceHighlightImportanceSchema.nullable(),
  created_at: z.string().datetime(),
  finding: z.object({ id: z.string().uuid(), display_id: z.string(), title: z.string() }).strict(),
  content_state: z.enum(['available', 'withheld']),
  quote_or_summary: z.string().optional(),
};
const inventoryVocSource = z
  .object({
    id: z.string().uuid(),
    display_id: z.string(),
    title: z.string(),
    route: z.string(),
  })
  .strict();
const inventorySurveySource = z
  .object({
    survey_type: surveyTypeSchema,
    survey_display_id: z.string(),
    question_label: z.string(),
    identity_protected: z.boolean(),
  })
  .strict();
export const evidenceInventoryItemSchema = z
  .discriminatedUnion('source_type', [
    z
      .object({
        ...evidenceInventoryBase,
        source_type: z.literal('voc'),
        source: inventoryVocSource.optional(),
      })
      .strict(),
    z
      .object({
        ...evidenceInventoryBase,
        source_type: z.literal('survey_response'),
        source: inventorySurveySource.optional(),
      })
      .strict(),
    z.object({ ...evidenceInventoryBase, source_type: z.literal('note') }).strict(),
  ])
  .superRefine((item, ctx) => {
    if ((item.content_state === 'available') !== (item.quote_or_summary !== undefined)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['quote_or_summary'],
        message: 'quote is required only for available content',
      });
    }
    if (item.content_state === 'withheld' && 'source' in item && item.source !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['source'],
        message: 'withheld content must omit source context',
      });
    }
  });
export type EvidenceInventoryItem = z.infer<typeof evidenceInventoryItemSchema>;
export const evidenceInventoryDetailQuerySchema = z.object({}).strict();
export const getEvidenceInventoryResponseSchema = evidenceInventoryItemSchema;
export const listEvidenceInventoryResponseSchema = z
  .object({
    items: z.array(evidenceInventoryItemSchema),
    page: z.object({ has_more: z.boolean(), cursor: z.string().optional() }).strict(),
  })
  .strict();
export type ListEvidenceInventoryResponse = z.infer<typeof listEvidenceInventoryResponseSchema>;

// Approval selection is separate from the generic VOC/note evidence command.
export const attachSurveyEvidenceRequestSchema = z
  .object({
    approved_excerpt_id: z.string().uuid(),
    analytics_area_id: z.string().uuid().nullable().optional(),
    sentiment: evidenceHighlightSentimentSchema.nullable().optional(),
    importance: evidenceHighlightImportanceSchema.nullable().optional(),
  })
  .strict();
export type AttachSurveyEvidenceRequest = z.infer<typeof attachSurveyEvidenceRequestSchema>;
export const attachSurveyEvidenceResponseSchema = z
  .object({ evidence_highlight_id: z.string().uuid(), finding_id: z.string().uuid() })
  .strict();
export type AttachSurveyEvidenceResponse = z.infer<typeof attachSurveyEvidenceResponseSchema>;
