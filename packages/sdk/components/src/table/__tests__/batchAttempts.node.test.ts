import { describe, expect, it } from 'vitest';
import {
  applyOutcome, planRun, rememberConfirmations, settledAttempts, waitingRows, type BatchAttempt, type ConfirmationLedger,
} from '../batchAttempts';

const confirm = { key: 'confirm' };
const active = { key: 'active' };
const original = { rowId: 'row', label: 'Grant', reason: 'original reason' };
const unknown = { ...original, state: 'sent-unknown', message: 'Response lost', request: confirm } as const;
const failed = { ...original, state: 'settled-failed', message: 'Rejected' } as const;
const waiting = { ...original, state: 'waiting' } as const;
const succeeded = { ...original, state: 'settled-ok' } as const;
const dropped = { ...original, state: 'dropped-before-send' } as const;
const selection = new Map([['row', 'Grant']]);

function records(...attempts: BatchAttempt<typeof confirm>[]) {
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
    { visibility: 'listed', label: 'Grant', expected: { ...waiting, request: confirm, previous: unknown } },
    { visibility: 'absent', label: undefined, expected: unknown },
  ])('preserves a $visibility unknown request when the reason changes', ({ label, expected }) => {
    const plan = planRun(new Map([['row', label]]), records(unknown), 'edited reason', 'new');
    expect(plan.get('row')).toEqual(expected);
    expect(waitingRows(plan, new Map([['row', label]])).map(row => row.rowId)).toEqual(label ? ['row'] : []);
  });

  it.each([
    { previous: unknown, label: undefined, expected: { ...waiting, request: confirm, previous: unknown } },
    { previous: failed, label: 'Grant', expected: { ...waiting, previous: failed } },
    { previous: failed, label: undefined, expected: failed },
    { previous: waiting, label: 'Grant', expected: undefined },
    { previous: succeeded, label: 'Grant', expected: succeeded },
    { previous: dropped, label: 'Grant', expected: undefined },
  ])('plans an explicit retry for $previous.state with visible label $label', ({ previous, label, expected }) => {
    const plan = planRun(new Map([['row', label]]), records(previous), 'edited reason', 'retry');
    expect(plan.get('row')).toEqual(expected);
  });
});

it('keeps an unselected confirmation in the ledger outside a later run of the same action', () => {
  const previous = records(unknown);
  const fresh = { ...succeeded, rowId: 'fresh', label: 'Fresh grant' };
  const plan = planRun(new Map([[fresh.rowId, fresh.label]]), previous, undefined, 'new');
  expect(Array.from(plan.keys())).toEqual([fresh.rowId]);

  const initial: ConfirmationLedger<typeof confirm> = new Map();
  const ledger = rememberConfirmations(initial, 'revoke', previous);
  const afterSuccess = rememberConfirmations(ledger, 'revoke', records(fresh));
  expect(afterSuccess.get('revoke')?.get(unknown.rowId)).toBe(unknown);
  const afterConfirmation = rememberConfirmations(afterSuccess, 'revoke', records(succeeded));
  expect(afterConfirmation.has('revoke')).toBe(false);
});

describe('applyOutcome', () => {
  it.each([
    { state: 'settled-ok', result: { kind: 'done' }, expected: succeeded },
    { state: 'dropped-before-send', result: { kind: 'gone' }, expected: dropped },
    { state: 'settled-failed', result: { kind: 'refused', message: 'Rejected' }, expected: failed },
    { state: 'sent-unknown', result: { kind: 'unknown', message: 'Response lost' }, expected: unknown },
  ] as const)('records $state after a row leaves the queue', ({ result, expected }) => {
    expect(applyOutcome({ ...waiting, request: confirm }, result)).toEqual({ attempt: expected });
  });

  it.each([
    { previous: undefined, expected: { ...failed, message: 'Limited' } },
    { previous: unknown, expected: { ...unknown, message: 'Limited' } },
  ])('settles a rate limit with an invalid delay as $expected.state', ({ previous, expected }) => {
    const attempt = { ...waiting, request: confirm, previous };
    const outcome = applyOutcome(attempt, { kind: 'retry-after', seconds: Number.NaN, message: 'Limited' });
    expect(outcome).toEqual({ attempt: expected });
  });

  it.each([
    { kind: 'active', request: { ...waiting, request: active }, expectedRequest: active },
    { kind: 'confirm', request: { ...waiting, request: confirm, previous: unknown }, expectedRequest: confirm },
  ])('keeps the $kind request in the queue after a rate limit', ({ request, expectedRequest }) => {
    expect(applyOutcome(request, {
      kind: 'retry-after', message: 'Rate limited', seconds: 2.2,
    })).toEqual({
      attempt: { ...request, request: expectedRequest }, seconds: 3,
    });
  });

  it('replaces or retains a previous failure according to whether the queued request settled', () => {
    const confirmation = { ...waiting, request: confirm, previous: unknown };
    const fresh = { ...waiting, rowId: 'fresh', label: 'Fresh grant' };
    expect(settledAttempts(records(confirmation, fresh))).toEqual([unknown]);
    const { attempt } = applyOutcome(confirmation, { kind: 'done' });
    expect(settledAttempts(records(attempt, fresh))).toEqual([succeeded]);
  });
});

describe('waitingRows', () => {
  it('retains a queued confirmation across a refresh and omits newly unavailable or deselected rows', () => {
    const plan = records(
      { ...waiting, request: confirm, previous: unknown },
      { ...waiting, rowId: 'removed' },
      { ...waiting, rowId: 'deselected', request: confirm },
      { ...waiting, rowId: 'visible' },
      { ...unknown, rowId: 'explicit-only' },
    );
    expect(waitingRows(plan, new Map([
      ['row', undefined], ['removed', undefined], ['visible', 'Visible grant'], ['explicit-only', undefined],
    ]))).toEqual([{ rowId: 'row', label: 'Grant' }, { rowId: 'visible', label: 'Visible grant' }]);
  });
});
