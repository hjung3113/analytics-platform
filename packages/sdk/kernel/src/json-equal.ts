/** Compare JSON trees by own keys so a field named `constructor` is treated as data; keys with `undefined` are absent. */
export function jsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const right = b as unknown[];
    return a.length === right.length && Array.from(a).every((item, i) => jsonEqual(item, right[i]));
  }
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left).filter(key => left[key] !== undefined);
  const rightKeys = Object.keys(right).filter(key => right[key] !== undefined);
  return keys.length === rightKeys.length && keys.every(key => Object.hasOwn(right, key) && jsonEqual(left[key], right[key]));
}
