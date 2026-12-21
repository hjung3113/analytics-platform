import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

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
  'ABCDEFGHIJ',
  'ABCDEFGHIJK',
  '',
  'PHOTO.0103',
  'MEM-PHOTO',
  'EQ_1',
  ' PM01',
  '설비1',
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

  const require = createRequire(import.meta.url);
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
  ] as const)('pins every equipmentId node in @eqv/core %s.schema.json to @ap/contracts', (name, expectedCount) => {
    const schema: unknown = JSON.parse(readFileSync(require.resolve(`@eqv/core/${name}.schema.json`), 'utf8'));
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
