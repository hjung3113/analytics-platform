/** Row helpers the two test menus' mock answers share. */

/** The datasets write UTC instants; the platform reads wall-clock seconds without a zone. */
export const wallClock = (iso: string): string => iso.slice(0, 19);
export const inPeriod = (at: string, { from, to }: { from: string | null; to: string | null }): boolean => (!from || at >= from) && (!to || at < to);

/** Sums by key, keys in ascending order. */
export function groupSum<T>(rows: readonly T[], key: (row: T) => string, value: (row: T) => number): [string, number][] {
  const sums = new Map<string, number>();
  for (const row of rows) sums.set(key(row), (sums.get(key(row)) ?? 0) + value(row));
  return [...sums].sort(([a], [b]) => a.localeCompare(b));
}
export const trustFor = (source: string) => ({ trust: { updatedAt: '2030-01-08T00:00:00Z', dataThrough: '2030-01-08T00:00:00', coverage: 1, provisional: false, source } });
