import { TASK_REQUEST_AUDIT_EVENT_DETAIL_SCHEMAS } from '@ap/feature-shared';

import { defineAuditEvents } from '../core/audit/index.js';

export const TASK_REQUEST_AUDIT_EVENTS = defineAuditEvents(TASK_REQUEST_AUDIT_EVENT_DETAIL_SCHEMAS, {
  task_request_created_from_finding: 'create',
  task_request_created_from_voc: 'create',
  task_request_created_from_voc_cluster: 'create',
  task_request_approved: 'update',
  task_request_rejected: 'update',
  task_request_needs_more_evidence: 'update',
  task_request_self_approval_denied: 'update',
  task_created_from_request: 'create',
  task_linked_to_request: 'update',
  task_request_reviewer_assigned: 'update',
});

export type TaskRequestAuditEvent = keyof typeof TASK_REQUEST_AUDIT_EVENTS;
