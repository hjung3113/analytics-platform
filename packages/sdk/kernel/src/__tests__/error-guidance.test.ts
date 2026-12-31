import { describe, expect, it } from 'vitest';
import { errorGuidance, userFacingEntries } from '../i18n';

const BANNED = /Candidate|Deferred|\bOpen\b|\[from, to\)|초 정렬/;
/** Named exceptions. Empty: no user-facing dictionary entry may match the banned pattern. */
const ALLOWED_KEYS: readonly string[] = [];

describe('contract error copy (#304)', () => {
  it.each([
    ['time_domain_unverified: PHOTO0103, PHOTO0105', 'time_domain_unverified', 'timeDomainUnverifiedCause', 'timeDomainUnverifiedAction', false],
    ['time_domain_mismatch: TD-A, TD-B', 'time_domain_mismatch', 'timeDomainMismatchCause', 'timeDomainMismatchAction', false],
    ['customGroup blocked: gone-9 (not-found)', 'customGroup blocked', 'customGroupBlockedCause', 'customGroupBlockedAction', true],
    ['customGroup blocked: g1, g2 (endpoint cannot receive custom-group members; Selection must apply)', 'customGroup blocked', 'customGroupBlockedCause', 'customGroupBlockedAction', true],
    ['customGroup blocked: g1 (Scope MEM is loading)', 'customGroup blocked', 'customGroupBlockedCause', 'customGroupBlockedAction', true],
    ['customGroup expansion blocked: equipment facts could not load (offline)', 'customGroup expansion blocked', 'customGroupExpansionCause', 'customGroupExpansionAction', false],
    ['customGroup expansion blocked: saved groups could not load (offline)', 'customGroup expansion blocked', 'customGroupExpansionCause', 'customGroupExpansionAction', false],
  ] as const)('maps %s to cause and action', (message, code, cause, action, blocked) => {
    expect(errorGuidance(message)).toMatchObject({ code, cause, action, blocked });
  });

  it.each([
    'time_domain_future: x',
    'Upstream mart query failed',
    undefined,
  ])('maps unknown code %s without retryable ground to the non-retry general error', message => {
    expect(errorGuidance(message)).toEqual({ code: null, cause: 'stateErrorCause', action: 'stateErrorReportAction', label: 'sharedOutcomeError', blocked: false });
    const action = userFacingEntries().find(entry => entry.key === 'stateErrorReportAction');
    expect(action?.ko).toBe('관리자에게 아래 추적 번호를 전달하세요.');
    expect(action?.en).toBe('Share the Trace ID below with your system administrator.');
  });

  it.each([undefined, 'Upstream mart query failed'])('asks to retry a general error only when recovery confirms retryable: true (%s)', message => {
    expect(errorGuidance(message, { retryable: true })).toEqual({ code: null, cause: 'stateErrorCause', action: 'stateErrorAction', label: 'sharedOutcomeError', blocked: false });
    expect(errorGuidance(message, {})).toEqual({ code: null, cause: 'stateErrorCause', action: 'stateErrorReportAction', label: 'sharedOutcomeError', blocked: false });
    expect(errorGuidance(message, { retryable: true, maxHours: 8 })).toEqual({ code: null, cause: 'stateErrorCause', action: 'stateErrorReportAction', label: 'sharedOutcomeError', blocked: false });
  });

  it.each([undefined, 'Upstream mart query failed'])('does not ask to retry a general error whose recovery says retrying will not help (%s, #4702)', message => {
    expect(errorGuidance(message, { retryable: false })).toEqual({ code: null, cause: 'stateErrorCause', action: 'stateErrorFinalAction', label: 'sharedOutcomeError', blocked: false });
    const action = userFacingEntries().find(entry => entry.key === 'stateErrorFinalAction');
    expect(action?.ko).toBe('다시 시도해도 결과가 같습니다. 관리자에게 아래 추적 번호를 전달하세요.');
    expect(action?.en).toBe('Retrying will not help. Share the Trace ID below with your system administrator.');
  });

  it.each([
    ['Upstream mart query failed', {}],
    ['contract_violation: x', { retryable: false }],
    ['time_domain_mismatch: TD-A, TD-B', { retryable: false }],
    ['customGroup blocked: g1 (not-found)', { retryable: false }],
    ['customGroup expansion blocked: x', { retryable: false }],
  ])('keeps the sentences of %s with recovery %j', (message, recovery) => {
    expect(errorGuidance(message, recovery)).toEqual(errorGuidance(message));
  });

  it.each([
    ['time_domain_unverified', 'sharedOutcomeCannotAggregate'],
    ['time_domain_mismatch', 'sharedOutcomeCannotAggregate'],
    ['customGroup blocked', 'sharedOutcomeBlocked'],
    ['customGroup expansion blocked', 'sharedOutcomeError'],
    ['contract_violation', 'sharedOutcomeError'],
    [undefined, 'sharedOutcomeError'],
    ['toString', 'sharedOutcomeError'],
  ] as const)('maps guidance code %s to compact outcome label %s', (code, label) => {
    expect(errorGuidance(code === undefined ? undefined : `${code}: detail`).label).toBe(label);
  });

  it('keeps contract vocabulary out of the user-facing dictionary', () => {
    const hits = userFacingEntries().filter(entry => (BANNED.test(entry.ko) || BANNED.test(entry.en)) && !ALLOWED_KEYS.includes(entry.key));
    expect(hits.map(entry => entry.key)).toEqual([]);
  });

  it('names no single input for a custom-group expansion failure: the saved-group list and the equipment facts both feed it (#2390)', () => {
    const cause = userFacingEntries().find(entry => entry.key === errorGuidance('customGroup expansion blocked: saved groups could not load (offline)').cause);
    expect(cause?.ko).not.toContain('설비 기본 정보');
    expect(cause?.en.toLowerCase()).not.toContain('equipment facts');
  });

  it('states the unverified time-domain cause in Korean and English', () => {
    const cause = userFacingEntries().find(entry => entry.key === 'timeDomainUnverifiedCause');
    const action = userFacingEntries().find(entry => entry.key === 'timeDomainUnverifiedAction');
    expect(cause?.ko).toContain('함께 집계할 수 없습니다');
    expect(cause?.en.toLowerCase()).toContain('cannot');
    expect(action?.ko).toContain('설비를 좁히거나 기간을 줄이세요');
    expect(action?.en.toLowerCase()).toContain('narrow');
  });

  it('names the recipient of the trace number (추적 번호, #1940) for the general error action, ko and en (UX-304-02)', () => {
    const action = userFacingEntries().find(entry => entry.key === 'stateErrorAction');
    expect(action?.ko).toContain('다시 시도하세요');
    expect(action?.ko).toContain('관리자에게');
    expect(action?.ko).toContain('추적 번호');
    expect(action?.en).toContain('system administrator');
    expect(action?.en).toContain('Trace ID');
  });

  it.each([
    'contract_violation: assessments [] ≠ declared [collection]',
    'invalid_response',
    'invalid_envelope',
  ])('gives the unverified-reply cause to %s and keeps it the general error (#3640 U04)', message => {
    expect(errorGuidance(message)).toEqual({ code: null, cause: 'contractViolationCause', action: 'contractViolationAction', label: 'sharedOutcomeError', blocked: false });
  });

  it('says a stale-declarations answer is a version difference: reload, then the administrator (#4459)', () => {
    const entry = (key: string) => userFacingEntries().find(item => item.key === key);
    const guide = errorGuidance(`declarations_stale: web sha256:${'a'.repeat(64)}, server sha256:${'b'.repeat(64)}`);
    expect(guide).toEqual({ code: null, cause: 'declarationsStaleCause', action: 'declarationsStaleAction', label: 'sharedOutcomeError', blocked: false });
    expect(entry(guide.cause)).toMatchObject({ ko: '화면과 서버의 버전이 다릅니다.', en: 'This page and the server are different versions.' });
    for (const word of ['새로고침', '관리자에게', '추적 번호']) expect(entry(guide.action)?.ko).toContain(word);
    for (const word of ['Reload', 'system administrator', 'Trace ID']) expect(entry(guide.action)?.en).toContain(word);
  });

  it('says a malformed response could not be read, not that the server sent nothing, and names the next step (#3640 U04)', () => {
    const entry = (key: string) => userFacingEntries().find(item => item.key === key);
    const guide = errorGuidance('contract_violation: assessments [] ≠ declared [collection]');
    // Still the general error: a grouped banner keeps its shared summary, only the sentences change.
    expect(guide).toEqual({ code: null, cause: 'contractViolationCause', action: 'contractViolationAction', label: 'sharedOutcomeError', blocked: false });
    expect(entry(guide.cause)?.ko).toContain('형식');
    expect(entry(guide.cause)?.ko).not.toContain('보내지 못했습니다');
    expect(entry(guide.action)?.ko).toContain('조회 조건');
    expect(entry(guide.action)?.ko).toContain('추적 번호');
    expect(entry(guide.action)?.en).toContain('Trace ID');
    // A grouped banner has no trace number below it: the action names no place (review C2).
    expect(entry(guide.action)?.ko).not.toContain('아래');
    expect(entry(guide.action)?.en).not.toContain('below');
  });
});
