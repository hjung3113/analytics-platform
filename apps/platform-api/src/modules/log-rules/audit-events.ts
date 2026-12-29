import { LOG_RULES_AUDIT_EVENT_DETAIL_SCHEMAS } from '@ap/feature-shared';

import { defineAuditEvents } from '../core/audit/index.js';

export const LOG_RULES_AUDIT_EVENTS = defineAuditEvents(LOG_RULES_AUDIT_EVENT_DETAIL_SCHEMAS, {
  'validation.catalog.reported': 'create',
  'validation.catalog.rejected': 'update',
});

export type LogRulesAuditEvent = keyof typeof LOG_RULES_AUDIT_EVENTS;
