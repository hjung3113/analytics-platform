import { EQUIPMENT_ID_MAX, EQUIPMENT_ID_PATTERN, isEquipmentId } from '@ap/contracts';
import {
  EQUIPMENT_ID_MAX as CORE_MAX,
  EQUIPMENT_ID_PATTERN as CORE_PATTERN,
  equipmentIdSchema,
} from '@eqv/core';
import { describe, expect, it } from 'vitest';

const CASES = [
  'PM01',
  'pm01Ab',
  'A',
  '1',
  'ABCDEFGHIJ',
  'ABCDEFGHIJK',
  '',
  'PHOTO.0103',
  'MEM-PHOTO',
  'EQ_1',
  ' PM01',
  '설비1',
  1,
  null,
  undefined,
] as const;

// @eqv/core imports no @ap/* (ADR-0132); this test pins its copy of the equipment ID rule to @ap/contracts.
describe('@eqv/core equipment ID rule drift against @ap/contracts (#3448)', () => {
  it('pins @eqv/core pattern and max length to @ap/contracts', () => {
    expect(CORE_MAX).toBe(EQUIPMENT_ID_MAX);
    expect(CORE_PATTERN.source).toBe(EQUIPMENT_ID_PATTERN.source);
    expect(CORE_PATTERN.flags).toBe(EQUIPMENT_ID_PATTERN.flags);
  });

  it.each(CASES)('agrees with @ap/contracts isEquipmentId(%j)', (value) => {
    expect(equipmentIdSchema.safeParse(value).success).toBe(isEquipmentId(value));
  });
});
