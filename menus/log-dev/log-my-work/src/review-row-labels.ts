import { isUuid, shortId } from '@ap/contracts';
import { formatText, type Lang } from '@ap/kernel';
import type { VfMyQueueRow } from './endpoints';
import { messages } from './messages';

type ReviewRow = Pick<VfMyQueueRow, 'requestId' | 'itemId' | 'modelCode' | 'roundSeq'>;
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
  for (const row of rows) {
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
    const itemPrefix = itemPrefixes.get(itemId) ?? itemId;
    const itemText = isUuid(itemId) && itemPrefix !== itemId ? `${itemPrefix}…` : itemId;
    const shared = group.some(row => row.requestId !== requestId);
    if (shared) requestPrefixes ??= distinguishingPrefixes(rows.map(row => row.requestId));
    for (const row of group) {
      let requestSuffix = '';
      if (shared) {
        const prefix = requestPrefixes?.get(row.requestId) ?? row.requestId;
        requestSuffix = ` · ${formatText(messages.requestDiscriminator, lang, { prefix })}`;
      }
      labels.set(row, { itemText, requestSuffix });
    }
  }
  return labels;
}
