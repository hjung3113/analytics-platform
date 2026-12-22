import { LOG_DATASETS_AUDIT_EVENT_DETAIL_SCHEMAS } from '@ap/feature-shared';

import { defineAuditEvents } from '../core/audit/index.js';

export const LOG_DATASETS_AUDIT_EVENTS = defineAuditEvents(LOG_DATASETS_AUDIT_EVENT_DETAIL_SCHEMAS, {
  'dataset.created': 'create',
  'dataset.updated': 'update',
  'dataset.archived': 'retire',
  'dataset.revision_created': 'create',
  'dataset.candidate_created': 'create',
  'dataset.candidate_approved': 'retire',
  'dataset.candidate_rejected': 'retire',
  'dataset.baseline_created': 'create',
  'dataset.baseline_updated': 'update',
  'dataset.baseline_approved': 'update',
  'dataset.baseline_superseded': 'retire',
  'dataset.suite_created': 'create',
  'dataset.suite_updated': 'update',
  'dataset.suite_run_requested': 'create',
  'dataset.review_label_added': 'create',
});

export type LogDatasetsAuditEvent = keyof typeof LOG_DATASETS_AUDIT_EVENTS;
