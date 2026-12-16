import type { VfRow } from './VfReview.types';

/** Distinguish titles within the visible list using the same ID formatter as legacy rows. */
export function vfItemLabels(rows: readonly VfRow[], shortItemId: (id: string) => string) {
  const byLabel = new Map<string, VfRow[]>();
  for (const row of rows) {
    const label = row.title ?? shortItemId(row.itemId);
    const group = byLabel.get(label) ?? [];
    group.push(row);
    byLabel.set(label, group);
  }

  const labels = new Map<string, string>();
  for (const [label, group] of byLabel) {
    const shortIds = group.map(row => shortItemId(row.itemId));
    const distinctShortIds = new Set(shortIds).size === group.length;
    for (const [index, row] of group.entries()) {
      const suffix = distinctShortIds ? shortIds[index] : row.itemId;
      labels.set(row.itemId, row.title !== undefined && group.length > 1 ? `${label} · ${suffix}` : label);
    }
  }
  return labels;
}
