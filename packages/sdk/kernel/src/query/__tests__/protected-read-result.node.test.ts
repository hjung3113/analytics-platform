import { describe, expect, it } from 'vitest';
import type { ApiResponse } from '@ap/contracts';
import { classifyProtectedRead } from '../protected-read-result';

const answer: ApiResponse<number> = { outcome: 'ok', data: 1, assessments: [], trust: null, correlationId: 'ok' };

// The activation engine under `useProtectedRead` also drops the answer of a closed gate, so only this test isolates the mask.
describe('protected read classifier', () => {
  it('shows nothing of a received answer behind a closed gate, whatever the answer was', () => {
    for (const response of [answer, { ...answer, outcome: 'forbidden', data: null }, { ...answer, outcome: 'error', data: null }] as const) {
      expect(classifyProtectedRead({ status: 'done', response }, true).status).not.toBe('loading');
      expect(classifyProtectedRead({ status: 'done', response }, false)).toEqual({ status: 'loading' });
    }
  });
});
