import { describe, expect, it } from 'vitest';
import { filterDeclarations, filterEquipmentIds, filterSpecs, LEGACY_EQUIPMENT_KEY, PAGE_KEYS, parseValueFilterId, STRUCTURAL_COLUMN } from '../endpoints';

const UNITS = ['PHOTO0103', 'ETCH0125'];

describe('Configuration value-filter grammar (#3485)', () => {
  it('reads back every declared value field with the one parser', () => {
    const declared = filterDeclarations(UNITS).filter(field => 'valueKind' in field);
    expect(declared.map(({ id }) => parseValueFilterId(id))).toEqual([
      { equipment: 'PHOTO0103', valueKind: 'number' }, { equipment: 'PHOTO0103', valueKind: 'text' },
      { equipment: 'ETCH0125', valueKind: 'number' }, { equipment: 'ETCH0125', valueKind: 'text' },
    ]);
    expect(Object.keys(filterSpecs(UNITS)).filter(id => id.startsWith('value.'))).toEqual(declared.map(({ id }) => id));
  });

  it('extracts the equipment of raw URL value filters, separating the operand at the first colon', () => {
    expect(filterEquipmentIds(['value.PHOTO0103.number:gt:120', 'module:eq:PM1', 'value.ETCH0125.text:equals:MANUAL', 'value.ETCH0125.text:equals:x:y'])).toEqual(['PHOTO0103', 'ETCH0125']);
  });

  it('rejects field ids and raw filters outside the grammar', () => {
    for (const id of ['value.PHOTO0103', 'value.PHOTO0103.bool', 'PHOTO0103.number', 'module', 'value..number']) expect(parseValueFilterId(id), id).toBeNull();
    expect(filterEquipmentIds(['value..number:gt:1', 'value.PHOTO0103.bool:gt:1', 'module:eq:PM1', 'valuenogt'])).toEqual([]);
  });
});

describe('Configuration page keys (#3485)', () => {
  it('keeps structural matrix columns outside the equipment-ID grammar', () => {
    for (const id of Object.values(STRUCTURAL_COLUMN)) expect(id).not.toMatch(/^[A-Za-z0-9]{1,10}$/);
    expect(LEGACY_EQUIPMENT_KEY).toBe('equipment');
    expect(PAGE_KEYS.filter(key => key === LEGACY_EQUIPMENT_KEY)).toHaveLength(1);
  });
});
