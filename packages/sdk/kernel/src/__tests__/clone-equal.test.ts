import { describe, expect, it } from 'vitest';
import { cloneEqual } from '../clone-equal';

function cyclic(step: string) {
  const node: Record<string, unknown> = { step };
  node.self = node;
  return node;
}

function sharing() {
  const shared = { a: 1 };
  return { left: shared, right: shared };
}

describe('cloneEqual', () => {
  it.each([
    ['records in another key order', { a: 1, b: { c: [1, 2] } }, { b: { c: [1, 2] }, a: 1 }],
    ['a null constructor field', { constructor: null, a: 1 }, { a: 1, constructor: null }],
    ['equal Dates', new Date(1), new Date(1)],
    ['equal RegExps', /a/g, /a/g],
    ['equal boxed values', Object(1n) as unknown, Object(1n) as unknown],
    ['equal Maps', new Map([['a', { b: 1 }]]), new Map([['a', { b: 1 }]])],
    ['equal Sets', new Set([1, 'two']), new Set([1, 'two'])],
    ['two equal cycles', cyclic('module'), cyclic('module')],
    ['two equal shared references', sharing(), sharing()],
    ['NaN', Number.NaN, Number.NaN],
  ])('treats %s as equal', (_name, a, b) => {
    expect(cloneEqual(structuredClone(a), structuredClone(b))).toBe(true);
  });

  it.each([
    ['different Dates', new Date(1), new Date(2)],
    ['Maps with different values', new Map([['a', 1]]), new Map([['a', 2]])],
    ['Sets with different members', new Set([1]), new Set([2])],
    ['sparse arrays of different length', Array(2), Array(3)],
    ['a hole and an undefined entry', [, 1], [undefined, 1]],
    ['an undefined field and an absent one', { a: undefined }, {}],
    ['a Date and a record', new Date(1), {}],
    ['an array and a record with index keys', [1], { 0: 1 }],
    ['cycles with different fields', cyclic('module'), cyclic('operation')],
    ['a shared reference and two equal copies', sharing(), { left: { a: 1 }, right: { a: 1 } }],
  ])('tells %s apart', (_name, a, b) => {
    expect(cloneEqual(structuredClone(a), structuredClone(b))).toBe(false);
  });

  it.each([
    ['Errors', new Error('same'), new Error('same')],
    ['typed arrays', new Uint8Array([1]), new Uint8Array([1])],
    ['DataViews', new DataView(new ArrayBuffer(1)), new DataView(new ArrayBuffer(1))],
    ['ArrayBuffers', new ArrayBuffer(1), new ArrayBuffer(1)],
  ])('counts other built-ins (%s) as changed, even when equal', (_name, a, b) => {
    expect(cloneEqual(a, b)).toBe(false);
    expect(cloneEqual(a, a)).toBe(true);
  });

  it('counts nesting past the depth limit as changed instead of overflowing the stack', () => {
    const ring = Array.from({ length: 1100 }, () => new Map<string, unknown>());
    ring.forEach((map, i) => map.set('next', ring[(i + 1) % ring.length]));
    expect(() => cloneEqual(structuredClone(ring[0]), structuredClone(ring[0]))).not.toThrow();
    expect(cloneEqual(structuredClone(ring[0]), structuredClone(ring[0]))).toBe(false);
  });
});
