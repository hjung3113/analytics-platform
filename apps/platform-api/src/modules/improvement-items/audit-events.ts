import { IMPROVEMENT_AUDIT_EVENT_DETAIL_SCHEMAS } from '@ap/feature-shared';

import { defineAuditEvents } from '../core/audit/index.js';

export const IMPROVEMENT_AUDIT_EVENTS = defineAuditEvents(IMPROVEMENT_AUDIT_EVENT_DETAIL_SCHEMAS, {
  'improvement.item.created': 'create',
  'improvement.item.updated': 'update',
  'improvement.item.status_changed': 'update',
  'improvement.item.assigned': 'update',
  'improvement.item.quest_linked': 'update',
  'improvement.item.reopened': 'update',
});

export type ImprovementAuditEvent = keyof typeof IMPROVEMENT_AUDIT_EVENTS;
