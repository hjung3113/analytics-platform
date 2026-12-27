import { describe, expect, it } from 'vitest';

import { UUID_PATTERN, bounded, clearableText, isUuid, requiredText, uuid } from '../fields.js';

const messages = (r: { success: boolean; error?: { issues: { message: string }[] } }): string[] =>
  (r.error?.issues ?? []).map((i) => i.message);

describe('isUuid', () => {
  it('accepts the 8-4-4-4-12 hex spelling in either case and nothing else', () => {
    expect(isUuid('0f2c1c0e-8a53-4c43-9d0b-6a7f3a1d2e10')).toBe(true);
    expect(isUuid('0F2C1C0E-8A53-4C43-9D0B-6A7F3A1D2E10')).toBe(true);
    expect(isUuid('0f2c1c0e8a534c439d0b6a7f3a1d2e10')).toBe(false);
    expect(isUuid('0f2c1c0e-8a53-4c43-9d0b-6a7f3a1d2e1g')).toBe(false);
    expect(isUuid('')).toBe(false);
  });

  it('judges the whole string: nothing before or after the uuid', () => {
    const id = '0f2c1c0e-8a53-4c43-9d0b-6a7f3a1d2e10';
    for (const value of [` ${id}`, `${id} `, `${id}\n`, `\n${id}`, `${id}0`, `${id}:1`, `x${id}`, `${id},${id}`]) {
      expect(isUuid(value), JSON.stringify(value)).toBe(false);
    }
  });

  it.each('0123456789abcdef'.split(''))('accepts version digit %s', (version) => {
    expect(isUuid(`0f2c1c0e-8a53-${version}c43-9d0b-6a7f3a1d2e10`)).toBe(true);
  });

  it('refuses a value that is not a string, even one that prints as a uuid', () => {
    const id = '0f2c1c0e-8a53-4c43-9d0b-6a7f3a1d2e10';
    const values: unknown[] = [undefined, null, 5, true, {}, [], [id], { toString: () => id }, new String(id)];
    for (const value of values) expect(isUuid(value)).toBe(false);
  });

  it('keeps no state between calls and spells both cases in the pattern source', () => {
    const id = '0F2C1C0E-8A53-4C43-9D0B-6A7F3A1D2E10';
    expect([isUuid(id), isUuid(id)]).toEqual([true, true]);
    expect(new RegExp(UUID_PATTERN.source).test(id)).toBe(true);
  });

  it('narrows an unknown value and leaves a refused string usable', () => {
    const read = (value: unknown): string | null => (isUuid(value) ? value.toLowerCase() : null);
    const refusal = (value: string): string => (isUuid(value) ? '' : value.trim());
    expect(read('0F2C1C0E-8A53-4C43-9D0B-6A7F3A1D2E10')).toBe('0f2c1c0e-8a53-4c43-9d0b-6a7f3a1d2e10');
    expect(refusal(' nope ')).toBe('nope');
  });
});

describe('uuid', () => {
  it('answers required for absent, null and a wrong type, and malformed for a non-uuid string', () => {
    expect(messages(uuid.safeParse(undefined))).toEqual(['required']);
    expect(messages(uuid.safeParse(null))).toEqual(['required']);
    expect(messages(uuid.safeParse(5))).toEqual(['required']);
    expect(messages(uuid.safeParse('nope'))).toEqual(['malformed']);
    expect(uuid.safeParse('0F2C1C0E-8A53-4C43-9D0B-6A7F3A1D2E10').success).toBe(true);
  });
});

describe('bounded', () => {
  it('counts code points, not UTF-16 units', () => {
    const max = 5;
    // Five astral characters are 5 code points but 10 UTF-16 units: passes only if counting code points.
    expect(bounded(max).safeParse('👍👍👍👍👍').success).toBe(true);
    expect(bounded(max).safeParse('한글테스트👍').success).toBe(false);
    expect(messages(bounded(max).safeParse('한글테스트👍'))).toEqual(['too_long']);
  });

  it('allows blank and answers malformed for a control character, too_long past max, required for a wrong type', () => {
    expect(bounded(10).safeParse('   ').success).toBe(true);
    expect(messages(bounded(10).safeParse('a\u0000b'))).toEqual(['malformed']);
    expect(messages(bounded(10).safeParse('a\ud800b'))).toEqual(['malformed']);
    expect(messages(bounded(10).safeParse('x'.repeat(11)))).toEqual(['too_long']);
    expect(messages(bounded(10).safeParse(5))).toEqual(['required']);
  });
});

describe('requiredText', () => {
  it('trims, refuses blank as required and a wrong type or control character as required/malformed', () => {
    expect(requiredText(10).parse('  x  ')).toBe('x');
    expect(messages(requiredText(10).safeParse('   '))).toEqual(['required']);
    expect(messages(requiredText(10).safeParse(undefined))).toEqual(['required']);
    expect(messages(requiredText(10).safeParse(5))).toEqual(['required']);
    expect(messages(requiredText(10).safeParse('a\u0000b'))).toEqual(['malformed']);
  });
});

describe('clearableText', () => {
  it('keeps absent absent, turns null and blank into null, and trims the rest', () => {
    expect(clearableText(10).safeParse(undefined)).toMatchObject({ success: true, data: undefined });
    expect(clearableText(10).parse(null)).toBeNull();
    expect(clearableText(10).parse('   ')).toBeNull();
    expect(clearableText(10).parse('  x  ')).toBe('x');
  });

  it('answers required for a wrong type and malformed for a control character', () => {
    expect(messages(clearableText(10).safeParse(5))).toEqual(['required']);
    expect(messages(clearableText(10).safeParse('a\u0000b'))).toEqual(['malformed']);
  });
});
