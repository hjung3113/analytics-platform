import { isUuid, shortId } from '@ap/contracts';
import { formatText, type Lang } from '@ap/kernel';
import type { VfMyQueueRow } from './endpoints';
import { messages } from './messages';

type ReviewRow = Pick<VfMyQueueRow, 'requestId' | 'itemId' | 'title' | 'modelCode' | 'roundSeq'>;
type ReviewItemLabel = { itemText: string; requestSuffix: string };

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
  { lang }: { lang: Lang },
): ReadonlyMap<Row, ReviewItemLabel> {
  const itemPrefixes = distinguishingPrefixes(rows.map(row => row.itemId));
  const groups = new Map<string, Row[]>();
  const itemIdsByLabel = new Map<string, Set<string>>();
  const displayedId = (itemId: string) => {
    const prefix = itemPrefixes.get(itemId) ?? itemId;
    return isUuid(itemId) && prefix !== itemId ? `${prefix}…` : itemId;
  };
  for (const row of rows) {
    const labelKey = JSON.stringify([row.modelCode, row.roundSeq, row.title ?? displayedId(row.itemId)]);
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
      const key = JSON.stringify([row.modelCode, row.roundSeq, row.title ?? idLabel]);
      const sharedLabel = (itemIdsByLabel.get(key)?.size ?? 0) > 1;
      const itemText = row.title === undefined ? idLabel : sharedLabel ? `${row.title} · ${idLabel}` : row.title;
      labels.set(row, { itemText, requestSuffix });
    }
  }
  return labels;
}
