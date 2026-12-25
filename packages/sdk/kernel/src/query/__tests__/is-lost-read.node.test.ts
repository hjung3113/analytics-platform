import { expect, it } from 'vitest';
import { OUTCOMES, isLostRead, type Outcome } from '@ap/contracts';

const LOST: Record<Outcome, { absent: boolean; retryable: boolean; notRetryable: boolean }> = {
  ok: { absent: false, retryable: false, notRetryable: false },
  empty: { absent: false, retryable: false, notRetryable: false },
  error: { absent: false, retryable: false, notRetryable: true },
  timeout: { absent: false, retryable: false, notRetryable: true },
  forbidden: { absent: true, retryable: true, notRetryable: true },
  too_large: { absent: true, retryable: true, notRetryable: true },
};

it.each(OUTCOMES)('isLostRead(%s) follows the outcome and an explicit retryable: false (#4702)', outcome => {
  const lost = LOST[outcome];
  expect(isLostRead({ outcome })).toBe(lost.absent);
  expect(isLostRead({ outcome, recovery: {} })).toBe(lost.absent);
  expect(isLostRead({ outcome, recovery: { retryable: true } })).toBe(lost.retryable);
  expect(isLostRead({ outcome, recovery: { retryable: false } })).toBe(lost.notRetryable);
});

it('does not call a read without an answer lost', () => {
  expect(isLostRead(null)).toBe(false);
});
