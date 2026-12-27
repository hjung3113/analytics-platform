import { isIsoInstant, isRecord, readQueryRecovery, type ActionOutcome, type ActionResponse, type ApiResponse, type FieldError, type Outcome, type PublishedMetric, type Session, type UploadedFile } from '@ap/contracts';
import { arrayOf, shape, type Answer } from './answers.js';

const OUTCOMES: readonly string[] = ['ok', 'empty', 'error', 'forbidden', 'too_large', 'timeout'];
const ACTION_OUTCOMES: readonly string[] = ['ok', 'invalid', 'conflict', 'forbidden', 'not_found', 'error', 'unknown'];

const ASSESSMENT_KINDS: readonly string[] = ['collection', 'processing_delay', 'coverage', 'time_domain', 'respondent_history'];
const ASSESSMENT_STATES: readonly string[] = ['confirmed', 'clear', 'unknown'];
const ASSESSMENT_REASONS: readonly string[] = ['source_unavailable', 'check_failed'];
const WALL_CLOCK = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/;
const CONTROL = /[\u0000-\u001f\u007f]/;

const isString = (value: unknown): value is string => typeof value === 'string';
const isNonEmpty = (value: unknown): value is string => typeof value === 'string' && value !== '';
const isOptional = (value: unknown, check: (v: unknown) => boolean): boolean => value === undefined || check(value);

/** A server `message` is shown as-is only when it is short and free of URLs and control characters (contract §2.1). */
export function safeMessage(message: string): string {
  return message.length <= 200 && !CONTROL.test(message) && !message.includes('://') ? message : 'server_message_redacted';
}

const withMessage = (message: unknown): { message?: string } => (isString(message) ? { message: safeMessage(message) } : {});

function isAssessment(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return (
    isString(value['kind']) && ASSESSMENT_KINDS.includes(value['kind']) &&
    isString(value['state']) && ASSESSMENT_STATES.includes(value['state']) &&
    isOptional(value['statusSource'], isString) &&
    isOptional(value['observedAt'], isIsoInstant) &&
    isOptional(value['reason'], (v) => isString(v) && ASSESSMENT_REASONS.includes(v)) &&
    isOptional(value['explainsEmpty'], (v) => typeof v === 'boolean') &&
    isOptional(value['detail'], isString)
  );
}

function isTrust(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return (
    // Real instants with an offset (contract-schemas `instant`); an offset-less value would be read as the viewer's wall-clock.
    isIsoInstant(value['updatedAt']) &&
    (value['dataThrough'] === null || isIsoInstant(value['dataThrough'])) &&
    (value['coverage'] === null || typeof value['coverage'] === 'number') &&
    isOptional(value['metricVersion'], isString) &&
    typeof value['provisional'] === 'boolean' &&
    isString(value['source'])
  );
}

const fieldErrorRows = arrayOf<FieldError>(shape<FieldError>({ path: arrayOf(isString), code: isString }));

/** Structure check (06 §19): every `ApiResponse` field is required, unknown keys are dropped, nothing is synthesized. */
export function toEnvelope(value: unknown): ApiResponse<unknown> | null {
  if (!isRecord(value)) return null;
  const { outcome, data, assessments, correlationId, trust, message } = value;
  if (!isString(outcome) || !OUTCOMES.includes(outcome)) return null;
  if (!('data' in value)) return null;
  if (!Array.isArray(assessments) || !assessments.every(isAssessment)) return null;
  if (trust !== null && !isTrust(trust)) return null;
  if (!isNonEmpty(correlationId)) return null;
  const recovery = readQueryRecovery(value.recovery);
  // Inspect the wire fields before normalization can discard malformed lists.
  const wireRecovery = value.recovery;
  const equipment = isRecord(wireRecovery)
    && (Object.hasOwn(wireRecovery, 'affectedEquipmentIds') || Object.hasOwn(wireRecovery, 'authorizedEquipmentIds'));
  const detail = equipment && isString(message)
    ? /^\s*(time_domain_(?:unverified|mismatch))\s*(?::|$)/.exec(message)?.[1]
    : message;
  return {
    outcome: outcome as Outcome,
    data,
    assessments: assessments as ApiResponse<unknown>['assessments'],
    trust: trust as ApiResponse<unknown>['trust'],
    correlationId,
    ...withMessage(detail),
    ...(recovery ? { recovery } : {}),
  };
}

/** The write envelope with its declared keys only. `data` belongs to the action and is handed on as it came; a `message` that is not a string is left out. */
export function toActionResponse(value: unknown): ActionResponse<unknown> | null {
  if (!isRecord(value)) return null;
  const { outcome, data, version, fieldErrors, replayed, correlationId, message } = value;
  if (!isString(outcome) || !ACTION_OUTCOMES.includes(outcome)) return null;
  if (!('data' in value)) return null;
  if (version !== null && !isString(version)) return null;
  if (!fieldErrorRows(fieldErrors)) return null;
  if (typeof replayed !== 'boolean') return null;
  if (!isNonEmpty(correlationId)) return null;
  return {
    outcome: outcome as ActionOutcome,
    data,
    version,
    fieldErrors: fieldErrorRows.pick(fieldErrors),
    replayed,
    correlationId,
    ...withMessage(message),
  };
}

/** An upload's `data` is the platform's own, so its whole answer is checked: a stored file on `ok`, a file or `null` otherwise, and a `message` that is a string when present. */
export function toUploadResponse(response: ActionResponse<unknown>, wire: unknown, file: Answer<UploadedFile>): ActionResponse<UploadedFile> | null {
  if (!isRecord(wire) || !isOptional(wire['message'], isString)) return null;
  const { data } = response;
  if (data === null) return response.outcome === 'ok' ? null : { ...response, data };
  return file(data) ? { ...response, data: file.pick(data) } : null;
}

export type BootstrapPayload = {
  session: Session;
  publishedMetrics: readonly PublishedMetric[];
  /** `null` = the server has no anchor (ADR-0098); a missing key or a malformed string is still a rejected bootstrap. */
  defaultRangeTo: string | null;
  sessionVersion: string;
  csrfToken: string;
};

function isSession(value: unknown): value is Session {
  if (!isRecord(value)) return false;
  const { user, scopes, requestableScopes, grantablePermissions } = value;
  if (!isRecord(user) || !isNonEmpty(user['id']) || !isString(user['name'])) return false;
  const title = user['title'];
  if (!isRecord(title) || !isString(title['ko']) || !isString(title['en'])) return false;
  if (!Array.isArray(user['permissions']) || !user['permissions'].every(isString)) return false;
  return (
    isOptional(grantablePermissions, v => Array.isArray(v) && v.every(isString)) &&
    isOptional(requestableScopes, v => Array.isArray(v) && v.every(s =>
      isRecord(s) && isNonEmpty(s['id']) && isString(s['label']) && typeof s['totalRooms'] === 'number')) &&
    Array.isArray(scopes) &&
    scopes.every((s) => isRecord(s) && isNonEmpty(s['id']) && isString(s['label']) && typeof s['grantedRooms'] === 'number' && typeof s['totalRooms'] === 'number')
  );
}

const isPublishedMetric = (value: unknown): boolean =>
  isRecord(value) && isNonEmpty(value['metricId']) && (value['publishedVersion'] === null || isString(value['publishedVersion']));

export function toBootstrap(value: unknown): BootstrapPayload | null {
  if (!isRecord(value)) return null;
  const { session, publishedMetrics, defaultRangeTo, sessionVersion, csrfToken } = value;
  if (!isSession(session)) return null;
  if (!Array.isArray(publishedMetrics) || !publishedMetrics.every(isPublishedMetric)) return null;
  if (defaultRangeTo !== null && (!isString(defaultRangeTo) || !WALL_CLOCK.test(defaultRangeTo))) return null;
  if (!isNonEmpty(sessionVersion) || !isNonEmpty(csrfToken)) return null;
  return {
    session,
    publishedMetrics: publishedMetrics as PublishedMetric[],
    defaultRangeTo,
    sessionVersion,
    csrfToken,
  };
}

export function toSessionVersion(value: unknown): string | null {
  return isRecord(value) && typeof value['sessionVersion'] === 'string' ? value['sessionVersion'] : null;
}
