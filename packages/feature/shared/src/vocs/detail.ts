import { z } from 'zod';

import { entityLinkDtoSchema, entityLinkVocClusterSummarySchema } from '../core/entity-links.js';
import { LinkedAttachmentSchema } from './attachment.js';
import { conversationEntrySchema } from './conversation.js';
import { vocFollowUpStateSchema } from './follow-up-state.js';
import { reporterFacingStatusEnumSchema, severityEnumSchema, vocListItemSchema } from './list-item.js';
import { vocScreenContextSchema } from './screen-context.js';

// Triage readers (voc.read ∩ voc.triage) receive review_postponed_at (ISO timestamp or null);
// other readers and older servers omit the key.
const vocDetailBaseSchema = vocListItemSchema.omit({ review_postponed_at: true });
export const vocDetailEnvelopeSchema = vocDetailBaseSchema.extend({
  review_postponed_at: z.string().datetime().nullable().optional(),
  follow_up: vocFollowUpStateSchema.optional(),
  // Screen context captured at filing (#4694). Internal detail only (reporter and staff with voc.read);
  // null on legacy rows or VOCs filed without screen context. Never on public/summary/list responses.
  screen_context: vocScreenContextSchema.nullable().optional(),
  // Operational readers only (#606): identity of the client error report whose correlation id equals
  // `trace_id`, from `platform.client_errors` in the same workspace. Absent for reporter-arm and public
  // readers; null when the VOC has no trace id. Never carries message, stack or URL.
  error_report: z
    .object({
      reported: z.boolean(),
      menu_id: z.string().nullable(),
      path: z.string().nullable(),
      name: z.string().nullable(),
      reported_at: z.string().datetime().nullable(),
    })
    .nullable()
    .optional(),
  // The capped peer preview uses the same authorized peer set as similar_count.
  // similar_count remains the sole total; this array is intentionally not paginated.
  similar: z
    .object({
      items: z
        .array(
          z.object({
            id: z.string().uuid(),
            display_id: z.string(),
            title: z.string(),
            reporter_facing_status: reporterFacingStatusEnumSchema,
            severity: severityEnumSchema.nullable(),
          }),
        )
        .max(3),
    })
    .optional(),
  // Reporter-arm envelopes omit peer-derived and internal-triage fields rather
  // than claiming zero peers or an unassigned owner.
  // TipTap doc — opaque jsonb; backend validates structure.
  description_rich_content: z.unknown(),
  // No action items in Slice 3; kept as opaque array for future shape.
  next_actions: z.array(z.unknown()),
  // Allowed next reporter states from the current status; forbidden map carries
  // the reason string per transition (from transition table seed data).
  next_reporter_states: z.object({
    allowed: z.array(reporterFacingStatusEnumSchema),
    forbidden: z.record(reporterFacingStatusEnumSchema, z.string()),
  }),
  // Optional gate: present when a linked-task state blocks a reporter status transition.
  // Frontend uses this to surface amber <Callout> + disable Publish.
  // See packages/feature/screens/docs/specs/voc.md §5.10 item 4.
  reporter_status_gate: z
    .object({
      blocking_for: z.array(reporterFacingStatusEnumSchema),
      reason: z.string(),
    })
    .optional(),
  // Compatibility refs include readable endpoints only; trails preserve every branch.
  linked_execution: z.object({
    findingRef: z.object({ type: z.literal('finding'), id: z.string().uuid() }).nullable(),
    taskRef: z.object({ type: z.literal('task'), id: z.string().uuid() }).nullable(),
    trails: z
      .array(
        z.object({
          origin: z.enum(['direct', 'cluster']),
          cluster: entityLinkVocClusterSummarySchema.optional(),
          links: z.array(entityLinkDtoSchema),
        }),
      )
      .optional(),
  }),
  // Slice 4.1 #112: backend-decided Links tab rows from core.entity_links.
  // Optional so existing Slice 3 consumers and fixtures remain source-compatible.
  links: z.array(entityLinkDtoSchema).optional(),
  // Hybrid inline conversations: first 50 entries inline; pagination tail via
  // GET /vocs/:id/conversation. Slice 3: conversation POSTs ship in #16.
  conversation_timeline: z.array(conversationEntrySchema),
  conversation_page: z.object({
    cursor: z.string().optional(),
    has_more: z.boolean(),
  }),
  // Seed data from voc_permission_decisions_seed_fixture; opaque at this layer.
  permission_decisions: z.record(z.string(), z.unknown()),
  // PLAN-22 §Bug-1 (2026-05-22): linked attachments on the VOC body. Pre-
  // existing rows in `voc.voc_attachments` with `voc_id = $vocId AND
  // archived_at IS NULL`. Always present — defaults to [] when none.
  // Per-comment attachments live on `conversation_entry.attachments` on each
  // `conversation_timeline[]` entry.
  attachments: z.array(LinkedAttachmentSchema),
});
export type VocDetailEnvelope = z.infer<typeof vocDetailEnvelopeSchema>;

// Returned when the actor is in effective_scope but NOT read_scope for the
// VOC's primary MS. Reveals only the minimum fields needed for the UI to
// render a "request access" prompt — no title, description, or conversation.
export const vocSummaryEnvelopeSchema = z.object({
  id: z.string().uuid(),
  display_id: z.string(),
  primary_managed_system_id: z.string().uuid(),
  reporter_facing_status: reporterFacingStatusEnumSchema,
  created_at: z.string().datetime(),
  // permission_decisions stays an opaque record. `_self` is not
  // permissionDecisionSchema — parse it with vocSummarySelfDecisionSchema.
  // Other keys may be present (future per-action decisions).
  permission_decisions: z.record(z.string(), z.unknown()),
});
export type VocSummaryEnvelope = z.infer<typeof vocSummaryEnvelopeSchema>;

// Live summary `_self` from voc read-service (kind === 'summary'). It has
// never carried decision_id / category / evaluated_at. Do not parse it with
// permissionDecisionSchema.
export const vocSummarySelfDecisionSchema = z.discriminatedUnion('state', [
  z.object({
    state: z.literal('request_access'),
    requestable_permission: z.object({
      permission: z.string().min(1),
      managed_system_id: z.string().uuid().nullable(),
      reason_required: z.boolean(),
    }),
  }),
  z.object({
    state: z.literal('blocked_not_requestable'),
    reason: z.string().min(1),
  }),
]);
export type VocSummarySelfDecision = z.infer<typeof vocSummarySelfDecisionSchema>;
