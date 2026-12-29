import { SURVEY_AUDIT_EVENT_DETAIL_SCHEMAS } from '@ap/feature-shared';

import { defineAuditEvents } from '../core/audit/index.js';

export const SURVEY_AUDIT_EVENTS = defineAuditEvents(SURVEY_AUDIT_EVENT_DETAIL_SCHEMAS, {
  survey_created: 'create',
  survey_updated: 'update',
  survey_questions_reordered: 'update',
  survey_question_created: 'create',
  survey_question_updated: 'update',
  survey_question_deleted: 'delete',
  survey_opened: 'update',
  survey_closed: 'retire',
  survey_response_submitted: 'create',
  survey_response_personal_read: 'update',
  survey_response_excerpt_approved: 'update',
  survey_response_excerpt_revoked: 'retire',
  survey_outcome_no_follow_up_marked: 'update',
  survey_outcome_follow_up_reopened: 'update',
});

export type SurveyAuditEvent = keyof typeof SURVEY_AUDIT_EVENTS;
