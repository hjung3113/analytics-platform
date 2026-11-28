import { describe, expect, it } from 'vitest';
import { cloneEqual } from '../clone-equal';

describe('cloneEqual', () => {
  it.each([
    ['records in another key order', { a: 1, b: { c: [1, 2] } }, { b: { c: [1, 2] }, a: 1 }],
    ['a null constructor field', { constructor: null, a: 1 }, { a: 1, constructor: null }],
    ['equal Dates', new Date(1), new Date(1)],
    ['equal Maps', new Map([['a', { b: 1 }]]), new Map([['a', { b: 1 }]])],
    ['equal Sets', new Set([1, 'two']), new Set([1, 'two'])],
    ['equal typed arrays', new Uint8Array([1, 2]), new Uint8Array([1, 2])],
    ['NaN', Number.NaN, Number.NaN],
  ])('treats %s as equal', (_name, a, b) => {
    expect(cloneEqual(a, b)).toBe(true);
    expect(cloneEqual(structuredClone(a), structuredClone(b))).toBe(true);
  });

  it.each([
    ['different Dates', new Date(1), new Date(2)],
    ['Maps with different values', new Map([['a', 1]]), new Map([['a', 2]])],
    ['Sets with different members', new Set([1]), new Set([2])],
    ['typed arrays with different bytes', new Uint8Array([1]), new Uint8Array([2])],
    ['sparse arrays of different length', Array(2), Array(3)],
    ['a hole and an undefined entry', [, 1], [undefined, 1]],
    ['an undefined field and an absent one', { a: undefined }, {}],
    ['a Date and a record', new Date(1), {}],
    ['an array and a record with index keys', [1], { 0: 1 }],
  ])('tells %s apart', (_name, a, b) => {
    expect(cloneEqual(a, b)).toBe(false);
  });
});
