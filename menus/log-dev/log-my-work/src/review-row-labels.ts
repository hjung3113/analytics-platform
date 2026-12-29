import { disambiguateLabels, isUuid, labelComparisonKey, shortestUniqueIdSuffix, shortId } from '@ap/contracts';
import { formatText, type Lang } from '@ap/kernel';
import type { VfMyQueueRow } from './endpoints';
import { MY_QUEUE_LABELS as messages } from './manifestLabels';

type ReviewRow = Pick<VfMyQueueRow, 'requestId' | 'itemId' | 'title' | 'modelCode' | 'roundSeq'>;
type ReviewItemLabel = { itemText: string; requestSuffix: string; collisionSuffix?: string };
type ReviewNames = { label: string; accessible: string };

function plainNames(_row: ReviewRow, { itemText, requestSuffix, collisionSuffix = '' }: ReviewItemLabel): ReviewNames {
  const name = itemText + requestSuffix + collisionSuffix;
  return { label: name, accessible: name };
}

function scopedNameKeys(row: ReviewRow, names: ReviewNames) {
  return [
    JSON.stringify([row.modelCode, row.roundSeq, 'label', labelComparisonKey(names.label)]),
    JSON.stringify([row.modelCode, row.roundSeq, 'accessible', labelComparisonKey(names.accessible)]),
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
  const displayedId = (itemId: string) => {
    const prefix = itemPrefixes.get(itemId) ?? itemId;
    return isUuid(itemId) && prefix !== itemId ? `${prefix}…` : itemId;
  };
  const scopeGroups = new Map<string, Row[]>();
  for (const row of rows) {
    const key = JSON.stringify([row.modelCode, row.roundSeq]);
    const group = scopeGroups.get(key);
    if (group) group.push(row);
    else scopeGroups.set(key, [row]);
  }
  const itemLabels = new Map<Row, string>();
  for (const group of scopeGroups.values()) {
    const titlePairs = new Set(group.flatMap(row => row.title === undefined ? [] : [JSON.stringify([row.itemId, row.title])]));
    const labels = disambiguateLabels(
      group.map(row => ({ id: row.itemId, text: row.title ?? displayedId(row.itemId) })),
      {
        suffix: shortestUniqueIdSuffix,
        shouldSuffix: entry => titlePairs.has(JSON.stringify([entry.id, entry.text])),
      },
    );
    group.forEach((row, index) => {
      if (row.title !== undefined) itemLabels.set(row, labels[index] ?? row.title);
    });
  }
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
    const shared = group.some(row => row.requestId !== requestId);
    if (shared) requestPrefixes ??= distinguishingPrefixes(rows.map(row => row.requestId));
    for (const row of group) {
      let requestSuffix = '';
      if (shared) {
        const prefix = requestPrefixes?.get(row.requestId) ?? row.requestId;
        requestSuffix = ` · ${formatText(messages.requestDiscriminator, lang, { prefix })}`;
      }
      labels.set(row, { itemText: itemLabels.get(row) ?? row.title ?? displayedId(itemId), requestSuffix });
    }
  }

  const occupied = new Set<string>();
  const rowsByProjectedName = new Map<string, Row[]>();
  const unqualifiedIdsByName = new Map<string, Set<string>>();
  for (const [row, parts] of labels) {
    for (const key of scopedNameKeys(row, projectNames(row, parts))) {
      occupied.add(key);
      const peers = rowsByProjectedName.get(key) ?? [];
      peers.push(row);
      rowsByProjectedName.set(key, peers);
      if (row.title === undefined || (row.title === parts.itemText && !parts.requestSuffix)) {
        const ids = unqualifiedIdsByName.get(key) ?? new Set<string>();
        ids.add(row.itemId);
        unqualifiedIdsByName.set(key, ids);
      }
    }
    const unqualifiedParts = { itemText: row.title ?? parts.itemText, requestSuffix: parts.requestSuffix };
    for (const key of scopedNameKeys(row, projectNames(row, unqualifiedParts))) occupied.add(key);
    for (const key of scopedNameKeys(row, projectNames(row, { ...unqualifiedParts, requestSuffix: '' }))) occupied.add(key);
  }

  const sortedRows = [...labels].sort(([left], [right]) => {
    const a = `${left.itemId}:${left.requestId}`;
    const b = `${right.itemId}:${right.requestId}`;
    return a < b ? -1 : a > b ? 1 : 0;
  });
  for (const [row, parts] of sortedRows) {
    if (row.title === undefined) continue;
    const baseKeys = scopedNameKeys(row, projectNames(row, parts));
    if (!baseKeys.some(key => (rowsByProjectedName.get(key)?.length ?? 0) > 1)) continue;

    let candidate = parts;
    if (parts.itemText === row.title) {
      // An untouched title keeps its name when only a generated peer conflicts.
      const otherIds = baseKeys.flatMap(key => parts.requestSuffix
        ? (rowsByProjectedName.get(key) ?? []).map(peer => peer.itemId)
        : [...(unqualifiedIdsByName.get(key) ?? [])]).filter(id => id !== row.itemId);
      if (otherIds.length === 0) continue;
      const suffix = shortestUniqueIdSuffix(row.itemId, otherIds);
      candidate = { ...parts, itemText: `${row.title} · ${suffix}` };
    }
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
