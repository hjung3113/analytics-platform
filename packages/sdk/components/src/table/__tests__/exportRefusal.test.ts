import { describe, expect, it } from 'vitest';
import type { ApiResponse } from '@ap/contracts';
import { EXPORT_REFUSAL, exportRefusal } from '../tableMessages';

/** The export and copy toast after a refused read (#4702): a reply that says asking again will not help is not answered with «try again». */
const reply = (patch: Partial<ApiResponse<unknown>>) => ({ outcome: 'error', data: null, assessments: [], trust: null, correlationId: 'c-1', ...patch }) as ApiResponse<unknown>;

describe('exportRefusal', () => {
  it.each(['error', 'timeout'] as const)('sends a final %s to the administrator', outcome => {
    const response = reply({ outcome, recovery: { retryable: false } });
    const ko = exportRefusal(outcome, response, 'ko'), en = exportRefusal(outcome, response, 'en');
    expect(ko.text).toContain('다시 시도해도 결과가 같습니다. 관리자에게 문의하세요.');
    expect(en.text).toContain('Retrying will not help. Contact the administrator.');
    expect(en.text).not.toMatch(/try again/i);
  });

  it.each([undefined, {}, { retryable: true }])('keeps the wording for recovery %o', recovery => {
    for (const outcome of ['error', 'timeout'] as const) for (const lang of ['ko', 'en'] as const) {
      expect(exportRefusal(outcome, reply({ outcome, ...(recovery && { recovery }) }), lang).text).toBe(EXPORT_REFUSAL[outcome][lang]);
    }
  });

  it('keeps the trace of a final error', () => {
    expect(exportRefusal('error', reply({ message: 'boom', recovery: { retryable: false } }), 'ko').detail).toBe('boom (correlationId: c-1)');
  });
});
