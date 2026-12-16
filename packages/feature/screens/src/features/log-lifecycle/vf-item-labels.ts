import type { VfRow } from './VfReview.types';

const nameKey = (label: string) => label.trim().replace(/\s{2,}/g, ' ');

/** Distinguish titles within the visible list using the same ID formatter as legacy rows. */
export function vfItemLabels(rows: readonly VfRow[], shortItemId: (id: string) => string) {
  const byLabel = new Map<string, VfRow[]>();
  const labels = new Map<string, string>();
  for (const row of rows) {
    const label = row.title ?? shortItemId(row.itemId);
    labels.set(row.itemId, label);
    const key = nameKey(label);
    const group = byLabel.get(key) ?? [];
    group.push(row);
    byLabel.set(key, group);
  }

  const candidates = new Map<string, string>();
  for (const group of byLabel.values()) {
    if (group.length < 2) continue;
    const shortIds = group.map(row => shortItemId(row.itemId));
    const distinctShortIds = new Set(shortIds).size === group.length;
    for (const [index, row] of group.entries()) {
      if (row.title === undefined) continue;
      const suffix = distinctShortIds ? shortIds[index] : row.itemId;
      candidates.set(row.itemId, `${row.title} · ${suffix}`);
    }
  }

  // A valid authored title can already contain an ID or a counter.
  const occupied = new Set(byLabel.keys());
  const sorted = [...candidates].sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0);
  for (const [itemId, candidate] of sorted) {
    let label = candidate;
    for (let counter = 2; occupied.has(nameKey(label)); counter++) {
      label = `${candidate} · ${counter}`;
    }
    occupied.add(nameKey(label));
    labels.set(itemId, label);
  }
  return labels;
}
