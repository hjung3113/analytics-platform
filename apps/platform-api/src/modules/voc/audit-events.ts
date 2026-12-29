import {
  VOC_AUDIT_EVENT_DETAIL_SCHEMAS,
  VOC_CLUSTER_SUGGESTION_AUDIT_EVENT_DETAIL_SCHEMAS,
  VOC_RECOMMENDATION_AUDIT_EVENT_DETAIL_SCHEMAS,
  VOC_REVIEW_CANDIDATE_AUDIT_EVENT_DETAIL_SCHEMAS,
} from '@ap/feature-shared';

import { defineAuditEvents, joinAuditEvents } from '../core/audit/index.js';

export const VOC_AUDIT_EVENTS = joinAuditEvents(
  defineAuditEvents(VOC_AUDIT_EVENT_DETAIL_SCHEMAS, {
    voc_no_follow_up_recorded: 'update',
    voc_no_follow_up_withdrawn: 'update',
    voc_created: 'create',
    voc_triage_committed: 'update',
    voc_severity_set: 'update',
    voc_owner_assigned: 'update',
    voc_analytics_area_linked: 'update',
    voc_cluster_decision_recorded: 'update',
    public_update_created: 'create',
    reporter_facing_status_changed: 'update',
    reporter_reply_created: 'create',
    internal_comment_created: 'create',
    voc_triage_postponed: 'update',
    voc_triage_postpone_cleared: 'update',
    voc_description_edited: 'update',
  }),
  defineAuditEvents(VOC_REVIEW_CANDIDATE_AUDIT_EVENT_DETAIL_SCHEMAS, {
    public_update_review_candidate_created: 'create',
    public_update_review_candidate_dismissed: 'retire',
  }),
  defineAuditEvents(VOC_RECOMMENDATION_AUDIT_EVENT_DETAIL_SCHEMAS, {
    voc_recommendation_dismissed: 'retire',
    voc_recommendation_confirmed: 'update',
  }),
  defineAuditEvents(VOC_CLUSTER_SUGGESTION_AUDIT_EVENT_DETAIL_SCHEMAS, {
    voc_cluster_suggestion_confirmed: 'update',
    voc_cluster_suggestion_discarded: 'update',
    voc_cluster_suggestion_restored: 'update',
  }),
);

export type VocAuditEvent = keyof typeof VOC_AUDIT_EVENTS;
