import { shortId } from '@ap/contracts';
import { formatText, type Lang } from '@ap/kernel';
import type { VfMyQueueRow } from './endpoints';
import { messages } from './messages';

type ReviewRow = Pick<VfMyQueueRow, 'requestId' | 'modelCode' | 'softwareLabel' | 'roundId' | 'waitingSince'>;

function requestLabels(rows: readonly ReviewRow[], lang: Lang): ReadonlyMap<string, string> | undefined {
  if (rows.length < 2) return undefined;
  const requestIds = [...new Set(rows.map(row => row.requestId))].sort();
  if (requestIds.length < 2) return undefined;
  const labels = new Map<string, string>();

  for (const [index, requestId] of requestIds.entries()) {
    // Only the adjacent IDs in sorted order can share the longest prefix.
    const previous = requestIds[index - 1];
    const next = requestIds[index + 1];
    let prefix = shortId(requestId, { style: 'prefix' });
    while (prefix.length < requestId.length && (previous?.startsWith(prefix) || next?.startsWith(prefix))) {
      prefix = requestId.slice(0, prefix.length + 1);
    }
    labels.set(requestId, formatText(messages.requestDiscriminator, lang, { prefix }));
  }
  return labels;
}

export function reviewItemSuffixes<Row extends ReviewRow>(
  rows: readonly Row[],
  { itemText, waitingTime, lang }: { itemText: (row: Row) => string; waitingTime: (at: string) => string; lang: Lang },
): ReadonlyMap<Row, string> {
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const key = JSON.stringify([itemText(row), row.modelCode, row.softwareLabel || null, row.roundId]);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }

  const suffixes = new Map<Row, string>();
  for (const group of groups.values()) {
    const [first] = group;
    if (!first || group.every(row => row.requestId === first.requestId)) continue;

    const byTime = new Map<string, Row[]>();
    for (const row of group) {
      const time = waitingTime(row.waitingSince);
      const tiedRows = byTime.get(time);
      if (tiedRows) tiedRows.push(row);
      else byTime.set(time, [row]);
    }
    for (const [time, tiedRows] of byTime) {
      const labels = requestLabels(tiedRows, lang);
      for (const row of tiedRows) {
        const request = labels?.get(row.requestId);
        suffixes.set(row, request ? ` · ${time} · ${request}` : ` · ${time}`);
      }
    }
  }
  return suffixes;
}
