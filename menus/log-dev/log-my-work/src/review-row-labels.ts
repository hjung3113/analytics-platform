import { disambiguateLabels, isUuid, labelComparisonKey, shortestUniqueIdSuffix, shortId } from '@ap/contracts';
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
    group.forEach((row, index) => itemLabels.set(row, labels[index] ?? row.title ?? displayedId(row.itemId)));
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

  for (const group of scopeGroups.values()) {
    const composed = group.map(row => {
      const parts = labels.get(row);
      return (parts?.itemText ?? row.title ?? displayedId(row.itemId)) + (parts?.requestSuffix ?? '');
    });
    const disambiguated = disambiguateLabels(
      group.map((row, index) => ({ id: row.itemId, text: composed[index] ?? '' })),
      {
        suffix: shortestUniqueIdSuffix,
        shouldSuffix: entry => group.some((row, index) =>
          row.itemId === entry.id && row.title !== undefined && composed[index] === entry.text),
      },
    );
    group.forEach((row, index) => {
      const parts = labels.get(row);
      const original = composed[index];
      const resolved = disambiguated[index];
      if (!parts || original === undefined || resolved === undefined || original === resolved) return;
      labels.set(row, { ...parts, collisionSuffix: resolved.slice(original.length) });
    });
  }

  const occupied = new Set<string>();
  const baseCounts = new Map<string, number>();
  const unqualifiedIdsByName = new Map<string, Set<string>>();
  for (const [row, parts] of labels) {
    for (const key of scopedNameKeys(row, projectNames(row, parts))) {
      occupied.add(key);
      baseCounts.set(key, (baseCounts.get(key) ?? 0) + 1);
      if (row.title === undefined || (row.title === parts.itemText && parts.collisionSuffix === undefined)) {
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
    if (!baseKeys.some(key => (baseCounts.get(key) ?? 0) > 1)) continue;

    let candidate = parts;
    if (parts.itemText === row.title && parts.collisionSuffix === undefined) {
      // An untouched title keeps its name when only the generated peer conflicts.
      const otherIds = baseKeys.flatMap(key => [...(unqualifiedIdsByName.get(key) ?? [])])
        .filter(id => id !== row.itemId);
      if (otherIds.length === 0) continue;
      const suffix = shortestUniqueIdSuffix(row.itemId, otherIds);
      candidate = { ...parts, itemText: `${row.title} · ${suffix}` };
    }
    let label: ReviewItemLabel = candidate;
    let keys = scopedNameKeys(row, projectNames(row, label));
    for (let counter = 2; keys.some(key => occupied.has(key)); counter++) {
      label = { ...candidate, collisionSuffix: `${candidate.collisionSuffix ?? ''} · ${counter}` };
      keys = scopedNameKeys(row, projectNames(row, label));
    }
    for (const key of keys) occupied.add(key);
    labels.set(row, label);
  }
  return labels;
}
