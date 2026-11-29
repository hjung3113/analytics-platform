/**
 * Hash a query key with plain-object keys sorted, as TanStack's `hashKey` does for ordinary keys. Plain objects are found
 * by prototype, not by reading `constructor`, so a JSON record with a field named `constructor` is hashed as data (and
 * sorted, where `hashKey` kept a string-valued `constructor` record in insertion order), and an own `__proto__` field is
 * kept (where `hashKey` dropped it, so two different filters shared a hash).
 */
export function jsonHash(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) return item;
    const prototype = Object.getPrototypeOf(item);
    if (prototype !== Object.prototype && prototype !== null) return item;
    const record = item as Record<string, unknown>;
    return Object.fromEntries(Object.keys(record).sort().map(key => [key, record[key]]));
  });
}
