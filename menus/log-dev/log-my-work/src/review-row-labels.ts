import { isUuid, shortId } from '@ap/contracts';
import { formatText, type Lang } from '@ap/kernel';
import type { VfMyQueueRow } from './endpoints';
import { messages } from './messages';

type ReviewRow = Pick<VfMyQueueRow, 'requestId' | 'itemId' | 'title' | 'modelCode' | 'roundSeq'>;
type ReviewItemLabel = { itemText: string; requestSuffix: string; collisionSuffix?: string };
type ReviewNames = { label: string; accessible: string };

function plainNames(_row: ReviewRow, { itemText, requestSuffix, collisionSuffix = '' }: ReviewItemLabel): ReviewNames {
  const name = itemText + requestSuffix + collisionSuffix;
  return { label: name, accessible: name };
}

const nameKey = (name: string) => name.trim().replace(/\s{2,}/g, ' ');

function scopedNameKeys(row: ReviewRow, names: ReviewNames) {
  return [
    JSON.stringify([row.modelCode, row.roundSeq, 'label', nameKey(names.label)]),
    JSON.stringify([row.modelCode, row.roundSeq, 'accessible', nameKey(names.accessible)]),
  ];
}

function distinguishingPrefixes(ids: Iterable<string>): Map<string, string> {
  const sorted = [...new Set(ids)].sort();
  const prefixes = new Map<string, string>();

  for (const [index, id] of sorted.entries()) {
    // Only the adjacent IDs in sorted order can share the longest prefix.
    const previous = sorted[index - 1];
    const next = sorted[index + 1];
    let prefix = shortId(id, { style: 'prefix' });
    while (prefix.length < id.length && (previous?.startsWith(prefix) || next?.startsWith(prefix))) {
      prefix = id.slice(0, prefix.length + 1);
    }
    prefixes.set(id, prefix);
  }
  return prefixes;
}

export function reviewRowLabels<Row extends ReviewRow>(
  rows: readonly Row[],
  { lang, projectNames = plainNames }: {
    lang: Lang;
    projectNames?: (row: Row, parts: ReviewItemLabel) => ReviewNames;
  },
): ReadonlyMap<Row, ReviewItemLabel> {
  const itemPrefixes = distinguishingPrefixes(rows.map(row => row.itemId));
  const groups = new Map<string, Row[]>();
  const itemIdsByLabel = new Map<string, Set<string>>();
  const displayedId = (itemId: string) => {
    const prefix = itemPrefixes.get(itemId) ?? itemId;
    return isUuid(itemId) && prefix !== itemId ? `${prefix}…` : itemId;
  };
  for (const row of rows) {
    const labelKey = JSON.stringify([row.modelCode, row.roundSeq, nameKey(row.title ?? displayedId(row.itemId))]);
    const itemIds = itemIdsByLabel.get(labelKey) ?? new Set<string>();
    itemIds.add(row.itemId);
    itemIdsByLabel.set(labelKey, itemIds);
    const key = JSON.stringify([row.modelCode, row.roundSeq, row.itemId]);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }

  const labels = new Map<Row, ReviewItemLabel>();
  let requestPrefixes: Map<string, string> | undefined;
  for (const group of groups.values()) {
    const [first] = group;
    if (!first) continue;
    const { itemId, requestId } = first;
    const idLabel = displayedId(itemId);
    const shared = group.some(row => row.requestId !== requestId);
    if (shared) requestPrefixes ??= distinguishingPrefixes(rows.map(row => row.requestId));
    for (const row of group) {
      let requestSuffix = '';
      if (shared) {
        const prefix = requestPrefixes?.get(row.requestId) ?? row.requestId;
        requestSuffix = ` · ${formatText(messages.requestDiscriminator, lang, { prefix })}`;
      }
      labels.set(row, { itemText: row.title ?? idLabel, requestSuffix });
    }
  }
  const occupied = new Set<string>();
  const baseCounts = new Map<string, number>();
  for (const [row, parts] of labels) {
    for (const key of scopedNameKeys(row, projectNames(row, parts))) {
      occupied.add(key);
      baseCounts.set(key, (baseCounts.get(key) ?? 0) + 1);
    }
    for (const key of scopedNameKeys(row, projectNames(row, { ...parts, requestSuffix: '' }))) {
      occupied.add(key);
    }
  }

  const sortedRows = [...labels].sort(([left], [right]) => {
    const a = `${left.itemId}:${left.requestId}`;
    const b = `${right.itemId}:${right.requestId}`;
    return a < b ? -1 : a > b ? 1 : 0;
  });
  for (const [row, parts] of sortedRows) {
    if (row.title === undefined) continue;
    const sameTitle = (itemIdsByLabel.get(JSON.stringify([row.modelCode, row.roundSeq, nameKey(row.title)]))?.size ?? 0) > 1;
    const sameName = scopedNameKeys(row, projectNames(row, parts)).some(key => (baseCounts.get(key) ?? 0) > 1);
    if (!sameTitle && !sameName) continue;

    const candidate = { ...parts, itemText: `${row.title} · ${displayedId(row.itemId)}` };
    let label: ReviewItemLabel = candidate;
    let keys = scopedNameKeys(row, projectNames(row, label));
    for (let counter = 2; keys.some(key => occupied.has(key)); counter++) {
      label = { ...candidate, collisionSuffix: ` · ${counter}` };
      keys = scopedNameKeys(row, projectNames(row, label));
    }
    for (const key of keys) occupied.add(key);
    labels.set(row, label);
  }
  return labels;
}
