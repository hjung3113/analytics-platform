import { describe, expect, it } from 'vitest';
import type { ApiResponse } from '@ap/contracts';
import {
  axisQueryStateOn,
  membershipEquipment,
  nextTargetState,
  nextTargetTracks,
  pendingTargetTracks,
  refusalOf,
  requestOf,
  selectTargetSource,
  targetStateOn,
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

describe('One state per axis: the item axis reads the tree alone, at render too', () => {
  const overPivot = { ...answer('ok'), data: { over: true as const } };
  const okTree = answer('ok', accepted);
  const okPivot = answer('ok', pivotAccepted);
  const start = () => pendingTargetTracks('A');
  const pivotStates: readonly (readonly [string, MatrixAnswer])[] = [
    ['denial', answer('forbidden')],
    ['retryable timeout', retryableAnswer],
    ['unit cap', tooLargeAnswer],
    ['unit list', okPivot],
    ['single unit', answer('ok', [first])],
  ];

  it.each(pivotStates)('never shows the pivot %s on the item axis before any item-axis dispatch, with the tree pending', (_label, pivot) => {
    const onEquipment = nextTargetTracks(start(), { contextKey: 'A', axis: 'equipment', tree: null, pivot });
    expect(targetStateOn(onEquipment, 'A', 'equipment')).toMatchObject({ source: 'pivot' });
    // The render of the navigation that turns the pivot off: nothing has been dispatched for the item axis yet.
    expect(targetStateOn(onEquipment, 'A', 'item')).toEqual({ kind: 'pending' });
  });

  it('shows the settled tree on the item axis before the dispatch and keeps that one object after it', () => {
    const onEquipment = nextTargetTracks(start(), { contextKey: 'A', axis: 'equipment', tree: okTree, pivot: okPivot });
    expect(targetStateOn(onEquipment, 'A', 'equipment')).toMatchObject({ kind: 'ok', source: 'pivot', equipment: pivotAccepted });
    const atRender = targetStateOn(onEquipment, 'A', 'item');
    expect(atRender).toEqual({ kind: 'ok', source: 'tree', equipment: accepted, identity });

    const dispatched = nextTargetTracks(onEquipment, { contextKey: 'A', axis: 'item', tree: okTree, pivot: okPivot });
    expect(targetStateOn(dispatched, 'A', 'item')).toBe(atRender);
    // A matrix edit on the item axis keeps the tree state while the tree is pending, as on the item axis alone.
    const editing = nextTargetTracks(dispatched, { contextKey: 'A', axis: 'item', tree: null, pivot: okPivot });
    expect(targetStateOn(editing, 'A', 'item')).toBe(atRender);
  });

  it('starts the equipment axis from the tree state, never from the pivot state kept before the pivot was off', () => {
    const denied = nextTargetTracks(start(), { contextKey: 'A', axis: 'equipment', tree: okTree, pivot: answer('forbidden') });
    expect(targetStateOn(denied, 'A', 'equipment')).toMatchObject({ kind: 'refused', source: 'pivot' });
    // An input without answers (the matrix is not mounted) on the item axis still ends the pivot state.
    const onItem = nextTargetTracks(denied, { contextKey: 'A', axis: 'item', tree: null, pivot: null });
    const back = targetStateOn(onItem, 'A', 'equipment');
    expect(back).toEqual({ kind: 'ok', source: 'tree', equipment: accepted, identity });
    expect(back).toBe(targetStateOn(onItem, 'A', 'item'));
    // The reopened pivot is pending: the tree state stays, the same object, until the pivot answers.
    const reopened = nextTargetTracks(onItem, { contextKey: 'A', axis: 'equipment', tree: okTree, pivot: null });
    expect(targetStateOn(reopened, 'A', 'equipment')).toBe(back);
    const answered = nextTargetTracks(reopened, { contextKey: 'A', axis: 'equipment', tree: okTree, pivot: okPivot });
    expect(targetStateOn(answered, 'A', 'equipment')).toMatchObject({ kind: 'ok', source: 'pivot', equipment: pivotAccepted });
  });

  it('keeps the selection rule on the equipment axis and follows the tree on the item axis', () => {
    const deniedTree = nextTargetTracks(start(), { contextKey: 'A', axis: 'equipment', tree: answer('forbidden'), pivot: okPivot });
    expect(targetStateOn(deniedTree, 'A', 'equipment')).toMatchObject({ kind: 'refused', source: 'tree', refusal: { outcome: 'forbidden' } });
    expect(targetStateOn(deniedTree, 'A', 'item')).toMatchObject({ kind: 'refused', source: 'tree', refusal: { outcome: 'forbidden' } });

    const fallback = nextTargetTracks(start(), { contextKey: 'A', axis: 'equipment', tree: okTree, pivot: overPivot });
    expect(targetStateOn(fallback, 'A', 'equipment')).toEqual({ kind: 'ok', source: 'tree', equipment: accepted, identity });

    const timedOutTree = nextTargetTracks(start(), { contextKey: 'A', axis: 'equipment', tree: retryableAnswer, pivot: okPivot });
    expect(targetStateOn(timedOutTree, 'A', 'equipment')).toMatchObject({ kind: 'ok', source: 'pivot' });
    expect(targetStateOn(timedOutTree, 'A', 'item')).toMatchObject({ kind: 'refused', source: 'tree', response: retryableAnswer });
  });

  it('reads as pending under another Context on either axis and returns the same tracks for an unchanged input', () => {
    const input = { contextKey: 'A', axis: 'equipment' as const, tree: okTree, pivot: okPivot };
    const settled = nextTargetTracks(start(), input);
    expect(targetStateOn(settled, 'B', 'equipment')).toEqual({ kind: 'pending' });
    expect(targetStateOn(settled, 'B', 'item')).toEqual({ kind: 'pending' });
    expect(nextTargetTracks(settled, { ...input, tree: answer('ok', [...accepted]), pivot: answer('ok', [...pivotAccepted]) })).toBe(settled);

    const moved = nextTargetTracks(settled, { contextKey: 'B', axis: 'item', tree: null, pivot: null });
    expect(targetStateOn(moved, 'B', 'item')).toEqual({ kind: 'pending' });
    expect(targetStateOn(moved, 'B', 'equipment')).toEqual({ kind: 'pending' });
  });
});

describe('Page keys are checked against the list of the axis own query only', () => {
  const treeList: TargetState = { kind: 'ok', source: 'tree', equipment: accepted, identity };
  const pivotList: TargetState = { kind: 'ok', source: 'pivot', equipment: pivotAccepted, identity: JSON.stringify([...pivotAccepted].sort()) };

  it('gives the tree list on the item axis and the pivot list on the equipment axis', () => {
    expect(membershipEquipment(treeList, 'item')).toBe(accepted);
    expect(membershipEquipment(pivotList, 'equipment')).toBe(pivotAccepted);
    expect(membershipEquipment({ kind: 'too_few', source: 'pivot', equipment: [first] }, 'equipment')).toEqual([first]);
  });

  it('gives no list from the other query: a tree list kept on the equipment axis, a pivot list on the item axis, or no answer', () => {
    expect(membershipEquipment(treeList, 'equipment')).toEqual([]);
    expect(membershipEquipment(pivotList, 'item')).toEqual([]);
    expect(membershipEquipment({ kind: 'pending' }, 'item')).toEqual([]);
    expect(membershipEquipment(refused.state, 'item')).toEqual([]);
  });
});

describe('A refusal rejects page keys only as the answer of the axis own query to this request', () => {
  const rejection = (): MatrixAnswer => ({ ...answer('error'), message: 'Reference equipment is outside the applied context' });
  const rejected = { outcome: 'error', message: 'Reference equipment is outside the applied context' };

  it('returns the pivot refusal on the equipment axis for its own request only', () => {
    const { state } = nextTargetState(pending, { contextKey: 'A', axis: 'equipment', tree: null, pivot: rejection(), request: 'ref=ETCH0125' });
    expect(refusalOf(state, 'equipment', 'ref=ETCH0125')).toMatchObject(rejected);
    expect(refusalOf(state, 'equipment', 'ref=ETCH0227')).toBeNull();
    expect(refusalOf(state, 'item', 'ref=ETCH0125')).toBeNull();
  });

  it('returns the tree refusal on the item axis, and not on the equipment axis where the pivot answers the link', () => {
    const { state } = nextTargetState(pending, { contextKey: 'A', axis: 'item', tree: rejection(), pivot: null, request: 'ref=ETCH0125' });
    expect(refusalOf(state, 'item', 'ref=ETCH0125')).toMatchObject(rejected);
    expect(refusalOf(state, 'item', 'ref=ETCH0227')).toBeNull();
    expect(refusalOf(state, 'equipment', 'ref=ETCH0125')).toBeNull();
  });

  it('returns the unit cap refusal of its request, and nothing for a refusal without a request, a unit list or no answer', () => {
    const { state } = nextTargetState(pending, { contextKey: 'A', axis: 'item', tree: tooLargeAnswer, pivot: null, request: 'one' });
    expect(refusalOf(state, 'item', 'one')).toMatchObject({ outcome: 'too_large' });
    expect(refusalOf(refused.state, 'item', 'one')).toBeNull();
    expect(refusalOf(ready.state, 'item', 'one')).toBeNull();
    expect(refusalOf(pending.state, 'item', 'one')).toBeNull();
  });
});

describe('A refusal is read only as the answer to the request it answered', () => {
  const okTree = answer('ok', accepted);
  const okPivot = answer('ok', pivotAccepted);
  const start = () => pendingTargetTracks('A');
  const excluding = (): MatrixAnswer => ({
    ...answer('timeout'), message: 'Read timed out', recovery: { affectedEquipmentIds: [first], authorizedEquipmentIds: accepted },
  });
  const cap = (): MatrixAnswer => ({ ...tooLargeAnswer, recovery: { maxHours: 6, affectedEquipmentIds: [first], authorizedEquipmentIds: accepted } });

  it.each(['tree', 'pivot'] as const)('reads a %s refusal as pending under another request before any dispatch, and unit lists under every request', source => {
    const axis: TargetAxis = source === 'tree' ? 'item' : 'equipment';
    const input = (reply: MatrixAnswer, request: string) =>
      ({ contextKey: 'A', axis, tree: source === 'tree' ? reply : null, pivot: source === 'pivot' ? reply : null, request });
    const reply = excluding();
    const refusedTracks = nextTargetTracks(start(), input(reply, 'q=one'));
    const own = targetStateOn(refusedTracks, 'A', axis, 'q=one');
    expect(own).toMatchObject({ kind: 'refused', source, response: reply, evidence: { boundResponse: reply, request: 'q=one' } });
    // The render of a navigation that asks another request: nothing has been dispatched for it yet.
    expect(targetStateOn(refusedTracks, 'A', axis, 'q=two')).toEqual({ kind: 'pending' });
    expect(axisQueryStateOn(refusedTracks, 'A', axis, 'q=two')).toEqual({ kind: 'pending' });
    expect(targetStateOn(refusedTracks, 'A', axis, 'q=one')).toBe(own);

    // A unit list is the Context's population, not one request's evidence: a matrix-only change keeps it (R2.3).
    const listed = nextTargetTracks(start(), input(source === 'tree' ? okTree : okPivot, 'q=one'));
    expect(targetStateOn(listed, 'A', axis, 'q=two')).toBe(targetStateOn(listed, 'A', axis, 'q=one'));
    expect(targetStateOn(listed, 'A', axis, 'q=two')).toMatchObject({ kind: 'ok', source });
    const single = nextTargetTracks(start(), input(answer('ok', [first]), 'q=one'));
    expect(targetStateOn(single, 'A', axis, 'q=two')).toEqual({ kind: 'too_few', source, equipment: [first] });
  });

  it('keeps the unit cap under another request without the recovery of the reply, as one object', () => {
    const reply = cap();
    const capped = nextTargetTracks(start(), { contextKey: 'A', axis: 'item', tree: reply, pivot: null, request: 'q=one' });
    const own = targetStateOn(capped, 'A', 'item', 'q=one');
    expect(own).toMatchObject({ kind: 'too_large', source: 'tree', evidence: { boundResponse: reply } });
    if (own.kind === 'too_large') expect(own.response).toBe(reply);

    const other = targetStateOn(capped, 'A', 'item', 'q=two');
    expect(other).toEqual({
      kind: 'too_large',
      source: 'tree',
      refusal: { outcome: 'too_large', message: 'fixed_equipment_limit: 22/20', correlationId: 'target-test' },
      evidence: { correlationId: 'target-test', boundResponse: null, request: 'q=one' },
      response: { ...reply, recovery: undefined },
    });
    expect(targetStateOn(capped, 'A', 'item', 'q=two')).toBe(other);
    // It rejects no page key of the other request either.
    expect(refusalOf(axisQueryStateOn(capped, 'A', 'item', 'q=two'), 'item', 'q=two')).toBeNull();

    // A cap whose reply carried no recovery has nothing bound to its request: the same object under any request.
    const plain = nextTargetTracks(start(), { contextKey: 'A', axis: 'item', tree: tooLargeAnswer, pivot: null, request: 'q=one' });
    expect(targetStateOn(plain, 'A', 'item', 'q=two')).toBe(targetStateOn(plain, 'A', 'item', 'q=one'));
  });

  it('ends a refusal when another request is asked: it does not come back when its own request is asked again', () => {
    const refusedTracks = nextTargetTracks(start(), { contextKey: 'A', axis: 'item', tree: excluding(), pivot: null, request: 'q=one' });
    // Another request is asked and has not answered (also with the matrix not mounted: an input without answers).
    const asking = nextTargetTracks(refusedTracks, { contextKey: 'A', axis: 'item', tree: null, pivot: null, request: 'q=two' });
    expect(targetStateOn(asking, 'A', 'item', 'q=two')).toEqual({ kind: 'pending' });
    expect(nextTargetTracks(asking, { contextKey: 'A', axis: 'item', tree: null, pivot: null, request: 'q=two' })).toBe(asking);
    // The first request is asked again (for the tree: possibly another window of rows) and has not answered.
    const again = nextTargetTracks(asking, { contextKey: 'A', axis: 'item', tree: null, pivot: null, request: 'q=one' });
    expect(targetStateOn(again, 'A', 'item', 'q=one')).toEqual({ kind: 'pending' });
    const reply = excluding();
    const answered = nextTargetTracks(again, { contextKey: 'A', axis: 'item', tree: reply, pivot: null, request: 'q=one' });
    expect(targetStateOn(answered, 'A', 'item', 'q=one')).toMatchObject({ kind: 'refused', response: reply });

    const reply1 = cap();
    const capped = nextTargetTracks(start(), { contextKey: 'A', axis: 'item', tree: reply1, pivot: null, request: 'q=one' });
    const cappedAgain = nextTargetTracks(
      nextTargetTracks(capped, { contextKey: 'A', axis: 'item', tree: null, pivot: null, request: 'q=two' }),
      { contextKey: 'A', axis: 'item', tree: null, pivot: null, request: 'q=one' },
    );
    expect(targetStateOn(cappedAgain, 'A', 'item', 'q=one')).toMatchObject({ kind: 'too_large', response: { recovery: undefined }, evidence: { boundResponse: null } });
    const reply2 = cap();
    const recapped = nextTargetTracks(cappedAgain, { contextKey: 'A', axis: 'item', tree: reply2, pivot: null, request: 'q=one' });
    const live = targetStateOn(recapped, 'A', 'item', 'q=one');
    expect(live).toMatchObject({ kind: 'too_large', evidence: { boundResponse: reply2 } });
    if (live.kind === 'too_large') expect(live.response).toBe(reply2);
  });
});

describe('Page keys are judged by the answer of the axis own query, whichever source the target state takes', () => {
  const outside = 'Reference equipment is outside the applied context';
  const rejection = (): MatrixAnswer => ({ ...answer('error'), message: outside });
  const denial = answer('forbidden');
  const okTree = answer('ok', accepted);
  const okPivot = answer('ok', pivotAccepted);
  const overPivot = { ...answer('ok'), data: { over: true as const } };
  const start = () => pendingTargetTracks('A');
  const on = (tree: MatrixAnswer, pivot: MatrixAnswer, axis: TargetAxis = 'equipment') => ({ contextKey: 'A', axis, tree, pivot, request: 'ref=ETCH0125' });

  it.each([
    ['the tree denial first', [on(denial, null), on(denial, rejection())]],
    ['the pivot rejection first', [on(null, rejection()), on(denial, rejection())]],
    ['both in one input', [on(denial, rejection())]],
  ] as const)('keeps the pivot rejection of the request beside the tree denial that closes the trends: %s', (_order, inputs) => {
    const tracks = inputs.reduce(nextTargetTracks, start());
    // The target state fails closed on the tree's denial ...
    expect(targetStateOn(tracks, 'A', 'equipment', 'ref=ETCH0125')).toMatchObject({ kind: 'refused', source: 'tree', refusal: { outcome: 'forbidden' } });
    // ... and the pivot's own answer still rejects the page key of this request, and of no other.
    const own = axisQueryStateOn(tracks, 'A', 'equipment', 'ref=ETCH0125');
    expect(own).toMatchObject({ kind: 'refused', source: 'pivot', refusal: { outcome: 'error', message: outside } });
    expect(refusalOf(own, 'equipment', 'ref=ETCH0125')).toMatchObject({ outcome: 'error', message: outside });
    expect(refusalOf(axisQueryStateOn(tracks, 'A', 'equipment', 'ref=ETCH0227'), 'equipment', 'ref=ETCH0227')).toBeNull();
    expect(axisQueryStateOn(tracks, 'B', 'equipment', 'ref=ETCH0125')).toEqual({ kind: 'pending' });
    // An unchanged input keeps the tracks: no update loop.
    expect(nextTargetTracks(tracks, inputs[inputs.length - 1])).toBe(tracks);
  });

  it('gives the pivot list for the page keys while the tree denial or the over-limit fallback is the target state', () => {
    const denied = nextTargetTracks(start(), on(denial, okPivot));
    expect(targetStateOn(denied, 'A', 'equipment', 'ref=ETCH0125')).toMatchObject({ kind: 'refused', source: 'tree' });
    expect(membershipEquipment(axisQueryStateOn(denied, 'A', 'equipment', 'ref=ETCH0125'), 'equipment')).toEqual(pivotAccepted);

    // The item limit carries neither a unit list nor a rejection: the pivot says nothing about the page keys.
    const over = nextTargetTracks(denied, on(okTree, overPivot));
    expect(targetStateOn(over, 'A', 'equipment', 'ref=ETCH0125')).toMatchObject({ kind: 'ok', source: 'tree', equipment: accepted });
    expect(axisQueryStateOn(over, 'A', 'equipment', 'ref=ETCH0125')).toEqual({ kind: 'pending' });
    expect(membershipEquipment(axisQueryStateOn(over, 'A', 'equipment', 'ref=ETCH0125'), 'equipment')).toEqual([]);
  });

  it('reads the tree on the item axis and ends the pivot answer when the pivot goes off', () => {
    const rejected = nextTargetTracks(start(), on(okTree, rejection()));
    expect(axisQueryStateOn(rejected, 'A', 'equipment', 'ref=ETCH0125')).toMatchObject({ kind: 'refused', source: 'pivot' });
    // The render of the navigation that turns the pivot off: the item axis's own query is the tree.
    expect(axisQueryStateOn(rejected, 'A', 'item', 'ref=ETCH0125')).toBe(targetStateOn(rejected, 'A', 'item', 'ref=ETCH0125'));
    expect(axisQueryStateOn(rejected, 'A', 'item', 'ref=ETCH0125')).toMatchObject({ kind: 'ok', source: 'tree' });
    // An input without answers on the item axis (the matrix is not mounted) ends the pivot's answer: back on the equipment
    // axis the reopened pivot answers the link itself.
    const onItem = nextTargetTracks(rejected, on(null, null, 'item'));
    expect(axisQueryStateOn(onItem, 'A', 'equipment', 'ref=ETCH0125')).toEqual({ kind: 'pending' });
    // With the matrix mounted the input still carries the disabled pivot's kept answer: it is not read either.
    const kept = nextTargetTracks(rejected, on(okTree, rejection(), 'item'));
    expect(axisQueryStateOn(kept, 'A', 'equipment', 'ref=ETCH0125')).toEqual({ kind: 'pending' });
    expect(nextTargetTracks(kept, on(okTree, rejection(), 'item'))).toBe(kept);
    const back = nextTargetTracks(kept, on(okTree, null));
    expect(axisQueryStateOn(back, 'A', 'equipment', 'ref=ETCH0125')).toEqual({ kind: 'pending' });
  });
});

describe('A request is everything its source is asked: the tree request carries its row window, the pivot request does not', () => {
  const start = () => pendingTargetTracks('A');
  // The params objects the two queries are called with: the tree's is the pivot's plus the row window.
  const page = { mode: 'all', q: '', levels: ['module'], filters: [] };
  const windowAt = (offset: number, expanded: string[] = []) => ({ ...page, expanded, offset, limit: 80 });
  const asking = (tree: object, pivot: object = page) => ({ tree: requestOf(tree), pivot: requestOf(pivot) });
  const otherWindows = [windowAt(160), windowAt(80, ['PM1']), { ...windowAt(80), limit: 40 }, { ...windowAt(80), focus: 'cfg-000001' }];
  const limited = (): MatrixAnswer => ({ ...answer('timeout'), message: 'Read timed out', recovery: { maxHours: 12 } });

  it('takes the identity from the whole params object: a different or added param is another request', () => {
    expect(requestOf(windowAt(80))).toBe(requestOf(windowAt(80)));
    for (const other of [...otherWindows, { ...windowAt(80), q: 'pump' }, page]) expect(requestOf(other)).not.toBe(requestOf(windowAt(80)));
  });

  it('reads a tree refusal as pending under another tree window before any dispatch, and ends it when that window is asked', () => {
    const reply = limited();
    const refusedTracks = nextTargetTracks(start(), { contextKey: 'A', axis: 'item', tree: reply, pivot: null, request: asking(windowAt(80)) });
    const own = targetStateOn(refusedTracks, 'A', 'item', asking(windowAt(80)));
    expect(own).toMatchObject({ kind: 'refused', source: 'tree', response: reply, evidence: { request: requestOf(windowAt(80)) } });
    expect(refusalOf(own, 'item', asking(windowAt(80)))).toMatchObject({ outcome: 'timeout', recovery: { maxHours: 12 } });
    // The same window answered again with equal values keeps the state.
    expect(nextTargetTracks(refusedTracks, { contextKey: 'A', axis: 'item', tree: limited(), pivot: null, request: asking(windowAt(80)) })).toBe(refusedTracks);

    // The render that moves the window (rows, expansion or any other param of the tree request): nothing is dispatched yet.
    for (const other of otherWindows) {
      expect(targetStateOn(refusedTracks, 'A', 'item', asking(other))).toEqual({ kind: 'pending' });
      expect(axisQueryStateOn(refusedTracks, 'A', 'item', asking(other))).toEqual({ kind: 'pending' });
      expect(refusalOf(own, 'item', asking(other))).toBeNull();
    }
    // The window is asked and has not answered: the refusal ends, and does not come back with its own window.
    const moved = nextTargetTracks(refusedTracks, { contextKey: 'A', axis: 'item', tree: null, pivot: null, request: asking(windowAt(160)) });
    expect(targetStateOn(moved, 'A', 'item', asking(windowAt(160)))).toEqual({ kind: 'pending' });
    expect(targetStateOn(moved, 'A', 'item', asking(windowAt(80)))).toEqual({ kind: 'pending' });
    const answered = nextTargetTracks(moved, { contextKey: 'A', axis: 'item', tree: reply, pivot: null, request: asking(windowAt(160)) });
    expect(targetStateOn(answered, 'A', 'item', asking(windowAt(160)))).toMatchObject({ kind: 'refused', evidence: { request: requestOf(windowAt(160)) } });

    // A unit list is the Context's population, not one window's evidence: it stands under every window (R2.3).
    const listed = nextTargetTracks(start(), { contextKey: 'A', axis: 'item', tree: answer('ok', accepted), pivot: null, request: asking(windowAt(0)) });
    expect(targetStateOn(listed, 'A', 'item', asking(windowAt(80)))).toBe(targetStateOn(listed, 'A', 'item', asking(windowAt(0))));
    expect(targetStateOn(listed, 'A', 'item', asking(windowAt(80)))).toMatchObject({ kind: 'ok', source: 'tree', equipment: accepted });
    expect(nextTargetTracks(listed, { contextKey: 'A', axis: 'item', tree: null, pivot: null, request: asking(windowAt(80)) })).toBe(listed);
  });

  it('keeps the unit cap under another tree window without the recovery of the reply', () => {
    const reply: MatrixAnswer = { ...tooLargeAnswer, recovery: { maxHours: 12 } };
    const capped = nextTargetTracks(start(), { contextKey: 'A', axis: 'item', tree: reply, pivot: null, request: asking(windowAt(80)) });
    const own = targetStateOn(capped, 'A', 'item', asking(windowAt(80)));
    expect(own).toMatchObject({ kind: 'too_large', refusal: { recovery: { maxHours: 12 } } });
    const other = targetStateOn(capped, 'A', 'item', asking(windowAt(160)));
    expect(other).toMatchObject({ kind: 'too_large', source: 'tree', response: { recovery: undefined } });
    if (other.kind === 'too_large') expect(other.refusal).toEqual({ outcome: 'too_large', message: 'fixed_equipment_limit: 22/20', correlationId: 'target-test' });
    expect(targetStateOn(capped, 'A', 'item', asking(windowAt(160)))).toBe(other);
  });

  it('keeps a pivot refusal while only the tree window moves, and ends it when the pivot is asked something else', () => {
    const reply = limited();
    const input = (tree: MatrixAnswer, window: object) => ({ contextKey: 'A', axis: 'equipment' as const, tree, pivot: reply, request: asking(window) });
    const refusedTracks = nextTargetTracks(start(), input(null, windowAt(0)));
    const own = targetStateOn(refusedTracks, 'A', 'equipment', asking(windowAt(0)));
    // The pivot's request is its own params: the tree's window is no part of it.
    expect(own).toMatchObject({ kind: 'refused', source: 'pivot', response: reply, evidence: { request: requestOf(page) } });
    const ownAnswer = axisQueryStateOn(refusedTracks, 'A', 'equipment', asking(windowAt(0)));
    expect(ownAnswer).toMatchObject({ kind: 'refused', source: 'pivot', response: reply });
    for (const other of otherWindows) {
      expect(targetStateOn(refusedTracks, 'A', 'equipment', asking(other))).toBe(own);
      expect(axisQueryStateOn(refusedTracks, 'A', 'equipment', asking(other))).toBe(ownAnswer);
      expect(refusalOf(own, 'equipment', asking(other))).toMatchObject({ outcome: 'timeout' });
      expect(nextTargetTracks(refusedTracks, input(null, other))).toBe(refusedTracks);
    }
    const searched = asking(windowAt(0), { ...page, q: 'pump' });
    expect(targetStateOn(refusedTracks, 'A', 'equipment', searched)).toEqual({ kind: 'pending' });
    expect(axisQueryStateOn(refusedTracks, 'A', 'equipment', searched)).toEqual({ kind: 'pending' });
    expect(refusalOf(own, 'equipment', searched)).toBeNull();

    // A tree denial that closes the equipment axis is the tree's answer to its own window; the pivot's list is not.
    const denied = nextTargetTracks(start(), { contextKey: 'A', axis: 'equipment', tree: forbiddenAnswer, pivot: answer('ok', pivotAccepted), request: asking(windowAt(0)) });
    expect(targetStateOn(denied, 'A', 'equipment', asking(windowAt(0)))).toMatchObject({ kind: 'refused', source: 'tree', refusal: { outcome: 'forbidden' } });
    expect(targetStateOn(denied, 'A', 'equipment', asking(windowAt(80)))).toEqual({ kind: 'pending' });
    expect(membershipEquipment(axisQueryStateOn(denied, 'A', 'equipment', asking(windowAt(80))), 'equipment')).toEqual(pivotAccepted);
  });
});
