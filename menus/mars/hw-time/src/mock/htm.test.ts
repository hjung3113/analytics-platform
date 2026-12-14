import { describe, expect, it } from 'vitest';
import { rollUpHtm } from '../endpoints';
import { htmBounds, judge, rollUp } from './htm';

describe('mock HTM judging', () => {
  it('judges only the demo type and rolls a Module up to its worst Motion', () => {
    expect(htmBounds('PM', 'Chuck')).toBeNull();
    expect(judge('PM', 'Chuck', 3)).toEqual({ value: 3, lower: null, upper: null, status: 'unjudgeable', reason: 'recipe-unsplit' });
    expect(judge('LK', 'Pump', 9).status).toBe('over');
    expect(judge('LK', 'Pump', 1).status).toBe('under');
    expect(judge('LK', 'Pump', 3).status).toBe('normal');
    expect(rollUp(10, [judge('LK', 'Pump', 3), judge('LK', 'Vent', 1)]).status).toBe('under');
    expect(rollUp(10, [judge('LK', 'Pump', 9), judge('LK', 'Vent', 1)]).status).toBe('over');
    expect(rollUp(10, [judge('PM', 'Pump', 9)]).reason).toBe('recipe-unsplit');
    expect(judge('LK', 'Pump', null)).toEqual({ value: null, lower: 2.4, upper: 4, status: 'unjudgeable', reason: 'not-measured' });
    expect(judge('PM', 'Chuck', null)).toEqual({ value: null, lower: null, upper: null, status: 'unjudgeable', reason: 'recipe-unsplit' });
  });

  it('rolls a partly measured Module up to unjudgeable while keeping over/under and valued no-criteria rules', () => {
    const normal = judge('LK', 'Pump', 3);
    const notMeasured = judge('LK', 'Vent', null);
    const noCriteriaWithValue = { value: 3.5, lower: null, upper: null, status: 'unjudgeable' as const, reason: 'no-criteria' as const };
    const noCriteriaNull = { value: null, lower: null, upper: null, status: 'unjudgeable' as const, reason: 'no-criteria' as const };

    expect(rollUp(null, [normal, notMeasured])).toEqual({
      value: null, lower: null, upper: null, status: 'unjudgeable', reason: 'not-measured', partial: true,
    });
    expect(rollUp(null, [notMeasured, judge('LK', 'DoorOpen', null)])).toEqual({
      value: null, lower: null, upper: null, status: 'unjudgeable', reason: 'not-measured',
    });
    expect(rollUp(null, [judge('LK', 'Pump', 9), notMeasured]).status).toBe('over');
    expect(rollUp(null, [judge('LK', 'Pump', 1), notMeasured]).status).toBe('under');
    expect(rollUp(6.5, [normal, noCriteriaWithValue]).status).toBe('normal');
    expect(rollUp(null, [normal, noCriteriaNull])).toEqual({
      value: null, lower: null, upper: null, status: 'unjudgeable', reason: 'no-criteria',
    });
    expect(rollUp(null, [judge('PM', 'Pump', 3), judge('PM', 'Vent', null)]).reason).toBe('recipe-unsplit');
  });

  it('chooses reason independently of value-sensitive status priority and keeps reasonless responses plain', () => {
    const normal = judge('LK', 'Pump', 3);
    const notMeasured = judge('LK', 'Vent', null);
    const noCriteriaWithValue = { value: 3.5, lower: null, upper: null, status: 'unjudgeable' as const, reason: 'no-criteria' as const };
    const recipeUnsplitWithValue = { value: 3.5, lower: null, upper: null, status: 'unjudgeable' as const, reason: 'recipe-unsplit' as const };
    const reasonless = { value: null, lower: null, upper: null, status: 'unjudgeable' as const };

    expect(rollUpHtm(null, [normal, notMeasured, noCriteriaWithValue])).toEqual({
      value: null, lower: null, upper: null, status: 'unjudgeable', reason: 'no-criteria',
    });
    expect(rollUpHtm(null, [normal, notMeasured, recipeUnsplitWithValue])).toEqual({
      value: null, lower: null, upper: null, status: 'unjudgeable', reason: 'recipe-unsplit',
    });
    expect(rollUpHtm(null, [reasonless])).toEqual({
      value: null, lower: null, upper: null, status: 'unjudgeable',
    });
    expect(rollUpHtm(null, [normal, reasonless])).toEqual({
      value: null, lower: null, upper: null, status: 'unjudgeable',
    });
    expect(rollUpHtm(null, [])).toEqual({
      value: null, lower: null, upper: null, status: 'unjudgeable',
    });
    expect(rollUpHtm(6.5, [normal, noCriteriaWithValue])).toEqual({
      value: 6.5, lower: null, upper: null, status: 'normal',
    });
  });
});
