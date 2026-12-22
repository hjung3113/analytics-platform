import {
  FINDING_FROM_SURVEY_RESPONSE_AUDIT_EVENT_DETAIL_SCHEMAS,
  FINDING_FROM_VOC_AUDIT_EVENT_DETAIL_SCHEMAS,
  FINDING_LIFECYCLE_AUDIT_EVENT_DETAIL_SCHEMAS,
  FINDING_TASK_LINKED_AUDIT_EVENT_DETAIL_SCHEMAS,
} from '@ap/feature-shared';

import { defineAuditEvents, joinAuditEvents } from '../core/audit/index.js';

export const FINDING_AUDIT_EVENTS = joinAuditEvents(
  defineAuditEvents(FINDING_FROM_VOC_AUDIT_EVENT_DETAIL_SCHEMAS, {
    finding_created_from_voc: 'create',
  }),
  defineAuditEvents(FINDING_LIFECYCLE_AUDIT_EVENT_DETAIL_SCHEMAS, {
    evidence_highlight_added: 'create',
    finding_status_changed: 'update',
    finding_comment_created: 'create',
    finding_owner_assigned: 'update',
  }),
  defineAuditEvents(FINDING_TASK_LINKED_AUDIT_EVENT_DETAIL_SCHEMAS, {
    finding_task_linked: 'update',
  }),
  defineAuditEvents(FINDING_FROM_SURVEY_RESPONSE_AUDIT_EVENT_DETAIL_SCHEMAS, {
    finding_created_from_survey_response: 'create',
  }),
);

export type FindingAuditEvent = keyof typeof FINDING_AUDIT_EVENTS;
