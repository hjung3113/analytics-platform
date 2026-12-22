import { VOC_CLUSTER_AUDIT_EVENT_DETAIL_SCHEMAS } from '@ap/feature-shared';

import { defineAuditEvents } from '../core/audit/index.js';

export const VOC_CLUSTER_AUDIT_EVENTS = defineAuditEvents(VOC_CLUSTER_AUDIT_EVENT_DETAIL_SCHEMAS, {
  voc_cluster_created: 'create',
  voc_cluster_updated: 'update',
  voc_cluster_member_added: 'create',
  voc_cluster_member_removed: 'delete',
  finding_created_from_voc_cluster: 'create',
  finding_linked_to_voc_cluster: 'update',
  finding_unlinked_from_voc_cluster: 'update',
});

export type VocClusterAuditEvent = keyof typeof VOC_CLUSTER_AUDIT_EVENTS;
