import { describe, expect, it } from 'vitest';
import { filtersForView, moveErrors, questPresentation, originPeriod, createErrors, mapCreateFieldErrors } from './model';
import { COPY } from './messages';

describe('improvement item screen contracts', () => {
  it('keeps done items in my assignments and excludes verified/dropped', () => {
    expect(filtersForView('mine')).toEqual([{ id: 'assignee', op: 'in', value: ['me'] }, { id: 'status', op: 'notIn', value: ['verified', 'dropped'] }]);
    expect(filtersForView('all')).toEqual([]);
    expect(filtersForView('unlinked')).toEqual([{ id: 'questLinked', op: 'in', value: ['false'] }]);
  });
  it.each([
    ['in_progress', {}, ['action']], ['done', { action: 'fix' }, ['actionDate']],
    ['verified', {}, ['effect']], ['dropped', {}, ['reason']], ['reopen', {}, ['reason']],
    ['verified', { effect: 'effective' }, []], ['reopen', { reason: 'again' }, []],
  ] as const)('validates %s before confirmation', (move, draft, expected) => {
    expect(moveErrors(move, draft)).toEqual(expected);
  });
  it('refuses an empty problem and requires an origin or target', () => {
    expect(createErrors({ problem: '  ', origin: null, targets: [] })).toEqual(['problem', 'origin']);
    expect(createErrors({ problem: 'problem', origin: { menuId: 'cycle-time', context: {} }, targets: [] })).toEqual([]);
  });
  it.each(['not_found', 'unavailable', 'forbidden'] as const)('keeps the Quest snapshot for %s without a link', state => {
    expect(questPresentation(state, 'saved title', null)).toMatchObject({ title: 'saved title' });
  });
  it('uses the current Quest title only on ok', () => {
    expect(questPresentation('ok', 'old', { id: 'Q1', title: 'current', status: 'Active' })).toMatchObject({ title: 'current' });
  });
  it('shows both wall-clock endpoints as KST, separately from action date', () => {
    expect(originPeriod({ from: '2026-11-01T00:00', to: '2026-11-05T00:00' }, 'ko')).toBe('2026-11-01 00:00 – 2026-11-05 00:00 KST');
    expect(originPeriod({ from: '2026-11-01T00:00:15', to: '2026-11-05T12:30:45' }, 'en')).toBe('2026-11-01 00:00:15 – 2026-11-05 12:30:45 KST');
  });
  it('falls back to the unknown label per endpoint when a stored origin string is not a valid wall-clock date', () => {
    expect(originPeriod({ from: 'not-a-date', to: '2026-11-05T00:00:00' }, 'ko')).toBe('시작 미상 – 2026-11-05 00:00:00 KST');
    expect(originPeriod({ from: '2026-11-01T00:00', to: '2026-02-30T00:00:00' }, 'en')).toBe('2026-11-01 00:00 – Unknown end KST');
    expect(originPeriod({ from: '2026-11-01T00:00:00Z', to: '' }, 'ko')).toBe('시작 미상 – 종료 미상 KST');
    expect(originPeriod({}, 'en')).toBe('Unknown start – Unknown end KST');
  });
  it('C12: maps only targets, targets.<i>, and targets.<i>.{kind,externalKey,displayName}, including required on targets.<i>', () => {
    const unknownChild = mapCreateFieldErrors(
      [{ path: ['targets', '0', 'newField'], code: 'malformed' }],
      ['equipment:EQ1'],
      COPY.ko,
    );
    expect(unknownChild.hasGeneral).toBe(true);
    expect(Object.keys(unknownChild.targets)).toHaveLength(0);

    const deepChild = mapCreateFieldErrors(
      [{ path: ['targets', '0', 'kind', 'extra'], code: 'malformed' }],
      ['equipment:EQ1'],
      COPY.ko,
    );
    expect(deepChild.hasGeneral).toBe(true);
    expect(Object.keys(deepChild.targets)).toHaveLength(0);

    const rowRequired = mapCreateFieldErrors(
      [{ path: ['targets', '0'], code: 'required' }],
      ['equipment:EQ1'],
      COPY.ko,
    );
    expect(rowRequired.hasGeneral).toBe(false);
    expect(rowRequired.targets).toEqual({ 'equipment:EQ1': COPY.ko.targetFieldRequired });
  });
});
