// triage-error-policy.ts — pure classification of triage mutation and
// compensation errors (issue #481). No sonner import: the hook applies the
// returned decision. Copy strings are byte-identical to the former
// TriagePanel error matrix; triage errors are intentionally NOT routed
// through lib/api/errorMapper (its conflict.stale_write copy differs).

import { ApiError } from '../../../lib/api/types';
import { MANAGED_SYSTEM_COPY } from '../../../lib/copy/managed-systems';
import { formatRetryAfter, rateLimitedMessage } from '../../../lib/copy/rate-limit';
import { VOC_OWNER_FAILURE_PREFIX, VOC_POSTPONE_INVALID_STATE_LABEL } from '../../../lib/copy/voc-views';

export type TriageToast = { level: 'warning' | 'error'; message: string };

export interface TriageMutationDecision {
  restore: boolean;
  lockPanel: boolean;
  toast: TriageToast;
}

export function isTriageArchiveRejection(error: unknown): boolean {
  return error instanceof ApiError &&
    (error.code === 'conflict.record_archived' || error.code === 'conflict.parent_archived');
}

/**
 * classifyTriageMutationError — maps a forward-mutation error to the
 * restore/lock/toast decision (PLAN-21 §302-307 matrix).
 *
 * - archived codes do NOT restore: the row stays removed from the queue.
 * - idempotency_key_reuse does NOT restore but DOES lock the panel until the
 *   user switches VOC.
 */
export function classifyTriageMutationError(err: unknown): TriageMutationDecision {
  if (err instanceof ApiError) {
    const fields = err.detail?.fields;
    if (
      err.status === 422 &&
      err.code === 'validation.failed' &&
      Array.isArray(fields) &&
      fields.some(
        (field: unknown) =>
          field !== null &&
          typeof field === 'object' &&
          'path' in field &&
          Array.isArray(field.path) &&
          field.path.length === 1 &&
          field.path[0] === 'postpone_review' &&
          'code' in field &&
          field.code === 'invalid_state',
      )
    ) {
      return {
        restore: true,
        lockPanel: false,
        toast: { level: 'error', message: VOC_POSTPONE_INVALID_STATE_LABEL },
      };
    }
    if (err.status === 422 && err.code === 'validation.failed' && Array.isArray(fields)) {
      for (const field of fields) {
        if (
          field !== null &&
          typeof field === 'object' &&
          'path' in field &&
          Array.isArray(field.path) &&
          field.path.length === 1 &&
          (field.path[0] === 'owner_user_id' || field.path[0] === 'owner_team_id') &&
          'code' in field &&
          (field.code === 'ineligible_actor' || field.code === 'foreign_workspace')
        ) {
          const category =
            field.code === 'ineligible_actor' ? 'ineligible_actor' : 'foreign_workspace';
          return {
            restore: true,
            lockPanel: false,
            toast: {
              level: 'error',
              message: `${VOC_OWNER_FAILURE_PREFIX} ${MANAGED_SYSTEM_COPY.categories[category]}`,
            },
          };
        }
      }
    }
    switch (err.code) {
      case 'conflict.stale_write':
        return {
          restore: true,
          lockPanel: false,
          toast: {
            level: 'warning',
            message: '다른 사용자가 먼저 수정했습니다. 새로 불러왔습니다.',
          },
        };
      case 'conflict.record_archived':
      case 'conflict.parent_archived':
        // The archive answer excludes the row until the queue confirms it.
        return {
          restore: false,
          lockPanel: false,
          toast: { level: 'error', message: '이 항목은 보관되어 변경할 수 없습니다.' },
        };
      case 'permission.denied':
      case 'permission.scope_required':
        return {
          restore: true,
          lockPanel: false,
          toast: { level: 'error', message: '권한이 없습니다.' },
        };
      case 'rate_limited.actor':
        return {
          restore: true,
          lockPanel: false,
          toast: { level: 'warning', message: rateLimitedMessage(formatRetryAfter(err.detail)) },
        };
      case 'conflict.idempotency_key_reuse':
        // Lock the panel — user must switch VOC to unlock
        return {
          restore: false,
          lockPanel: true,
          toast: { level: 'error', message: '이미 처리된 요청입니다.' },
        };
      case 'attachment.too_large':
      case 'attachment.unsupported_type':
      case 'auth.email_conflict':
      case 'auth.session_expired':
      case 'auth.session_invalid':
      case 'auth.session_required':
      case 'auth.token_invalid':
      case 'auth.workspace_mismatch':
      case 'conflict.capability_already_denied':
      case 'conflict.capability_already_granted':
      case 'conflict.duplicate_slug':
      case 'conflict.permission_group_name_taken':
      case 'conflict.permission_not_active':
      case 'conflict.permission_request_duplicate':
      case 'conflict.saved_view_name_taken':
      case 'conflict.space_grants_disabled':
      case 'conflict.survey_not_open':
      case 'conflict.survey_response_already_submitted':
      case 'conflict.survey_results_unavailable':
      case 'conflict.system_managed':
      case 'conflict.triage_already_committed':
      case 'internal.unexpected':
      case 'not_found.record':
      case 'not_implemented.todo':
      case 'permission.cross_site_request':
      case 'permission.session_required':
      case 'rate_limited.ip':
      case 'rate_limited.workspace':
      case 'reporter_facing_status.gate_blocked':
      case 'reporter_facing_status.invalid_transition':
      case 'rich_content.disallowed_attr':
      case 'rich_content.disallowed_node':
      case 'rich_content.external_image_forbidden':
      case 'rich_content.invalid_attr_value':
      case 'rich_content.missing_required_attr':
      case 'service.unavailable':
      case 'storage.unavailable':
      case 'validation.failed':
      case 'validation.immutable_field':
      case 'validation.malformed_idempotency_key':
      case 'validation.malformed_request':
      case 'validation.sensitive_reason_required':
      case 'validation.unexpected_field':
      case 'validation.unknown_capability':
      case 'voc.reporter_status_via_public_update_only':
      case 'voc.severity_not_user_settable':
      default:
        return {
          restore: true,
          lockPanel: false,
          toast: {
            level: 'error',
            message: '일시적 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.',
          },
        };
    }
  }
  return {
    restore: true,
    lockPanel: false,
    toast: { level: 'error', message: '일시적 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.' },
  };
}

/**
 * isRefetchFailure — true for errors tagged by runTriageCompensation when the
 * refetch itself failed. Both the compensation-side skip check and the
 * mutation-side toast routing use this one predicate.
 */
export function isRefetchFailure(err: unknown): boolean {
  return err !== null && typeof err === 'object' && '__refetchFailure' in err;
}

export const REFETCH_FAILURE_TOAST = 'VOC를 새로 불러올 수 없습니다. 잠시 후 다시 시도해 주세요.';
export const COMPENSATE_FAILURE_TOAST =
  '실행 취소 중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.';
