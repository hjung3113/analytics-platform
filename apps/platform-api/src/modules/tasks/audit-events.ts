import { TASK_AUDIT_EVENT_DETAIL_SCHEMAS } from '@ap/feature-shared';

import { defineAuditEvents } from '../core/audit/index.js';

export const TASK_AUDIT_EVENTS = defineAuditEvents(TASK_AUDIT_EVENT_DETAIL_SCHEMAS, {
  task_status_changed: 'update',
  task_comment_created: 'create',
  task_milestone_assigned: 'update',
  task_responsibility_assigned: 'update',
});

export type TaskAuditEvent = keyof typeof TASK_AUDIT_EVENTS;
