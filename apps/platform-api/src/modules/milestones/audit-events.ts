import { MILESTONE_AUDIT_EVENT_DETAIL_SCHEMAS } from '@ap/feature-shared';

import { defineAuditEvents } from '../core/audit/index.js';

export const MILESTONE_AUDIT_EVENTS = defineAuditEvents(MILESTONE_AUDIT_EVENT_DETAIL_SCHEMAS, {
  milestone_created: 'create',
  milestone_updated: 'update',
});

export type MilestoneAuditEvent = keyof typeof MILESTONE_AUDIT_EVENTS;
