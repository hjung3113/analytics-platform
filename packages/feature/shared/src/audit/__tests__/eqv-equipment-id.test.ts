import { EQUIPMENT_ID_MAX, EQUIPMENT_ID_PATTERN, isEquipmentId } from '@ap/contracts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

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

const CASES: readonly [unknown, boolean][] = [
  ['PM01', true],
  ['pm01Ab', true],
  ['A', true],
  ['1', true],
  ['ABCDEFGHIJ', true],
  ['ABCDEFGHIJK', false],
  ['', false],
  ['PHOTO.0103', false],
  ['MEM-PHOTO', false],
  ['EQ_1', false],
  [' PM01', false],
  ['설비1', false],
  [1, false],
  [null, false],
];

describe('eqv audit detail schemas equipment ID rule (#3448)', () => {
  it.each(CASES)('accepts/refuses equipmentId=%j -> %s across all eqv audit schemas and agrees with @ap/contracts', (equipmentId, accepted) => {
    expect(accepted).toBe(isEquipmentId(equipmentId));
    expect(eqvAliasRulesDetailSchema.safeParse({ level: 'equipment', equipmentId, version: 1 }).success).toBe(accepted);
    expect(eqvMappingPublishedDetailSchema.safeParse({ equipmentId, mappingHash: HASH, layoutRevision: HASH, effectiveFrom: '2026-01-02T03:04:05.678' }).success).toBe(accepted);
    expect(eqvSampleWindowImportedDetailSchema.safeParse({ equipmentId, windowHash: HASH, state: 'active' }).success).toBe(accepted);
    expect(eqvSampleWindowReplacedDetailSchema.safeParse({ equipmentId, activeHash: HASH, replacedHash: HASH }).success).toBe(accepted);
    expect(eqvSampleWindowRetiredDetailSchema.safeParse({ equipmentId, windowHash: HASH }).success).toBe(accepted);
    expect(eqvEquipmentRegisteredDetailSchema.safeParse({ equipmentId, vendorId: UUID, modelId: UUID }).success).toBe(accepted);
  });

  it('pins EQV audit equipment ID constants and producer constraints to @ap/contracts', () => {
    expect(EQV_AUDIT_EQUIPMENT_ID_MAX).toBe(EQUIPMENT_ID_MAX);
    expect(EQV_AUDIT_EQUIPMENT_ID_PATTERN.source).toBe(EQUIPMENT_ID_PATTERN.source);
    expect(EQV_AUDIT_EQUIPMENT_ID_PATTERN.flags).toBe(EQUIPMENT_ID_PATTERN.flags);

    const fields = [
      ['eqvAliasRulesDetailSchema', eqvAliasRulesDetailSchema.shape.equipmentId.unwrap()],
      ['eqvMappingPublishedDetailSchema', eqvMappingPublishedDetailSchema.shape.equipmentId],
      ['eqvSampleWindowImportedDetailSchema', eqvSampleWindowImportedDetailSchema.shape.equipmentId],
      ['eqvSampleWindowReplacedDetailSchema', eqvSampleWindowReplacedDetailSchema.shape.equipmentId],
      ['eqvSampleWindowRetiredDetailSchema', eqvSampleWindowRetiredDetailSchema.shape.equipmentId],
      ['eqvEquipmentRegisteredDetailSchema', eqvEquipmentRegisteredDetailSchema.shape.equipmentId],
    ] as const;

    for (const [name, field] of fields) {
      expect(field, name).toBeInstanceOf(z.ZodString);
      expect(field._def.coerce, name).toBe(false);
      expect(field._def.checks, name).toEqual([
        { kind: 'min', value: 1 },
        { kind: 'max', value: EQUIPMENT_ID_MAX },
        { kind: 'regex', regex: EQUIPMENT_ID_PATTERN },
      ]);
    }
  });
});
