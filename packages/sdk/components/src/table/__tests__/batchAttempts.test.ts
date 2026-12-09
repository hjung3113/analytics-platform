import { describe, expect, it, vi } from 'vitest';
import {
  applyOutcome, planRun, settledAttempts, waitingRows, type BatchAttempt,
} from '../batchAttempts';

const confirm = { kind: 'confirm', run: vi.fn() } as const;
const active = { kind: 'active', run: vi.fn() } as const;
const original = { rowId: 'row', label: 'Grant', reason: 'original reason' };
const unknown = { ...original, state: 'sent-unknown', message: 'Response lost', retry: confirm } as const;
const failed = { ...original, state: 'settled-failed', message: 'Rejected', retry: active } as const;
const waiting = { ...original, state: 'waiting' } as const;
const succeeded = { ...original, state: 'settled-ok' } as const;
const dropped = { ...original, state: 'dropped-before-send' } as const;
const selection = new Map([['row', 'Grant']]);

function records(...attempts: BatchAttempt[]) {
  return new Map(attempts.map(attempt => [attempt.rowId, attempt]));
}

describe('planRun', () => {
  it.each([
    { state: 'new', previous: undefined },
    { state: 'waiting', previous: waiting },
    { state: 'settled-ok', previous: succeeded },
    { state: 'settled-failed', previous: failed },
    { state: 'dropped-before-send', previous: dropped },
  ])('plans a fresh request for a $state row in a new batch', ({ previous }) => {
    const plan = planRun(selection, previous ? records(previous) : records(), 'edited reason', 'new');
    expect(plan.get('row')).toEqual({ ...original, state: 'waiting', reason: 'edited reason' });
  });

  it.each([
    { visibility: 'listed', label: 'Grant', expected: { ...waiting, retry: confirm, previous: unknown } },
    { visibility: 'absent', label: undefined, expected: unknown },
  ])('preserves a $visibility unknown request when the reason changes', ({ label, expected }) => {
    const plan = planRun(new Map([['row', label]]), records(unknown), 'edited reason', 'new');
    expect(plan.get('row')).toEqual(expected);
    expect(waitingRows(plan, new Map([['row', label]])).map(row => row.rowId)).toEqual(label ? ['row'] : []);
  });

  it.each([
    { previous: unknown, label: undefined, expected: { ...waiting, retry: confirm, previous: unknown } },
    { previous: failed, label: 'Grant', expected: { ...waiting, retry: active, previous: failed } },
    { previous: failed, label: undefined, expected: failed },
    { previous: waiting, label: 'Grant', expected: undefined },
    { previous: succeeded, label: 'Grant', expected: succeeded },
    { previous: dropped, label: 'Grant', expected: undefined },
  ])('plans an explicit retry for $previous.state with visible label $label', ({ previous, label, expected }) => {
    const plan = planRun(new Map([['row', label]]), records(previous), 'edited reason', 'retry');
    expect(plan.get('row')).toEqual(expected);
  });
});

describe('applyOutcome', () => {
  it.each([
    { state: 'settled-ok', result: { ok: true }, expected: succeeded },
    { state: 'dropped-before-send', result: { ok: false, unavailable: true }, expected: dropped },
    { state: 'settled-failed', result: { ok: false, reason: 'Rejected', retry: active }, expected: failed },
    { state: 'sent-unknown', result: { ok: false, reason: 'Response lost', retry: confirm }, expected: unknown },
  ] as const)('records $state after a row leaves the queue', ({ result, expected }) => {
    expect(applyOutcome(waiting, result)).toEqual({ attempt: expected });
  });

  it.each([
    { kind: 'active', request: waiting, returnedRetry: active, expectedRetry: active },
    { kind: 'confirm', request: { ...waiting, retry: confirm, previous: unknown }, returnedRetry: undefined, expectedRetry: confirm },
  ])('keeps the $kind request in the queue after a rate limit', ({ request, returnedRetry, expectedRetry }) => {
    expect(applyOutcome(request, {
      ok: false, reason: 'Rate limited', retryAfterSeconds: 2.2, retry: returnedRetry,
    })).toEqual({
      attempt: { ...request, retry: expectedRetry }, seconds: 3,
    });
  });

  it('replaces or retains a previous failure according to whether the queued request settled', () => {
    const confirmation = { ...waiting, retry: confirm, previous: unknown };
    const fresh = { ...waiting, rowId: 'fresh', label: 'Fresh grant' };
    expect(settledAttempts(records(confirmation, fresh))).toEqual([unknown]);
    const { attempt } = applyOutcome(confirmation, { ok: true });
    expect(settledAttempts(records(attempt, fresh))).toEqual([succeeded]);
  });
});

describe('waitingRows', () => {
  it('retains a queued confirmation across a refresh and omits newly unavailable or deselected rows', () => {
    const plan = records(
      { ...waiting, retry: confirm, previous: unknown },
      { ...waiting, rowId: 'removed' },
      { ...waiting, rowId: 'deselected', retry: confirm },
      { ...waiting, rowId: 'visible' },
      { ...unknown, rowId: 'explicit-only' },
    );
    expect(waitingRows(plan, new Map([
      ['row', undefined], ['removed', undefined], ['visible', 'Visible grant'], ['explicit-only', undefined],
    ]))).toEqual([{ rowId: 'row', label: 'Grant' }, { rowId: 'visible', label: 'Visible grant' }]);
  });
});
