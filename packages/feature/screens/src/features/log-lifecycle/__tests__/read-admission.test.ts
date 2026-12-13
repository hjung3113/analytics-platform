import { describe, expect, it } from 'vitest';
import { combineAdmissions, nextStepDecision, readAdmission, type Admission } from '../readAdmission';

describe('readAdmission, combineAdmissions and nextStepDecision', () => {
  it('classifies read states into held, proving, or lost', () => {
    const match = (value: { id: string }) => value.id === 'p1';
    expect(readAdmission({ status: 'done', data: { id: 'p1' }, refreshing: false }, match)).toBe('held');
    expect(readAdmission({ status: 'done', data: { id: 'p1' }, refreshing: true }, match)).toBe('proving');
    expect(readAdmission({ status: 'loading', data: null, refreshing: true }, match)).toBe('proving');
    expect(readAdmission({ status: 'error', data: null, denied: false }, match)).toBe('proving');
    expect(readAdmission({ status: 'error', data: null, denied: true }, match)).toBe('lost');
    expect(readAdmission({ status: 'done', data: null }, match)).toBe('lost');
    expect(readAdmission({ status: 'done', data: { id: 'other' } }, match)).toBe('lost');
  });

  it.each<[Admission[], Admission]>([
    [['held'], 'held'],
    [['held', 'held'], 'held'],
    [['held', 'proving'], 'proving'],
    [['proving', 'proving'], 'proving'],
    [['held', 'lost'], 'lost'],
    [['proving', 'lost'], 'lost'],
    [['lost', 'held'], 'lost'],
  ])('combines %j into %s', (inputs, expected) => {
    expect(combineAdmissions(...inputs)).toBe(expected);
  });

  it.each<[Admission, boolean, 'send' | 'wait' | 'discard']>([
    ['held', true, 'send'],
    ['proving', true, 'wait'],
    ['lost', true, 'discard'],
    ['held', false, 'discard'],
    ['proving', false, 'discard'],
    ['lost', false, 'discard'],
  ])('decides (%s, active=%s) -> %s', (admission, active, expected) => {
    expect(nextStepDecision(admission, active)).toBe(expected);
  });
});
