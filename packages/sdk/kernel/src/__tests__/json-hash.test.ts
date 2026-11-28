import { hashKey } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { jsonHash } from '../json-hash';

describe('jsonHash', () => {
  it.each([
    ['nested records', ['menu', 'g1', { b: 1, a: { d: [2, { z: 1, y: null }], c: 'x' } }, false]],
    ['arrays and primitives', [1, 'two', null, true, [3]]],
    ['undefined fields', [{ a: undefined, b: 1 }]],
  ])('matches TanStack hashKey for %s', (_name, key) => {
    expect(jsonHash(key)).toBe(hashKey(key));
  });

  it('hashes a record with a null constructor field as data, keys sorted', () => {
    expect(jsonHash([{ step: 'module', constructor: null }])).toBe('[{"constructor":null,"step":"module"}]');
    expect(jsonHash([{ constructor: null, step: 'module' }])).toBe(jsonHash([{ step: 'module', constructor: null }]));
  });

  it('sorts a null-prototype record and leaves class instances to their own JSON', () => {
    const bare = Object.assign(Object.create(null) as Record<string, unknown>, { b: 1, a: 2 });
    expect(jsonHash([bare])).toBe('[{"a":2,"b":1}]');
    expect(jsonHash([new Date('2026-09-25T00:00:00Z')])).toBe('["2026-09-25T00:00:00.000Z"]');
  });
});
