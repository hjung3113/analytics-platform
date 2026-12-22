import type { ErrorCode } from '@ap/feature-shared';
import {
  formatRetryAfter,
  ipRateLimitedMessage,
  previewRateLimitedMessage,
  rateLimitedMessage,
} from '../copy/rate-limit';
import { ApiError, type ApiErrorEnvelope, type MappedError, type Tone } from './types';
import { UnauthenticatedError } from './unauthenticated';

export const GENERIC_ERROR_MESSAGE = '일시적 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.';
const GENERIC_ERROR_MESSAGE_EN = 'A temporary error occurred. Try again shortly.';

interface CatalogEntry {
  tone: Tone;
  message: string | ((detail?: Record<string, unknown>) => string);
}

const CATALOG_EN: Partial<Record<ErrorCode, CatalogEntry>> = {
  'auth.email_conflict': { tone: 'error', message: 'Your account email is already in use, so sign-in cannot proceed. Contact an administrator.' },
  'auth.session_invalid': { tone: 'error', message: 'Your session is invalid. Sign in again.' },
  'auth.session_required': { tone: 'error', message: 'Sign-in is required.' },
  'auth.session_expired': { tone: 'warning', message: 'Your session has expired. Sign in again.' },
  'auth.token_invalid': { tone: 'error', message: 'The API token is invalid.' },
  'auth.workspace_mismatch': { tone: 'error', message: 'You do not have access.' },

  'permission.denied': { tone: 'error', message: 'You do not have permission.' },
  'permission.session_required': { tone: 'error', message: 'This action requires a signed-in session.' },
  'permission.cross_site_request': { tone: 'error', message: 'Cross-site requests are blocked. Try again from the app.' },
  'permission.scope_required': { tone: 'error', message: 'You do not have permission for this Managed System.' },

  'rate_limited.actor': {
    tone: 'warning',
    message: (detail) => {
      if (detail?.budget_period) return previewRateLimitedMessage('actor', detail, 'en');
      const wait = formatRetryAfter(detail, 'en');
      return rateLimitedMessage(wait, 'en');
    },
  },
  'rate_limited.workspace': {
    tone: 'warning',
    message: (detail) => previewRateLimitedMessage('workspace', detail, 'en'),
  },
  'rate_limited.ip': {
    tone: 'warning',
    message: (detail) => ipRateLimitedMessage(formatRetryAfter(detail, 'en'), 'en'),
  },

  'validation.failed': { tone: 'error', message: 'The entered values are invalid.' },
  'validation.malformed_request': { tone: 'error', message: 'The request format is invalid.' },
  'validation.unknown_capability': { tone: 'error', message: 'Unknown permission.' },
  'validation.malformed_idempotency_key': { tone: 'error', message: 'The Idempotency-Key format is invalid. Refresh and try again.' },
  'validation.sensitive_reason_required': { tone: 'error', message: 'This action is sensitive. Enter a reason.' },
  'validation.immutable_field': { tone: 'error', message: 'This field cannot be changed.' },
  'validation.unexpected_field': { tone: 'error', message: 'The request contains an unsupported field.' },

  'conflict.idempotency_key_reuse': { tone: 'error', message: 'A different action was attempted with the same request key. Refresh and try again.' },
  'conflict.capability_already_granted': { tone: 'info', message: 'This permission is already granted.' },
  'conflict.capability_already_denied': { tone: 'info', message: 'This permission is already denied.' },
  'conflict.permission_request_duplicate': { tone: 'info', message: 'An identical permission request is already in review.' },
  'conflict.space_grants_disabled': { tone: 'error', message: 'This server has not enabled workspace approver assignments yet. Contact an operator.' },
  'conflict.permission_not_active': { tone: 'info', message: 'This permission has already been settled or expired and is no longer active.' },
  'conflict.duplicate_slug': { tone: 'error', message: 'This identifier is already in use.' },
  'conflict.parent_archived': { tone: 'error', message: 'The parent item is archived and can no longer be changed.' },
  'conflict.record_archived': { tone: 'error', message: 'This item is archived and can no longer be changed.' },
  'conflict.system_managed': { tone: 'error', message: 'Platform-managed systems cannot be archived.' },
  'conflict.saved_view_name_taken': { tone: 'error', message: 'This saved view name is already in use.' },
  'conflict.permission_group_name_taken': { tone: 'error', message: 'This permission group name is already in use.' },
  'conflict.stale_write': {
    tone: 'warning',
    message: (detail) =>
      Number.isInteger(detail?.current_revision) && Number(detail?.current_revision) > 0
        ? 'The request has changed. Review the latest request and try again.'
        : 'Another user updated this record first. Load the latest version?',
  },
  'conflict.triage_already_committed': { tone: 'error', message: 'Triage is already complete and cannot be edited directly.' },
  'conflict.survey_not_open': { tone: 'error', message: 'This survey is not accepting responses right now.' },
  'conflict.survey_response_already_submitted': { tone: 'info', message: 'You have already submitted a response to this survey.' },
  'conflict.survey_results_unavailable': { tone: 'error', message: 'Results for this survey are not available yet.' },

  'not_found.record': { tone: 'error', message: 'The item does not exist or cannot be accessed.' },
  'internal.unexpected': { tone: 'error', message: GENERIC_ERROR_MESSAGE_EN },

  'voc.severity_not_user_settable': { tone: 'error', message: 'Severity can only be set during triage.' },
  'voc.reporter_status_via_public_update_only': { tone: 'error', message: 'Public status can only be changed through an owner update.' },

  'rich_content.disallowed_node': { tone: 'error', message: 'The content includes a disallowed element.' },
  'rich_content.disallowed_attr': { tone: 'error', message: 'The content includes a disallowed attribute.' },
  'rich_content.invalid_attr_value': { tone: 'error', message: 'An attribute value in the content is invalid.' },
  'rich_content.missing_required_attr': { tone: 'error', message: 'A required attribute is missing from the content.' },
  'rich_content.external_image_forbidden': { tone: 'error', message: 'External image links are not allowed.' },

  'attachment.too_large': { tone: 'error', message: 'The attachment exceeds the size limit.' },
  'attachment.unsupported_type': { tone: 'error', message: 'Unsupported file type.' },

  'storage.unavailable': { tone: 'error', message: 'File storage is unavailable. Try again shortly.' },
  'service.unavailable': { tone: 'error', message: 'The server could not complete the request in time. Try again shortly.' },

  'reporter_facing_status.invalid_transition': { tone: 'warning', message: 'This status transition is not allowed.' },
  'reporter_facing_status.gate_blocked': { tone: 'warning', message: 'The status cannot be changed due to a permission gate.' },
};

export const CATALOG: Partial<Record<ErrorCode, CatalogEntry>> = {
  // auth.*
  'auth.email_conflict': { tone: 'error', message: '계정 이메일이 이미 사용 중이어서 로그인할 수 없습니다. 관리자에게 문의해 주세요.' },
  'auth.session_invalid':  { tone: 'error', message: '세션이 유효하지 않습니다. 다시 로그인해 주세요.' },
  'auth.session_required': { tone: 'error', message: '로그인이 필요합니다.' },
  'auth.session_expired':  { tone: 'warning', message: '세션이 만료되었습니다. 다시 로그인해 주세요.' },
  'auth.token_invalid':    { tone: 'error', message: 'API 토큰이 유효하지 않습니다.' },
  'auth.workspace_mismatch': { tone: 'error', message: '접근 권한이 없습니다.' },

  // permission.*
  'permission.denied':         { tone: 'error', message: '권한이 없습니다.' },
  'permission.session_required': { tone: 'error', message: '이 동작은 로그인 세션으로만 할 수 있습니다.' },
  'permission.cross_site_request': { tone: 'error', message: '다른 사이트에서 보낸 요청은 처리하지 않습니다. 앱 화면에서 다시 시도해 주세요.' },
  'permission.scope_required': { tone: 'error', message: '해당 시스템에 대한 권한이 없습니다.' },

  // rate_limited.*
  'rate_limited.actor': {
    tone: 'warning',
    message: (detail) => {
      if (detail?.budget_period) return previewRateLimitedMessage('actor', detail);
      const wait = formatRetryAfter(detail);
      return rateLimitedMessage(wait);
    },
  },
  'rate_limited.workspace': {
    tone: 'warning',
    message: (detail) => previewRateLimitedMessage('workspace', detail),
  },
  'rate_limited.ip': {
    tone: 'warning',
    message: (detail) => ipRateLimitedMessage(formatRetryAfter(detail)),
  },

  // validation.*
  'validation.failed':                    { tone: 'error', message: '입력값이 올바르지 않습니다.' },
  'validation.malformed_request':         { tone: 'error', message: '요청 형식이 잘못되었습니다.' },
  'validation.unknown_capability':        { tone: 'error', message: '알 수 없는 권한입니다.' },
  'validation.malformed_idempotency_key': { tone: 'error', message: 'Idempotency-Key가 잘못된 형식입니다. 새로고침 후 다시 시도해 주세요.' },
  'validation.sensitive_reason_required': { tone: 'error', message: '민감한 작업입니다. 사유를 입력해 주세요.' },
  'validation.immutable_field':           { tone: 'error', message: '이 필드는 변경할 수 없습니다.' },
  'validation.unexpected_field':          { tone: 'error', message: '허용되지 않는 필드가 포함되어 있습니다.' },

  // conflict.*
  'conflict.idempotency_key_reuse':        { tone: 'error', message: '같은 요청 키로 다른 작업을 시도했습니다. 새로고침 후 다시 시도해 주세요.' },
  'conflict.capability_already_granted':   { tone: 'info',  message: '이미 권한이 부여되어 있습니다.' },
  'conflict.capability_already_denied':    { tone: 'info',  message: '이미 권한이 거부되어 있습니다.' },
  'conflict.permission_request_duplicate': { tone: 'info',  message: '동일한 권한 요청이 이미 진행 중입니다.' },
  'conflict.space_grants_disabled':        { tone: 'error', message: '이 서버는 업무 시스템 승인자 지정을 아직 켜지 않았습니다. 운영 담당자에게 문의해 주세요.' },
  'conflict.permission_not_active':        { tone: 'info',  message: '이미 처리되었거나 만료되어 더 이상 활성 상태가 아닙니다.' },
  'conflict.duplicate_slug':               { tone: 'error', message: '이미 사용 중인 식별자입니다.' },
  'conflict.parent_archived':              { tone: 'error', message: '상위 항목이 보관되어 더 이상 변경할 수 없습니다.' },
  'conflict.record_archived':              { tone: 'error', message: '이 항목은 보관되어 더 이상 변경할 수 없습니다.' },
  'conflict.system_managed':               { tone: 'error', message: '플랫폼이 자동으로 관리하는 시스템은 보관할 수 없습니다.' },
  'conflict.saved_view_name_taken':        { tone: 'error', message: '이미 사용 중인 저장된 보기 이름입니다.' },
  'conflict.permission_group_name_taken':  { tone: 'error', message: '이미 사용 중인 권한 그룹 이름입니다.' },
  'conflict.stale_write': {
    tone: 'warning',
    message: (detail) =>
      Number.isInteger(detail?.current_revision) && Number(detail?.current_revision) > 0
        ? '요청 내용이 변경되었습니다. 최신 요청을 확인한 후 다시 시도해 주세요.'
        : '다른 사용자가 먼저 변경했습니다. 최신 내용을 불러올까요?',
  },
  'conflict.triage_already_committed':     { tone: 'error', message: '이미 분류가 완료되어 본인이 직접 수정할 수 없습니다.' },
  'conflict.survey_not_open':              { tone: 'error', message: '이 설문은 현재 응답을 받을 수 없습니다.' },
  'conflict.survey_response_already_submitted': { tone: 'info', message: '이 설문에는 이미 응답을 제출했습니다.' },
  'conflict.survey_results_unavailable':   { tone: 'error', message: '이 설문은 아직 결과를 볼 수 없습니다.' },

  // not_found.*
  'not_found.record': { tone: 'error', message: '존재하지 않거나 접근할 수 없는 항목입니다.' },

  // internal.*
  'internal.unexpected': { tone: 'error', message: GENERIC_ERROR_MESSAGE },

  // voc.*
  'voc.severity_not_user_settable':             { tone: 'error', message: '심각도는 분류 단계에서만 설정할 수 있습니다.' },
  'voc.reporter_status_via_public_update_only': { tone: 'error', message: '공개 상태는 담당자 답변을 통해서만 변경됩니다.' },

  // rich_content.*
  'rich_content.disallowed_node':          { tone: 'error', message: '허용되지 않는 콘텐츠 요소가 포함되어 있습니다.' },
  'rich_content.disallowed_attr':          { tone: 'error', message: '허용되지 않는 콘텐츠 속성이 포함되어 있습니다.' },
  'rich_content.invalid_attr_value':       { tone: 'error', message: '콘텐츠 속성 값이 올바르지 않습니다.' },
  'rich_content.missing_required_attr':    { tone: 'error', message: '필수 콘텐츠 속성이 누락되었습니다.' },
  'rich_content.external_image_forbidden': { tone: 'error', message: '외부 이미지 링크는 허용되지 않습니다.' },

  // attachment.* (PLAN-22 C5 — pending_storage_slice row retired; BE may still emit it
  // transiently while C4 lands and it falls back to the generic envelope copy by design).
  'attachment.too_large':        { tone: 'error', message: '첨부 파일 크기가 허용 한도를 초과했습니다.' },
  'attachment.unsupported_type': { tone: 'error', message: '허용되지 않는 파일 형식입니다.' },

  // storage.*
  'storage.unavailable': { tone: 'error', message: '파일 저장소에 접근할 수 없습니다. 잠시 후 다시 시도해 주세요.' },

  // service.* (#1266 b3 — DB time budget ran out; retryable)
  'service.unavailable': { tone: 'error', message: '서버가 요청을 제때 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.' },

  // reporter_facing_status.*
  'reporter_facing_status.invalid_transition': { tone: 'warning', message: '허용되지 않는 상태 전환입니다.' },
  'reporter_facing_status.gate_blocked':       { tone: 'warning', message: '권한 게이트로 상태를 변경할 수 없습니다.' },
};

const GENERIC_ERROR_MESSAGES = {
  ko: GENERIC_ERROR_MESSAGE,
  en: GENERIC_ERROR_MESSAGE_EN,
} as const;
const RETRY_LABELS = {
  ko: '최신 내용 불러오기',
  en: 'Load latest',
} as const;
const CATALOGS = {
  ko: CATALOG,
  en: CATALOG_EN,
} as const;

export function errorMapper(
  envelope: ApiErrorEnvelope | null | undefined,
  opts?: { onRetry?: () => void; lang?: 'ko' | 'en' },
): MappedError {
  const lang = opts?.lang ?? 'ko';
  const fallbackMessage = GENERIC_ERROR_MESSAGES[lang];
  if (!envelope || typeof envelope.code !== 'string') {
    return { tone: 'error', message: fallbackMessage };
  }

  const entry = CATALOGS[lang][envelope.code];
  let message: string;
  let tone: Tone;
  let action: MappedError['action'];

  if (entry) {
    message = typeof entry.message === 'function' ? entry.message(envelope.detail) : entry.message;
    tone = entry.tone;
  } else {
    message = fallbackMessage;
    tone = 'error';
  }

  if (envelope.code === 'conflict.stale_write' && opts?.onRetry) {
    action = { label: RETRY_LABELS[lang], run: opts.onRetry };
  }

  return { tone, message, action };
}

export function mapUnknownError(
  error: unknown,
  opts?: { onRetry?: () => void; lang?: 'ko' | 'en' },
): MappedError {
  if (error instanceof ApiError) return errorMapper(error.envelope, opts);
  if (error instanceof UnauthenticatedError) {
    return errorMapper({ code: 'auth.session_required', message: '' }, opts);
  }
  return errorMapper(undefined, opts);
}

/**
 * For a failure shown while the host session is still open. A 401 then says nothing about signing in: the host is
 * checking the session itself (#4342), so the reader is asked to try again, not to sign in.
 */
export function mapHostedError(error: unknown, opts?: { lang?: 'ko' | 'en' }): MappedError {
  if (error instanceof ApiError && error.status === 401) return errorMapper(undefined, opts);
  return mapUnknownError(error, opts);
}

// 501 tombstone for a server-internal unimplemented endpoint; no user copy by design.
export const RETIRED_OR_SERVER_ONLY_CODES: ReadonlySet<ErrorCode> = new Set([
  'not_implemented.todo',
]);
