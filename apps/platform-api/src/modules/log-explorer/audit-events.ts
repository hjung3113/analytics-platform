import {
  LOG_EXPLORER_AUDIT_EVENT_DETAIL_SCHEMAS,
  LOG_EXPLORER_INVESTIGATION_AUDIT_EVENT_DETAIL_SCHEMAS,
} from '@ap/feature-shared';

import { defineAuditEvents, joinAuditEvents } from '../core/audit/index.js';

export const LOG_EXPLORER_AUDIT_EVENTS = joinAuditEvents(
  defineAuditEvents(LOG_EXPLORER_AUDIT_EVENT_DETAIL_SCHEMAS, {
    'explorer.source.read': 'update',
    'explorer.export': 'update',
  }),
  defineAuditEvents(LOG_EXPLORER_INVESTIGATION_AUDIT_EVENT_DETAIL_SCHEMAS, {
    'explorer.investigation.created': 'create',
    'explorer.investigation.updated': 'update',
    'explorer.investigation.archived': 'retire',
    'explorer.evidence.added': 'update',
    'explorer.evidence.removed': 'update',
    'explorer.evidence_handed_off': 'update',
  }),
);

export type LogExplorerAuditEvent = keyof typeof LOG_EXPLORER_AUDIT_EVENTS;
