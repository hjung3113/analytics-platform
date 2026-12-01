import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { aliasMetadataFileSchema, equipmentRecordSchema, observedInventorySchema } from '../src/index.js';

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

describe('@eqv/core equipment ID rule (#3448)', () => {
  it.each(CASES)('equipmentRecordSchema accepts/refuses equipmentId=%j -> %s', (equipmentId, accepted) => {
    expect(equipmentRecordSchema.safeParse({ schemaVersion: '0.4', equipmentId, maker: 'synth-maker', model: 'model_1.0' }).success).toBe(accepted);
  });

  it('keeps the existing maker and model name rule (allows hyphens, dots and underscores)', () => {
    expect(equipmentRecordSchema.safeParse({ schemaVersion: '0.4', equipmentId: 'PM01', maker: 'synth-maker.co', model: 'model_v1-a' }).success).toBe(true);
  });

  it.each(CASES)('observedInventorySchema accepts/refuses equipmentId=%j -> %s', (equipmentId, accepted) => {
    expect(
      observedInventorySchema.safeParse({
        equipmentId,
        from: '2026-01-01T00:00:00.000',
        to: '2026-01-02T00:00:00.000',
        aliases: [],
        transfers: [],
      }).success,
    ).toBe(accepted);
  });

  it.each(CASES)('aliasMetadataFileSchema accepts/refuses equipmentId=%j -> %s', (equipmentId, accepted) => {
    expect(
      aliasMetadataFileSchema.safeParse({
        schemaVersion: '0.4',
        equipmentId,
        aliases: [],
      }).success,
    ).toBe(accepted);
  });

  it('keeps observed-inventory and alias-metadata JSON Schema snapshots in sync', () => {
    for (const [name, schema] of [
      ['observed-inventory', observedInventorySchema],
      ['alias-metadata', aliasMetadataFileSchema],
    ] as const) {
      const actual = `${JSON.stringify(z.toJSONSchema(schema), null, 2)}\n`;
      const snapshot = readFileSync(new URL(`../schema/${name}.schema.json`, import.meta.url), 'utf8');
      expect(actual, name).toBe(snapshot);
    }
  });
});
