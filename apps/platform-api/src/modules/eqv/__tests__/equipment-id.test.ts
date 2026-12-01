import { describe, expect, it } from 'vitest';

import { isEquipmentId, parseScope } from '../domain/mapping-checks.js';
import { registerErrors } from '../domain/window-checks.js';

const IDS = {
  vendorId: '6f9619ff-8b86-4d11-b42d-00c04fc964ff',
  modelId: '6f9619ff-8b86-4d11-b42d-00c04fc964fe',
};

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

describe('eqv server equipment ID rule (#3448)', () => {
  it.each(CASES)('isEquipmentId(%j) -> %s', (value, accepted) => {
    expect(isEquipmentId(value)).toBe(accepted);
  });

  it.each(CASES)('registerErrors accepts/refuses equipmentId=%j -> %s', (value, accepted) => {
    const errors = registerErrors({ equipmentId: value, label: 'Etcher', ...IDS });
    expect(errors).toEqual(accepted ? [] : [{ path: ['equipmentId'], code: 'invalid' }]);
  });

  it.each(CASES)('parseScope equipment level accepts/refuses equipmentId=%j -> %s', (value, accepted) => {
    const result = parseScope({ level: 'equipment', equipmentId: value }, true);
    expect(result).toEqual(
      accepted
        ? { ok: true, scope: { level: 'equipment', equipmentId: value } }
        : { ok: false, errors: [{ path: ['equipmentId'], code: 'invalid' }] },
    );
  });
});
