import type { VfMyQueueRow } from './endpoints';

type ReviewRow = Pick<VfMyQueueRow, 'requestId' | 'modelCode' | 'softwareLabel' | 'roundId'>;

export function repeatedReviewRows<Row extends ReviewRow>(
  rows: readonly Row[],
  itemText: (row: Row) => string,
): ReadonlySet<Row> {
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const key = JSON.stringify([itemText(row), row.modelCode, row.softwareLabel || null, row.roundId]);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }

  const repeated = new Set<Row>();
  for (const group of groups.values()) {
    const [first] = group;
    if (first && group.some(row => row.requestId !== first.requestId)) {
      for (const row of group) repeated.add(row);
    }
  }
  return repeated;
}
