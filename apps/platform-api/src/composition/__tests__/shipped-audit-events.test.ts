// The shipped server's audit events: every table a module declares is in the assembly, and no event is lost or renamed.
// A dropped table would refuse nothing at boot; its rows would only be missing from the audit screen.

import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, expectTypeOf, it } from 'vitest';

import { type AuditEventTable, type AuditService, CORE_AUDIT_EVENTS, createAuditService, defineAuditEvents } from '../../modules/core/audit/index.js';
import { LOG_LIFECYCLE_AUDIT_EVENTS, type LogLifecycleAuditEvent } from '../../modules/log-lifecycle/audit-events.js';
import { shippedAuditEvents } from '../../server.js';
import { SHIPPED_AUDIT_EVENTS } from '../../test-support/shipped-audit-events.js';

const EXPECTED_AUDIT_EVENT_TYPES = [
  'permission_group_created',
  'permission_group_updated',
  'permission_group_archived',
  'permission_group_shared',
  'permission_department_rule_created',
  'permission_department_rule_deleted',
  'rule_grant',
  'rule_revoke',
  'permission_requested',
  'permission_approved',
  'permission_rejected',
  'permission_needs_more_info',
  'permission_denied',
  'permission_more_info_submitted',
  'permission_request_updated',
  'permission_request_cancelled',
  'permission_revoked',
  'permission_deny_revoked',
  'permission_granted',
  'managed_system_registered',
  'managed_system_updated',
  'managed_system_archived',
  'analytics_area_registered',
  'analytics_area_updated',
  'analytics_area_archived',
  'voc_no_follow_up_recorded',
  'voc_no_follow_up_withdrawn',
  'voc_created',
  'voc_triage_committed',
  'voc_severity_set',
  'voc_owner_assigned',
  'voc_analytics_area_linked',
  'voc_cluster_decision_recorded',
  'public_update_created',
  'reporter_facing_status_changed',
  'reporter_reply_created',
  'internal_comment_created',
  'voc_triage_postponed',
  'voc_triage_postpone_cleared',
  'voc_description_edited',
  'attachment_uploaded',
  'attachment_read',
  'entity_link.created',
  'entity_link.detached',
  'finding_created_from_voc',
  'voc_cluster_created',
  'voc_cluster_updated',
  'voc_cluster_member_added',
  'voc_cluster_member_removed',
  'finding_created_from_voc_cluster',
  'finding_linked_to_voc_cluster',
  'finding_unlinked_from_voc_cluster',
  'evidence_highlight_added',
  'finding_status_changed',
  'finding_comment_created',
  'finding_owner_assigned',
  'task_request_created_from_finding',
  'task_request_created_from_voc',
  'task_request_created_from_voc_cluster',
  'task_request_approved',
  'task_request_rejected',
  'task_request_needs_more_evidence',
  'task_request_self_approval_denied',
  'task_created_from_request',
  'task_linked_to_request',
  'task_request_reviewer_assigned',
  'finding_task_linked',
  'task_status_changed',
  'task_comment_created',
  'task_milestone_assigned',
  'task_responsibility_assigned',
  'milestone_created',
  'milestone_updated',
  'public_update_review_candidate_created',
  'public_update_review_candidate_dismissed',
  'survey_created',
  'survey_updated',
  'survey_questions_reordered',
  'survey_question_created',
  'survey_question_updated',
  'survey_question_deleted',
  'survey_opened',
  'survey_closed',
  'survey_response_submitted',
  'survey_response_personal_read',
  'survey_response_excerpt_approved',
  'survey_response_excerpt_revoked',
  'survey_outcome_no_follow_up_marked',
  'survey_outcome_follow_up_reopened',
  'finding_created_from_survey_response',
  'workspace_settings_updated',
  'voc_recommendation_dismissed',
  'voc_recommendation_confirmed',
  'voc_cluster_suggestion_confirmed',
  'voc_cluster_suggestion_discarded',
  'voc_cluster_suggestion_restored',
  'saved_view_official_requested',
  'saved_view_official_approved',
  'saved_view_official_rejected',
  'saved_view_official_revoked',
  'saved_view_official_withdrawn',
  'saved_view_visibility_changed',
  'saved_view_deleted',
  'saved_view_restored',
  'saved_view_group_created',
  'saved_view_group_updated',
  'saved_view_import_submitted',
  'share_snapshot_issued',
  'share_snapshot_revoked',
  'knowledge.catalog.created',
  'knowledge.catalog.updated',
  'knowledge.catalog.deactivated',
  'knowledge.catalog.reactivated',
  'knowledge.catalog.identity_mapped',
  'knowledge.model_topview.linked',
  'knowledge.model_topview.unlinked',
  'knowledge.item.created',
  'knowledge.item.revised',
  'knowledge.item.assessed',
  'knowledge.item.commented',
  'knowledge.item.files_attached',
  'knowledge.item.file_deleted',
  'knowledge.item.derived',
  'knowledge.item.archived',
  'knowledge.item.restored',
  'knowledge.spec.draft_saved',
  'knowledge.spec.published',
  'knowledge.spec.rejected',
  'knowledge.spec.change_added',
  'knowledge.spec.change_retired',
  'knowledge.spec.change_confirmed',
  'knowledge.spec.concept_proposed',
  'knowledge.spec.concept_confirmed',
  'knowledge.spec.concept_rejected',
  'improvement.item.created',
  'improvement.item.updated',
  'improvement.item.status_changed',
  'improvement.item.assigned',
  'improvement.item.quest_linked',
  'improvement.item.reopened',
  'lifecycle.project.created',
  'lifecycle.project.materials_attached',
  'lifecycle.project.material_deleted',
  'lifecycle.round.log_file_deleted',
  'lifecycle.project.updated',
  'lifecycle.project.stage_changed',
  'lifecycle.project.cancelled',
  'lifecycle.project.reopened',
  'lifecycle.round.opened',
  'lifecycle.round.closed',
  'lifecycle.round.result_sent',
  'lifecycle.round.evidence_attached',
  'lifecycle.round.evidence_ref_attached',
  'lifecycle.request.created',
  'lifecycle.request.cancelled',
  'lifecycle.request.restored',
  'lifecycle.request.claimed',
  'lifecycle.request.result_submitted',
  'lifecycle.request.failed',
  'lifecycle.request.lease_expired',
  'lifecycle.opinion.recorded',
  'lifecycle.diagnostic.recorded',
  'lifecycle.vf_snapshot.recorded',
  'lifecycle.item.decided',
  'lifecycle.vf_followup.requested',
  'lifecycle.vf_followup.cancelled',
  'lifecycle.vf_followup.claimed',
  'lifecycle.vf_followup.lease_expired',
  'lifecycle.vf_followup.reason_reentry_required',
  'lifecycle.vf_followup.completed',
  'lifecycle.diagnostic.read',
  'lifecycle.excerpt.read',
  'lifecycle.queue_settings.updated',
  'lifecycle.excerpt_access.set',
  'lifecycle.excerpt.deleted',
  'lifecycle.excerpt.purged',
  'lifecycle.gate.decided',
  'lifecycle.validation_issue.created',
  'lifecycle.validation_issue.occurrence_linked',
  'lifecycle.validation_issue.evidence_linked',
  'lifecycle.validation_issue.files_attached',
  'lifecycle.validation_issue.file_deleted',
  'lifecycle.validation_issue.commented',
  'lifecycle.validation_issue.field_corrected',
  'lifecycle.validation_issue.state_changed',
  'lifecycle.validation_issue.vf_item_linked',
  'lifecycle.round.commented',
  'knowledge.draft.created',
  'knowledge.draft.updated',
  'knowledge.draft.submitted',
  'knowledge.draft.withdrawn',
  'knowledge.draft.approved',
  'knowledge.draft.rejected',
  'knowledge.draft.changes_requested',
  'explorer.source.read',
  'explorer.export',
  'explorer.investigation.created',
  'explorer.investigation.updated',
  'explorer.investigation.archived',
  'explorer.evidence.added',
  'explorer.evidence.removed',
  'explorer.evidence_handed_off',
  'dataset.created',
  'dataset.updated',
  'dataset.archived',
  'dataset.revision_created',
  'dataset.candidate_created',
  'dataset.candidate_approved',
  'dataset.candidate_rejected',
  'dataset.baseline_created',
  'dataset.baseline_updated',
  'dataset.baseline_approved',
  'dataset.baseline_superseded',
  'dataset.suite_created',
  'dataset.suite_updated',
  'dataset.suite_run_requested',
  'dataset.review_label_added',
  'knowledge.access.mode_changed',
  'knowledge.access.rule_added',
  'knowledge.access.rule_revoked',
  'eqv.layout.draft_created',
  'eqv.layout.draft_saved',
  'eqv.layout.revision_published',
  'eqv.template.promoted',
  'eqv.alias_rules.created',
  'eqv.alias_rules.saved',
  'eqv.type_dictionary.created',
  'eqv.type_dictionary.saved',
  'eqv.mapping.published',
  'eqv.sample_window.imported',
  'eqv.sample_window.replaced',
  'eqv.sample_window.retired',
  'eqv.equipment.registered',
  'actor_role_changed',
  'platform_notice_created',
  'platform_notice_updated',
  'platform_notice_deleted',
  'platform_notice_restored',
  'api_token.issue',
  'api_token.revoke',
  'api_token.auth_failed',
  'api_token.session_required_denied',
  'validation.catalog.reported',
  'validation.catalog.rejected',
] as const;

const modules = fileURLToPath(new URL('../../modules/', import.meta.url));

/** Files under `src/modules` that declare a table, read from disk so a new module needs no edit here. */
const declaringFiles = readdirSync(modules, { recursive: true, encoding: 'utf8' })
  .filter((file) => file.endsWith('.ts') && !file.includes('__tests__') && !file.endsWith('core/audit/event-table.ts'))
  .filter((file) => readFileSync(modules + file, 'utf8').includes('defineAuditEvents('))
  .sort();

describe('shipped audit events', () => {
  it('holds every table a module declares', async () => {
    expect(declaringFiles.length).toBeGreaterThan(1);
    for (const file of declaringFiles) {
      const exported = Object.entries((await import(modules + file)) as Record<string, AuditEventTable>);
      expect(exported.map(([name]) => name), file).toEqual([expect.stringMatching(/_AUDIT_EVENTS$/)]);
      for (const [name, table] of exported) {
        const contributed: readonly AuditEventTable[] = [CORE_AUDIT_EVENTS, ...shippedAuditEvents];
        expect(contributed.includes(table), `${file} ${name} is not in the shipped assembly`).toBe(true);
      }
    }
    expect(declaringFiles).toHaveLength(shippedAuditEvents.length + 1);
  });

  it('is exactly the recorded list of event types', () => {
    expect(Object.keys(SHIPPED_AUDIT_EVENTS).sort()).toEqual([...EXPECTED_AUDIT_EVENT_TYPES].sort());
  });
});

describe('audit event tables', () => {
  it('refuses an event of another table before it writes', async () => {
    const service = createAuditService(CORE_AUDIT_EVENTS);
    const input = {
      workspace_id: 'w', actor_id: 'a', subject_type: 'development_project', subject_id: 's', summary: 'x', detail: {},
    };
    // @ts-expect-error A Log event does not compile through the core service.
    await expect(service.record({} as never, { ...input, event_type: 'lifecycle.project.created' })).rejects.toThrow(
      "audit event 'lifecycle.project.created' is not in this service's table",
    );
    // An inherited property name is no event type.
    await expect(service.record({} as never, { ...input, event_type: 'toString' as never })).rejects.toThrow('not in this service');
  });

  it('gives a service only to a consumer whose events it holds', () => {
    expectTypeOf<AuditService<LogLifecycleAuditEvent>>().not.toExtend<AuditService>();
    expectTypeOf<AuditService<LogLifecycleAuditEvent>>().toExtend<AuditService<'lifecycle.project.created'>>();
  });

  it('takes one action per detail schema', () => {
    const detail = LOG_LIFECYCLE_AUDIT_EVENTS['lifecycle.project.created'].detail;
    // @ts-expect-error `b` has no action.
    defineAuditEvents({ a: detail, b: detail }, { a: 'create' });
    // @ts-expect-error `c` has no detail schema.
    defineAuditEvents({ a: detail }, { a: 'create', c: 'update' });
  });
});
