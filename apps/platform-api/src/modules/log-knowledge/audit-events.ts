import {
  LOG_KNOWLEDGE_ACCESS_AUDIT_EVENT_DETAIL_SCHEMAS,
  LOG_KNOWLEDGE_CATALOG_AUDIT_EVENT_DETAIL_SCHEMAS,
  LOG_KNOWLEDGE_DRAFT_AUDIT_EVENT_DETAIL_SCHEMAS,
  LOG_KNOWLEDGE_ITEM_AUDIT_EVENT_DETAIL_SCHEMAS,
  LOG_KNOWLEDGE_SPEC_AUDIT_EVENT_DETAIL_SCHEMAS,
} from '@ap/feature-shared';

import { defineAuditEvents, joinAuditEvents } from '../core/audit/index.js';

export const LOG_KNOWLEDGE_AUDIT_EVENTS = joinAuditEvents(
  defineAuditEvents(LOG_KNOWLEDGE_CATALOG_AUDIT_EVENT_DETAIL_SCHEMAS, {
    'knowledge.catalog.created': 'create',
    'knowledge.catalog.updated': 'update',
    'knowledge.catalog.deactivated': 'retire',
    'knowledge.catalog.reactivated': 'update',
    'knowledge.catalog.identity_mapped': 'update',
    'knowledge.model_topview.linked': 'update',
    'knowledge.model_topview.unlinked': 'update',
  }),
  defineAuditEvents(LOG_KNOWLEDGE_ITEM_AUDIT_EVENT_DETAIL_SCHEMAS, {
    'knowledge.item.created': 'create',
    'knowledge.item.revised': 'update',
    'knowledge.item.assessed': 'update',
    'knowledge.item.commented': 'update',
    'knowledge.item.files_attached': 'update',
    'knowledge.item.file_deleted': 'delete',
    'knowledge.item.derived': 'create',
    'knowledge.item.archived': 'retire',
    'knowledge.item.restored': 'update',
  }),
  defineAuditEvents(LOG_KNOWLEDGE_SPEC_AUDIT_EVENT_DETAIL_SCHEMAS, {
    'knowledge.spec.draft_saved': 'update',
    'knowledge.spec.published': 'create',
    'knowledge.spec.rejected': 'retire',
    'knowledge.spec.change_added': 'create',
    'knowledge.spec.change_retired': 'retire',
    'knowledge.spec.change_confirmed': 'update',
    'knowledge.spec.concept_proposed': 'create',
    'knowledge.spec.concept_confirmed': 'update',
    'knowledge.spec.concept_rejected': 'retire',
  }),
  defineAuditEvents(LOG_KNOWLEDGE_DRAFT_AUDIT_EVENT_DETAIL_SCHEMAS, {
    'knowledge.draft.created': 'create',
    'knowledge.draft.updated': 'update',
    'knowledge.draft.submitted': 'update',
    'knowledge.draft.withdrawn': 'retire',
    'knowledge.draft.approved': 'retire',
    'knowledge.draft.rejected': 'retire',
    'knowledge.draft.changes_requested': 'update',
  }),
  defineAuditEvents(LOG_KNOWLEDGE_ACCESS_AUDIT_EVENT_DETAIL_SCHEMAS, {
    'knowledge.access.mode_changed': 'update',
    'knowledge.access.rule_added': 'create',
    'knowledge.access.rule_revoked': 'retire',
  }),
);

export type LogKnowledgeAuditEvent = keyof typeof LOG_KNOWLEDGE_AUDIT_EVENTS;
