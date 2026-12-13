export function groupBy<T, K>(items: readonly T[], keyOf: (item: T) => K) {
  const out = new Map<K, [T, ...T[]]>();
  for (const item of items) {
    const key = keyOf(item);
    const bucket = out.get(key);
    if (bucket) bucket.push(item);
    else out.set(key, [item]);
  }
  return out;
}
