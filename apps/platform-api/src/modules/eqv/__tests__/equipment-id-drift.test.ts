import { EQUIPMENT_ID_MAX, EQUIPMENT_ID_PATTERN, isEquipmentId } from '@ap/contracts';
import {
  EQV_AUDIT_EQUIPMENT_ID_MAX,
  EQV_AUDIT_EQUIPMENT_ID_PATTERN,
  eqvEquipmentRegisteredDetailSchema,
} from '@ap/feature-shared';
import { getTableConfig, PgDialect } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

import { equipment } from '../../../db/schema/eqv.js';
import { defined } from '../../../test-support/defined.js';
import {
  EQUIPMENT_ID_MAX as SERVER_MAX,
  EQUIPMENT_ID_PATTERN as SERVER_PATTERN,
  isEquipmentId as serverIsEquipmentId,
} from '../domain/mapping-checks.js';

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

// Server runtime and @ap/feature-shared may not import values from @ap/contracts (boundary rule 11); this test pins both copies to the contract.
describe('equipment ID rule drift against @ap/contracts (#3448)', () => {
  it('pins the server EQV copy to @ap/contracts', () => {
    expect(SERVER_MAX).toBe(EQUIPMENT_ID_MAX);
    expect(SERVER_PATTERN.source).toBe(EQUIPMENT_ID_PATTERN.source);
    expect(SERVER_PATTERN.flags).toBe(EQUIPMENT_ID_PATTERN.flags);
  });

  it('pins the @ap/feature-shared audit copy to @ap/contracts', () => {
    expect(EQV_AUDIT_EQUIPMENT_ID_MAX).toBe(EQUIPMENT_ID_MAX);
    expect(EQV_AUDIT_EQUIPMENT_ID_PATTERN.source).toBe(EQUIPMENT_ID_PATTERN.source);
    expect(EQV_AUDIT_EQUIPMENT_ID_PATTERN.flags).toBe(EQUIPMENT_ID_PATTERN.flags);
  });

  it('pins the DB CHECK pattern on eqv.equipment.equipment_id to @ap/contracts (#3468)', () => {
    const name = 'equipment_equipment_id_check';
    const check = defined(getTableConfig(equipment).checks.find((check) => check.name === name), name);
    expect(new PgDialect().sqlToQuery(check.value).sql).toBe(
      `"eqv"."equipment"."equipment_id" ~ '${EQUIPMENT_ID_PATTERN.source}'`,
    );
  });

  it.each(CASES)('agrees with @ap/contracts isEquipmentId(%j)', (value) => {
    const expected = isEquipmentId(value);
    expect(serverIsEquipmentId(value)).toBe(expected);
    expect(eqvEquipmentRegisteredDetailSchema.safeParse({ equipmentId: value, vendorId: UUID, modelId: UUID }).success).toBe(expected);
  });
});
