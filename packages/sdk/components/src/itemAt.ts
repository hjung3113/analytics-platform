/**
 * Array element at `index` where the caller has already established that the index is in range (a loop bound, a length
 * check, a prefix sum, a key the caller has just tested). Throws the same TypeError an unchecked read would have thrown on
 * `undefined`, so a wrong caller fails loudly instead of continuing with `undefined`. With `noUncheckedIndexedAccess`
 * every `items[index]` read is `T | undefined`; use this, not a non-null assertion, when the range proof is not local to
 * the read.
 */
export function itemAt<T>(items: ArrayLike<T> | Readonly<Record<number, T>>, index: number): T {
  const value = items[index];
  if (value === undefined) throw new TypeError(`itemAt: index ${index} is out of range`);
  return value;
}

/** Last element; same contract as `itemAt`. */
export function lastAt<T>(items: ReadonlyArray<T>): T {
  return itemAt(items, items.length - 1);
}
