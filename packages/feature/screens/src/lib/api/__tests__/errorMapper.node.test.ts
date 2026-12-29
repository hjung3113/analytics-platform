import { ERROR_CODES, type ErrorCode } from '@ap/feature-shared';
import { describe, expect, it } from 'vitest';
import { UnauthenticatedError } from '../auth';
import {
  CATALOG,
  GENERIC_ERROR_MESSAGE,
  RETIRED_OR_SERVER_ONLY_CODES,
  errorMapper,
  mapUnknownError,
} from '../errorMapper';
import { ApiError } from '../types';

const VALID_TONES = new Set(['error', 'warning', 'info']);

const SLICE_3_OWNER_PREFIXES: ReadonlyArray<string> = [
  'voc.',
  'rich_content.',
  'attachment.',
  'reporter_facing_status.',
];
const SLICE_3_OWNER_CODES_EXACT: ReadonlyArray<ErrorCode> = [
  'conflict.stale_write',
  'conflict.triage_already_committed',
  'conflict.idempotency_key_reuse',
  'storage.unavailable',
];

// PLAN-22 C7b: `attachment.unsupported_pending_storage_slice` retired from
// ERROR_CODES entirely (no longer parseable). The RETIRING_CODES list is
// now empty — no FE-mapping-suppression special-case is needed.
const RETIRING_CODES: ReadonlyArray<ErrorCode> = [];

function findUnclassifiedCodes(codes: readonly ErrorCode[]): ErrorCode[] {
  return codes.filter(
    (code) => !(code in CATALOG) && !RETIRED_OR_SERVER_ONLY_CODES.has(code),
  );
}

function isSlice3OwnerCode(code: ErrorCode): boolean {
  if (RETIRING_CODES.includes(code)) return false;
  return (
    SLICE_3_OWNER_PREFIXES.some((p) => code.startsWith(p)) ||
    SLICE_3_OWNER_CODES_EXACT.includes(code)
  );
}

describe('errorMapper — ERROR_CODES coverage', () => {
  it.each([
    ['rate_limited.actor', 'day', '오늘 유사 VOC 조회 한도를 사용했습니다'],
    ['rate_limited.workspace', 'day', '플랫폼 전체의 유사 VOC 조회 한도를 사용했습니다'],
    ['rate_limited.actor', 'minute', '요청이 너무 많습니다. 30초 후 다시 시도해 주세요.'],
    ['rate_limited.workspace', 'minute', '플랫폼 전체의 유사 VOC 조회 요청이 너무 많습니다. 30초 후 다시 시도해 주세요.'],
    ['rate_limited.actor', undefined, '요청이 너무 많습니다. 30초 후 다시 시도해 주세요.'],
  ] as const)('maps %s %s budgets', (code, period, message) => {
    expect(errorMapper({ code: code as ErrorCode, message: '', detail: {
      ...(period ? { budget_period: period } : {}), retry_after_seconds: 30,
    } }).message).toBe(message);
  });

  it('AC-2 classifies every shared code in the catalog or explicit server-only exclusions', () => {
    expect(findUnclassifiedCodes(ERROR_CODES)).toEqual([]);
  });

  it('AC-2 detects a newly introduced shared code with no classification', () => {
    const unclassified = findUnclassifiedCodes([
      ...ERROR_CODES,
      'test.new_shared_code' as ErrorCode,
    ]);

    expect(unclassified).toEqual(['test.new_shared_code']);
  });

  it('every mapped ERROR_CODES code maps to a non-empty Korean message', () => {
    for (const code of ERROR_CODES) {
      if (RETIRED_OR_SERVER_ONLY_CODES.has(code)) continue;
      const mapped = errorMapper({ code, message: '' });
      expect(mapped.message, `code ${code}`).toBeTruthy();
      expect(mapped.message.length, `code ${code}`).toBeGreaterThan(0);
    }
  });

  it('every code has tone in {error, warning, info}', () => {
    for (const code of ERROR_CODES) {
      if (RETIRED_OR_SERVER_ONLY_CODES.has(code)) continue;
      const mapped = errorMapper({ code, message: '' });
      expect(VALID_TONES.has(mapped.tone), `code ${code} tone=${mapped.tone}`).toBe(true);
    }
  });

  it('Slice 3 owner codes have non-fallback Korean copy', () => {
    for (const code of ERROR_CODES) {
      if (!isSlice3OwnerCode(code)) continue;
      const mapped = errorMapper({ code, message: '' });
      expect(
        mapped.message,
        `Slice 3 owner code ${code} must not fall back to generic`,
      ).not.toBe(GENERIC_ERROR_MESSAGE);
    }
  });

  it.each([
    ['conflict.capability_already_denied', 'info'],
    ['conflict.saved_view_name_taken', 'error'],
    ['conflict.survey_not_open', 'error'],
    ['conflict.survey_response_already_submitted', 'info'],
    ['conflict.survey_results_unavailable', 'error'],
    ['service.unavailable', 'error'],
  ] as const)('AC-1 maps %s to non-generic %s copy', (code, tone) => {
    const mapped = errorMapper({ code, message: '' });

    expect(mapped).toMatchObject({ tone });
    expect(mapped.message).not.toBe(GENERIC_ERROR_MESSAGE);
  });

  it('AC-1 explicitly excludes the server-only not_implemented tombstone', () => {
    expect(RETIRED_OR_SERVER_ONLY_CODES.has('not_implemented.todo')).toBe(true);
  });

  it('conflict.stale_write maps to warning + retry action when onRetry provided', () => {
    let called = false;
    const mapped = errorMapper(
      { code: 'conflict.stale_write', message: '' },
      { onRetry: () => { called = true; } },
    );
    expect(mapped.tone).toBe('warning');
    expect(mapped.action).toBeDefined();
    expect(mapped.action?.label).toBeTruthy();
    mapped.action?.run();
    expect(called).toBe(true);
  });

  it('rate_limited.actor renders retry_after_seconds inline (<60s → 초)', () => {
    const mapped = errorMapper({
      code: 'rate_limited.actor',
      message: 'rate limit exceeded',
      detail: { retry_after_seconds: 30 },
    });
    expect(mapped.tone).toBe('warning');
    expect(mapped.message).toContain('30초');
  });

  it('rate_limited.ip renders retry_after_seconds inline (≥60s → 분, ceil)', () => {
    const mapped = errorMapper({
      code: 'rate_limited.ip',
      message: 'rate limit exceeded',
      detail: { retry_after_seconds: 75 },
    });
    expect(mapped.message).toContain('2분');
  });

  it('rate_limited.actor falls back to generic wait copy without detail', () => {
    const mapped = errorMapper({ code: 'rate_limited.actor', message: '' });
    expect(mapped.message).toBe('요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.');
  });

  it('storage.unavailable maps to error tone with Korean copy', () => {
    const mapped = errorMapper({ code: 'storage.unavailable', message: '' });
    expect(mapped.tone).toBe('error');
    expect(mapped.message).not.toBe(GENERIC_ERROR_MESSAGE);
    expect(mapped.message.length).toBeGreaterThan(0);
  });

  it('attachment.too_large maps to non-generic Korean copy', () => {
    const mapped = errorMapper({ code: 'attachment.too_large', message: '' });
    expect(mapped.message).not.toBe(GENERIC_ERROR_MESSAGE);
  });

  it('attachment.unsupported_type maps to non-generic Korean copy', () => {
    const mapped = errorMapper({ code: 'attachment.unsupported_type', message: '' });
    expect(mapped.message).not.toBe(GENERIC_ERROR_MESSAGE);
  });

  it('AC-3 unknown external code falls back to generic error', () => {
    const mapped = errorMapper({ code: 'made.up.code' as ErrorCode, message: '' });
    expect(mapped.message).toBe(GENERIC_ERROR_MESSAGE);
    expect(mapped.tone).toBe('error');
  });
});

describe('errorMapper — unknown and missing errors', () => {
  it.each([
    ['undefined envelope', undefined],
    ['null envelope', null],
    ['envelope without code', {} as never],
  ] as const)('%s maps to the generic error', (_label, envelope) => {
    const mapped = errorMapper(envelope);

    expect(mapped).toEqual({ tone: 'error', message: GENERIC_ERROR_MESSAGE });
  });

  it.each([
    {
      label: 'ApiError',
      error: new ApiError(403, { code: 'permission.denied', message: 'Forbidden' }),
      expected: CATALOG['permission.denied']?.message,
    },
    {
      label: 'UnauthenticatedError',
      error: new UnauthenticatedError(),
      expected: CATALOG['auth.session_required']?.message,
    },
    { label: 'plain Error', error: new Error('failure'), expected: GENERIC_ERROR_MESSAGE },
    { label: 'string', error: 'failure', expected: GENERIC_ERROR_MESSAGE },
  ])('mapUnknownError maps $label', ({ error, expected }) => {
    const mapped = mapUnknownError(error);

    expect(mapped.tone).toBe('error');
    expect(mapped.message).toBe(expected);
    if (expected === GENERIC_ERROR_MESSAGE) expect(mapped).not.toHaveProperty('action');
  });
});

it('maps authorized permission request revision conflicts while preserving generic stale copy', () => {
  expect(
    errorMapper({ code: 'conflict.stale_write', message: '', detail: { current_revision: 2 } })
      .message,
  ).toBe('요청 내용이 변경되었습니다. 최신 요청을 확인한 후 다시 시도해 주세요.');
  expect(
    errorMapper({
      code: 'conflict.stale_write',
      message: '',
      detail: { current_updated_at: '2026-01-01T00:00:00Z' },
    }).message,
  ).toBe('다른 사용자가 먼저 변경했습니다. 최신 내용을 불러올까요?');
});

describe('errorMapper — English localization', () => {
  const HANGUL = /[\uAC00-\uD7A3\u3131-\u318E]/;

  it('maps every ERROR_CODES code in English without Hangul', () => {
    for (const code of ERROR_CODES) {
      if (RETIRED_OR_SERVER_ONLY_CODES.has(code)) continue;
      const mapped = errorMapper({ code, message: '' }, { lang: 'en' });
      expect(mapped.message, `code ${code}`).toBeTruthy();
      expect(HANGUL.test(mapped.message), `code ${code}: ${mapped.message}`).toBe(false);
    }
  });

  it('maps rate limits, stale write retry action, and unknown errors in English without Hangul', () => {
    const rate = errorMapper(
      { code: 'rate_limited.actor', message: '', detail: { retry_after_seconds: 75 } },
      { lang: 'en' },
    );
    expect(rate.message).toContain('2 minutes');
    expect(HANGUL.test(rate.message)).toBe(false);

    const stale = errorMapper(
      { code: 'conflict.stale_write', message: '', detail: { current_revision: 2 } },
      { lang: 'en', onRetry: () => {} },
    );
    expect(HANGUL.test(stale.message)).toBe(false);
    expect(stale.action?.label).toBeTruthy();
    expect(HANGUL.test(stale.action?.label ?? '')).toBe(false);

    const unknown = mapUnknownError(new Error('boom'), { lang: 'en' });
    expect(HANGUL.test(unknown.message)).toBe(false);
  });

  it('maps conflict.idempotency_key_reuse in English to check whether it was applied first', () => {
    const mapped = errorMapper(
      { code: 'conflict.idempotency_key_reuse', message: '' },
      { lang: 'en' },
    );
    expect(mapped).toMatchObject({
      tone: 'error',
      message: 'This may already have been processed. Check whether it was applied first.',
    });
  });
});
