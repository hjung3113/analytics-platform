import { isUuid } from '@ap/contracts';
import { describe, expect, it } from 'vitest';

// The one id-shape check menus share (#3551): any UUID version, case-insensitive, anchored on both ends.
describe('isUuid', () => {
  it.each([
    '13280000-0000-4000-8000-000000000001',
    'ABCDEF01-2345-6789-ABCD-EF0123456789',
    '00000000-0000-0000-0000-000000000000',
  ])('accepts %s', value => expect(isUuid(value)).toBe(true));

  it.each([
    '',
    '13280000000040008000000000000001',
    '{13280000-0000-4000-8000-000000000001}',
    ' 13280000-0000-4000-8000-000000000001',
    '13280000-0000-4000-8000-000000000001\n',
    '13280000-0000-4000-8000-00000000000g',
    '13280000-0000-4000-8000-0000000000012',
  ])('refuses %j', value => expect(isUuid(value)).toBe(false));

  it('keeps no state between calls', () => {
    const id = '13280000-0000-4000-8000-000000000001';
    expect([isUuid(id), isUuid(id), isUuid(id)]).toEqual([true, true, true]);
  });
});
