import { EQV_AUDIT_EVENT_DETAIL_SCHEMAS } from '@ap/feature-shared';

import { defineAuditEvents } from '../core/audit/index.js';

export const EQV_AUDIT_EVENTS = defineAuditEvents(EQV_AUDIT_EVENT_DETAIL_SCHEMAS, {
  'eqv.layout.draft_created': 'create',
  'eqv.layout.draft_saved': 'update',
  'eqv.layout.revision_published': 'create',
  'eqv.template.promoted': 'create',
  'eqv.alias_rules.created': 'create',
  'eqv.alias_rules.saved': 'update',
  'eqv.type_dictionary.created': 'create',
  'eqv.type_dictionary.saved': 'update',
  'eqv.mapping.published': 'create',
  'eqv.sample_window.imported': 'create',
  'eqv.sample_window.replaced': 'update',
  'eqv.sample_window.retired': 'retire',
  'eqv.equipment.registered': 'create',
});

export type EqvAuditEvent = keyof typeof EQV_AUDIT_EVENTS;
