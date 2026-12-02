import { describe, expect, it } from 'vitest';
import type { ApiResponse } from '@ap/contracts';
import {
  nextTargetState,
  selectTargetSource,
  type Keyed,
  type MatrixAnswer,
  type TargetAxis,
  type TargetSource,
  type TargetState,
} from '../target-state';

const first = 'PHOTO0108';
const second = 'PHOTO0103';
const accepted = [first, second];
const pivotAccepted = ['PHOTO0107', 'PHOTO0106'];
const identity = '["PHOTO0103","PHOTO0108"]';
const ready: Keyed<TargetState> = { contextKey: 'A', state: { kind: 'ok', source: 'tree', equipment: accepted, identity } };
const pending: Keyed<TargetState> = { contextKey: 'A', state: { kind: 'pending' } };
const answer = (outcome: ApiResponse<unknown>['outcome'], equipment?: readonly string[]) => ({
  outcome, data: equipment ? { equipment } : null, trust: null, assessments: [], correlationId: 'target-test',
});
const refusal = { outcome: 'timeout', message: 'Read timed out', correlationId: 'target-test', recovery: { retryable: true, maxHours: 12 } } as const;
const timeoutAnswer: MatrixAnswer = { ...answer('timeout'), ...refusal };
const refused: Keyed<TargetState> = {
  contextKey: 'A',
  state: {
    kind: 'refused',
    source: 'tree',
    refusal,
    evidence: { correlationId: 'target-test', boundResponse: null },
    response: timeoutAnswer,
  },
};
const tooLargeAnswer = { ...answer('too_large'), message: 'fixed_equipment_limit: 22/20' };
const forbiddenAnswer = answer('forbidden');
const maxHoursAnswer = { ...answer('timeout'), ...refusal, recovery: { maxHours: 6 } };
const retryableAnswer: MatrixAnswer = { ...answer('timeout'), message: 'Read timed out', recovery: { retryable: true } };

const sampleStates: readonly (readonly [string, MatrixAnswer])[] = [
  ['pending/null', null],
  ['ok with units', answer('ok', accepted)],
  ['ok over: true', { ...answer('ok'), data: { over: true as const } }],
  ['empty with list', answer('empty', accepted)],
  ['empty without list', answer('empty')],
  ['too_large', answer('too_large')],
  ['forbidden', answer('forbidden')],
  ['error', answer('error')],
  ['timeout', retryableAnswer],
];

describe('Configuration target transitions', () => {
  it.each([
    ['accepts ordered units', pending, 'A', answer('ok', accepted), ready.state, false],
    ['accepts an empty result that confirms two units', pending, 'A', answer('empty', accepted), ready.state, false],
    ['keeps an equal success', ready, 'A', answer('ok', [...accepted]), ready.state, true],
    ['updates a reordered list while keeping its set identity', ready, 'A', answer('ok', [second, first]), { kind: 'ok', source: 'tree', equipment: [second, first], identity }, false],
    ['retains one resolved unit', ready, 'A', answer('ok', [first]), { kind: 'too_few', source: 'tree', equipment: [first] }, false],
    ['handles explicit empty', ready, 'A', answer('empty'), { kind: 'too_few', source: 'tree', equipment: [] }, false],
    ['keeps an equal underflow', { contextKey: 'A', state: { kind: 'too_few', source: 'tree', equipment: [first] } }, 'A', answer('empty', [first]), { kind: 'too_few', source: 'tree', equipment: [first] }, true],
    ['preserves the cap refusal', ready, 'A', tooLargeAnswer,
      { kind: 'too_large', source: 'tree', refusal: { outcome: 'too_large', correlationId: 'target-test', message: 'fixed_equipment_limit: 22/20' }, evidence: { correlationId: 'target-test', boundResponse: null }, response: tooLargeAnswer }, false],
    ['closes on a timeout', ready, 'A', timeoutAnswer, refused.state, false],
    ['closes on a forbidden reply', ready, 'A', forbiddenAnswer,
      { kind: 'refused', source: 'tree', refusal: { outcome: 'forbidden', correlationId: 'target-test' }, evidence: { correlationId: 'target-test', boundResponse: null }, response: forbiddenAnswer }, false],
    ['keeps an equal refusal with differently ordered recovery keys', refused, 'A', { ...answer('timeout'), ...refusal, recovery: { maxHours: 12, retryable: true } }, refused.state, true],
    ['updates a recovery change', refused, 'A', maxHoursAnswer,
      { kind: 'refused', source: 'tree', refusal: { ...refusal, recovery: { maxHours: 6 } }, evidence: { correlationId: 'target-test', boundResponse: null }, response: maxHoursAnswer }, false],
    ['retains state on a disabled query', ready, 'A', null, ready.state, true],
    ['retains state when showing a previous answer', refused, 'A', undefined, refused.state, true],
    ['clears state when a different Context has no answer', ready, 'B', null, pending.state, false],
    ['accepts the first answer under a new Context', ready, 'B', answer('ok', accepted), ready.state, false],
  ] satisfies readonly (readonly [string, Keyed<TargetState>, string, MatrixAnswer, TargetState, boolean])[])(
    '%s', (_label, previous, contextKey, matrixAnswer, state, unchanged) => {
      const result = nextTargetState(previous, { contextKey, axis: 'item', tree: matrixAnswer, pivot: null });
      expect(result).toEqual({ contextKey, state });
      if (unchanged) expect(result).toBe(previous);
      else expect(result).not.toBe(previous);
    },
  );

  it('keeps the tree state during an axis switch with a pending pivot', () => {
    const tree = answer('ok', [first]);
    expect(nextTargetState(ready, { contextKey: 'A', axis: 'equipment', tree, pivot: null })).toBe(ready);
  });

  it('takes the tree as the source when the pivot exceeds the item limit', () => {
    const tree = answer('ok', accepted);
    const pivot = { ...answer('ok'), data: { over: true as const } };
    expect(selectTargetSource('equipment', tree, pivot)).toEqual({ source: 'tree', answer: tree });
  });

  it('takes only the current axis answer when the pivot has an outcome or a unit list', () => {
    const tree = answer('ok', [first]);
    const pivot = answer('ok', accepted);
    const timeout = answer('timeout');
    expect(selectTargetSource('item', tree, pivot)).toEqual({ source: 'tree', answer: tree });
    expect(selectTargetSource('equipment', tree, pivot)).toEqual({ source: 'pivot', answer: pivot });
    expect(selectTargetSource('equipment', tree, timeout)).toEqual({ source: 'pivot', answer: timeout });
  });

  it('gives forbidden precedence from either source even when the other is pending or ok', () => {
    const forbidden = answer('forbidden');
    const okTree = answer('ok', accepted);
    const okPivot = answer('ok', [first, second]);
    expect(selectTargetSource('equipment', forbidden, null)).toEqual({ source: 'tree', answer: forbidden });
    expect(selectTargetSource('equipment', forbidden, okPivot)).toEqual({ source: 'tree', answer: forbidden });
    // Lead decision B item 1: pivot is enabled only on the equipment axis; on the item axis pivot is disabled and never read.
    expect(selectTargetSource('equipment', okTree, forbidden)).toEqual({ source: 'pivot', answer: forbidden });
    expect(selectTargetSource('equipment', null, forbidden)).toEqual({ source: 'pivot', answer: forbidden });
    expect(selectTargetSource('item', okTree, forbidden)).toEqual({ source: 'tree', answer: okTree });
    expect(selectTargetSource('item', null, forbidden)).toEqual({ source: 'tree', answer: null });
  });

  it('treats non-array equipment on empty or ok answers as a malformed refusal without throwing', () => {
    const malformedEmpty = { ...answer('empty'), data: { equipment: null } } as unknown as MatrixAnswer;
    const malformedOk = { ...answer('ok'), data: { equipment: null } } as unknown as MatrixAnswer;
    expect(nextTargetState(ready, { contextKey: 'A', axis: 'item', tree: malformedEmpty, pivot: null })).toEqual({
      contextKey: 'A',
      state: {
        kind: 'refused',
        source: 'tree',
        refusal: { outcome: 'error', correlationId: 'target-test' },
        evidence: { correlationId: 'target-test', boundResponse: null },
        response: { ...malformedEmpty, outcome: 'error', data: null, recovery: undefined },
      },
    });
    expect(nextTargetState(ready, { contextKey: 'A', axis: 'item', tree: malformedOk, pivot: null })).toEqual({
      contextKey: 'A',
      state: {
        kind: 'refused',
        source: 'tree',
        refusal: { outcome: 'error', correlationId: 'target-test' },
        evidence: { correlationId: 'target-test', boundResponse: null },
        response: { ...malformedOk, outcome: 'error', data: null, recovery: undefined },
      },
    });
  });

  it('keeps the original refusal envelope reference and retains it on value-equal refusals', () => {
    const original = { ...answer('too_large'), recovery: { maxHours: 12 } };
    const firstResult = nextTargetState(ready, { contextKey: 'A', axis: 'item', tree: original, pivot: null });
    expect(firstResult.state.kind).toBe('too_large');
    if (firstResult.state.kind === 'too_large') expect(firstResult.state.response).toBe(original);
    const equalCopy = { ...answer('too_large'), recovery: { maxHours: 12 } };
    const secondResult = nextTargetState(firstResult, { contextKey: 'A', axis: 'item', tree: equalCopy, pivot: null });
    expect(secondResult).toBe(firstResult);
    if (secondResult.state.kind === 'too_large') expect(secondResult.state.response).toBe(original);
  });

  it('keeps the bound refusal envelope reference on re-dispatch and updates when a new bound equipment-verification envelope arrives', () => {
    const firstBound = {
      ...answer('timeout'),
      message: 'Read timed out',
      recovery: { affectedEquipmentIds: [first], authorizedEquipmentIds: accepted },
    };
    const firstResult = nextTargetState(ready, { contextKey: 'A', axis: 'item', tree: firstBound, pivot: null });
    expect(firstResult.state.kind).toBe('refused');
    if (firstResult.state.kind === 'refused') {
      expect(firstResult.state.source).toBe('tree');
      expect(firstResult.state.response).toBe(firstBound);
      expect(firstResult.state.evidence).toEqual({ correlationId: 'target-test', boundResponse: firstBound });
    }
    // Same settled envelope re-dispatched returns the exact same state object.
    expect(nextTargetState(firstResult, { contextKey: 'A', axis: 'item', tree: firstBound, pivot: null })).toBe(firstResult);

    // New settled envelope with identical refusal values carries distinct SDK recovery evidence identity.
    const secondBound = {
      ...answer('timeout'),
      message: 'Read timed out',
      recovery: { affectedEquipmentIds: [first], authorizedEquipmentIds: accepted },
    };
    const secondResult = nextTargetState(firstResult, { contextKey: 'A', axis: 'item', tree: secondBound, pivot: null });
    expect(secondResult).not.toBe(firstResult);
    expect(secondResult.state.kind).toBe('refused');
    if (secondResult.state.kind === 'refused') {
      expect(secondResult.state.source).toBe('tree');
      expect(secondResult.state.response).toBe(secondBound);
      expect(secondResult.state.evidence).toEqual({ correlationId: 'target-test', boundResponse: secondBound });
    }
  });

  it('treats a source change with identical refusal fields as a new state so Retry tracks the active source', () => {
    const fromTree = nextTargetState(pending, { contextKey: 'A', axis: 'item', tree: retryableAnswer, pivot: null });
    const fromPivot = nextTargetState(fromTree, { contextKey: 'A', axis: 'equipment', tree: null, pivot: retryableAnswer });
    expect(fromPivot).not.toBe(fromTree);
    expect(fromTree.state.kind === 'refused' && fromTree.state.source).toBe('tree');
    expect(fromPivot.state.kind === 'refused' && fromPivot.state.source).toBe('pivot');
  });
});

describe('Source-selection rule table', () => {
  const matrix: readonly (readonly [TargetAxis, string, MatrixAnswer, string, MatrixAnswer, TargetSource])[] = (['item', 'equipment'] as const)
    .flatMap(axis => sampleStates.flatMap(([treeLabel, treeValue]) => sampleStates.map(([pivotLabel, pivotValue]) => {
      // Lead decision B (fail closed at the access boundary):
      // - item axis: only tree is enabled; disabled pivot is never read.
      // - equipment axis: both tree and pivot are enabled; if either answers forbidden it wins
      //   (pivot checked first as axis primary, then tree); otherwise pivot, or tree when pivot is ok over: true.
      const expectedSource: TargetSource = axis === 'item'
        ? 'tree'
        : pivotLabel === 'forbidden'
          ? 'pivot'
          : treeLabel === 'forbidden' || pivotLabel === 'ok over: true'
            ? 'tree'
            : 'pivot';
      return [axis, treeLabel, treeValue, pivotLabel, pivotValue, expectedSource] as const;
    })));

  it.each(matrix)(
    'axis=$0 tree=$1 pivot=$3 -> $5',
    (axis, _treeLabel, treeValue, _pivotLabel, pivotValue, expectedSource) => {
      const selected = selectTargetSource(axis, treeValue, pivotValue);
      const expectedAnswer = expectedSource === 'tree' ? treeValue : pivotValue;
      expect(selected).toEqual({ source: expectedSource, answer: expectedAnswer });
      expect(selected.answer).toBe(expectedAnswer);
    },
  );

  it('never lets an inactive leftover denial win on equipment -> item -> equipment round trip', () => {
    const okTree = answer('ok', accepted);
    const deniedPivot = answer('forbidden');
    const okPivot = answer('ok', pivotAccepted);

    const s1 = nextTargetState(pending, { contextKey: 'A', axis: 'equipment', tree: okTree, pivot: deniedPivot });
    expect(s1.state).toMatchObject({ kind: 'refused', source: 'pivot', refusal: { outcome: 'forbidden' } });

    // Switch to item axis: disabled pivot still holds forbidden, tree is ok -> tree wins.
    const s2 = nextTargetState(s1, { contextKey: 'A', axis: 'item', tree: okTree, pivot: deniedPivot });
    expect(s2.state).toEqual({ kind: 'ok', source: 'tree', equipment: accepted, identity });

    // Switch back to equipment axis: pivot pending retains item ok; pivot ok takes over with source='pivot'.
    const s3 = nextTargetState(s2, { contextKey: 'A', axis: 'equipment', tree: okTree, pivot: null });
    expect(s3).toBe(s2);
    const s4 = nextTargetState(s3, { contextKey: 'A', axis: 'equipment', tree: okTree, pivot: okPivot });
    expect(s4.state).toEqual({
      kind: 'ok',
      source: 'pivot',
      equipment: pivotAccepted,
      identity: JSON.stringify([...pivotAccepted].sort()),
    });
  });

  it('fails closed on item -> equipment while enabled tree holds forbidden, then recovers with pivot units once tree access returns', () => {
    const deniedTree = answer('forbidden');
    const okTree = answer('ok', accepted);
    const okPivot = answer('ok', pivotAccepted);

    const s1 = nextTargetState(pending, { contextKey: 'A', axis: 'item', tree: deniedTree, pivot: null });
    expect(s1.state).toMatchObject({ kind: 'refused', source: 'tree', refusal: { outcome: 'forbidden' } });

    // Lead decision B: tree is enabled on equipment axis too, so its current forbidden keeps state blocked with source='tree'.
    const s2 = nextTargetState(s1, { contextKey: 'A', axis: 'equipment', tree: deniedTree, pivot: null });
    expect(s2).toBe(s1);
    const s3 = nextTargetState(s2, { contextKey: 'A', axis: 'equipment', tree: deniedTree, pivot: okPivot });
    expect(s3).toBe(s1);
    expect(s3.state.kind === 'refused' && s3.state.source).toBe('tree');

    // Once tree access returns on the equipment axis, pivot wins with pivot units.
    const s4 = nextTargetState(s3, { contextKey: 'A', axis: 'equipment', tree: okTree, pivot: okPivot });
    expect(s4.state).toEqual({
      kind: 'ok',
      source: 'pivot',
      equipment: pivotAccepted,
      identity: JSON.stringify([...pivotAccepted].sort()),
    });

    // Switch back to item axis -> disabled pivot forbidden is ignored and tree wins.
    const s5 = nextTargetState(s4, { contextKey: 'A', axis: 'item', tree: okTree, pivot: answer('forbidden') });
    expect(s5.state).toEqual({ kind: 'ok', source: 'tree', equipment: accepted, identity });
  });

  it('keeps state.source on the displayed pivot refusal when pivot transitions to over: true while fallback tree is pending', () => {
    const s1 = nextTargetState(pending, { contextKey: 'A', axis: 'equipment', tree: null, pivot: retryableAnswer });
    expect(s1.state).toMatchObject({ kind: 'refused', source: 'pivot', response: retryableAnswer });

    const overPivot = { ...answer('ok'), data: { over: true as const } };
    const s2 = nextTargetState(s1, { contextKey: 'A', axis: 'equipment', tree: null, pivot: overPivot });
    expect(s2).toBe(s1);
    expect(s2.state.kind === 'refused' && s2.state.source).toBe('pivot');

    // Once the fallback tree settles with a timeout, source moves to tree together with the displayed refusal.
    const treeTimeout = { ...retryableAnswer, correlationId: 'tree-timeout' };
    const s3 = nextTargetState(s2, { contextKey: 'A', axis: 'equipment', tree: treeTimeout, pivot: overPivot });
    expect(s3.state).toMatchObject({ kind: 'refused', source: 'tree', response: treeTimeout });
  });
});

describe('A source that is off never drives the state', () => {
  const overPivot = { ...answer('ok'), data: { over: true as const } };
  // The Kernel keeps a disabled query's accepted answer readable (packages/sdk/kernel/src/query/query.ts, `same`), so the
  // item-axis input still carries the pivot's old answer; a reopened pivot starts again from null.
  const pivotStates: readonly (readonly [string, MatrixAnswer, TargetState['kind']])[] = [
    ['denial', answer('forbidden'), 'refused'],
    ['retryable timeout', retryableAnswer, 'refused'],
    ['malformed reply', { ...answer('ok'), data: { equipment: null } } as unknown as MatrixAnswer, 'refused'],
    ['unit cap', tooLargeAnswer, 'too_large'],
    ['unit list', answer('ok', pivotAccepted), 'ok'],
    ['single unit', answer('ok', [first]), 'too_few'],
  ];

  it.each(pivotStates)('drops the pivot %s on the item axis while the tree is pending, then takes the tree', (_label, pivot, kind) => {
    const onEquipment = nextTargetState(pending, { contextKey: 'A', axis: 'equipment', tree: null, pivot });
    expect(onEquipment.state).toMatchObject({ kind, source: 'pivot' });

    const onItem = nextTargetState(onEquipment, { contextKey: 'A', axis: 'item', tree: null, pivot });
    expect(onItem).toEqual({ contextKey: 'A', state: { kind: 'pending' } });
    // The dropped state stays one object while the tree is pending: no update loop.
    expect(nextTargetState(onItem, { contextKey: 'A', axis: 'item', tree: null, pivot })).toBe(onItem);

    const settled = nextTargetState(onItem, { contextKey: 'A', axis: 'item', tree: answer('ok', accepted), pivot });
    expect(settled.state).toEqual({ kind: 'ok', source: 'tree', equipment: accepted, identity });
  });

  it('does not bring the pivot denial back on the equipment axis after the pivot was disabled, with the tree pending throughout', () => {
    const denied = answer('forbidden');
    const s1 = nextTargetState(pending, { contextKey: 'A', axis: 'equipment', tree: null, pivot: denied });
    expect(s1.state).toMatchObject({ kind: 'refused', source: 'pivot', refusal: { outcome: 'forbidden' } });
    const s2 = nextTargetState(s1, { contextKey: 'A', axis: 'item', tree: null, pivot: denied });
    // Reopened pivot: its old answer is discarded and the new one is pending.
    const s3 = nextTargetState(s2, { contextKey: 'A', axis: 'equipment', tree: null, pivot: null });
    expect(s3.state).toEqual({ kind: 'pending' });
    const s4 = nextTargetState(s3, { contextKey: 'A', axis: 'equipment', tree: null, pivot: answer('ok', pivotAccepted) });
    expect(s4.state).toMatchObject({ kind: 'ok', source: 'pivot', equipment: pivotAccepted });
  });

  it('keeps a tree state on both axes (the tree is on for both) and a pivot state only on the equipment axis', () => {
    const fromTree = nextTargetState(pending, { contextKey: 'A', axis: 'item', tree: retryableAnswer, pivot: null });
    expect(fromTree.state).toMatchObject({ kind: 'refused', source: 'tree' });
    // item -> equipment with the tree re-reading and the pivot not answered yet: the tree's state stays, the same object.
    const onEquipment = nextTargetState(fromTree, { contextKey: 'A', axis: 'equipment', tree: null, pivot: null });
    expect(onEquipment).toBe(fromTree);
    // The over-limit pivot hands the equipment axis to the pending tree: the tree's own state still stays.
    expect(nextTargetState(onEquipment, { contextKey: 'A', axis: 'equipment', tree: null, pivot: overPivot })).toBe(fromTree);
    // equipment -> item: back on the item axis the tree's state is still the tree's.
    expect(nextTargetState(onEquipment, { contextKey: 'A', axis: 'item', tree: null, pivot: overPivot })).toBe(fromTree);

    const fromPivot = nextTargetState(pending, { contextKey: 'A', axis: 'equipment', tree: null, pivot: retryableAnswer });
    expect(fromPivot.state).toMatchObject({ kind: 'refused', source: 'pivot' });
    expect(nextTargetState(fromPivot, { contextKey: 'A', axis: 'equipment', tree: null, pivot: null })).toBe(fromPivot);
    expect(nextTargetState(fromPivot, { contextKey: 'A', axis: 'item', tree: null, pivot: retryableAnswer }).state).toEqual({ kind: 'pending' });
  });
});

describe('A refusal is the answer to one request', () => {
  const outside = 'Reference equipment is outside the applied context';
  const rejection = (): MatrixAnswer => ({ ...answer('error'), message: outside });

  it.each(['tree', 'pivot'] as const)('takes a value-equal %s refusal for another request as a new state with the live envelope', source => {
    const axis: TargetAxis = source === 'tree' ? 'item' : 'equipment';
    const input = (reply: MatrixAnswer, request: string) =>
      ({ contextKey: 'A', axis, tree: source === 'tree' ? reply : null, pivot: source === 'pivot' ? reply : null, request });
    const firstReply = rejection();
    const first = nextTargetState(pending, input(firstReply, 'ref=ETCH0125'));
    expect(first.state).toMatchObject({ kind: 'refused', source, response: firstReply, evidence: { request: 'ref=ETCH0125' } });

    // The same request answered again with equal values keeps the state: the same object, the first envelope.
    expect(nextTargetState(first, input(rejection(), 'ref=ETCH0125'))).toBe(first);
    // A pending answer for another request keeps the state and the request it answered.
    const waiting = nextTargetState(first, input(null, 'ref=ETCH0227'));
    expect(waiting).toBe(first);

    const secondReply = rejection();
    const second = nextTargetState(waiting, input(secondReply, 'ref=ETCH0227'));
    expect(second).not.toBe(first);
    expect(second.state).toMatchObject({ kind: 'refused', source, response: secondReply, evidence: { request: 'ref=ETCH0227' } });
    if (second.state.kind === 'refused') expect(second.state.response).toBe(secondReply);
  });

  it('keeps the request apart from the unit cap refusal too', () => {
    const first = nextTargetState(pending, { contextKey: 'A', axis: 'item', tree: tooLargeAnswer, pivot: null, request: 'one' });
    expect(nextTargetState(first, { contextKey: 'A', axis: 'item', tree: { ...tooLargeAnswer }, pivot: null, request: 'one' })).toBe(first);
    const secondReply = { ...tooLargeAnswer };
    const second = nextTargetState(first, { contextKey: 'A', axis: 'item', tree: secondReply, pivot: null, request: 'two' });
    expect(second.state).toMatchObject({ kind: 'too_large', response: secondReply, evidence: { request: 'two' } });
  });
});
