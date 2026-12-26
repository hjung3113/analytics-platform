import { expect, it } from 'vitest';
import { jsonEqual } from '../json-equal';

it('compares a hole of an array as a place without a value, whichever side it is on', () => {
  expect(jsonEqual(new Array(1), ['changed'])).toBe(false);
  expect(jsonEqual(['changed'], new Array(1))).toBe(false);
  expect(jsonEqual(new Array(1), [undefined])).toBe(true);
});

it('takes a key with undefined as absent and keeps the order of arrays', () => {
  expect(jsonEqual({ a: 1, b: undefined }, { a: 1 })).toBe(true);
  expect(jsonEqual([1, 2], [2, 1])).toBe(false);
});
