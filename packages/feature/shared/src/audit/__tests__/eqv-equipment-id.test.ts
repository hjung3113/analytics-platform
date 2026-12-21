import { EQUIPMENT_ID_MAX, EQUIPMENT_ID_PATTERN, isEquipmentId } from '@ap/contracts';
import { describe, expect, it } from 'vitest';

import {
  EQV_AUDIT_EQUIPMENT_ID_MAX,
  EQV_AUDIT_EQUIPMENT_ID_PATTERN,
  eqvAliasRulesDetailSchema,
  eqvEquipmentRegisteredDetailSchema,
  eqvMappingPublishedDetailSchema,
  eqvSampleWindowImportedDetailSchema,
  eqvSampleWindowReplacedDetailSchema,
  eqvSampleWindowRetiredDetailSchema,
} from '../eqv.js';

const HASH = `sha256:${'a'.repeat(64)}`;
const UUID = '6f9619ff-8b86-4d11-b42d-00c04fc964ff';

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

describe('eqv audit detail schemas equipment ID rule (#3448)', () => {
  it.each(CASES)('accepts/refuses equipmentId=%j -> %s across all eqv audit schemas', (equipmentId, accepted) => {
    expect(eqvAliasRulesDetailSchema.safeParse({ level: 'equipment', equipmentId, version: 1 }).success).toBe(accepted);
    expect(eqvMappingPublishedDetailSchema.safeParse({ equipmentId, mappingHash: HASH, layoutRevision: HASH, effectiveFrom: '2026-01-02T03:04:05.678' }).success).toBe(accepted);
    expect(eqvSampleWindowImportedDetailSchema.safeParse({ equipmentId, windowHash: HASH, state: 'active' }).success).toBe(accepted);
    expect(eqvSampleWindowReplacedDetailSchema.safeParse({ equipmentId, activeHash: HASH, replacedHash: HASH }).success).toBe(accepted);
    expect(eqvSampleWindowRetiredDetailSchema.safeParse({ equipmentId, windowHash: HASH }).success).toBe(accepted);
    expect(eqvEquipmentRegisteredDetailSchema.safeParse({ equipmentId, vendorId: UUID, modelId: UUID }).success).toBe(accepted);
  });

  it('pins EQV audit equipment ID constants to @ap/contracts', () => {
    expect(EQV_AUDIT_EQUIPMENT_ID_MAX).toBe(EQUIPMENT_ID_MAX);
    expect(EQV_AUDIT_EQUIPMENT_ID_PATTERN.source).toBe(EQUIPMENT_ID_PATTERN.source);
    expect(EQV_AUDIT_EQUIPMENT_ID_PATTERN.flags).toBe(EQUIPMENT_ID_PATTERN.flags);
  });

  it.each(CASES)('agrees with @ap/contracts isEquipmentId(%j) across all eqv audit schemas', (equipmentId) => {
    const expected = isEquipmentId(equipmentId);
    expect(eqvAliasRulesDetailSchema.safeParse({ level: 'equipment', equipmentId, version: 1 }).success).toBe(expected);
    expect(eqvMappingPublishedDetailSchema.safeParse({ equipmentId, mappingHash: HASH, layoutRevision: HASH, effectiveFrom: '2026-01-02T03:04:05.678' }).success).toBe(expected);
    expect(eqvSampleWindowImportedDetailSchema.safeParse({ equipmentId, windowHash: HASH, state: 'active' }).success).toBe(expected);
    expect(eqvSampleWindowReplacedDetailSchema.safeParse({ equipmentId, activeHash: HASH, replacedHash: HASH }).success).toBe(expected);
    expect(eqvSampleWindowRetiredDetailSchema.safeParse({ equipmentId, windowHash: HASH }).success).toBe(expected);
    expect(eqvEquipmentRegisteredDetailSchema.safeParse({ equipmentId, vendorId: UUID, modelId: UUID }).success).toBe(expected);
  });
});
