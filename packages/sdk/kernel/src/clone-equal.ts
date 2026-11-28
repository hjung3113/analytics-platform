/**
 * Compare values that survived `structuredClone` (a lent panel's page and Context inputs), to keep the held copy while
 * nothing changed. Records compare by own enumerable keys, so a field named `constructor` is data; arrays (length and
 * holes included), Dates, RegExps, boxed primitives, Maps and Sets compare by content. Cycles and shared references
 * compare by shape: each object on one side pairs with one object on the other, so a cycle ends and two fields that shared
 * one object differ from two equal copies. Any other built-in (Error, binary data, …) counts as changed — the cost is one
 * more render of the source, and such values rarely reach a value binding. So does nesting deeper than `MAX_DEPTH`, which
 * keeps the recursion inside the call stack.
 */
const MAX_DEPTH = 512;

export function cloneEqual(a: unknown, b: unknown): boolean {
  return compare(a, b, new Map(), new Map(), 0);
}

function compare(a: unknown, b: unknown, leftToRight: Map<object, object>, rightToLeft: Map<object, object>, depth: number): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  const paired = leftToRight.get(a);
  if (paired !== undefined || rightToLeft.has(b)) return paired === b;
  if (depth >= MAX_DEPTH) return false;
  const prototype = Object.getPrototypeOf(a);
  if (prototype !== Object.getPrototypeOf(b)) return false;
  leftToRight.set(a, b);
  rightToLeft.set(b, a);
  const same = (x: unknown, y: unknown) => compare(x, y, leftToRight, rightToLeft, depth + 1);
  if (a instanceof Date) return Object.is(a.getTime(), (b as Date).getTime());
  if (a instanceof RegExp) return a.source === (b as RegExp).source && a.flags === (b as RegExp).flags;
  if (a instanceof Number || a instanceof String || a instanceof Boolean || a instanceof BigInt) return Object.is(a.valueOf(), (b as typeof a).valueOf());
  if (a instanceof Map) return sameList([...a], [...(b as Map<unknown, unknown>)], same);
  if (a instanceof Set) return sameList([...a], [...(b as Set<unknown>)], same);
  if (Array.isArray(a)) {
    const other = b as unknown[];
    if (a.length !== other.length) return false;
    for (let i = 0; i < a.length; i++) if ((i in a) !== (i in other) || !same(a[i], other[i])) return false;
  } else if (prototype !== Object.prototype && prototype !== null) {
    return false;
  }
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every(key => Object.hasOwn(right, key) && same(left[key], right[key]));
}

function sameList(a: readonly unknown[], b: readonly unknown[], same: (x: unknown, y: unknown) => boolean): boolean {
  return a.length === b.length && a.every((item, i) => same(item, b[i]));
}
