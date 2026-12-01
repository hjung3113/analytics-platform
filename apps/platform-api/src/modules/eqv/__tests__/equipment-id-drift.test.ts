import { EQUIPMENT_ID_MAX, EQUIPMENT_ID_PATTERN, isEquipmentId } from '@ap/contracts';
import {
  EQV_AUDIT_EQUIPMENT_ID_MAX,
  EQV_AUDIT_EQUIPMENT_ID_PATTERN,
  eqvEquipmentRegisteredDetailSchema,
} from '@ap/feature-shared';
import { describe, expect, it } from 'vitest';

import {
  EQUIPMENT_ID_MAX as SERVER_MAX,
  EQUIPMENT_ID_PATTERN as SERVER_PATTERN,
  isEquipmentId as serverIsEquipmentId,
} from '../domain/mapping-checks.js';
import {
  EQUIPMENT_ID_MAX as WINDOW_MAX,
  REGISTER_EQUIPMENT_ID_PATTERN,
} from '../domain/window-checks.js';

const UUID = '6f9619ff-8b86-4d11-b42d-00c04fc964ff';
const CASES = [
  'PM01',
  'pm01Ab',
  'A',
  'ABCDEFGHIJ',
  'ABCDEFGHIJK',
  '',
  'PHOTO.0103',
  'MEM-PHOTO',
  'EQ_1',
  ' PM01',
  '설비1',
] as const;

// Server runtime and @ap/feature-shared may not import @ap/contracts (boundary rule 11); this test pins both copies to the contract.
describe('equipment ID rule drift against @ap/contracts (#3448)', () => {
  it('pins the server EQV copy to @ap/contracts and shares one server copy across mapping and window checks', () => {
    expect(SERVER_MAX).toBe(EQUIPMENT_ID_MAX);
    expect(SERVER_PATTERN.source).toBe(EQUIPMENT_ID_PATTERN.source);
    expect(SERVER_PATTERN.flags).toBe(EQUIPMENT_ID_PATTERN.flags);
    expect(WINDOW_MAX).toBe(SERVER_MAX);
    expect(REGISTER_EQUIPMENT_ID_PATTERN).toBe(SERVER_PATTERN);
  });

  it('pins the @ap/feature-shared audit copy to @ap/contracts', () => {
    expect(EQV_AUDIT_EQUIPMENT_ID_MAX).toBe(EQUIPMENT_ID_MAX);
    expect(EQV_AUDIT_EQUIPMENT_ID_PATTERN.source).toBe(EQUIPMENT_ID_PATTERN.source);
    expect(EQV_AUDIT_EQUIPMENT_ID_PATTERN.flags).toBe(EQUIPMENT_ID_PATTERN.flags);
  });

  it.each(CASES)('agrees with @ap/contracts isEquipmentId(%j)', (value) => {
    const expected = isEquipmentId(value);
    expect(serverIsEquipmentId(value)).toBe(expected);
    expect(eqvEquipmentRegisteredDetailSchema.safeParse({ equipmentId: value, vendorId: UUID, modelId: UUID }).success).toBe(expected);
  });
});
