import { compareCodeUnits, readComparePlace, type ComparePlace, type CompareRow } from './rows';

export type CompareValueMode = 'same-place' | 'all-occurrences';
type Value = { readonly kind: 'value'; readonly ms: number; readonly count: number };
export type CompareCellValue = Value | { readonly kind: 'none' | 'unknown' };

export function compareValueOfRow(row: CompareRow, place: ComparePlace, mode: CompareValueMode): CompareCellValue {
  if (mode === 'same-place') {
    const result = readComparePlace(row, place);
    return result.kind === 'value' ? { kind: 'value', ms: result.bar ? result.bar.durationMs : result.durationMs, count: 1 } : result;
  }
  if (row.input.leftState !== 'known' || row.input.leftAt === null) return { kind: 'unknown' };
  if (row.hiddenMotions === 'all' || row.hiddenMotions.has(place.motion)) return { kind: 'unknown' };

  let count = 0;
  let ms = 0;
  let end = -Infinity;
  for (const bar of row.bars) {
    if (bar.motion !== place.motion) continue;
    count++;
    ms += Math.max(0, bar.end - Math.max(bar.start, end));
    end = Math.max(end, bar.end);
  }
  return count ? { kind: 'value', ms, count } : { kind: 'none' };
}

const median = (numbers: number[]) => {
  numbers.sort((a, b) => a - b);
  const middle = Math.floor(numbers.length / 2);
  const upper = numbers[middle];
  if (upper === undefined) return null;
  return numbers.length % 2 === 0 ? ((numbers[middle - 1] ?? upper) + upper) / 2 : upper;
};

export function summarizeVisitTimes(rows: readonly CompareRow[]) {
  const numbers = rows.flatMap(({ totalMs }) => totalMs === null ? [] : [totalMs]);
  const middle = median(numbers);
  return { count: numbers.length, middle, min: numbers[0], max: numbers.at(-1) };
}

export function summarizeCompare(
  rows: readonly CompareRow[], place: ComparePlace, mode: CompareValueMode,
  lotOf: (row: CompareRow) => string | null = row => row.input.lotId,
) {
  const values = new Map<string, CompareCellValue>();
  const lots = new Map<string | null, { rowCount: number; numbers: number[] }>();
  let min = Infinity;
  let max = -Infinity;
  for (const row of rows) {
    const { visitId } = row.input;
    const lotId = lotOf(row);
    const cell = compareValueOfRow(row, place, mode);
    values.set(visitId, cell);
    const lot = lots.get(lotId) ?? { rowCount: 0, numbers: [] };
    lots.set(lotId, lot);
    lot.rowCount++;
    if (cell.kind === 'value') {
      lot.numbers.push(cell.ms);
      min = Math.min(min, cell.ms);
      max = Math.max(max, cell.ms);
    }
  }
  const ties = (ms: number) => min < max
    ? [...values].filter(([, value]) => value.kind === 'value' && value.ms === ms).map(([id]) => id) : [];
  return {
    values, minMs: min < max ? min : null, maxMs: min < max ? max : null,
    minVisitIds: ties(min), maxVisitIds: ties(max),
    lotMedians: Array.from(lots, ([lotId, { rowCount, numbers }]) =>
      ({ lotId, rowCount, valueCount: numbers.length, medianMs: median(numbers) })),
  };
}

export type CompareSortBy = 'entry' | 'route' | 'total' | 'value';
export const compareEntry = (a: CompareRow, b: CompareRow) =>
  (a.originMs ?? Infinity) - (b.originMs ?? Infinity) || compareCodeUnits(a.input.visitId, b.input.visitId);

export function sortCompareRows(
  rows: readonly CompareRow[], by: CompareSortBy, summary?: ReturnType<typeof summarizeCompare>,
): CompareRow[] {
  const score = (row: CompareRow) => {
    if (by === 'total') return row.totalMs ?? -Infinity;
    const value = summary?.values.get(row.input.visitId);
    return value?.kind === 'value' ? value.ms : -Infinity;
  };
  return [...rows].sort((a, b) => {
    if (by === 'route') {
      const length = Math.min(a.stays.length, b.stays.length);
      for (let i = 0; i < length; i++) {
        const order = compareCodeUnits(a.stays[i]?.moduleType ?? '', b.stays[i]?.moduleType ?? '');
        if (order) return order;
      }
      return a.stays.length - b.stays.length || Number(b.whole) - Number(a.whole) || compareEntry(a, b);
    }
    return (by === 'entry' ? 0 : score(b) - score(a)) || compareEntry(a, b);
  });
}
