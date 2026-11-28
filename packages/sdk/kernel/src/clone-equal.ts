/**
 * Compare values that survived `structuredClone` (a lent panel's page and Context inputs). Records compare by own
 * enumerable keys, so a field named `constructor` is data; Dates, Maps, Sets, binary views, boxed primitives and arrays
 * (length and holes included) compare by content, so a changed value is never taken for the held one.
 */
export function cloneEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return false;
  if (a instanceof Date) return Object.is(a.getTime(), (b as Date).getTime());
  if (a instanceof RegExp) return a.source === (b as RegExp).source && a.flags === (b as RegExp).flags;
  if (a instanceof Number || a instanceof String || a instanceof Boolean || a instanceof BigInt) return Object.is(a.valueOf(), (b as typeof a).valueOf());
  if (a instanceof Map) return sameEntries([...a], [...(b as Map<unknown, unknown>)]);
  if (a instanceof Set) return sameEntries([...a], [...(b as Set<unknown>)]);
  if (a instanceof ArrayBuffer) return sameBytes(new Uint8Array(a), new Uint8Array(b as ArrayBuffer));
  if (ArrayBuffer.isView(a)) {
    const other = b as ArrayBufferView;
    return sameBytes(new Uint8Array(a.buffer, a.byteOffset, a.byteLength), new Uint8Array(other.buffer, other.byteOffset, other.byteLength));
  }
  if (Array.isArray(a)) {
    const other = b as unknown[];
    if (a.length !== other.length) return false;
    for (let i = 0; i < a.length; i++) if ((i in a) !== (i in other) || !cloneEqual(a[i], other[i])) return false;
  }
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every(key => Object.hasOwn(right, key) && cloneEqual(left[key], right[key]));
}

function sameEntries(a: readonly unknown[], b: readonly unknown[]): boolean {
  return a.length === b.length && a.every((item, i) => cloneEqual(item, b[i]));
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}
