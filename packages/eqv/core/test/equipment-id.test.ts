import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  EQUIPMENT_ID_MAX,
  EQUIPMENT_ID_PATTERN,
  aliasMetadataFileSchema,
  aliasRulesFileSchema,
  bindingsFileSchema,
  equipmentIdSchema,
  equipmentRecordSchema,
  mappingVersionSchema,
  observedInventorySchema,
  occurrenceBatchSchema,
  sceneStateSchema,
  typeDictionaryFileSchema,
} from '../src/index.js';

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
  [undefined, false],
];

const TIGHTENED_CASES: readonly [unknown, boolean][] = [['EQ1', true], ['eq-1', false], ...CASES];
const HASH = `sha256:${'a'.repeat(64)}`;
const AT = '2026-01-01T00:00:00.000';
const TO = '2026-01-02T00:00:00.000';
const sampleOccurrence = (equipmentId: unknown) => ({
  id: 'occ-1',
  equipmentId,
  kind: 'VISIT' as const,
  start: { at: AT, seq: 1, evidence: 'observed' as const },
  end: null,
  synthetic: false,
  source: { parserContractVersion: 'v1', dataGeneration: 'g1' },
});
const sampleIssue = (equipmentId: unknown) => ({
  id: 'dqi-1',
  equipmentId,
  issueType: 'UnmatchedEnd',
  seq: 2,
  at: AT,
});
const sampleBatch = (ids: { batch?: unknown; occurrence?: unknown; issue?: unknown } = {}) => ({
  equipmentId: 'batch' in ids ? ids.batch : 'EQ1',
  from: AT,
  to: TO,
  timeDomain: 'site-synth',
  watermark: { seq: 2, at: AT },
  parserContractVersion: 'v1',
  dataGeneration: 'g1',
  occurrences: [sampleOccurrence('occurrence' in ids ? ids.occurrence : 'EQ1')],
  issues: [sampleIssue('issue' in ids ? ids.issue : 'EQ1')],
});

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
    expect(z.toJSONSchema(equipmentIdSchema), 'equipmentIdSchema').toEqual({
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      type: 'string',
      minLength: 1,
      maxLength: EQUIPMENT_ID_MAX,
      pattern: EQUIPMENT_ID_PATTERN.source,
    });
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

describe('@eqv/core mapping, occurrence and scene equipment IDs (#3468)', () => {
  it.each(TIGHTENED_CASES)('aliasRulesFileSchema (equipment scope) accepts/refuses equipmentId=%j -> %s', (equipmentId, accepted) => {
    expect(
      aliasRulesFileSchema.safeParse({
        schemaVersion: '0.4',
        scope: { level: 'equipment', equipmentId },
        rules: [],
      }).success,
    ).toBe(accepted);
  });

  it.each(TIGHTENED_CASES)('typeDictionaryFileSchema (equipment scope) accepts/refuses equipmentId=%j -> %s', (equipmentId, accepted) => {
    expect(
      typeDictionaryFileSchema.safeParse({
        schemaVersion: '0.4',
        scope: { level: 'equipment', equipmentId },
        entries: [],
      }).success,
    ).toBe(accepted);
  });

  it.each(TIGHTENED_CASES)('mappingVersionSchema accepts/refuses top-level and entry scope equipmentId=%j -> %s', (equipmentId, accepted) => {
    expect(
      mappingVersionSchema.safeParse({
        schemaVersion: '0.4',
        equipmentId,
        layoutId: 'sample-layout',
        entries: [],
        hash: HASH,
      }).success,
    ).toBe(accepted);
    expect(
      mappingVersionSchema.safeParse({
        schemaVersion: '0.4',
        equipmentId: 'EQ1',
        layoutId: 'sample-layout',
        entries: [{ alias: 'PM1', target: { ignore: true }, certainty: 'verified', rule: { scope: { level: 'equipment', equipmentId }, ruleId: 'r-1' } }],
        hash: HASH,
      }).success,
    ).toBe(accepted);
  });

  it.each(TIGHTENED_CASES)('bindingsFileSchema accepts/refuses equipmentId=%j -> %s', (equipmentId, accepted) => {
    expect(
      bindingsFileSchema.safeParse({
        schemaVersion: '0.4',
        equipmentId,
        bindings: [],
      }).success,
    ).toBe(accepted);
  });

  it.each(TIGHTENED_CASES)('occurrenceBatchSchema accepts/refuses batch, occurrence and issue equipmentId=%j -> %s', (equipmentId, accepted) => {
    expect(occurrenceBatchSchema.safeParse(sampleBatch({ batch: equipmentId })).success).toBe(accepted);
    expect(occurrenceBatchSchema.safeParse(sampleBatch({ occurrence: equipmentId })).success).toBe(accepted);
    expect(occurrenceBatchSchema.safeParse(sampleBatch({ issue: equipmentId })).success).toBe(accepted);
  });

  it.each(TIGHTENED_CASES)('sceneStateSchema accepts/refuses equipmentId=%j -> %s', (equipmentId, accepted) => {
    expect(
      sceneStateSchema.safeParse({
        equipmentId,
        at: AT,
        appliedSeq: null,
        binding: null,
        materials: [],
        components: [],
        markers: [],
      }).success,
    ).toBe(accepted);
  });

  const collectEquipmentIdNodes = (node: unknown, path = '$', out: [string, unknown][] = []): [string, unknown][] => {
    if (Array.isArray(node)) {
      node.forEach((item, index) => collectEquipmentIdNodes(item, `${path}[${index}]`, out));
    } else if (node !== null && typeof node === 'object') {
      const record = node as Record<string, unknown>;
      const props = record['properties'];
      if (props !== null && typeof props === 'object' && !Array.isArray(props) && 'equipmentId' in props) {
        out.push([`${path}.properties.equipmentId`, (props as Record<string, unknown>)['equipmentId']]);
      }
      for (const [key, value] of Object.entries(record)) {
        collectEquipmentIdNodes(value, `${path}.${key}`, out);
      }
    }
    return out;
  };

  it.each([
    ['alias-metadata', 1],
    ['alias-rules', 1],
    ['bindings', 1],
    ['layout', 0],
    ['mapping-version', 2],
    ['observed-inventory', 1],
    ['occurrence-batch', 3],
    ['scene-state', 1],
    ['type-dictionary', 1],
  ] as const)('enforces equipment ID type, minLength, maxLength and pattern on every node in %s.schema.json', (name, expectedCount) => {
    const schema: unknown = JSON.parse(readFileSync(new URL(`../schema/${name}.schema.json`, import.meta.url), 'utf8'));
    const nodes = collectEquipmentIdNodes(schema);
    expect(nodes).toHaveLength(expectedCount);
    for (const [path, value] of nodes) {
      expect(value, path).toEqual({
        type: 'string',
        minLength: 1,
        maxLength: EQUIPMENT_ID_MAX,
        pattern: EQUIPMENT_ID_PATTERN.source,
      });
    }
  });
});
