import { describe, expect, it } from 'vitest';
import { EQUIPMENT_ID_MAX, EQUIPMENT_ID_PATTERN, isEquipmentId } from '@ap/contracts';

const CASES: readonly [string, boolean][] = [
  ['PM01', true],
  ['pm01Ab', true],
  ['A', true],
  ['ABCDEFGHIJ', true],
  ['ABCDEFGHIJK', false],
  ['', false],
  ['PHOTO.0103', false],
  ['MEM-PHOTO', false],
  ['EQ_1', false],
  [' PM01', false],
  ['설비1', false],
];

describe('equipment ID contract (#3448)', () => {
  it('fixes the platform rule at 1–10 ASCII letters and digits', () => {
    expect(EQUIPMENT_ID_MAX).toBe(10);
    expect(EQUIPMENT_ID_PATTERN.source).toBe('^[A-Za-z0-9]{1,10}$');
    expect(EQUIPMENT_ID_PATTERN.flags).toBe('');
  });

  it.each(CASES)('isEquipmentId(%j) and EQUIPMENT_ID_PATTERN.test(%j) -> %s', (value, accepted) => {
    expect(isEquipmentId(value)).toBe(accepted);
    expect(EQUIPMENT_ID_PATTERN.test(value)).toBe(accepted);
  });

  it.each([null, undefined, 123, {}, ['PM01']] as const)('rejects non-string %j', (value) => {
    expect(isEquipmentId(value)).toBe(false);
  });
});
