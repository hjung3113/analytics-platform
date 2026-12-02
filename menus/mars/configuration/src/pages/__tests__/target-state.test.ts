import { describe, expect, it } from 'vitest';
import type { ApiResponse } from '@ap/contracts';
import { nextTargetState, selectTargetAnswer, type Keyed, type TargetState } from '../target-state';

const first = 'PHOTO0108';
const second = 'PHOTO0103';
const accepted = [first, second];
const identity = '["PHOTO0103","PHOTO0108"]';
const ready: Keyed<TargetState> = { contextKey: 'A', state: { kind: 'ok', equipment: accepted, identity } };
const pending: Keyed<TargetState> = { contextKey: 'A', state: { kind: 'pending' } };
const answer = (outcome: ApiResponse<unknown>['outcome'], equipment?: readonly string[]) => ({
  outcome, data: equipment ? { equipment } : null, trust: null, assessments: [], correlationId: 'target-test',
});
const refusal = { outcome: 'timeout', message: 'Read timed out', correlationId: 'target-test', recovery: { retryable: true, maxHours: 12 } } as const;
const refused: Keyed<TargetState> = { contextKey: 'A', state: { kind: 'refused', refusal } };

describe('Configuration target transitions', () => {
  it.each([
    ['accepts ordered units', pending, 'A', answer('ok', accepted), ready.state, false],
    ['accepts an empty result that confirms two units', pending, 'A', answer('empty', accepted), ready.state, false],
    ['keeps an equal success', ready, 'A', answer('ok', [...accepted]), ready.state, true],
    ['updates a reordered list while keeping its set identity', ready, 'A', answer('ok', [second, first]), { kind: 'ok', equipment: [second, first], identity }, false],
    ['retains one resolved unit', ready, 'A', answer('ok', [first]), { kind: 'too_few', equipment: [first] }, false],
    ['handles explicit empty', ready, 'A', answer('empty'), { kind: 'too_few', equipment: [] }, false],
    ['keeps an equal underflow', { contextKey: 'A', state: { kind: 'too_few', equipment: [first] } }, 'A', answer('empty', [first]), { kind: 'too_few', equipment: [first] }, true],
    ['preserves the cap refusal', ready, 'A', { ...answer('too_large'), message: 'fixed_equipment_limit: 22/20' },
      { kind: 'too_large', refusal: { outcome: 'too_large', correlationId: 'target-test', message: 'fixed_equipment_limit: 22/20' } }, false],
    ['closes on a timeout', ready, 'A', { ...answer('timeout'), ...refusal }, refused.state, false],
    ['closes on a forbidden reply', ready, 'A', answer('forbidden'), { kind: 'refused', refusal: { outcome: 'forbidden', correlationId: 'target-test' } }, false],
    ['keeps an equal refusal with differently ordered recovery keys', refused, 'A', { ...answer('timeout'), ...refusal, recovery: { maxHours: 12, retryable: true } }, refused.state, true],
    ['updates a recovery change', refused, 'A', { ...answer('timeout'), ...refusal, recovery: { maxHours: 6 } }, { kind: 'refused', refusal: { ...refusal, recovery: { maxHours: 6 } } }, false],
    ['retains state on a disabled query', ready, 'A', null, ready.state, true],
    ['retains state when showing a previous answer', refused, 'A', undefined, refused.state, true],
    ['clears state when a different Context has no answer', ready, 'B', null, pending.state, false],
    ['accepts the first answer under a new Context', ready, 'B', answer('ok', accepted), ready.state, false],
  ] satisfies readonly (readonly [string, Keyed<TargetState>, string, Parameters<typeof nextTargetState>[1]['answer'], TargetState, boolean])[])(
    '%s', (_label, previous, contextKey, matrixAnswer, state, unchanged) => {
      const result = nextTargetState(previous, { contextKey, answer: matrixAnswer });
      expect(result).toEqual({ contextKey, state });
      if (unchanged) expect(result).toBe(previous);
      else expect(result).not.toBe(previous);
    },
  );

  it('keeps the tree state during an axis switch with a pending pivot', () => {
    const tree = answer('ok', [first]);
    expect(nextTargetState(ready, { contextKey: 'A', answer: selectTargetAnswer('equipment', tree, null) })).toBe(ready);
  });

  it('takes the tree as the source when the pivot exceeds the item limit', () => {
    const tree = answer('ok', accepted);
    const pivot = { ...answer('ok'), data: { over: true as const } };
    expect(selectTargetAnswer('equipment', tree, pivot)).toBe(tree);
  });

  it('takes only the current axis answer when the pivot has an outcome or a unit list', () => {
    const tree = answer('ok', [first]);
    const pivot = answer('ok', accepted);
    const timeout = answer('timeout');
    expect(selectTargetAnswer('item', tree, pivot)).toBe(tree);
    expect(selectTargetAnswer('equipment', tree, pivot)).toBe(pivot);
    expect(selectTargetAnswer('equipment', tree, timeout)).toBe(timeout);
  });
});
