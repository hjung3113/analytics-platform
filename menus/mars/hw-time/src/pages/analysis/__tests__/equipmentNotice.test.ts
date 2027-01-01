import { describe, expect, it } from 'vitest';
import { emptyGlobal, type GlobalContext, type Pair } from '@ap/contracts';
import { equipmentClearHolds, equipmentClearOpening, isConclusivePopulation } from '../equipmentNotice';

const global: GlobalContext = {
  ...emptyGlobal, scopeId: 'MEM', from: '2026-09-19T09:00:00', to: '2026-09-26T09:00:00', roomNames: ['ETCH', 'PHOTO'],
  condition: { stgroup: ['SG1', 'SG2'], team: ['T1', 'T2'] }, membershipBasis: 'asOf',
};
const page: Pair[] = [['moduleType', 'PM'], ['drillMotion', 'Chuck'], ['drillModule', 'PM1']];
const opened = equipmentClearOpening('u1', { global, page });
const holds = (next: Partial<GlobalContext>, pairs: Pair[] = page, owner = 'u1') => equipmentClearHolds(opened, owner, { ...global, ...next }, pairs);

describe('equipmentClearHolds', () => {
  it('needs an opening', () => expect(equipmentClearHolds(null, 'u1', global, page)).toBe(false));

  it.each<[string, Partial<GlobalContext>, Pair[]]>([
    ['the same address', {}, page],
    ['condition axes in another order', { condition: { team: ['T1', 'T2'], stgroup: ['SG1', 'SG2'] } }, page],
    ['set values in another order', { roomNames: ['PHOTO', 'ETCH'], condition: { stgroup: ['SG2', 'SG1'], team: ['T2', 'T1'] } }, page],
    ['page keys in another order', {}, [...page].reverse()],
    ['a pin the workspace dropped or kept', {}, [...page, ['pins', 'retired']]],
  ])('holds at %s', (_name, next, pairs) => expect(holds(next, pairs)).toBe(true));

  it.each<[string, Partial<GlobalContext>, Pair[]]>([
    ['another period', { from: '2026-09-20T09:00:00' }, page],
    ['another condition value', { condition: { stgroup: ['SG1'], team: ['T1', 'T2'] } }, page],
    ['another drill', {}, [page[0]!, page[1]!, ['drillModule', 'PM2']]],
    ['a module check', {}, [...page, ['module', 'PM2']]],
    ['picked equipment', {}, [...page, ['motionEquipment', 'PHOTO0105']]],
    ['a key no rule here knows', {}, [...page, ['laterKey', '1']]],
  ])('ends at %s', (_name, next, pairs) => expect(holds(next, pairs)).toBe(false));

  it('ends with its session', () => expect(holds({}, page, 'u2')).toBe(false));
});

describe('isConclusivePopulation', () => {
  const unknown = { kind: 'collection', state: 'unknown', reason: 'source_unavailable' } as const;
  const clear = { kind: 'coverage', state: 'clear', statusSource: 'collector', observedAt: '2026-09-26T09:00:00Z' } as const;
  const partial = { kind: 'coverage', state: 'confirmed', statusSource: 'upstream-routing' } as const;
  it.each([
    ['no answer', undefined, false],
    ['a refusal', { outcome: 'forbidden', assessments: [] } as const, false],
    ['a failure', { outcome: 'timeout', assessments: [] } as const, false],
    ['rows', { outcome: 'ok', assessments: [clear] } as const, true],
    ['no rows', { outcome: 'empty', assessments: [clear] } as const, true],
    ['no rows, the check could not run', { outcome: 'empty', assessments: [unknown] } as const, true],
    ['rows with part of the data missing', { outcome: 'ok', assessments: [partial] } as const, false],
    ['no rows because data is missing', { outcome: 'empty', assessments: [{ ...partial, explainsEmpty: true }] } as const, false],
  ])('%s', (_name, response, expected) => expect(isConclusivePopulation(response && { ...response, assessments: [...response.assessments] })).toBe(expected));
});
