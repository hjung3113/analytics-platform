import { describe, expect, it } from 'vitest';
import { emptyGlobal, type GlobalContext } from '@ap/contracts';
import { equipmentClearHolds, isConclusivePopulation, type EquipmentClearCurrent, type EquipmentClearOpening } from '../equipmentNotice';

const baseGlobal: GlobalContext = {
  ...emptyGlobal,
  scopeId: 'MEM',
  from: '2026-09-19T09:00:00',
  to: '2026-09-26T09:00:00',
  roomNames: ['ETCH', 'PHOTO'],
  lineNames: ['L1', 'L2'],
  prcGroups: ['PG1', 'PG2'],
  condition: { stgroup: ['SG1', 'SG2'], team: ['T1', 'T2'] },
  membershipBasis: 'asOf',
  selection: ['EQ1', 'EQ2'],
  lotIds: ['LOT1', 'LOT2'],
  ppid: 'PP1',
  recipeIds: ['R1', 'R2'],
  metricId: 'M1',
  metricVersion: '1',
};

const baseOpening: EquipmentClearOpening = {
  userId: 'u1',
  revision: 1,
  global: baseGlobal,
  typeId: 'PM',
  motionId: 'Chuck',
  moduleId: 'PM1',
};

const baseCurrent: EquipmentClearCurrent = {
  ...baseOpening,
  selectedEquipment: [],
};

describe('equipmentClearHolds', () => {
  it('returns false when no opening is recorded', () => {
    expect(equipmentClearHolds(null, baseCurrent)).toBe(false);
  });

  it.each<[string, GlobalContext]>([
    ['reversed GlobalContext key order', Object.fromEntries(Object.entries(baseGlobal).reverse()) as GlobalContext],
    ['reversed nested Condition axis order', { ...baseGlobal, condition: { team: ['T1', 'T2'], stgroup: ['SG1', 'SG2'] } }],
    ['reordered and duplicated Condition values', { ...baseGlobal, condition: { team: ['T2', 'T1', 'T2'], stgroup: ['SG2', 'SG1', 'SG1'] } }],
    ['reordered and duplicated roomNames', { ...baseGlobal, roomNames: ['PHOTO', 'ETCH', 'PHOTO'] }],
    ['reordered and duplicated lineNames', { ...baseGlobal, lineNames: ['L2', 'L1', 'L1'] }],
    ['reordered and duplicated prcGroups', { ...baseGlobal, prcGroups: ['PG2', 'PG1', 'PG2'] }],
    ['reordered and duplicated selection', { ...baseGlobal, selection: ['EQ2', 'EQ1', 'EQ1'] }],
    ['reordered and duplicated lotIds', { ...baseGlobal, lotIds: ['LOT2', 'LOT1', 'LOT2'] }],
    ['reordered and duplicated recipeIds', { ...baseGlobal, recipeIds: ['R2', 'R1', 'R1'] }],
  ])('holds across non-semantic form differences: %s', (_label, variant) => {
    const opened: EquipmentClearOpening = { ...baseOpening, global: variant };
    expect(equipmentClearHolds(opened, baseCurrent)).toBe(true);
    expect(equipmentClearHolds(baseOpening, { ...baseCurrent, global: variant })).toBe(true);
  });

  it.each<[string, Partial<EquipmentClearCurrent>]>([
    ['different userId', { userId: 'u2' }],
    ['different revision', { revision: 2 }],
    ['different typeId', { typeId: 'TM' }],
    ['different motionId', { motionId: 'Lift' }],
    ['different moduleId', { moduleId: 'PM2' }],
    ['non-empty selectedEquipment', { selectedEquipment: ['PHOTO0105'] }],
    ['different scopeId', { global: { ...baseGlobal, scopeId: 'FDRY' } }],
    ['different from', { global: { ...baseGlobal, from: '2026-09-20T09:00:00' } }],
    ['different to', { global: { ...baseGlobal, to: '2026-09-25T09:00:00' } }],
    ['different roomNames', { global: { ...baseGlobal, roomNames: ['PHOTO'] } }],
    ['different lineNames', { global: { ...baseGlobal, lineNames: ['L1'] } }],
    ['different prcGroups', { global: { ...baseGlobal, prcGroups: ['PG1'] } }],
    ['different condition value', { global: { ...baseGlobal, condition: { stgroup: ['SG1'], team: ['T1', 'T2'] } } }],
    ['different membershipBasis', { global: { ...baseGlobal, membershipBasis: null } }],
    ['different selection', { global: { ...baseGlobal, selection: ['EQ1'] } }],
    ['different lotIds', { global: { ...baseGlobal, lotIds: ['LOT1'] } }],
    ['different ppid', { global: { ...baseGlobal, ppid: 'PP2' } }],
    ['different recipeIds', { global: { ...baseGlobal, recipeIds: ['R1'] } }],
    ['different metricVersion', { global: { ...baseGlobal, metricVersion: '2' } }],
  ])('ends the notice on a real change: %s', (_label, patch) => {
    expect(equipmentClearHolds(baseOpening, { ...baseCurrent, ...patch })).toBe(false);
  });
});

describe('isConclusivePopulation', () => {
  it.each([
    ['undefined', undefined, false],
    ['null', null, false],
    ['error outcome', { outcome: 'error' as const, assessments: [] }, false],
    ['forbidden outcome', { outcome: 'forbidden' as const, assessments: [] }, false],
    ['timeout outcome', { outcome: 'timeout' as const, assessments: [] }, false],
    ['too_large outcome', { outcome: 'too_large' as const, assessments: [] }, false],
    ['ok outcome', { outcome: 'ok' as const, assessments: [] }, true],
    ['plain empty outcome', { outcome: 'empty' as const, assessments: [{ kind: 'collection' as const, state: 'clear' as const }] }, true],
    ['empty with unknown assessment', { outcome: 'empty' as const, assessments: [{ kind: 'collection' as const, state: 'unknown' as const }] }, true],
    ['empty with confirmed assessment that does not explain empty', { outcome: 'empty' as const, assessments: [{ kind: 'collection' as const, state: 'confirmed' as const, explainsEmpty: false }] }, true],
    ['empty with confirmed collection cause', { outcome: 'empty' as const, assessments: [{ kind: 'collection' as const, state: 'confirmed' as const, explainsEmpty: true }] }, false],
    ['empty with confirmed coverage cause', { outcome: 'empty' as const, assessments: [{ kind: 'coverage' as const, state: 'confirmed' as const, explainsEmpty: true }] }, false],
  ])('%s -> %s', (_label, response, expected) => {
    expect(isConclusivePopulation(response)).toBe(expected);
  });
});
