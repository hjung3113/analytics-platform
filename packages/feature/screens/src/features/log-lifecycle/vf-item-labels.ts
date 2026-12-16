import { disambiguateLabels, shortestUniqueIdSuffix } from '@ap/contracts';
import type { VfRow } from './VfReview.types';

/** Distinguish titled items in this visible Round list, leaving legacy ID labels unchanged. */
export function vfItemLabels(rows: readonly VfRow[], shortItemId: (id: string) => string) {
  const titlePairs = new Set(rows.flatMap(row => row.title === undefined ? [] : [JSON.stringify([row.itemId, row.title])]));
  const labels = disambiguateLabels(
    rows.map(row => ({ id: row.itemId, text: row.title ?? shortItemId(row.itemId) })),
    {
      suffix: shortestUniqueIdSuffix,
      shouldSuffix: entry => titlePairs.has(JSON.stringify([entry.id, entry.text])),
    },
  );
  const labelsById = new Map<string, string>();
  rows.forEach((row, index) => labelsById.set(row.itemId, labels[index] ?? row.title ?? shortItemId(row.itemId)));
  return labelsById;
}
