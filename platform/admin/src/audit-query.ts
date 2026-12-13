import { ADMIN_MESSAGES } from './messages';
/**
 * Vocabulary of the console audit screen (#50, #305, 06 §6.1): sortable columns, display words, and the value domains that mirror the server's
 * `Invalid audit filter` list. Pure and node-runnable. The page's conditions travel as `filter` (see `audit-filters.ts`); this file keeps what
 * those fields are checked against.
 */
import type { AuditAction, AuditEvent, AuditSource, Text } from '@ap/contracts';

/** Sortable columns only — `targetType` sorts `target.type`; the destination columns never sort. */
export const SORT_FIELDS = ['at', 'actor', 'action', 'source', 'targetType'];

/** The timeline words, copied from AuditTimeline (§6: do not export a label helper from components). */
export const ACTION_LABEL: Record<AuditAction, { ko: string; en: string }> = {
  create: ADMIN_MESSAGES.auditQueryCreated, update: ADMIN_MESSAGES.auditQueryUpdated,
  retire: ADMIN_MESSAGES.auditQueryRetired, sync: ADMIN_MESSAGES.auditQuerySynced, delete: ADMIN_MESSAGES.auditQueryDeleted,
};

/** Display words for the wire values; the URL and adapter keep the raw `user`/`system`·`equipment`/`metric`. */
export const SOURCE_LABEL: Record<AuditSource, { ko: string; en: string }> = {
  user: ADMIN_MESSAGES.auditQueryUser, system: ADMIN_MESSAGES.auditQuerySystem,
};
/** Display words for the subject types released by core.platform_audit_events and the mock samples (ADR-0101). */
export const TYPE_LABEL: Record<string, { ko: string; en: string }> = {
  equipment: ADMIN_MESSAGES.auditQueryEquipment, metric: ADMIN_MESSAGES.auditQueryMetric, annotation: ADMIN_MESSAGES.auditQueryChartAnnotation,
  voc: ADMIN_MESSAGES.auditQueryVOC, finding: ADMIN_MESSAGES.auditQueryFinding, task: ADMIN_MESSAGES.auditQueryTask,
  task_request: ADMIN_MESSAGES.auditQueryTaskRequest, entity_link: ADMIN_MESSAGES.auditQueryEntityLink,
  voc_cluster: ADMIN_MESSAGES.auditQueryVOCCluster, permission_request: ADMIN_MESSAGES.auditQueryPermissionRequest,
  permission_grant: ADMIN_MESSAGES.auditQueryPermissionGrant, permission_deny: ADMIN_MESSAGES.auditQueryPermissionDenial,
  survey: ADMIN_MESSAGES.auditQuerySurvey, survey_question: ADMIN_MESSAGES.auditQuerySurveyQuestion,
  managed_system: ADMIN_MESSAGES.auditQueryManagedSystem, analytics_area: ADMIN_MESSAGES.auditQueryAnalyticsArea,
  milestone: ADMIN_MESSAGES.auditQueryMilestone, attachment: ADMIN_MESSAGES.auditQueryAttachment,
  public_update_review_candidate: ADMIN_MESSAGES.auditQueryPublicUpdateReviewCandidate,
  voc_cluster_suggestion: ADMIN_MESSAGES.auditQueryVOCClusterSuggestion, workspace: ADMIN_MESSAGES.auditQueryPlatformSettings,
  api_token: ADMIN_MESSAGES.auditQueryAPIToken,
  actor: ADMIN_MESSAGES.auditQueryActor,
  improvement_item: ADMIN_MESSAGES.auditQueryImprovementItem,
  catalog_report: ADMIN_MESSAGES.auditQueryCatalogReport,
  queue_settings: ADMIN_MESSAGES.auditQueryQueueSettings,
  excerpt_reader: ADMIN_MESSAGES.auditQueryExcerptReader,
  investigation: ADMIN_MESSAGES.auditQueryInvestigation,
};

const CREATE_LABEL: Record<string, Text> = {
  equipment: ADMIN_MESSAGES.auditTrailRegistered,
  metric: ADMIN_MESSAGES.auditTrailRegistered,
  managed_system: ADMIN_MESSAGES.auditTrailRegistered,
  analytics_area: ADMIN_MESSAGES.auditTrailRegistered,
  voc: ADMIN_MESSAGES.auditTrailRegistered,
  task_request: ADMIN_MESSAGES.auditTrailSubmitted,
  permission_request: ADMIN_MESSAGES.auditTrailSubmitted,
  api_token: ADMIN_MESSAGES.auditTrailIssued,
  permission_grant: ADMIN_MESSAGES.auditTrailGranted,
  attachment: ADMIN_MESSAGES.auditTrailAdded,
  survey_question: ADMIN_MESSAGES.auditTrailAdded,
  entity_link: ADMIN_MESSAGES.auditTrailLinked,
};

export function auditActionLabel(event: AuditEvent): Text {
  const type = event.target.type;
  return event.action === 'create' && Object.hasOwn(CREATE_LABEL, type) ? CREATE_LABEL[type] : ACTION_LABEL[event.action];
}

export function auditTypeLabel(type: string): Text {
  return Object.hasOwn(TYPE_LABEL, type) ? TYPE_LABEL[type] : ADMIN_MESSAGES.auditTrailUnknownType;
}

export { AUDIT_TYPE_TOKEN } from '@ap/contracts';

export const AUDIT_ACTIONS: readonly string[] = Object.keys(ACTION_LABEL);

/** The action filter's words. `create` rows read «등록»·«연결» and so on by target type (`auditActionLabel`), so its
 *  option names each of them: the filter offers one `create` value and the port cannot ask for one of those words. */
export const ACTION_FILTER_LABEL: Record<string, Text> = {
  ...ACTION_LABEL,
  create: Object.values(CREATE_LABEL).reduce<Text>((all, word) =>
    all.ko.split('·').includes(word.ko) ? all : { ko: `${all.ko}·${word.ko}`, en: `${all.en} · ${word.en}` }, ACTION_LABEL.create),
};
export const AUDIT_SOURCES: readonly string[] = Object.keys(SOURCE_LABEL);
